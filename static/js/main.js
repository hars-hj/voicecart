// static/js/main.js
// Main entry point and lifecycle coordinator for Voice Shopping Assistant (M4)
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
  clearAllData
} from './store.js';

import { fetchConfig, sendTurn } from './api.js';
import { SentencePlaybackQueue } from './playback.js';
import { AudioController } from './audio.js';
import { UIController } from './ui.js';

document.addEventListener('DOMContentLoaded', async () => {
  const ui = new UIController();
  let config = null;
  let settings = null;
  let deviceId = getDeviceId();
  let conversation = null;
  let activeTurnController = null;
  let isTurnInProgress = false;
  let heldUtterance = null; // Turn queueing buffer if user speaks before 'state' event arrives
  let lastInterruptionStats = null;

  // Initialize playback queue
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

  // Initialize audio controller with VAD callbacks
  const audioController = new AudioController({
    onSpeechStart: () => {
      // Potential speech detected: duck audio
      if (playbackQueue.isPlaying) {
        playbackQueue.duck();
      }
    },
    onSpeechRealStart: () => {
      // Sustained speech confirmed: stop audio immediately and record interruption stats
      if (playbackQueue.isPlaying) {
        lastInterruptionStats = playbackQueue.stop();
        console.log('Interruption registered:', lastInterruptionStats);
      }
    },
    onMisfire: () => {
      // Audio was too short (<250ms) to be real speech: restore volume
      if (playbackQueue.isPlaying) {
        playbackQueue.restore();
      }
    },
    onSpeechEnd: (wavBlob) => {
      // Speech finished: trigger turn
      handleUtterance({ audioBlob: wavBlob });
    }
  });

  // 1. Health check & wake-up screen logic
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

  // 2. Restore or create conversation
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

  // 3. Start button handler
  if (ui.btnStart) {
    ui.btnStart.addEventListener('click', async () => {
      ui.btnStart.disabled = true;
      ui.setServiceStatus('checking', 'Activating audio...');

      try {
        await audioController.init();
        ui.setServiceStatus('online', 'Calibrating ambient noise...');
        await audioController.calibrateNoiseFloor(1200);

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

  // 4. Turn execution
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
        // Safe to abort remaining audio stream of prior turn now that state arrived
        console.log('Previous state arrived; aborting rest of stream for new turn.');
        activeTurnController.abort();
      }
    }

    isTurnInProgress = true;
    ui.setVoiceState('thinking');

    // If text turn, show immediately in transcript
    if (text) {
      ui.addTranscriptMessage('user', text);
      conversation.messages.push({ role: 'user', text, ts: new Date().toISOString() });
      saveConversation(conversation);
    }

    const turnId = crypto.randomUUID ? crypto.randomUUID() : `turn-${Date.now()}`;
    const profile = getProfile();
    playbackQueue.resetTurn();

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

    let assistantTurnText = '';

    try {
      activeTurnController = await sendTurn(turnOptions, (eventName, eventData) => {
        switch (eventName) {
          case 'transcript':
            // For voice turns, append recognized transcript to UI & history
            if (!text && eventData?.text) {
              ui.addTranscriptMessage('user', eventData.text);
              conversation.messages.push({ role: 'user', text: eventData.text, ts: new Date().toISOString() });
              saveConversation(conversation);
            }
            break;

          case 'status':
            if (eventData?.phase === 'thinking') {
              ui.setVoiceState('thinking');
            }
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
            }
            break;

          case 'sentence':
            if (eventData?.text) {
              assistantTurnText += (assistantTurnText ? ' ' : '') + eventData.text;
            }
            if (eventData?.audio_b64) {
              playbackQueue.enqueue(eventData);
            }
            break;

          case 'done':
            if (eventData?.assistant_text) {
              ui.addTranscriptMessage('assistant', eventData.assistant_text);
              conversation.messages.push({ role: 'assistant', text: eventData.assistant_text, ts: new Date().toISOString() });
              saveConversation(conversation);
            }
            ui.setVoiceState('listening');
            break;

          case 'error':
            console.warn('Turn error event received:', eventData);
            if (eventData?.code === 'empty_transcript') {
              // False barge-in / noise: resume unplayed sentences
              playbackQueue.resume();
            } else if (eventData?.spoken_key) {
              const lang = conversation.state.last_user_language === 'te' ? 'te' : 'en';
              playbackQueue.playFixed(eventData.spoken_key, lang, config?.fixedPhrases);
            }
            ui.setVoiceState('listening');
            break;
        }
      });
    } catch (err) {
      console.error('Turn execution error:', err);
      ui.setVoiceState('listening');
    } finally {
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

  // 5. Wire UI interactive events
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
    playbackQueue.stop();
    audioController.destroy();
    clearAllData();
    window.location.reload();
  };

  // 6. Bootstrap sequence
  const isHealthy = await pollHealth();
  if (isHealthy) {
    config = await fetchConfig();
    settings = getSettings(config?.vad || {});
    initSession();
  }
});
