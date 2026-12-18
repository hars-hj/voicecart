// static/js/main.js
// Main entry point and lifecycle coordinator for Voice Shopping Assistant (M4 & M5)
// Note: audio capture with getUserMedia is encapsulated in audio.js, /api/test-sse is maintained on server.

import {
  getDeviceId,
  getInitialState,
  getConversation,
  saveConversation,
  clearConversation,
  getProfile,
  updateProfileFromState,
  getSettings,
  saveSettings,
  clearAllData
} from './store.js';

import {
  fetchConfig,
  fetchSession,
  resetServerSession,
  fetchOrders,
  loginUser,
  registerUser,
  logoutUser,
  sendTurn
} from './api.js';
import { sharedWsClient } from './wsClient.js';
import { SentencePlaybackQueue } from './playback.js';
import { AudioController, VAD_CONFIG } from './audio.js';
import { UIController } from './ui.js';
import { DebugManager } from './debug.js';
import { SettingsController } from './settings.js';

document.addEventListener('DOMContentLoaded', async () => {
  const ui = new UIController();
  const debug = new DebugManager();
  let settingsController = null;

  let config = null;
  let settings = null;
  let deviceId = getDeviceId();
  let conversation = null;
  let activeTurnController = null;
  let turnInFlight = null; // Rule 1: turn_id of the currently active turn in flight, or null
  let turnDoneReceived = false; // Tracks if SSE stream (done/error) has completed for active turn
  let turnSeqCounter = 0;
  const turnSeqMap = new Map(); // turn_id -> sequence number
  let latestValidTurnSeq = 0; // Sequence number of latest turn confirmed with non-empty transcript
  let latestValidTurnId = null; // turn_id of latest turn confirmed with non-empty transcript
  let activeGeneratingTurnId = null; // turn_id of turn currently receiving assistant reply/sentences
  const turnQueue = []; // Rule 3: FIFO queue (max 3 items)
  let turnSafetyTimer = null; // Rule 1: 40-second safety timeout
  const recordedAssistantTurns = new Set();
  const turnTotalSentences = new Map();
  let lastInterruptionStats = null;
  let lastFullAssistantText = ''; // Stored to restore if false barge-in occurs
  let slowTimer = null;
  let activeStreamingTurn = null; // { turnId, controller, completionPromise }

  // 1. Initialize playback queue
  const playbackQueue = new SentencePlaybackQueue({
    duckVolume: 0.2,
    onSentenceStart: () => {
      ui.setVoiceState('speaking');
      if (audioController) audioController.setBotSpeaking(true);
    },
    onQueueEmpty: () => {
      if (audioController) audioController.setBotSpeaking(false);
      // If the active turn's stream has completed, release lock and notify backend
      if (turnInFlight && turnDoneReceived) {
        if (sharedWsClient.isConnected()) {
          sharedWsClient.sendPlaybackDone(turnInFlight);
        }
        ui.setVoiceState('listening');
        releaseTurnLock('playback-complete');
      } else if (!turnInFlight) {
        ui.setVoiceState('listening');
      }
    },
    onBlocked: () => {
      ui.showSoundPrompt();
      if (turnInFlight && turnDoneReceived) {
        releaseTurnLock('autoplay-blocked');
      }
    }
  });

  // 2. Initialize audio controller with two-stage barge-in callbacks
  const audioController = new AudioController({
    ...VAD_CONFIG,
    onSpeechStart: () => {
      console.log(`[VAD ${new Date().toISOString()}] Speech start | botIsSpeaking: ${playbackQueue.isPlaying}`);
      console.log('[Browser:VAD] ⚡ Speech onset detected (ducking audio)...');
      if (playbackQueue.isPlaying) {
        playbackQueue.duck();
      }
    },
    onSpeechRealStart: () => {
      console.log(`[VAD ${new Date().toISOString()}] Real speech start | botIsSpeaking: ${playbackQueue.isPlaying}`);
      console.log('[Browser:VAD] 🛑 Sustained speech confirmed (>= 350ms, stopping playback)...');
      if (playbackQueue.isPlaying) {
        lastInterruptionStats = playbackQueue.stop();
        console.log('[Browser:VAD] Interruption registered:', lastInterruptionStats);

        // Truncate stored assistant message in conversation.messages to heard sentences (Section 5.5, 7.4)
        if (conversation && Array.isArray(conversation.messages) && conversation.messages.length > 0) {
          for (let i = conversation.messages.length - 1; i >= 0; i--) {
            if (conversation.messages[i].role === 'assistant') {
              lastFullAssistantText = conversation.messages[i].text;
              if (lastInterruptionStats.heard_text) {
                conversation.messages[i].text = lastInterruptionStats.heard_text;
              }
              break;
            }
          }
          saveConversation(conversation);
        }

        // Voice barge-in interruption takes priority over queued turns
        turnQueue.length = 0;
        clearSafetyTimer();
        clearSlowTimer();
        if (!sharedWsClient.isConnected()) {
          turnDoneReceived = false;
          turnInFlight = null;
        }
        ui.setVoiceState('listening');
      }

      // On WebSocket, do not send turn_abort on VAD onset/realStart alone;
      // let onSpeechEnd send turn_start so the 3-phase coordinator handles Phase A/B/C.
      // Keep Rule 2 abort guard for SSE fallback only.
      if (!sharedWsClient.isConnected() && activeTurnController && activeTurnController.isStateReceived()) {
        activeTurnController.abort();
      }
    },
    onMisfire: (durationMs) => {
      console.log(`clip dropped (misfire: ${durationMs ?? 0}ms)`);
      console.log(`[VAD ${new Date().toISOString()}] Segment dropped (misfire) | speechDuration: ${durationMs ?? 0}ms | botIsSpeaking: ${playbackQueue.isPlaying}`);
      console.log('[Browser:VAD] ↩ Misfire (< 250ms), restoring volume...');
      if (playbackQueue.isPlaying) {
        playbackQueue.restore();
      }
    },
    onSpeechEnd: (wavBlob, meta = {}) => {
      const speechDur = meta.speechDurationMs ?? (wavBlob ? Math.round(wavBlob.size / 32) : 0);
      const totalLen = meta.totalClipLengthMs ?? (wavBlob ? Math.round(wavBlob.size / 32) : 0);
      const botSpeaking = meta.botSpeakingWhenStarted ?? playbackQueue.isPlaying;
      console.log('clip sent');
      console.log(`[VAD ${new Date().toISOString()}] Clip sent | speech duration: ${speechDur}ms | total clip length: ${totalLen}ms | bot was speaking when speech started: ${botSpeaking}`);
      console.log(`[Browser:VAD] 🎙 Speech ended! Recorded WAV blob: ${wavBlob.size} bytes. Initiating turn...`);
      handleUtterance({ audioBlob: wavBlob });
    },
    shouldStream: () => sharedWsClient.isConnected(),
    onAudioStreamStart: () => {
      if (!sharedWsClient.isConnected()) return;
      const turnId = crypto.randomUUID ? crypto.randomUUID() : `turn-${Date.now()}`;
      conversation = getConversation() || conversation;
      const profile = getProfile();
      try {
        const { controller, completionPromise } = sharedWsClient.startAudioStream({
          sessionId: conversation.id,
          turnId,
          state: conversation.state,
          messages: conversation.messages,
          profile,
          interrupted: lastInterruptionStats,
          settings: settings || {}
        }, createTurnEventHandler(turnId, null));
        activeStreamingTurn = { turnId, controller, completionPromise };
      } catch (err) {
        console.warn('[Browser:WS] Failed to start audio stream:', err?.message || err);
        activeStreamingTurn = null;
      }
    },
    onAudioChunk: (int16Chunk) => {
      if (activeStreamingTurn && sharedWsClient.isConnected()) {
        sharedWsClient.sendAudioChunk(int16Chunk);
      }
    },
    onAudioStreamCancel: () => {
      ui.clearPartialUserTranscript();
      if (activeStreamingTurn) {
        sharedWsClient.cancelAudioStream(activeStreamingTurn.turnId);
        activeStreamingTurn = null;
      }
    },
    onAudioStreamEnd: async () => {
      const stream = activeStreamingTurn;
      activeStreamingTurn = null;
      if (!stream) return;

      const { turnId, controller, completionPromise } = stream;
      if (playbackQueue.isPlaying) {
        lastInterruptionStats = playbackQueue.stop();
      }

      const turnSeq = ++turnSeqCounter;
      turnSeqMap.set(turnId, turnSeq);
      turnInFlight = turnId;
      turnDoneReceived = false;
      activeGeneratingTurnId = turnId;
      activeTurnController = controller;
      console.log(`turn sent (${turnId}, streaming PCM)`);

      ui.setVoiceState('thinking');
      clearSlowTimer();
      startSlowTimer();
      startSafetyTimer(turnId);

      conversation = getConversation() || conversation;
      const profile = getProfile();
      const interruptedPayload = lastInterruptionStats;
      lastInterruptionStats = null;

      debug.startTurn(turnId, '');

      try {
        await sharedWsClient.endAudioStream(turnId, {
          state: conversation.state,
          messages: conversation.messages,
          profile,
          interrupted: interruptedPayload,
          settings: settings || {},
          completionPromise
        });
      } catch (err) {
        clearSlowTimer();
        console.error('Streaming turn execution error:', err);
        ui.clearPartialUserTranscript();
        if (turnInFlight === turnId) {
          releaseTurnLock('stream-fail');
        }
        ui.setVoiceState('listening');
      }
    },
    onRMSUpdate: (rms, thresh) => {
      debug.updateVAD(rms, thresh);
    },
    onAmbientCalibrated: (cal) => {
      console.log('[Browser:Audio] Ambient calibrated:', cal);
      debug.setCalibration(cal);
    }
  });

  // 3. Health check & wake-up screen logic
  async function pollHealth(maxAttempts = 20, intervalMs = 3000) {
    console.log('[Browser:Init] Checking server health at /health...');
    ui.setServiceStatus('checking', 'Connecting to service...');
    if (ui.btnStart) ui.btnStart.disabled = true;

    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      try {
        const res = await fetch('/health');
        if (res.ok) {
          const data = await res.json();
          if (data && data.ok) {
            console.log(`[Browser:Init] ✓ Server is online:`, data);
            ui.setServiceStatus('online', 'Server Online');
            if (ui.btnStart) ui.btnStart.disabled = false;
            return true;
          }
        }
      } catch (err) {
        console.warn(`[Browser:Init] Health check attempt ${attempt}/${maxAttempts} failed:`, err.message);
      }
      ui.setServiceStatus('checking', `Waking up server (${attempt}/${maxAttempts})...`);
      await new Promise(r => setTimeout(r, intervalMs));
    }

    console.error('[Browser:Init] ❌ Server unreachable after all attempts.');
    ui.setServiceStatus('error', 'Server Unreachable');
    return false;
  }

  // 4. Restore or create conversation (hydrate from server Postgres session when available)
  let currentUser = null;
  const authBtnLabel = document.getElementById('auth-btn-label');

  function updateAuthButton(user) {
    currentUser = user || null;
    if (authBtnLabel) {
      authBtnLabel.textContent = currentUser ? currentUser.name : 'Sign In';
    }
  }

  function applySessionToUI(sess) {
    ui.clearTranscript();
    recordedAssistantTurns.clear();

    const state = sess?.state || getInitialState();
    const msgs = Array.isArray(sess?.messages) ? sess.messages : [];
    conversation = {
      id: sess?.session_id || (crypto.randomUUID ? crypto.randomUUID() : `conv-${Date.now()}`),
      startedAt: new Date().toISOString(),
      messages: msgs.map((m) => ({ role: m.role, text: m.text, turn_id: m.turn_id })),
      state
    };
    saveConversation(conversation);

    for (const msg of conversation.messages) {
      ui.addTranscriptMessage(msg.role, msg.text, false);
      if (msg.role === 'assistant' && msg.turn_id) {
        recordedAssistantTurns.add(msg.turn_id);
      }
    }

    const lines = Array.isArray(sess?.cart_lines) ? sess.cart_lines : [];
    const total = typeof sess?.cart_total === 'number' ? sess.cart_total : (state.order_total || 0);
    const rem = state.budget !== null && state.budget !== undefined ? state.budget - total : null;
    ui.updateCart(lines, total, state.budget, rem);
    ui.setPendingOrder(state.pending_order);
    updateAuthButton(sess?.user || null);
  }

  async function initSession() {
    try {
      const serverSess = await fetchSession();
      if (serverSess && serverSess.mode === 'postgres') {
        applySessionToUI(serverSess);
        return;
      }
    } catch (err) {
      console.warn('[Browser:Session] Falling back to local session:', err.message);
    }

    conversation = getConversation();
    if (!conversation) {
      conversation = {
        id: crypto.randomUUID ? crypto.randomUUID() : `conv-${Date.now()}`,
        startedAt: new Date().toISOString(),
        messages: [],
        state: getInitialState()
      };
      saveConversation(conversation);
    } else {
      if (Array.isArray(conversation.messages)) {
        for (const msg of conversation.messages) {
          ui.addTranscriptMessage(msg.role, msg.text, false);
          if (msg.role === 'assistant' && msg.turn_id) {
            recordedAssistantTurns.add(msg.turn_id);
          }
        }
      }
      if (conversation.state) {
        const lines = [];
        if (conversation.state.cart) {
          for (const [id, qty] of Object.entries(conversation.state.cart)) {
            lines.push({ product_id: id, name: id, qty, line_total: 0 });
          }
        }
        ui.updateCart(
          lines,
          conversation.state.order_total || 0,
          conversation.state.budget,
          null
        );
        ui.setPendingOrder(conversation.state.pending_order);
      }
    }
  }

  // 5. Start button handler
  if (ui.btnStart) {
    ui.btnStart.addEventListener('click', async () => {
      ui.btnStart.disabled = true;
      ui.setServiceStatus('checking', 'Activating audio...');

      try {
        await audioController.init();
        ui.setServiceStatus('online', 'Calibrating ambient noise...');
        await audioController.calibrateNoiseFloor(1500);

        ui.showAppView();
        ui.setVoiceState('listening');
        audioController.startListening();

        // Play greeting clip if fresh conversation
        if (!conversation.messages || conversation.messages.length === 0) {
          const manifest = config?.fixedPhrases || null;
          await playbackQueue.playFixed('greeting', manifest);
        }
      } catch (err) {
        console.error('Initialization failed:', err);
        alert(`Could not start microphone: ${err.message}. You can still use the text input below.`);
        ui.showAppView();
        ui.setVoiceState('idle');
      }
    });
  }

  // 6. Timer Management (Section 15 & Safety Timeout)
  function startSlowTimer() {
    clearSlowTimer();
    const slowDelayMs = (config && config.slowTimerMs) || 25000;
    slowTimer = setTimeout(async () => {
      if (turnInFlight !== null) {
        console.log(`Turn taking longer than ${slowDelayMs / 1000}s; playing slow phrase.`);
        await playbackQueue.playFixed('slow', config?.fixedPhrases);
      }
    }, slowDelayMs);
  }

  function clearSlowTimer() {
    if (slowTimer) {
      clearTimeout(slowTimer);
      slowTimer = null;
    }
  }

  function startSafetyTimer(turnId) {
    clearSafetyTimer();
    turnSafetyTimer = setTimeout(async () => {
      if (turnInFlight === turnId) {
        console.warn(`[Browser:Turn] Safety timeout reached for turn ${turnId}`);
        if (activeTurnController) {
          try { activeTurnController.abort(); } catch (_) {}
        }
        releaseTurnLock('timeout');
        await playbackQueue.playFixed('error', config?.fixedPhrases);
        ui.setVoiceState('listening');
      }
    }, 75000);
  }

  function clearSafetyTimer() {
    if (turnSafetyTimer) {
      clearTimeout(turnSafetyTimer);
      turnSafetyTimer = null;
    }
  }

  // Release lock helper (Rule 1 & Rule 7)
  function releaseTurnLock(reason) {
    if (!turnInFlight) return;
    clearSafetyTimer();
    turnInFlight = null;
    turnDoneReceived = false;
    console.log(`lock released (reason: ${reason})`);

    // Rule 4: When the lock is cleared, send the next queued item.
    if (turnQueue.length > 0) {
      const nextItem = turnQueue.shift();
      executeTurn(nextItem);
    }
  }

  // 7. Turn intake and single-turn-in-flight queueing (SSE fallback) or immediate 3-phase WS barge-in
  function handleUtterance({ audioBlob = null, text = null }) {
    if (!audioBlob && !text) return;

    if (sharedWsClient.isConnected()) {
      // Stop playback immediately if user initiates a new turn (e.g. typing or PTT) while TTS is playing
      if (playbackQueue.isPlaying) {
        lastInterruptionStats = playbackQueue.stop();
      }
      // Send turn_start immediately over /ws; backend SessionTurnManager handles Phase A/B/C
      executeTurn({ audioBlob, text });
      return;
    }

    if (turnInFlight !== null) {
      // Turn currently in flight: put in FIFO queue (max 3 items, drop oldest beyond that)
      if (turnQueue.length >= 3) {
        const dropped = turnQueue.shift();
        console.log('clip dropped (queue full: max 3 items)');
        console.log(`[Browser:Turn] Queue full (max 3 items), dropped oldest queued turn (${dropped.id})`);
      }
      const queueItem = {
        id: crypto.randomUUID ? crypto.randomUUID() : `turn-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        audioBlob,
        text
      };
      turnQueue.push(queueItem);
      console.log(`turn queued (${queueItem.id}, ${turnQueue.length})`);
      return;
    }

    // No turn in flight: execute immediately
    executeTurn({ audioBlob, text });
  }

  // Shared turn event handler for both streaming PCM turns and standard WS/SSE turns
  function createTurnEventHandler(turnId, typedText) {
    return (eventName, eventData, eventTurnId) => {
      const tid = eventTurnId || eventData?.turn_id || turnId;
      const tidSeq = turnSeqMap.get(tid) || 0;

      console.log(`[Browser:SSE] ◀ ${eventName}:`, eventData);
      const isSuperseded = tidSeq > 0 && tidSeq < turnSeqCounter;

      switch (eventName) {
        case 'stt_partial': {
          if (isSuperseded) break;
          ui.setPartialUserTranscript(eventData?.text || '');
          break;
        }

        case 'transcript': {
          if (isSuperseded) break;
          ui.clearPartialUserTranscript();
          const transcriptText = eventData?.text ? eventData.text.trim() : '';
          if (transcriptText.length > 0) {
            const thisSeq = turnSeqMap.get(tid) || 0;
            if (thisSeq > latestValidTurnSeq) {
              latestValidTurnSeq = thisSeq;
              latestValidTurnId = tid;
              // Only reset the queue on true barge-in interruption
              if (lastInterruptionStats) {
                playbackQueue.resetTurn();
              }
            }
          }
          if (!typedText && transcriptText.length > 0) {
            ui.addTranscriptMessage('user', eventData.text);
            conversation.messages.push({ role: 'user', text: eventData.text, ts: new Date().toISOString() });
            saveConversation(conversation);
            console.log(`history length (${conversation.messages.length})`);
          }
          debug.recordTranscript(eventData?.text, tid);
          break;
        }

        case 'status':
          if (isSuperseded) break;
          if (eventData?.phase === 'thinking') {
            ui.setVoiceState('thinking');
          }
          break;

        case 'tool':
          debug.recordTool(eventData, tid);
          break;

        case 'products':
          if (isSuperseded) break;
          if (eventData) {
            const items = Array.isArray(eventData.items) ? eventData.items : [];
            ui.renderProductCards(items, eventData.kind || (items.length > 0 ? 'search' : 'clear'));
          }
          break;

        case 'state':
          if (eventData?.total_sentences !== undefined) {
            turnTotalSentences.set(tid, eventData.total_sentences);
          }
          if (eventData?.state) {
            conversation.state = eventData.state;
            ui.updateCart(
              eventData.cart_lines || [],
              eventData.cart_total || 0,
              eventData.state.budget,
              eventData.state.budget !== null ? eventData.state.budget - (eventData.cart_total || 0) : null
            );
            ui.setPendingOrder(eventData.state.pending_order);

            // Update storage and customer profile
            updateProfileFromState(eventData.state);
            saveConversation(conversation);
          }

          // Append assistant message to stored history exactly once per turn_id, show in chat, save to storage
          if (eventData?.assistant_text && !recordedAssistantTurns.has(tid)) {
            recordedAssistantTurns.add(tid);
            if (eventData.assistant_text !== '[Interrupted before speaking]') {
              ui.addTranscriptMessage('assistant', eventData.assistant_text);
            }
            conversation.messages.push({
              role: 'assistant',
              text: eventData.assistant_text,
              ts: new Date().toISOString(),
              turn_id: tid
            });
            saveConversation(conversation);
            console.log(`assistant text stored (${tid})`);
            console.log(`history length (${conversation.messages.length})`);
          }

          // Write session log entry from state event data (never missing)
          debug.recordState(eventData, tid);
          break;

        case 'sentence': {
          if (isSuperseded) {
            console.log(`stale audio skipped (${tid})`);
            break;
          }
          clearSlowTimer();
          debug.recordSentence(eventData, tid);

          const isNewerTranscript = latestValidTurnSeq > 0 && tidSeq < latestValidTurnSeq;
          const isUserSpeaking = Boolean(audioController && (audioController.isRecording || audioController.isTapToTalk));

          if (isNewerTranscript || isUserSpeaking) {
            console.log(`stale audio skipped (${tid})`);
            const totalS = turnTotalSentences.get(tid) || 1;
            lastInterruptionStats = {
              heard_sentences: 0,
              total_sentences: totalS,
              heard_text: ''
            };
          } else if (eventData?.audio_b64) {
            playbackQueue.enqueue(eventData);
          }
          break;
        }

        case 'done':
          if (isSuperseded) break;
          clearSlowTimer();
          if (activeGeneratingTurnId === turnId) {
            activeGeneratingTurnId = null;
          }
          if (eventData?.assistant_text && !recordedAssistantTurns.has(tid)) {
            recordedAssistantTurns.add(tid);
            ui.addTranscriptMessage('assistant', eventData.assistant_text);
            conversation.messages.push({
              role: 'assistant',
              text: eventData.assistant_text,
              ts: new Date().toISOString(),
              turn_id: tid
            });
            saveConversation(conversation);
            console.log(`assistant text stored (${tid})`);
            console.log(`history length (${conversation.messages.length})`);
          }
          debug.finishTurn(eventData, tid);
          turnDoneReceived = true;

          if (!playbackQueue.isPlaying && !playbackQueue.hasUnplayed() && playbackQueue.queue.length === 0) {
            if (sharedWsClient.isConnected()) {
              sharedWsClient.sendPlaybackDone(tid);
            }
            ui.setVoiceState('listening');
            if (turnInFlight === turnId) {
              releaseTurnLock('done');
            }
          }
          break;

        case 'error':
          clearSlowTimer();
          ui.clearPartialUserTranscript();
          console.warn('Turn error event received:', eventData);

          if (activeGeneratingTurnId === turnId) {
            activeGeneratingTurnId = null;
          }

          if (turnInFlight === turnId) {
            releaseTurnLock('error');
          }

          if (eventData?.code === 'empty_transcript') {
            const hasOlderActiveTurn = (activeGeneratingTurnId !== null && activeGeneratingTurnId !== turnId);
            const hasOlderSentences = playbackQueue.isPlaying || playbackQueue.hasUnplayed() || playbackQueue.queue.length > 0;

            if (hasOlderActiveTurn || hasOlderSentences) {
              console.log('False barge-in noise / empty_transcript detected; preserving older turn sentences.');
              if (playbackQueue.isPlaying) {
                playbackQueue.restore();
              }
              if (playbackQueue.hasUnplayed()) {
                playbackQueue.resume();
              }
              if (lastFullAssistantText && conversation.messages.length > 0) {
                for (let i = conversation.messages.length - 1; i >= 0; i--) {
                  if (conversation.messages[i].role === 'assistant') {
                    conversation.messages[i].text = lastFullAssistantText;
                    break;
                  }
                }
                saveConversation(conversation);
              }
            } else {
              playbackQueue.playFixed('didnt_catch', config?.fixedPhrases);
            }
          } else if (eventData?.spoken_key) {
            playbackQueue.playFixed(eventData.spoken_key, config?.fixedPhrases);
          }
          ui.setVoiceState('listening');
          break;
      }
    };
  }

  // Execute turn (Rule 1, Rule 4, Rule 5, Rule 7)
  async function executeTurn({ id = null, audioBlob = null, text = null }) {
    if (!audioBlob && !text) return;

    const turnId = id || (crypto.randomUUID ? crypto.randomUUID() : `turn-${Date.now()}`);
    const turnSeq = ++turnSeqCounter;
    turnSeqMap.set(turnId, turnSeq);
    turnInFlight = turnId;
    turnDoneReceived = false;
    activeGeneratingTurnId = turnId;
    console.log(`turn sent (${turnId})`);

    ui.setVoiceState('thinking');
    clearSlowTimer();
    startSlowTimer();
    startSafetyTimer(turnId);

    // Rule 4: Build its payload (state, messages, profile) from storage at the moment of sending,
    // NOT from when it was captured, so it carries the fresh cart.
    conversation = getConversation() || conversation;
    const profile = getProfile();

    if (text) {
      ui.addTranscriptMessage('user', text);
      conversation.messages.push({ role: 'user', text, ts: new Date().toISOString() });
      saveConversation(conversation);
      console.log(`history length (${conversation.messages.length})`);
    }

    debug.startTurn(turnId, text || '');

    const turnOptions = {
      sessionId: conversation.id,
      turnId,
      audioBlob,
      text,
      state: conversation.state,
      messages: conversation.messages,
      profile,
      interrupted: lastInterruptionStats,
      settings: settings || {}
    };

    lastInterruptionStats = null;

    try {
      activeTurnController = await sendTurn(turnOptions, createTurnEventHandler(turnId, text));
    } catch (err) {
      clearSlowTimer();
      console.error('Turn execution error:', err);

      // Rule 1: Clear lock if the fetch fails
      if (err.name !== 'AbortError') {
        if (turnInFlight === turnId) {
          releaseTurnLock('fetch-fail');
        }
      }
      ui.setVoiceState('listening');
    }
  }

  // 8. Wire UI interactive events
  ui.onSendText = (textVal) => {
    handleUtterance({ text: textVal });
  };

  ui.onTapToTalkStart = () => {
    if (playbackQueue.isPlaying) {
      lastInterruptionStats = playbackQueue.stop();
    } else {
      playbackQueue.stop();
    }
    turnQueue.length = 0;
    if (!sharedWsClient.isConnected()) {
      turnDoneReceived = false;
      turnInFlight = null;
    }
    clearSafetyTimer();
    clearSlowTimer();
    audioController.startTapToTalk();
    ui.setVoiceState('listening');
  };

  ui.onTapToTalkEnd = () => {
    // stopTapToTalk() invokes onSpeechEnd which triggers handleUtterance exactly once
    audioController.stopTapToTalk();
  };

  ui.onAddProduct = (item) => {
    handleUtterance({ text: `add ${item.name}` });
  };

  ui.onConfirmOrder = () => {
    handleUtterance({ text: 'yes, confirm' });
  };

  ui.onNewConversation = async () => {
    clearSlowTimer();
    clearSafetyTimer();
    if (activeTurnController) {
      try { activeTurnController.abort(); } catch (_) {}
    }
    turnInFlight = null;
    turnDoneReceived = false;
    latestValidTurnSeq = 0;
    latestValidTurnId = null;
    activeGeneratingTurnId = null;
    turnSeqMap.clear();
    turnQueue.length = 0;
    recordedAssistantTurns.clear();
    turnTotalSentences.clear();
    playbackQueue.stop();
    clearConversation();
    try {
      await resetServerSession();
    } catch (_) {}
    ui.clearTranscript();
    ui.updateCart([], 0, null, null);
    ui.renderProductCards([]);
    ui.setPendingOrder(null);
    await initSession();
    playbackQueue.playFixed('greeting', config?.fixedPhrases);
  };

  ui.onClearData = async () => {
    clearSlowTimer();
    clearSafetyTimer();
    if (activeTurnController) {
      try { activeTurnController.abort(); } catch (_) {}
    }
    turnInFlight = null;
    latestValidTurnSeq = 0;
    latestValidTurnId = null;
    activeGeneratingTurnId = null;
    turnSeqMap.clear();
    turnQueue.length = 0;
    recordedAssistantTurns.clear();
    turnTotalSentences.clear();
    playbackQueue.stop();
    audioController.destroy();
    try {
      await resetServerSession();
    } catch (_) {}
    clearAllData();
    window.location.reload();
  };

  // Account & Order History modals
  const authModal = document.getElementById('auth-modal');
  const btnOpenAuth = document.getElementById('btn-open-auth');
  const btnCloseAuth = document.getElementById('btn-close-auth');
  const authForm = document.getElementById('auth-form');
  const authNameGroup = document.getElementById('auth-name-group');
  const authNameInput = document.getElementById('auth-name');
  const authEmailInput = document.getElementById('auth-email');
  const authPasswordInput = document.getElementById('auth-password');
  const authErrorEl = document.getElementById('auth-error');
  const btnAuthSubmit = document.getElementById('btn-auth-submit');
  const btnAuthToggleMode = document.getElementById('btn-auth-toggle-mode');
  const authSignedInView = document.getElementById('auth-signed-in-view');
  const authSignedInFooter = document.getElementById('auth-signed-in-footer');
  const authUserDisplay = document.getElementById('auth-user-display');
  const btnAuthLogout = document.getElementById('btn-auth-logout');
  let isRegisterMode = false;

  const syncAuthModal = () => {
    if (authErrorEl) authErrorEl.classList.add('hidden');
    if (currentUser) {
      authForm?.classList.add('hidden');
      authSignedInView?.classList.remove('hidden');
      if (authSignedInFooter) authSignedInFooter.style.display = 'flex';
      if (authUserDisplay) authUserDisplay.textContent = `${currentUser.name} (${currentUser.email})`;
    } else {
      authForm?.classList.remove('hidden');
      authSignedInView?.classList.add('hidden');
      if (authSignedInFooter) authSignedInFooter.style.display = 'none';
      if (authNameGroup) authNameGroup.style.display = isRegisterMode ? 'flex' : 'none';
      if (btnAuthSubmit) btnAuthSubmit.textContent = isRegisterMode ? 'Create Account' : 'Sign In';
      if (btnAuthToggleMode) btnAuthToggleMode.textContent = isRegisterMode ? 'Have an account? Sign In' : 'Need an account? Register';
    }
  };

  btnOpenAuth?.addEventListener('click', () => {
    syncAuthModal();
    authModal?.classList.remove('hidden');
  });
  btnCloseAuth?.addEventListener('click', () => authModal?.classList.add('hidden'));
  btnAuthToggleMode?.addEventListener('click', () => {
    isRegisterMode = !isRegisterMode;
    syncAuthModal();
  });
  authForm?.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (authErrorEl) authErrorEl.classList.add('hidden');
    try {
      if (isRegisterMode) {
        await registerUser(authEmailInput.value, authNameInput.value, authPasswordInput.value);
      } else {
        await loginUser(authEmailInput.value, authPasswordInput.value);
      }
      await initSession();
      sharedWsClient.reconnect();
      authModal?.classList.add('hidden');
    } catch (err) {
      if (authErrorEl) {
        authErrorEl.textContent = err.message || 'Authentication failed.';
        authErrorEl.classList.remove('hidden');
      }
    }
  });
  btnAuthLogout?.addEventListener('click', async () => {
    await logoutUser();
    await initSession();
    sharedWsClient.reconnect();
    authModal?.classList.add('hidden');
  });

  const ordersModal = document.getElementById('orders-modal');
  const btnOpenOrders = document.getElementById('btn-open-orders');
  const btnCloseOrders = document.getElementById('btn-close-orders');
  const ordersListEl = document.getElementById('orders-list');

  btnOpenOrders?.addEventListener('click', async () => {
    if (ordersListEl) ordersListEl.innerHTML = '<p class="hint-text">Loading orders...</p>';
    ordersModal?.classList.remove('hidden');
    try {
      const data = await fetchOrders();
      const orders = Array.isArray(data.orders) ? data.orders : [];
      if (!ordersListEl) return;
      if (orders.length === 0) {
        ordersListEl.innerHTML = '<p class="hint-text">No placed orders yet in this session.</p>';
        return;
      }
      ordersListEl.innerHTML = '';
      for (const ord of orders) {
        const card = document.createElement('div');
        card.className = 'order-history-card';
        const header = document.createElement('div');
        header.className = 'order-history-header';
        const idSpan = document.createElement('span');
        idSpan.textContent = String(ord.id || '');
        const totalSpan = document.createElement('span');
        totalSpan.textContent = `₹${Number(ord.total_inr).toFixed(2)}`;
        header.appendChild(idSpan);
        header.appendChild(totalSpan);
        const itemsEl = document.createElement('div');
        itemsEl.className = 'order-history-items';
        itemsEl.textContent = (ord.items || []).map((i) => `${i.product_name} × ${i.quantity}`).join(', ');
        card.appendChild(header);
        card.appendChild(itemsEl);
        ordersListEl.appendChild(card);
      }
    } catch (err) {
      if (ordersListEl) ordersListEl.innerHTML = `<p class="auth-error">${err.message}</p>`;
    }
  });
  btnCloseOrders?.addEventListener('click', () => ordersModal?.classList.add('hidden'));

  // 9. Bootstrap sequence
  const isHealthy = await pollHealth();
  if (isHealthy) {
    config = await fetchConfig();
    settings = getSettings({ ...VAD_CONFIG, ...(config?.vad || {}) });
    await initSession();
    sharedWsClient.onSessionSync((sess) => {
      if (sess && sess.mode === 'postgres' && !turnInFlight) {
        applySessionToUI(sess);
      }
    });
    sharedWsClient.connect();

    // Initialize Settings Controller
    settingsController = new SettingsController({
      onSettingsChanged: (updated) => {
        settings = updated;
        audioController.speechThreshold = updated.speechThreshold || audioController.speechThreshold;
        audioController.bargeinThreshold = updated.bargeinThreshold || audioController.bargeinThreshold;
        if (updated.endSilenceMs) audioController.endSilenceMs = updated.endSilenceMs;
        if (updated.negativeSpeechThreshold) audioController.negativeSpeechThreshold = updated.negativeSpeechThreshold;
        if (updated.prerollMs) {
          audioController.prerollMs = updated.prerollMs;
          audioController.prerollMaxSamples = Math.round((audioController.sampleRate * audioController.prerollMs) / 1000);
        }
        playbackQueue.duckVolume = updated.duckVolume || playbackQueue.duckVolume;
      },
      onRecalibrate: async () => {
        await audioController.calibrateNoiseFloor(1500);
      }
    });

    debug.setCalibration(audioController.getCalibration());
  }
});
