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

import { fetchConfig, sendTurn } from './api.js';
import { SentencePlaybackQueue } from './playback.js';
import { AudioController } from './audio.js';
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
  let isTurnInProgress = false;
  let heldUtterance = null; // Turn queueing buffer if user speaks before 'state' event arrives
  let lastInterruptionStats = null;
  let lastFullAssistantText = ''; // Stored to restore if false barge-in occurs
  let slowTimer = null;

  // 1. Initialize playback queue
  const playbackQueue = new SentencePlaybackQueue({
    duckVolume: 0.2,
    onSentenceStart: () => {
      ui.setVoiceState('speaking');
      if (audioController) audioController.setBotSpeaking(true);
    },
    onQueueEmpty: () => {
      ui.setVoiceState('listening');
      if (audioController) audioController.setBotSpeaking(false);
    },
    onBlocked: () => {
      ui.showSoundPrompt();
    }
  });

  // 2. Initialize audio controller with two-stage barge-in callbacks
  const audioController = new AudioController({
    bargeinMinMs: 350,
    minUtteranceMs: 250,
    onSpeechStart: () => {
      // Potential speech detected: duck audio to ~20%
      if (playbackQueue.isPlaying) {
        playbackQueue.duck();
      }
    },
    onSpeechRealStart: () => {
      // Sustained speech confirmed (>= 350ms): stop audio immediately and record interruption stats
      if (playbackQueue.isPlaying) {
        lastInterruptionStats = playbackQueue.stop();
        console.log('Sustained speech interruption registered:', lastInterruptionStats);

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
      }
    },
    onMisfire: () => {
      // Audio was too short to be sustained speech: restore volume to 100%
      if (playbackQueue.isPlaying) {
        playbackQueue.restore();
      }
    },
    onSpeechEnd: (wavBlob) => {
      // Speech finished: trigger turn
      handleUtterance({ audioBlob: wavBlob });
    },
    onRMSUpdate: (rms, thresh) => {
      debug.updateVAD(rms, thresh);
    },
    onAmbientCalibrated: (cal) => {
      debug.setCalibration(cal);
    }
  });

  // 3. Health check & wake-up screen logic
  async function pollHealth(maxAttempts = 20, intervalMs = 3000) {
    ui.setServiceStatus('checking', 'Connecting to service...');
    if (ui.btnStart) ui.btnStart.disabled = true;

    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      try {
        const res = await fetch('/health');
        if (res.ok) {
          const data = await res.json();
          if (data && data.ok) {
            ui.setServiceStatus('online', 'Server Online');
            if (ui.btnStart) ui.btnStart.disabled = false;
            return true;
          }
        }
      } catch (_) {}
      ui.setServiceStatus('checking', `Waking up server (${attempt}/${maxAttempts})...`);
      await new Promise(r => setTimeout(r, intervalMs));
    }

    ui.setServiceStatus('error', 'Server Unreachable');
    return false;
  }

  // 4. Restore or create conversation
  function initSession() {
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
      // Restore transcript in UI
      if (Array.isArray(conversation.messages)) {
        for (const msg of conversation.messages) {
          ui.addTranscriptMessage(msg.role, msg.text, false);
        }
      }
      // Restore cart & budget in UI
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
        const profile = getProfile();
        const greetingLang = profile.language_pref === 'te' ? 'te' : 'en';
        if (!conversation.messages || conversation.messages.length === 0) {
          const manifest = config?.fixedPhrases || null;
          await playbackQueue.playFixed('greeting', greetingLang, manifest);
        }
      } catch (err) {
        console.error('Initialization failed:', err);
        alert(`Could not start microphone: ${err.message}. You can still use the text input below.`);
        ui.showAppView();
        ui.setVoiceState('idle');
      }
    });
  }

  // 6. 6-Second Slow Timer Management (Section 15)
  function startSlowTimer() {
    clearSlowTimer();
    slowTimer = setTimeout(async () => {
      if (isTurnInProgress) {
        const lang = conversation?.state?.last_user_language === 'te' ? 'te' : 'en';
        console.log('Turn taking longer than 6s; playing slow phrase.');
        await playbackQueue.playFixed('slow', lang, config?.fixedPhrases);
      }
    }, 6000);
  }

  function clearSlowTimer() {
    if (slowTimer) {
      clearTimeout(slowTimer);
      slowTimer = null;
    }
  }

  // 7. Turn execution
  async function handleUtterance({ audioBlob = null, text = null }) {
    if (!audioBlob && !text) return;

    // Rule 102-104: If user speaks while previous turn is still before its 'state' event,
    // hold the new utterance and send it once state has arrived.
    if (isTurnInProgress) {
      if (activeTurnController && !activeTurnController.isStateReceived()) {
        console.log('Holding utterance until previous turn state arrives...');
        heldUtterance = { audioBlob, text };
        return;
      } else if (activeTurnController && activeTurnController.isStateReceived()) {
        console.log('Previous state arrived; aborting rest of stream for new turn.');
        activeTurnController.abort();
      }
    }

    isTurnInProgress = true;
    ui.setVoiceState('thinking');
    clearSlowTimer();

    // If text turn, show immediately in transcript
    if (text) {
      ui.addTranscriptMessage('user', text);
      conversation.messages.push({ role: 'user', text, ts: new Date().toISOString() });
      saveConversation(conversation);
    }

    const turnId = crypto.randomUUID ? crypto.randomUUID() : `turn-${Date.now()}`;
    const profile = getProfile();
    playbackQueue.resetTurn();

    debug.startTurn(turnId, text || '');
    startSlowTimer();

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

    // Reset interruption after passing to turn payload
    lastInterruptionStats = null;

    try {
      activeTurnController = await sendTurn(turnOptions, (eventName, eventData) => {
        switch (eventName) {
          case 'transcript':
            // For voice turns, append recognized transcript to UI, history & debug
            if (!text && eventData?.text) {
              ui.addTranscriptMessage('user', eventData.text);
              conversation.messages.push({ role: 'user', text: eventData.text, ts: new Date().toISOString() });
              saveConversation(conversation);
            }
            debug.recordTranscript(eventData?.text, eventData?.user_language);
            break;

          case 'status':
            if (eventData?.phase === 'thinking') {
              ui.setVoiceState('thinking');
            }
            break;

          case 'tool':
            debug.recordTool(eventData);
            break;

          case 'products':
            if (eventData && Array.isArray(eventData.items)) {
              ui.renderProductCards(eventData.items);
            }
            break;

          case 'state':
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
              debug.recordState(eventData.state);
            }
            break;

          case 'sentence':
            clearSlowTimer();
            debug.recordSentence(eventData);
            if (eventData?.audio_b64) {
              playbackQueue.enqueue(eventData);
            }
            break;

          case 'done':
            clearSlowTimer();
            if (eventData?.assistant_text) {
              ui.addTranscriptMessage('assistant', eventData.assistant_text);
              conversation.messages.push({ role: 'assistant', text: eventData.assistant_text, ts: new Date().toISOString() });
              saveConversation(conversation);
            }
            debug.finishTurn(eventData);
            ui.setVoiceState('listening');
            break;

          case 'error':
            clearSlowTimer();
            console.warn('Turn error event received:', eventData);
            if (eventData?.code === 'empty_transcript') {
              // False barge-in / noise: resume unplayed sentences
              if (playbackQueue.hasUnplayed()) {
                console.log('False barge-in noise detected; resuming unplayed sentences.');
                playbackQueue.resume();
                // Restore assistant message back to full text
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
                const lang = conversation.state.last_user_language === 'te' ? 'te' : 'en';
                playbackQueue.playFixed('didnt_catch', lang, config?.fixedPhrases);
              }
            } else if (eventData?.spoken_key) {
              const lang = conversation.state.last_user_language === 'te' ? 'te' : 'en';
              playbackQueue.playFixed(eventData.spoken_key, lang, config?.fixedPhrases);
            }
            ui.setVoiceState('listening');
            break;
        }
      });
    } catch (err) {
      clearSlowTimer();
      console.error('Turn execution error:', err);
      ui.setVoiceState('listening');
    } finally {
      clearSlowTimer();
      isTurnInProgress = false;
      activeTurnController = null;

      // Check if another utterance was queued while waiting for state
      if (heldUtterance) {
        const next = heldUtterance;
        heldUtterance = null;
        handleUtterance(next);
      }
    }
  }

  // 8. Wire UI interactive events
  ui.onSendText = (textVal) => {
    handleUtterance({ text: textVal });
  };

  ui.onTapToTalkStart = () => {
    playbackQueue.stop();
    audioController.startTapToTalk();
    ui.setVoiceState('listening');
  };

  ui.onTapToTalkEnd = () => {
    const blob = audioController.stopTapToTalk();
    if (blob) {
      handleUtterance({ audioBlob: blob });
    }
  };

  ui.onAddProduct = (item) => {
    handleUtterance({ text: `add ${item.name}` });
  };

  ui.onConfirmOrder = () => {
    handleUtterance({ text: 'yes, confirm' });
  };

  ui.onNewConversation = () => {
    clearSlowTimer();
    playbackQueue.stop();
    clearConversation();
    ui.clearTranscript();
    ui.updateCart([], 0, null, null);
    ui.setPendingOrder(null);
    initSession();
    const profile = getProfile();
    const greetingLang = profile.language_pref === 'te' ? 'te' : 'en';
    playbackQueue.playFixed('greeting', greetingLang, config?.fixedPhrases);
  };

  ui.onClearData = () => {
    clearSlowTimer();
    playbackQueue.stop();
    audioController.destroy();
    clearAllData();
    window.location.reload();
  };

  // 9. Bootstrap sequence
  const isHealthy = await pollHealth();
  if (isHealthy) {
    config = await fetchConfig();
    settings = getSettings(config?.vad || {});
    initSession();

    // Initialize Settings Controller
    settingsController = new SettingsController({
      onSettingsChanged: (updated) => {
        settings = updated;
        audioController.speechThreshold = updated.speechThreshold || audioController.speechThreshold;
        audioController.bargeinThreshold = updated.bargeinThreshold || audioController.bargeinThreshold;
        playbackQueue.duckVolume = updated.duckVolume || playbackQueue.duckVolume;
      },
      onRecalibrate: async () => {
        await audioController.calibrateNoiseFloor(1500);
      }
    });

    debug.setCalibration(audioController.getCalibration());
  }
});
