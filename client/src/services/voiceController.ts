// client/src/services/voiceController.ts
// Singleton orchestrator connecting wsClient, audioEngine, playbackQueue, sseFallback,
// and the Zustand store. Keeps all sockets and audio resources strictly outside React.

import {
  createInitialShoppingState,
  type AppConfig,
  type CartLine,
  type CatalogProduct,
  type ChatMessage,
  type DoneEventData,
  type ErrorEventData,
  type InterruptionStats,
  type LocalProfile,
  type ProductsEventData,
  type ReplyEventData,
  type SentenceEventData,
  type SessionSyncData,
  type ShoppingState,
  type StateEventData,
  type TranscriptEventData,
  type TurnController,
  type UiActionArgs,
  type UiActionResultData,
  type VoiceInputMode,
  type VoiceSettings
} from '../types/protocol';
import { AudioEngine, DEFAULT_VAD_CONFIG } from './audioEngine';
import { SentencePlaybackQueue } from './playbackQueue';
import {
  checkHealth,
  fetchAllCatalogProducts,
  fetchConfig,
  fetchOrders,
  fetchSession,
  loginAccount,
  logoutAccount,
  registerAccount,
  resetServerSession,
  sendTurnSSE
} from './sseFallback';
import { useVoiceCartStore } from '../store/useVoiceCartStore';
import { formatUserMessageDisplay } from '../utils/transcriptDisplay';
import { WSClient } from './wsClient';

const STORAGE_KEYS = {
  DEVICE_ID: 'vsa.client.v1.deviceId',
  CONVERSATION: 'vsa.client.v1.conversation',
  PROFILE: 'vsa.client.v1.profile'
} as const;

interface StoredConversation {
  id: string;
  startedAt: string;
  messages: ChatMessage[];
  state: ShoppingState;
  cartLines?: CartLine[];
  cartTotal?: number;
}

interface QueuedTurn {
  id: string;
  audioBlob: Blob | null;
  text: string | null;
}

interface ActiveStreamingTurn {
  turnId: string;
  controller: TurnController;
  completionPromise: Promise<void>;
}

function generateId(prefix = 'id'): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
}

function safeStorageGet(key: string): string | null {
  try {
    return typeof localStorage !== 'undefined' ? localStorage.getItem(key) : null;
  } catch {
    return null;
  }
}

function safeStorageSet(key: string, value: string): void {
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(key, value);
    }
  } catch {
    // Ignore quota/privacy mode failures.
  }
}

function safeStorageRemove(key: string): void {
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.removeItem(key);
    }
  } catch {
    // Ignore storage failures.
  }
}

function getOrCreateDeviceId(): string {
  const existing = safeStorageGet(STORAGE_KEYS.DEVICE_ID);
  if (existing) return existing;
  const created = generateId('dev');
  safeStorageSet(STORAGE_KEYS.DEVICE_ID, created);
  return created;
}

function loadLocalConversation(): StoredConversation {
  const raw = safeStorageGet(STORAGE_KEYS.CONVERSATION);
  if (raw) {
    try {
      const parsed = JSON.parse(raw) as Partial<StoredConversation>;
      if (parsed && typeof parsed === 'object' && parsed.id && parsed.state) {
        return {
          id: parsed.id,
          startedAt: parsed.startedAt || new Date().toISOString(),
          messages: Array.isArray(parsed.messages) ? parsed.messages : [],
          state: parsed.state,
          cartLines: Array.isArray(parsed.cartLines) ? parsed.cartLines : [],
          cartTotal: typeof parsed.cartTotal === 'number' ? parsed.cartTotal : 0
        };
      }
    } catch {
      // Fall through to fresh conversation.
    }
  }
  const fresh: StoredConversation = {
    id: generateId('conv'),
    startedAt: new Date().toISOString(),
    messages: [],
    state: createInitialShoppingState(),
    cartLines: [],
    cartTotal: 0
  };
  saveLocalConversation(fresh);
  return fresh;
}

function saveLocalConversation(conversation: StoredConversation): void {
  safeStorageSet(STORAGE_KEYS.CONVERSATION, JSON.stringify(conversation));
}

function loadLocalProfile(): LocalProfile {
  const fallback: LocalProfile = {
    liked_brands: [],
    disliked_brands: [],
    past_orders: []
  };
  const raw = safeStorageGet(STORAGE_KEYS.PROFILE);
  if (!raw) return fallback;
  try {
    const parsed = JSON.parse(raw) as Partial<LocalProfile>;
    return {
      liked_brands: Array.isArray(parsed.liked_brands) ? parsed.liked_brands : [],
      disliked_brands: Array.isArray(parsed.disliked_brands) ? parsed.disliked_brands : [],
      past_orders: Array.isArray(parsed.past_orders) ? parsed.past_orders : [],
      ...(parsed.name ? { name: parsed.name } : {}),
      ...(parsed.diet ? { diet: parsed.diet } : {})
    };
  } catch {
    return fallback;
  }
}

function updateLocalProfileFromState(state: ShoppingState): void {
  const profile = loadLocalProfile();
  const prefs = state.preferences;
  if (prefs && typeof prefs === 'object') {
    if (typeof prefs.name === 'string') profile.name = prefs.name;
    if (typeof prefs.diet === 'string') profile.diet = prefs.diet;
    if (Array.isArray(prefs.liked_brands)) {
      profile.liked_brands = Array.from(
        new Set([...profile.liked_brands, ...prefs.liked_brands.map(String)])
      );
    }
    if (Array.isArray(prefs.disliked_brands)) {
      profile.disliked_brands = Array.from(
        new Set([...profile.disliked_brands, ...prefs.disliked_brands.map(String)])
      );
    }
  }
  safeStorageSet(STORAGE_KEYS.PROFILE, JSON.stringify(profile));
}

function deriveCartLinesFallback(
  state: ShoppingState,
  savedCartLines?: CartLine[]
): CartLine[] {
  if (Array.isArray(savedCartLines) && savedCartLines.length > 0) {
    return savedCartLines;
  }
  if (Array.isArray(state.cart_lines) && state.cart_lines.length > 0) {
    return state.cart_lines;
  }
  const lines: CartLine[] = [];
  if (state.cart && typeof state.cart === 'object') {
    for (const [productId, qty] of Object.entries(state.cart)) {
      const unitPrice = state.cart_unit_prices?.[productId] ?? 0;
      lines.push({
        product_id: productId,
        name: productId,
        qty,
        unit_price: unitPrice,
        line_total: Math.round(unitPrice * qty * 100) / 100
      });
    }
  }
  return lines;
}

export class VoiceController {
  public readonly wsClient: WSClient;
  public readonly audioEngine: AudioEngine;
  public readonly playbackQueue: SentencePlaybackQueue;

  private bootstrapped = false;
  private bootstrapPromise: Promise<void> | null = null;
  private appConfig: AppConfig | null = null;
  private settings: VoiceSettings;
  private conversation: StoredConversation;
  private storageMode: 'postgres' | 'stateless' = 'stateless';
  private deviceId: string;

  private activeTurnController: TurnController | null = null;
  private activeStreamingTurn: ActiveStreamingTurn | null = null;
  private turnInFlight: string | null = null;
  private turnDoneReceived = false;
  private turnSeqCounter = 0;
  private turnSeqMap = new Map<string, number>();
  private latestValidTurnSeq = 0;
  private activeGeneratingTurnId: string | null = null;
  private recordedAssistantTurns = new Set<string>();
  private turnTotalSentences = new Map<string, number>();
  private turnQueue: QueuedTurn[] = [];

  private lastInterruptionStats: InterruptionStats | null = null;
  private lastFullAssistantText = '';
  private lastInterruptedTextBackup = false;

  private slowTimer: ReturnType<typeof setTimeout> | null = null;
  private safetyTimer: ReturnType<typeof setTimeout> | null = null;
  private interruptedTimer: ReturnType<typeof setTimeout> | null = null;

  constructor() {
    this.deviceId = getOrCreateDeviceId();
    this.conversation = loadLocalConversation();
    this.settings = {
      tts_pace: 1.0,
      tts_speaker_en: 'ishita',
      speechThreshold: DEFAULT_VAD_CONFIG.speechThreshold,
      bargeinThreshold: DEFAULT_VAD_CONFIG.bargeinThreshold,
      bargeinMinMs: DEFAULT_VAD_CONFIG.bargeinMinMs,
      endSilenceMs: DEFAULT_VAD_CONFIG.endSilenceMs,
      negativeSpeechThreshold: DEFAULT_VAD_CONFIG.negativeSpeechThreshold,
      prerollMs: DEFAULT_VAD_CONFIG.prerollMs,
      duckVolume: DEFAULT_VAD_CONFIG.duckVolume
    };

    this.wsClient = new WSClient({ path: '/ws' });

    this.playbackQueue = new SentencePlaybackQueue({
      duckVolume: DEFAULT_VAD_CONFIG.duckVolume,
      onSentenceStart: () => {
        const store = useVoiceCartStore.getState();
        store.setAgentPhase('speaking');
        this.audioEngine.setBotSpeaking(true);
      },
      onAllEnded: (endedTurnId) => {
        this.audioEngine.setBotSpeaking(false);
        const store = useVoiceCartStore.getState();
        const tid = this.turnInFlight || endedTurnId;

        if (this.turnInFlight && this.turnDoneReceived) {
          if (tid && this.wsClient.isConnected()) {
            this.wsClient.sendPlaybackDone(tid);
          }
          this.releaseTurnLock('playback-complete');
          store.setAgentPhase(store.isStarted ? 'listening' : 'idle');
        } else if (!this.turnInFlight) {
          store.setAgentPhase(store.isStarted ? 'listening' : 'idle');
        }
      },
      onBlocked: () => {
        const store = useVoiceCartStore.getState();
        store.setAutoplayBlocked(true);
        store.pushEventLog('sys', 'autoplay_blocked', 'Click Enable Audio to hear replies');
        if (this.turnInFlight && this.turnDoneReceived) {
          this.releaseTurnLock('autoplay-blocked');
        }
      }
    });

    this.audioEngine = new AudioEngine({
      ...DEFAULT_VAD_CONFIG,
      onSpeechStart: () => {
        if (this.playbackQueue.isPlaying) {
          this.playbackQueue.duck();
        }
      },
      onSpeechRealStart: () => {
        const store = useVoiceCartStore.getState();
        if (this.playbackQueue.isPlaying) {
          this.lastInterruptionStats = this.playbackQueue.stop();
          this.truncateLastAssistantMessage(this.lastInterruptionStats);
          this.turnQueue.length = 0;
          this.clearSafetyTimer();
          this.clearSlowTimer();
          if (!this.wsClient.isConnected()) {
            this.turnDoneReceived = false;
            this.turnInFlight = null;
          }
          this.flashInterrupted();
          store.pushEventLog(
            'sys',
            'barge_in',
            `stopped playback (heard=${this.lastInterruptionStats.heard_sentences}/${this.lastInterruptionStats.total_sentences})`
          );
        }

        // On WebSocket, let audio_end/turn_start trigger backend 3-phase coordination.
        // On SSE fallback, abort only once `state` has arrived.
        if (
          !this.wsClient.isConnected() &&
          this.activeTurnController &&
          this.activeTurnController.isStateReceived()
        ) {
          this.activeTurnController.abort();
        }
      },
      onMisfire: () => {
        if (this.playbackQueue.isPlaying) {
          this.playbackQueue.restore();
          useVoiceCartStore.getState().setAgentPhase('speaking');
        }
      },
      onSpeechEnd: (wavBlob) => {
        this.handleUtterance({ audioBlob: wavBlob });
      },
      shouldStream: () => this.wsClient.isConnected(),
      onAudioStreamStart: () => {
        if (!this.wsClient.isConnected()) return;
        const turnId = generateId('turn');
        this.syncConversationFromStorageIfStateless();
        const profile = loadLocalProfile();
        try {
          const { controller, completionPromise } = this.wsClient.startAudioStream(
            {
              sessionId: this.conversation.id,
              turnId,
              state: this.conversation.state,
              messages: this.conversation.messages,
              profile: profile as unknown as Record<string, unknown>,
              interrupted: this.lastInterruptionStats,
              settings: this.settings
            },
            this.createTurnEventHandler(turnId, null)
          );
          this.activeStreamingTurn = { turnId, controller, completionPromise };
        } catch (err) {
          useVoiceCartStore
            .getState()
            .pushEventLog(
              'sys',
              'audio_stream_err',
              err instanceof Error ? err.message : 'Failed to start stream'
            );
          this.activeStreamingTurn = null;
        }
      },
      onAudioChunk: (chunk) => {
        if (this.activeStreamingTurn && this.wsClient.isConnected()) {
          this.wsClient.sendAudioChunk(chunk);
        }
      },
      onAudioStreamCancel: () => {
        useVoiceCartStore.getState().setPartialTranscript('');
        if (this.activeStreamingTurn) {
          this.wsClient.cancelAudioStream(this.activeStreamingTurn.turnId);
          this.activeStreamingTurn = null;
        }
      },
      onAudioStreamEnd: async () => {
        const stream = this.activeStreamingTurn;
        this.activeStreamingTurn = null;
        if (!stream) return;

        const { turnId, controller, completionPromise } = stream;
        if (this.playbackQueue.isPlaying) {
          this.lastInterruptionStats = this.playbackQueue.stop();
          this.truncateLastAssistantMessage(this.lastInterruptionStats);
        }

        const turnSeq = ++this.turnSeqCounter;
        this.turnSeqMap.set(turnId, turnSeq);
        this.turnInFlight = turnId;
        this.turnDoneReceived = false;
        this.activeGeneratingTurnId = turnId;
        this.activeTurnController = controller;

        useVoiceCartStore.getState().setAgentPhase('thinking');
        this.startSlowTimer();
        this.startSafetyTimer(turnId);

        this.syncConversationFromStorageIfStateless();
        const profile = loadLocalProfile();
        const interruptedPayload = this.lastInterruptionStats;
        this.lastInterruptionStats = null;

        try {
          await this.wsClient.endAudioStream(turnId, {
            state: this.conversation.state,
            messages: this.conversation.messages,
            profile: profile as unknown as Record<string, unknown>,
            interrupted: interruptedPayload,
            settings: this.settings,
            completionPromise
          });
        } catch (err) {
          this.clearSlowTimer();
          const store = useVoiceCartStore.getState();
          store.setPartialTranscript('');
          store.setLastError(err instanceof Error ? err.message : 'Streaming turn failed.');
          if (this.turnInFlight === turnId) {
            this.releaseTurnLock('stream-fail');
          }
          store.setAgentPhase(store.isStarted ? 'listening' : 'idle');
        }
      },
      onAmbientCalibrated: (cal) => {
        useVoiceCartStore
          .getState()
          .pushEventLog(
            'sys',
            'vad_calibrated',
            `noise=${cal.ambientNoise.toFixed(4)} thresh=${cal.speechThreshold.toFixed(4)} bargein=${cal.bargeinThreshold.toFixed(4)}`
          );
      }
    });
  }

  public bootstrap(): Promise<void> {
    if (this.bootstrapped && this.bootstrapPromise) {
      return this.bootstrapPromise;
    }
    this.bootstrapped = true;

    this.wsClient.setLogHandler((direction, type, summary, turnId) => {
      useVoiceCartStore.getState().pushEventLog(direction, type, summary, turnId);
    });

    this.wsClient.onStatusChange((status) => {
      useVoiceCartStore.getState().setWsStatus(status);
    });

    this.wsClient.onGlobalError((err) => {
      useVoiceCartStore.getState().setLastError(err.message || err.code);
    });

    this.wsClient.onUiActionState((stateData) => {
      if (!stateData?.state) return;
      const cartLines = Array.isArray(stateData.cart_lines) ? stateData.cart_lines : [];
      const cartTotal = typeof stateData.cart_total === 'number' ? stateData.cart_total : 0;
      this.conversation.state = stateData.state;
      this.conversation.cartLines = cartLines;
      this.conversation.cartTotal = cartTotal;
      updateLocalProfileFromState(stateData.state);
      this.persistIfStateless();
      useVoiceCartStore.getState().applyServerState({
        shoppingState: stateData.state,
        cartLines,
        cartTotal
      });
    });

    this.wsClient.onSessionSync((sess) => {
      if (sess.mode === 'postgres') {
        this.storageMode = 'postgres';
        this.wsClient.setSessionId(sess.session_id);
        if (!this.turnInFlight) {
          this.applySessionToStore(sess);
        }
      } else {
        // Keep localStorage-backed state intact in stateless mode across reconnects.
        this.storageMode = 'stateless';
        useVoiceCartStore.getState().setStorageMode('stateless');
      }
    });

    this.bootstrapPromise = this.runBootstrapSequence();
    return this.bootstrapPromise;
  }

  private async runBootstrapSequence(): Promise<void> {
    const store = useVoiceCartStore.getState();
    const healthy = await checkHealth();
    store.setServerOnline(healthy);

    if (!healthy) {
      store.setLastError('Backend server unreachable at /health. Start the backend on port 8000.');
      return;
    }

    const [appConfig, catalogItems] = await Promise.all([
      fetchConfig(),
      fetchAllCatalogProducts(),
      this.initSession()
    ]);
    this.appConfig = appConfig;
    if (catalogItems.length > 0) {
      useVoiceCartStore.getState().mergeCatalogProducts(catalogItems);
    }
    if (this.appConfig.vad) {
      this.audioEngine.applyServerVadConfig(this.appConfig.vad);
      if (typeof this.appConfig.vad.duckVolume === 'number') {
        this.playbackQueue.duckVolume = this.appConfig.vad.duckVolume;
      }
    }
    if (this.appConfig.voiceDefaults) {
      this.settings.tts_pace = this.appConfig.voiceDefaults.pace ?? this.settings.tts_pace;
      this.settings.tts_speaker_en =
        this.appConfig.voiceDefaults.speakerEn ??
        this.appConfig.voiceDefaults.enSpeaker ??
        this.settings.tts_speaker_en;
    }

    this.wsClient.setSessionId(
      this.storageMode === 'postgres' ? this.conversation.id : this.deviceId
    );
    this.wsClient.connect();
  }

  private async initSession(): Promise<void> {
    try {
      const serverSess = await fetchSession();
      if (serverSess.mode === 'postgres') {
        this.storageMode = 'postgres';
        this.applySessionToStore(serverSess);
        return;
      }
    } catch {
      // Fall back to stateless localStorage mode.
    }

    this.storageMode = 'stateless';
    this.conversation = loadLocalConversation();
    this.recordedAssistantTurns.clear();
    for (const msg of this.conversation.messages) {
      if (msg.role === 'assistant' && msg.turn_id) {
        this.recordedAssistantTurns.add(msg.turn_id);
      }
    }

    const lines = deriveCartLinesFallback(
      this.conversation.state,
      this.conversation.cartLines
    );
    const total = this.conversation.cartTotal ?? this.conversation.state.order_total ?? 0;

    useVoiceCartStore.getState().applySessionSnapshot({
      storageMode: 'stateless',
      sessionId: this.conversation.id,
      user: null,
      shoppingState: this.conversation.state,
      cartLines: lines,
      cartTotal: total,
      messages: [...this.conversation.messages]
    });
  }

  private applySessionToStore(sess: SessionSyncData): void {
    this.recordedAssistantTurns.clear();
    const state = sess.state || createInitialShoppingState();
    const msgs: ChatMessage[] = Array.isArray(sess.messages)
      ? sess.messages.map((m) => ({
          role: m.role,
          text: m.role === 'user' ? formatUserMessageDisplay(m.text) : m.text,
          ...(m.turn_id ? { turn_id: m.turn_id, turnId: m.turn_id } : {})
        }))
      : [];

    for (const msg of msgs) {
      if (msg.role === 'assistant' && msg.turn_id) {
        this.recordedAssistantTurns.add(msg.turn_id);
      }
    }

    const cartLines = Array.isArray(sess.cart_lines) ? sess.cart_lines : [];
    const cartTotal = typeof sess.cart_total === 'number' ? sess.cart_total : state.order_total || 0;

    this.conversation = {
      id: sess.session_id || this.conversation.id || generateId('conv'),
      startedAt: new Date().toISOString(),
      messages: msgs,
      state,
      cartLines,
      cartTotal
    };

    if (sess.mode === 'stateless') {
      saveLocalConversation(this.conversation);
    }

    useVoiceCartStore.getState().applySessionSnapshot({
      storageMode: sess.mode,
      sessionId: this.conversation.id,
      user: sess.user || null,
      shoppingState: state,
      cartLines,
      cartTotal,
      messages: [...msgs]
    });
  }

  private syncConversationFromStorageIfStateless(): void {
    if (this.storageMode === 'stateless') {
      this.conversation = loadLocalConversation();
    }
  }

  private persistIfStateless(): void {
    if (this.storageMode === 'stateless') {
      saveLocalConversation(this.conversation);
    }
  }

  private truncateLastAssistantMessage(stats: InterruptionStats): void {
    const msgs = this.conversation.messages;
    for (let i = msgs.length - 1; i >= 0; i--) {
      if (msgs[i].role === 'assistant') {
        this.lastFullAssistantText = msgs[i].text;
        this.lastInterruptedTextBackup = true;
        if (stats.heard_text) {
          msgs[i] = { ...msgs[i], text: stats.heard_text };
          useVoiceCartStore.getState().setMessages([...msgs]);
          this.persistIfStateless();
        }
        break;
      }
    }
  }

  private restoreLastAssistantMessageIfNeeded(): void {
    if (!this.lastInterruptedTextBackup || !this.lastFullAssistantText) return;
    const msgs = this.conversation.messages;
    for (let i = msgs.length - 1; i >= 0; i--) {
      if (msgs[i].role === 'assistant') {
        msgs[i] = { ...msgs[i], text: this.lastFullAssistantText };
        useVoiceCartStore.getState().setMessages([...msgs]);
        this.persistIfStateless();
        break;
      }
    }
    this.lastInterruptedTextBackup = false;
  }

  public async startSession(): Promise<void> {
    const store = useVoiceCartStore.getState();
    store.setLastError(null);
    store.setAutoplayBlocked(false);
    store.setAgentPhase('calibrating');

    try {
      await this.audioEngine.init();
      store.setCaptureMode(this.audioEngine.captureMode);
      await this.audioEngine.calibrateNoiseFloor(1200);
      this.audioEngine.setInputMode(store.inputMode);
      this.audioEngine.startListening();
      store.setIsStarted(true);
      store.setAgentPhase('listening');
      store.pushEventLog(
        'sys',
        'voice_ready',
        `capture=${this.audioEngine.captureMode} mode=${store.inputMode}`
      );

      if (this.conversation.messages.length === 0) {
        void this.playbackQueue.playFixed('greeting', this.appConfig?.fixedPhrases);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Microphone permission denied.';
      store.setLastError(`${msg} You can still use the text input below.`);
      store.setIsStarted(false);
      store.setAgentPhase('idle');
    }
  }

  public setInputMode(mode: VoiceInputMode): void {
    this.audioEngine.setInputMode(mode);
    const store = useVoiceCartStore.getState();
    store.setInputModeState(mode);
    store.setIsHoldPressed(false);
    store.pushEventLog('sys', 'input_mode', mode);
  }

  public toggleMute(): void {
    const store = useVoiceCartStore.getState();
    const nextMuted = !store.isMuted;
    this.audioEngine.setMuted(nextMuted);
    store.setIsMutedState(nextMuted);
    if (nextMuted) {
      store.setIsHoldPressed(false);
    }
    store.pushEventLog('sys', 'mic_mute', nextMuted ? 'muted' : 'unmuted');
  }

  public startHoldToTalk(): void {
    const store = useVoiceCartStore.getState();
    if (!this.audioEngine.isReady()) {
      store.setLastError('Click Start Voice first to enable the microphone.');
      return;
    }
    if (store.isMuted) {
      store.setLastError('Unmute the microphone before holding to speak.');
      return;
    }
    store.setLastError(null);

    if (this.playbackQueue.isPlaying) {
      this.lastInterruptionStats = this.playbackQueue.stop();
      this.truncateLastAssistantMessage(this.lastInterruptionStats);
    } else {
      this.playbackQueue.stop();
    }

    this.turnQueue.length = 0;
    if (!this.wsClient.isConnected()) {
      this.turnDoneReceived = false;
      this.turnInFlight = null;
    }
    this.clearSafetyTimer();
    this.clearSlowTimer();
    this.audioEngine.startHoldToTalk();
    store.setIsHoldPressed(true);
    store.setAgentPhase('listening');
  }

  public stopHoldToTalk(): void {
    const store = useVoiceCartStore.getState();
    store.setIsHoldPressed(false);
    this.audioEngine.stopHoldToTalk();
  }

  public async sendText(rawText: string): Promise<void> {
    const text = rawText.trim();
    if (!text) return;
    useVoiceCartStore.getState().setLastError(null);
    this.handleUtterance({ text });
  }

  public async sendUiAction(
    args: UiActionArgs,
    options: { busyKey?: string; quietSuccess?: boolean } = {}
  ): Promise<UiActionResultData | null> {
    const store = useVoiceCartStore.getState();
    if (!this.wsClient.isConnected()) {
      store.showToast('Socket disconnected. Reconnect or use voice/text.', {
        tone: 'warning'
      });
      return null;
    }

    const busyKey = options.busyKey;
    if (busyKey) {
      store.setActionBusy(busyKey, true);
    }

    try {
      this.syncConversationFromStorageIfStateless();
      const result = await this.wsClient.sendUiAction(args, {
        sessionId: this.conversation.id,
        ...(this.storageMode === 'stateless'
          ? {
              state: this.conversation.state,
              messages: this.conversation.messages
            }
          : {})
      });

      if (result.state) {
        const cartLines = Array.isArray(result.cart_lines)
          ? result.cart_lines
          : this.conversation.cartLines || [];
        const cartTotal =
          typeof result.cart_total === 'number'
            ? result.cart_total
            : this.conversation.cartTotal || 0;
        this.conversation.state = result.state;
        this.conversation.cartLines = cartLines;
        this.conversation.cartTotal = cartTotal;
        this.persistIfStateless();
        store.applyServerState({
          shoppingState: result.state,
          cartLines,
          cartTotal
        });
      }

      if (result.ok) {
        if (result.context_note) {
          this.appendMessage({
            role: 'user',
            text: result.context_note,
            turn_id: result.action_id,
            ts: new Date().toISOString()
          });
        }

        if (args.action === 'place_order' && result.order_event) {
          const orderId =
            result.order_event.order_id || result.order_event.id || generateId('ORD');
          const orderTotal = Number(result.order_event.total ?? 0);
          const items = Array.isArray(result.order_event.items)
            ? result.order_event.items.map((it) => ({
                product_id: it.product_id,
                product_name: it.name,
                quantity: it.qty,
                unit_price_inr: it.unit_price
              }))
            : [];
          store.addLocalOrder({
            id: orderId,
            total_inr: orderTotal,
            status: 'placed',
            created_at: new Date().toISOString(),
            items
          });
          if (this.storageMode === 'postgres') {
            void this.refreshOrders();
          }
          store.showToast(result.summary || 'Order placed!', { tone: 'success' });
        } else if (args.action === 'batch_add_to_cart') {
          const processed = Array.isArray(result.data?.items_processed)
            ? (result.data!.items_processed as Array<Record<string, any>>)
            : [];
          const overBudgetItems = processed
            .filter((it) => it?.error_code === 'OVER_BUDGET' && it?.details?.product_id)
            .map((it) => {
              const pid = String(it.details.product_id);
              const original = args.items.find((orig) => orig.product_id === pid);
              return {
                product_id: pid,
                quantity: original?.quantity ?? 1,
                ...(original?.unit ? { unit: original.unit } : {})
              };
            });

          if (overBudgetItems.length > 0) {
            store.showToast(
              result.summary || 'Some items exceed your budget.',
              {
                tone: 'warning',
                action: {
                  label: 'Override budget',
                  onClick: () => {
                    store.clearToast();
                    void this.sendUiAction(
                      {
                        action: 'batch_add_to_cart',
                        items: overBudgetItems,
                        confirm_over_budget: true
                      },
                      { busyKey }
                    );
                  }
                }
              }
            );
          } else if (!options.quietSuccess && result.summary) {
            const hasSkipped = processed.some((it) => it?.status !== 'OK');
            store.showToast(result.summary, {
              tone: hasSkipped ? 'warning' : 'success'
            });
          }
        } else if (!options.quietSuccess && result.summary) {
          store.showToast(result.summary, {
            tone: args.action === 'request_order_confirmation' ? 'default' : 'success'
          });
        }
      } else {
        if (result.error_code === 'OVER_BUDGET' && args.action === 'batch_add_to_cart') {
          const processed = Array.isArray(result.details?.items_processed)
            ? (result.details!.items_processed as Array<Record<string, any>>)
            : [];
          const overBudgetItems = processed
            .filter((it) => it?.error_code === 'OVER_BUDGET' && it?.details?.product_id)
            .map((it) => {
              const pid = String(it.details.product_id);
              const original = args.items.find((orig) => orig.product_id === pid);
              return {
                product_id: pid,
                quantity: original?.quantity ?? 1,
                ...(original?.unit ? { unit: original.unit } : {})
              };
            });
          const retryItems = overBudgetItems.length > 0 ? overBudgetItems : args.items;
          store.showToast(result.message || 'Adding these items exceeds your budget.', {
            tone: 'warning',
            action: {
              label: 'Override budget',
              onClick: () => {
                store.clearToast();
                void this.sendUiAction(
                  {
                    action: 'batch_add_to_cart',
                    items: retryItems,
                    confirm_over_budget: true
                  },
                  { busyKey }
                );
              }
            }
          });
        } else if (result.error_code === 'OVER_BUDGET' && args.action === 'add_to_cart') {
          store.showToast(result.message || 'Adding this item exceeds your budget.', {
            tone: 'warning',
            action: {
              label: 'Override Budget',
              onClick: () => {
                store.clearToast();
                void this.sendUiAction(
                  { ...args, confirm_over_budget: true },
                  { busyKey }
                );
              }
            }
          });
        } else if (
          result.error_code === 'CONFIRMATION_REQUIRED' &&
          args.action === 'clear_cart'
        ) {
          store.showToast('Clear all items from your cart?', {
            tone: 'warning',
            action: {
              label: 'Confirm Clear',
              onClick: () => {
                store.clearToast();
                void this.sendUiAction(
                  { action: 'clear_cart', confirm: true },
                  { busyKey: 'cart:clear' }
                );
              }
            }
          });
        } else {
          store.showToast(result.message || `Action failed (${result.error_code || 'error'}).`, {
            tone: 'error'
          });
        }
      }

      return result;
    } catch (err) {
      store.showToast(
        err instanceof Error ? err.message : 'Unable to complete action.',
        { tone: 'error' }
      );
      return null;
    } finally {
      if (busyKey) {
        store.setActionBusy(busyKey, false);
      }
    }
  }

  public async refreshOrders(): Promise<void> {
    try {
      const orders = await fetchOrders();
      useVoiceCartStore.getState().setOrders(orders);
    } catch (err) {
      useVoiceCartStore
        .getState()
        .setLastError(err instanceof Error ? err.message : 'Failed to load orders.');
    }
  }

  private async resyncAfterAuth(): Promise<void> {
    this.clearSlowTimer();
    this.clearSafetyTimer();
    this.turnInFlight = null;
    this.turnDoneReceived = false;
    this.activeGeneratingTurnId = null;
    this.turnQueue.length = 0;

    try {
      const fresh = await fetchSession();
      this.storageMode = fresh.mode;
      this.applySessionToStore(fresh);
      this.wsClient.setSessionId(fresh.session_id);
    } catch {
      // WebSocket reconnect below will emit session_sync once connected.
    }

    this.wsClient.reconnect();
    if (this.storageMode === 'postgres') {
      void this.refreshOrders();
    }
  }

  public async login(
    email: string,
    password: string
  ): Promise<{ ok: boolean; error?: string }> {
    const res = await loginAccount(email, password);
    if (!res.ok) return { ok: false, error: res.error };

    await this.resyncAfterAuth();
    const displayName = res.user?.name || email;
    useVoiceCartStore.getState().showToast(`Signed in as ${displayName}.`, {
      tone: 'success'
    });
    return { ok: true };
  }

  public async register(
    name: string,
    email: string,
    password: string
  ): Promise<{ ok: boolean; error?: string }> {
    const res = await registerAccount(name, email, password);
    if (!res.ok) return { ok: false, error: res.error };

    await this.resyncAfterAuth();
    const displayName = res.user?.name || name;
    useVoiceCartStore.getState().showToast(`Account created for ${displayName}.`, {
      tone: 'success'
    });
    return { ok: true };
  }

  public async logout(): Promise<void> {
    const res = await logoutAccount();
    const store = useVoiceCartStore.getState();
    if (!res.ok) {
      store.showToast(res.error || 'Could not sign out.', { tone: 'error' });
      return;
    }

    store.setOrders([]);
    await this.resyncAfterAuth();
    store.showToast('Signed out.');
  }

  public resumeAudioAfterBlock(): void {
    useVoiceCartStore.getState().setAutoplayBlocked(false);
    this.playbackQueue.resume();
  }

  public async resetSession(options: { silentToast?: boolean } = {}): Promise<void> {
    this.clearSlowTimer();
    this.clearSafetyTimer();
    this.clearInterruptedTimer();
    if (this.activeTurnController) {
      try {
        this.activeTurnController.abort();
      } catch {
        // Ignore abort race.
      }
      this.activeTurnController = null;
    }
    if (this.activeStreamingTurn) {
      this.wsClient.cancelAudioStream(this.activeStreamingTurn.turnId);
      this.activeStreamingTurn = null;
    }

    this.turnInFlight = null;
    this.turnDoneReceived = false;
    this.latestValidTurnSeq = 0;
    this.activeGeneratingTurnId = null;
    this.turnSeqMap.clear();
    this.turnQueue.length = 0;
    this.recordedAssistantTurns.clear();
    this.turnTotalSentences.clear();
    this.lastInterruptionStats = null;
    this.lastFullAssistantText = '';
    this.lastInterruptedTextBackup = false;

    this.playbackQueue.resetTurn();
    safeStorageRemove(STORAGE_KEYS.CONVERSATION);

    const store = useVoiceCartStore.getState();
    store.setPartialTranscript('');
    store.setLastMetrics(null);
    store.setLastError(null);

    try {
      const resetRes = await resetServerSession();
      this.conversation = {
        id: resetRes.session_id || generateId('conv'),
        startedAt: new Date().toISOString(),
        messages: [],
        state: resetRes.state || createInitialShoppingState(),
        cartLines: resetRes.cart_lines || [],
        cartTotal: resetRes.cart_total || 0
      };
      this.persistIfStateless();
      store.applySessionSnapshot({
        storageMode: this.storageMode,
        sessionId: this.conversation.id,
        user: store.user,
        shoppingState: this.conversation.state,
        cartLines: this.conversation.cartLines || [],
        cartTotal: this.conversation.cartTotal || 0,
        messages: []
      });
    } catch {
      const fresh = loadLocalConversation();
      this.conversation = fresh;
      store.applySessionSnapshot({
        storageMode: this.storageMode,
        sessionId: fresh.id,
        user: store.user,
        shoppingState: fresh.state,
        cartLines: [],
        cartTotal: 0,
        messages: []
      });
    }

    store.setAgentPhase(store.isStarted ? 'listening' : 'idle');
    store.pushEventLog('sys', 'session_reset', 'fresh state');
    if (!options.silentToast) {
      store.showToast('New conversation started.');
    }
  }

  public async clearAllData(): Promise<void> {
    safeStorageRemove(STORAGE_KEYS.CONVERSATION);
    safeStorageRemove(STORAGE_KEYS.PROFILE);
    safeStorageRemove(STORAGE_KEYS.DEVICE_ID);
    this.deviceId = getOrCreateDeviceId();

    const store = useVoiceCartStore.getState();
    store.setOrders([]);
    store.clearLocalOrders();
    store.clearEventLog();
    await this.resetSession({ silentToast: true });
    if (this.storageMode === 'stateless') {
      this.wsClient.setSessionId(this.deviceId);
    }
    store.pushEventLog('sys', 'data_cleared', 'local storage and session cleared');
    store.showToast('Session and local data cleared.');
  }

  private flashInterrupted(): void {
    this.clearInterruptedTimer();
    const store = useVoiceCartStore.getState();
    store.setAgentPhase('interrupted');
    this.interruptedTimer = setTimeout(() => {
      this.interruptedTimer = null;
      const current = useVoiceCartStore.getState();
      if (current.agentPhase === 'interrupted') {
        current.setAgentPhase(current.isStarted ? 'listening' : 'idle');
      }
    }, 900);
  }

  private clearInterruptedTimer(): void {
    if (this.interruptedTimer) {
      clearTimeout(this.interruptedTimer);
      this.interruptedTimer = null;
    }
  }

  private handleUtterance({
    audioBlob = null,
    text = null
  }: {
    audioBlob?: Blob | null;
    text?: string | null;
  }): void {
    if (!audioBlob && !text) return;

    if (this.wsClient.isConnected()) {
      if (this.playbackQueue.isPlaying) {
        this.lastInterruptionStats = this.playbackQueue.stop();
        this.truncateLastAssistantMessage(this.lastInterruptionStats);
      }
      void this.executeTurn({ audioBlob, text });
      return;
    }

    if (this.turnInFlight !== null) {
      if (this.turnQueue.length >= 3) {
        this.turnQueue.shift();
      }
      this.turnQueue.push({
        id: generateId('turn'),
        audioBlob,
        text
      });
      return;
    }

    void this.executeTurn({ audioBlob, text });
  }

  private appendMessage(msg: ChatMessage): void {
    this.conversation.messages = [...this.conversation.messages, msg];
    this.persistIfStateless();
    useVoiceCartStore.getState().setMessages([...this.conversation.messages]);
  }

  private createTurnEventHandler(turnId: string, typedText: string | null) {
    return (eventName: string, rawEventData: unknown, eventTurnId: string) => {
      const dataObj =
        rawEventData && typeof rawEventData === 'object'
          ? (rawEventData as Record<string, unknown>)
          : {};
      const tid = eventTurnId || (typeof dataObj.turn_id === 'string' ? dataObj.turn_id : turnId);
      const tidSeq = this.turnSeqMap.get(tid) || 0;
      const isSuperseded = tidSeq > 0 && tidSeq < this.turnSeqCounter;
      const store = useVoiceCartStore.getState();

      switch (eventName) {
        case 'stt_partial': {
          if (isSuperseded) return;
          const ev = dataObj as unknown as TranscriptEventData;
          store.setPartialTranscript(ev.text || '');
          return;
        }

        case 'transcript': {
          if (isSuperseded) return;
          store.setPartialTranscript('');
          const ev = dataObj as unknown as TranscriptEventData;
          const rawText = (ev.text || '').trim();
          const displayText = formatUserMessageDisplay(rawText);
          if (displayText.length > 0) {
            if (tidSeq > this.latestValidTurnSeq) {
              this.latestValidTurnSeq = tidSeq;
              if (this.lastInterruptionStats) {
                this.playbackQueue.resetTurn();
              }
            }

            const replacesTurnId =
              typeof ev.replaces_turn_id === 'string' && ev.replaces_turn_id.trim()
                ? ev.replaces_turn_id.trim()
                : undefined;

            if (replacesTurnId || ev.coalesced) {
              const msgs = [...this.conversation.messages];
              let replacedIdx = -1;
              if (replacesTurnId) {
                for (let i = msgs.length - 1; i >= 0; i--) {
                  const m = msgs[i];
                  if (
                    m.role === 'user' &&
                    (m.turnId === replacesTurnId || m.turn_id === replacesTurnId)
                  ) {
                    replacedIdx = i;
                    break;
                  }
                }
              }

              if (replacedIdx !== -1) {
                const updated: ChatMessage = {
                  ...msgs[replacedIdx],
                  text: displayText,
                  turn_id: tid,
                  turnId: tid
                };
                msgs[replacedIdx] = updated;
                // Remove any duplicate user bubble already appended for the coalescing turn (e.g., typed Turn 2).
                const deduped = msgs.filter(
                  (m, idx) =>
                    idx === replacedIdx ||
                    m.role !== 'user' ||
                    (m.turnId !== tid && m.turn_id !== tid)
                );
                this.conversation.messages = deduped;
                this.persistIfStateless();
                store.setMessages([...deduped]);
              } else {
                // Turn 1 was never rendered (aborted before emitting transcript); update Turn 2 bubble if typed, else append once.
                let existingIdx = -1;
                for (let i = msgs.length - 1; i >= 0; i--) {
                  const m = msgs[i];
                  if (m.role === 'user' && (m.turnId === tid || m.turn_id === tid)) {
                    existingIdx = i;
                    break;
                  }
                }
                if (existingIdx !== -1) {
                  msgs[existingIdx] = {
                    ...msgs[existingIdx],
                    text: displayText,
                    turn_id: tid,
                    turnId: tid
                  };
                  this.conversation.messages = msgs;
                  this.persistIfStateless();
                  store.setMessages([...msgs]);
                } else {
                  this.appendMessage({
                    role: 'user',
                    text: displayText,
                    turn_id: tid,
                    turnId: tid,
                    ts: new Date().toISOString()
                  });
                }
              }
            } else if (!typedText) {
              this.appendMessage({
                role: 'user',
                text: displayText,
                turn_id: tid,
                turnId: tid,
                ts: new Date().toISOString()
              });
            }
          }
          return;
        }

        case 'status': {
          if (isSuperseded) return;
          if (dataObj.phase === 'thinking') {
            store.setAgentPhase('thinking');
          }
          return;
        }

        case 'products': {
          if (isSuperseded) return;
          const ev = dataObj as unknown as ProductsEventData;
          if (ev.kind !== 'clear' && Array.isArray(ev.items) && ev.items.length > 0) {
            store.mergeCatalogProducts(ev.items as CatalogProduct[]);
          }
          return;
        }

        case 'state': {
          // ALWAYS apply state events even for superseded turns (Phase B commit safety).
          const ev = dataObj as unknown as StateEventData;
          if (typeof ev.total_sentences === 'number') {
            this.turnTotalSentences.set(tid, ev.total_sentences);
          }
          if (ev.state) {
            const cartLines = Array.isArray(ev.cart_lines) ? ev.cart_lines : [];
            const cartTotal = typeof ev.cart_total === 'number' ? ev.cart_total : 0;
            this.conversation.state = ev.state;
            this.conversation.cartLines = cartLines;
            this.conversation.cartTotal = cartTotal;
            updateLocalProfileFromState(ev.state);
            this.persistIfStateless();
            store.applyServerState({
              shoppingState: ev.state,
              cartLines,
              cartTotal
            });
          }

          if (ev.assistant_text && !this.recordedAssistantTurns.has(tid)) {
            this.recordedAssistantTurns.add(tid);
            if (ev.assistant_text !== '[Interrupted before speaking]') {
              this.lastFullAssistantText = ev.assistant_text;
              this.lastInterruptedTextBackup = false;
              this.appendMessage({
                role: 'assistant',
                text: ev.assistant_text,
                turn_id: tid,
                ts: new Date().toISOString()
              });
            }
          }
          return;
        }

        case 'reply': {
          // Forward-compatible handler if backend emits explicit `reply` frames.
          if (isSuperseded) return;
          const ev = dataObj as unknown as ReplyEventData;
          const replyText = (ev.text || ev.assistant_text || '').trim();
          if (replyText && !this.recordedAssistantTurns.has(tid)) {
            this.recordedAssistantTurns.add(tid);
            this.lastFullAssistantText = replyText;
            this.lastInterruptedTextBackup = false;
            this.appendMessage({
              role: 'assistant',
              text: replyText,
              turn_id: tid,
              ts: new Date().toISOString()
            });
          }
          return;
        }

        case 'sentence': {
          if (isSuperseded) return;
          this.clearSlowTimer();
          const ev = dataObj as unknown as SentenceEventData;
          const isNewerTranscript = this.latestValidTurnSeq > 0 && tidSeq < this.latestValidTurnSeq;
          const isUserSpeaking = this.audioEngine.isUserSpeaking();

          if (isNewerTranscript || isUserSpeaking) {
            const totalS = this.turnTotalSentences.get(tid) || 1;
            this.lastInterruptionStats = {
              heard_sentences: 0,
              total_sentences: totalS,
              heard_text: ''
            };
            return;
          }

          if (ev.audio_b64) {
            this.playbackQueue.enqueue({
              turn_id: tid,
              index: ev.index,
              text: ev.text,
              audio_b64: ev.audio_b64,
              mime: ev.mime,
              language: ev.language
            });
          }
          return;
        }

        case 'done': {
          if (isSuperseded) return;
          this.clearSlowTimer();
          const ev = dataObj as unknown as DoneEventData;
          if (this.activeGeneratingTurnId === turnId) {
            this.activeGeneratingTurnId = null;
          }
          if (ev.assistant_text && !this.recordedAssistantTurns.has(tid)) {
            this.recordedAssistantTurns.add(tid);
            this.lastFullAssistantText = ev.assistant_text;
            this.lastInterruptedTextBackup = false;
            this.appendMessage({
              role: 'assistant',
              text: ev.assistant_text,
              turn_id: tid,
              ts: new Date().toISOString()
            });
          }
          if (ev.metrics) {
            store.setLastMetrics(ev.metrics);
          }
          this.turnDoneReceived = true;

          if (!this.playbackQueue.isPlaying && !this.playbackQueue.hasUnplayed()) {
            if (this.wsClient.isConnected()) {
              this.wsClient.sendPlaybackDone(tid);
            }
            store.setAgentPhase(store.isStarted ? 'listening' : 'idle');
            if (this.turnInFlight === turnId) {
              this.releaseTurnLock('done');
            }
          }
          return;
        }

        case 'error': {
          this.clearSlowTimer();
          store.setPartialTranscript('');
          const ev = dataObj as unknown as ErrorEventData;

          if (this.activeGeneratingTurnId === turnId) {
            this.activeGeneratingTurnId = null;
          }
          if (this.turnInFlight === turnId) {
            this.releaseTurnLock('error');
          }

          if (ev.code === 'empty_transcript') {
            const hasOlderActiveTurn =
              this.activeGeneratingTurnId !== null && this.activeGeneratingTurnId !== turnId;
            const hasOlderSentences =
              this.playbackQueue.isPlaying || this.playbackQueue.hasUnplayed();

            if (hasOlderActiveTurn || hasOlderSentences) {
              if (this.playbackQueue.isPlaying) {
                this.playbackQueue.restore();
                store.setAgentPhase('speaking');
              }
              if (this.playbackQueue.hasUnplayed()) {
                this.playbackQueue.resume();
                store.setAgentPhase('speaking');
              }
              this.restoreLastAssistantMessageIfNeeded();
              store.pushEventLog(
                'sys',
                'barge_in_restored',
                'empty_transcript restored previous playback'
              );
            } else {
              void this.playbackQueue.playFixed('didnt_catch', this.appConfig?.fixedPhrases);
              store.setAgentPhase(store.isStarted ? 'listening' : 'idle');
            }
          } else {
            store.setLastError(ev.message || `Turn error (${ev.code}).`);
            if (ev.spoken_key) {
              void this.playbackQueue.playFixed(ev.spoken_key, this.appConfig?.fixedPhrases);
            }
            store.setAgentPhase(store.isStarted ? 'listening' : 'idle');
          }
          return;
        }
      }
    };
  }

  private async executeTurn({
    id = null,
    audioBlob = null,
    text = null
  }: {
    id?: string | null;
    audioBlob?: Blob | null;
    text?: string | null;
  }): Promise<void> {
    if (!audioBlob && !text) return;

    const turnId = id || generateId('turn');
    const turnSeq = ++this.turnSeqCounter;
    this.turnSeqMap.set(turnId, turnSeq);
    this.turnInFlight = turnId;
    this.turnDoneReceived = false;
    this.activeGeneratingTurnId = turnId;

    useVoiceCartStore.getState().setAgentPhase('thinking');
    this.startSlowTimer();
    this.startSafetyTimer(turnId);

    this.syncConversationFromStorageIfStateless();
    const profile = loadLocalProfile();

    if (text) {
      this.appendMessage({
        role: 'user',
        text,
        turn_id: turnId,
        turnId,
        ts: new Date().toISOString()
      });
    }

    const turnOptions = {
      sessionId: this.conversation.id,
      turnId,
      audioBlob,
      text,
      state: this.conversation.state,
      messages: this.conversation.messages,
      profile: profile as unknown as Record<string, unknown>,
      interrupted: this.lastInterruptionStats,
      settings: this.settings
    };
    this.lastInterruptionStats = null;

    const eventHandler = this.createTurnEventHandler(turnId, text);

    try {
      if (this.wsClient.isConnected()) {
        this.activeTurnController = await this.wsClient.sendTurn(turnOptions, eventHandler);
      } else {
        this.activeTurnController = await sendTurnSSE(turnOptions, eventHandler);
      }
    } catch (err) {
      this.clearSlowTimer();
      const errName = err instanceof Error ? err.name : '';
      if (errName !== 'AbortError') {
        useVoiceCartStore
          .getState()
          .setLastError(err instanceof Error ? err.message : 'Turn request failed.');
        if (this.turnInFlight === turnId) {
          this.releaseTurnLock('turn-fail');
        }
      }
      const store = useVoiceCartStore.getState();
      store.setAgentPhase(store.isStarted ? 'listening' : 'idle');
    }
  }

  private releaseTurnLock(reason: string): void {
    if (!this.turnInFlight) return;
    this.clearSafetyTimer();
    this.turnInFlight = null;
    this.turnDoneReceived = false;
    useVoiceCartStore.getState().pushEventLog('sys', 'lock_released', reason);

    if (this.turnQueue.length > 0) {
      const next = this.turnQueue.shift()!;
      void this.executeTurn(next);
    }
  }

  private startSlowTimer(): void {
    this.clearSlowTimer();
    const slowDelayMs = this.appConfig?.slowTimerMs ?? 25000;
    this.slowTimer = setTimeout(() => {
      if (this.turnInFlight !== null) {
        void this.playbackQueue.playFixed('slow', this.appConfig?.fixedPhrases);
      }
    }, slowDelayMs);
  }

  private clearSlowTimer(): void {
    if (this.slowTimer) {
      clearTimeout(this.slowTimer);
      this.slowTimer = null;
    }
  }

  private startSafetyTimer(turnId: string): void {
    this.clearSafetyTimer();
    this.safetyTimer = setTimeout(() => {
      if (this.turnInFlight === turnId) {
        if (this.activeTurnController) {
          try {
            this.activeTurnController.abort();
          } catch {
            // Ignore abort errors.
          }
        }
        this.releaseTurnLock('timeout');
        void this.playbackQueue.playFixed('error', this.appConfig?.fixedPhrases);
        const store = useVoiceCartStore.getState();
        store.setAgentPhase(store.isStarted ? 'listening' : 'idle');
      }
    }, 75000);
  }

  private clearSafetyTimer(): void {
    if (this.safetyTimer) {
      clearTimeout(this.safetyTimer);
      this.safetyTimer = null;
    }
  }
}

export const voiceController = new VoiceController();
