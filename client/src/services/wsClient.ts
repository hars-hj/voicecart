// client/src/services/wsClient.ts
// Typed native WebSocket client for /ws streaming audio, turn control, and session sync.
// Runs completely outside React render cycles.

import type {
  ChatMessage,
  ClientEvent,
  ErrorEventData,
  InterruptionStats,
  ServerEvent,
  SessionSyncData,
  ShoppingState,
  StateEventData,
  TurnController,
  TurnEventCallback,
  UiActionArgs,
  UiActionResultData,
  VoiceSettings,
  WsStatus
} from '../types/protocol';

export interface WSClientOptions {
  path?: string;
  sessionId?: string | null;
  reconnectBaseMs?: number;
  reconnectMaxMs?: number;
  pingIntervalMs?: number;
}

export interface StartAudioStreamOptions {
  sessionId?: string | null;
  turnId: string;
  state?: Partial<ShoppingState>;
  messages?: ChatMessage[];
  profile?: Record<string, unknown>;
  interrupted?: InterruptionStats | null;
  settings?: Partial<VoiceSettings>;
  noAudioReply?: boolean;
}

export interface EndAudioStreamOptions {
  state?: Partial<ShoppingState>;
  messages?: ChatMessage[];
  profile?: Record<string, unknown>;
  interrupted?: InterruptionStats | null;
  settings?: Partial<VoiceSettings>;
  completionPromise?: Promise<void>;
}

export interface SendTurnOptions extends StartAudioStreamOptions {
  audioBlob?: Blob | null;
  text?: string | null;
  signal?: AbortSignal;
}

interface ActiveTurnEntry {
  onEvent: TurnEventCallback;
  stateReceived: boolean;
  superseded: boolean;
  aborted: boolean;
  settleResolve: () => void;
  settleReject: (err: Error) => void;
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

async function blobToBase64(blob: Blob): Promise<string> {
  const buffer = await blob.arrayBuffer();
  return bytesToBase64(new Uint8Array(buffer));
}

function summarizeClientEvent(msg: ClientEvent): string {
  switch (msg.type) {
    case 'audio_chunk':
      return `${Math.round((msg.audio_b64.length * 3) / 4)} B pcm`;
    case 'turn_start':
      return msg.text
        ? `text="${msg.text.slice(0, 60)}"`
        : msg.audio_b64
          ? `${Math.round((msg.audio_b64.length * 3) / 4)} B audio`
          : 'empty';
    case 'audio_start':
      return msg.interrupted ? `interrupted(${msg.interrupted.heard_sentences})` : 'stream open';
    case 'audio_end':
      return msg.interrupted ? `interrupted(${msg.interrupted.heard_sentences})` : 'stream end';
    case 'audio_cancel':
    case 'turn_abort':
    case 'playback_done':
      return msg.turn_id || '';
    case 'ping':
      return 'keepalive';
    case 'ui_action':
      return msg.action;
  }
}

export class WSClient {
  private readonly path: string;
  private readonly reconnectBaseMs: number;
  private readonly reconnectMaxMs: number;
  private readonly pingIntervalMs: number;

  private sessionId: string | null;
  private ws: WebSocket | null = null;
  private status: WsStatus = 'disconnected';
  private shouldReconnect = false;
  private reconnectAttempts = 0;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private pingTimer: ReturnType<typeof setInterval> | null = null;

  private statusHandlers = new Set<(status: WsStatus) => void>();
  private sessionSyncHandlers = new Set<(data: SessionSyncData) => void>();
  private globalErrorHandlers = new Set<(data: ErrorEventData) => void>();
  private uiActionStateHandlers = new Set<(data: StateEventData, actionId: string) => void>();
  private logHandler: ((direction: 'in' | 'out', type: string, summary: string, turnId?: string) => void) | null =
    null;

  private activeTurns = new Map<string, ActiveTurnEntry>();
  private pendingUiActions = new Map<
    string,
    {
      resolve: (res: UiActionResultData) => void;
      reject: (err: Error) => void;
      timer: ReturnType<typeof setTimeout>;
    }
  >();

  constructor(options: WSClientOptions = {}) {
    this.path = options.path || '/ws';
    this.sessionId = options.sessionId ?? null;
    this.reconnectBaseMs = options.reconnectBaseMs ?? 1000;
    this.reconnectMaxMs = options.reconnectMaxMs ?? 15000;
    this.pingIntervalMs = options.pingIntervalMs ?? 25000;
  }

  public setSessionId(sessionId: string | null): void {
    this.sessionId = sessionId;
  }

  public setLogHandler(
    handler: ((direction: 'in' | 'out', type: string, summary: string, turnId?: string) => void) | null
  ): void {
    this.logHandler = handler;
  }

  public getStatus(): WsStatus {
    return this.status;
  }

  public getUrl(): string {
    const protocol =
      typeof location !== 'undefined' && location.protocol === 'https:' ? 'wss:' : 'ws:';
    const host = typeof location !== 'undefined' ? location.host : 'localhost:8000';
    const query = this.sessionId
      ? `?session_id=${encodeURIComponent(this.sessionId)}`
      : '';
    return `${protocol}//${host}${this.path}${query}`;
  }

  public isConnected(): boolean {
    return Boolean(this.ws && this.ws.readyState === WebSocket.OPEN);
  }

  public onStatusChange(handler: (status: WsStatus) => void): () => void {
    this.statusHandlers.add(handler);
    handler(this.status);
    return () => {
      this.statusHandlers.delete(handler);
    };
  }

  public onSessionSync(handler: (data: SessionSyncData) => void): () => void {
    this.sessionSyncHandlers.add(handler);
    return () => {
      this.sessionSyncHandlers.delete(handler);
    };
  }

  public onGlobalError(handler: (data: ErrorEventData) => void): () => void {
    this.globalErrorHandlers.add(handler);
    return () => {
      this.globalErrorHandlers.delete(handler);
    };
  }

  public onUiActionState(
    handler: (data: StateEventData, actionId: string) => void
  ): () => void {
    this.uiActionStateHandlers.add(handler);
    return () => {
      this.uiActionStateHandlers.delete(handler);
    };
  }

  private setStatus(next: WsStatus): void {
    if (this.status === next) return;
    this.status = next;
    for (const handler of this.statusHandlers) {
      handler(next);
    }
  }

  private sendFrame(payload: ClientEvent, log = true): void {
    if (!this.isConnected() || !this.ws) return;
    this.ws.send(JSON.stringify(payload));
    if (log && this.logHandler && payload.type !== 'audio_chunk') {
      const tid = 'turn_id' in payload ? payload.turn_id : undefined;
      this.logHandler('out', payload.type, summarizeClientEvent(payload), tid);
    }
  }

  public connect(): void {
    if (typeof WebSocket === 'undefined') return;
    this.shouldReconnect = true;
    this.clearReconnectTimer();

    if (
      this.ws &&
      (this.ws.readyState === WebSocket.OPEN || this.ws.readyState === WebSocket.CONNECTING)
    ) {
      return;
    }

    const url = this.getUrl();
    this.setStatus('connecting');

    try {
      const socket = new WebSocket(url);
      this.ws = socket;

      socket.addEventListener('open', () => {
        if (this.ws !== socket) return;
        this.reconnectAttempts = 0;
        this.setStatus('connected');
        this.startPing();
      });

      socket.addEventListener('message', (event: MessageEvent) => {
        if (this.ws !== socket) return;
        if (typeof event.data === 'string') {
          this.handleMessage(event.data);
        }
      });

      socket.addEventListener('close', () => {
        if (this.ws !== socket) return;
        this.stopPing();
        this.ws = null;
        this.setStatus('disconnected');

        // Reject any in-flight turns & UI actions on unexpected disconnect.
        for (const [turnId, entry] of this.activeTurns.entries()) {
          this.activeTurns.delete(turnId);
          entry.settleReject(new Error('WebSocket disconnected during turn'));
        }
        for (const [actionId, pending] of this.pendingUiActions.entries()) {
          clearTimeout(pending.timer);
          this.pendingUiActions.delete(actionId);
          pending.reject(new Error('WebSocket disconnected during UI action'));
        }

        if (this.shouldReconnect) {
          this.scheduleReconnect();
        }
      });

      socket.addEventListener('error', () => {
        if (this.ws !== socket) return;
        // Close event will follow and trigger reconnect with backoff.
      });
    } catch {
      this.setStatus('disconnected');
      if (this.shouldReconnect) {
        this.scheduleReconnect();
      }
    }
  }

  public reconnect(): void {
    this.disconnect();
    this.connect();
  }

  public disconnect(): void {
    this.shouldReconnect = false;
    this.clearReconnectTimer();
    this.stopPing();
    if (this.ws) {
      const old = this.ws;
      this.ws = null;
      try {
        old.close(1000, 'Client disconnect');
      } catch {
        // Ignore close errors.
      }
    }
    this.setStatus('disconnected');
  }

  private startPing(): void {
    this.stopPing();
    this.pingTimer = setInterval(() => {
      if (this.isConnected()) {
        try {
          this.sendFrame({ type: 'ping' }, false);
        } catch {
          // Ignore send failure; close handler handles reconnect.
        }
      }
    }, this.pingIntervalMs);
  }

  private stopPing(): void {
    if (this.pingTimer) {
      clearInterval(this.pingTimer);
      this.pingTimer = null;
    }
  }

  private clearReconnectTimer(): void {
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }

  private scheduleReconnect(): void {
    this.clearReconnectTimer();
    const delay = Math.min(
      this.reconnectMaxMs,
      this.reconnectBaseMs * Math.pow(2, this.reconnectAttempts)
    );
    this.reconnectAttempts += 1;
    this.reconnectTimer = setTimeout(() => {
      if (this.shouldReconnect) {
        this.connect();
      }
    }, delay);
  }

  private handleMessage(rawData: string): void {
    let msg: ServerEvent;
    try {
      msg = JSON.parse(rawData) as ServerEvent;
    } catch {
      return;
    }

    if (!msg || typeof msg !== 'object') return;

    if (msg.type === 'pong') return;

    if (msg.type === 'session_sync') {
      if (this.logHandler) {
        const s = msg.data;
        this.logHandler(
          'in',
          'session_sync',
          `mode=${s.mode} msgs=${s.messages?.length ?? 0} cart=₹${s.cart_total ?? 0}`
        );
      }
      for (const handler of this.sessionSyncHandlers) {
        handler(msg.data);
      }
      return;
    }

    const msgTurnId =
      ('turn_id' in msg && msg.turn_id) ||
      (msg.data && typeof msg.data === 'object' && 'turn_id' in msg.data
        ? (msg.data as { turn_id?: string }).turn_id
        : undefined);

    if (!msgTurnId) {
      if (msg.type === 'error') {
        if (this.logHandler) {
          this.logHandler('in', 'error', `${msg.data.code}: ${msg.data.message ?? ''}`);
        }
        for (const handler of this.globalErrorHandlers) {
          handler(msg.data);
        }
      }
      return;
    }

    if (this.logHandler && msg.type !== 'stt_partial') {
      let summary = '';
      if (msg.type === 'transcript') summary = `"${msg.data.text.slice(0, 50)}"`;
      else if (msg.type === 'state') {
        summary = `total=₹${msg.data.cart_total} lines=${msg.data.cart_lines?.length ?? 0}`;
      } else if (msg.type === 'sentence') {
        summary = `#${msg.data.index} ${msg.data.ms_tts}ms`;
      } else if (msg.type === 'done') {
        summary = `${msg.data.metrics?.total_ms ?? '?'}ms`;
      } else if (msg.type === 'error') {
        summary = `${msg.data.code}`;
      } else if (msg.type === 'tool') {
        summary = `${msg.data.name} (${msg.data.ok ? 'ok' : 'rej'})`;
      } else if (msg.type === 'ui_action_result') {
        summary = `${msg.data.action} (${msg.data.ok ? 'ok' : msg.data.error_code || 'rej'})`;
      }
      this.logHandler('in', msg.type, summary, msgTurnId);
    }

    const pendingUi = this.pendingUiActions.get(msgTurnId);
    if (pendingUi) {
      if (msg.type === 'state') {
        for (const handler of this.uiActionStateHandlers) {
          handler(msg.data, msgTurnId);
        }
        return;
      }
      if (msg.type === 'ui_action_result') {
        clearTimeout(pendingUi.timer);
        this.pendingUiActions.delete(msgTurnId);
        pendingUi.resolve(msg.data);
        return;
      }
    }

    const entry = this.activeTurns.get(msgTurnId);
    if (!entry) return;

    const eventData =
      msg.data && typeof msg.data === 'object'
        ? { ...msg.data, turn_id: ('turn_id' in msg.data && msg.data.turn_id) || msgTurnId }
        : msg.data;

    if (entry.superseded) {
      if (msg.type === 'state') {
        entry.stateReceived = true;
        entry.onEvent(msg.type, eventData, msgTurnId);
      }
      if (msg.type === 'done' || msg.type === 'error') {
        this.activeTurns.delete(msgTurnId);
      }
      return;
    }

    if (msg.type === 'state') {
      entry.stateReceived = true;
    }

    entry.onEvent(msg.type, eventData, msgTurnId);

    if (msg.type === 'done' || msg.type === 'error') {
      this.activeTurns.delete(msgTurnId);
      entry.settleResolve();
    }
  }

  public startAudioStream(
    options: StartAudioStreamOptions,
    onEvent: TurnEventCallback
  ): { controller: TurnController; completionPromise: Promise<void> } {
    if (!this.isConnected()) {
      throw new Error('WebSocket is not connected');
    }

    const {
      sessionId,
      turnId,
      state,
      messages = [],
      profile,
      interrupted,
      settings,
      noAudioReply = false
    } = options;

    const entry: ActiveTurnEntry = {
      onEvent,
      stateReceived: false,
      superseded: false,
      aborted: false,
      settleResolve: () => {},
      settleReject: () => {}
    };

    const completionPromise = new Promise<void>((resolve, reject) => {
      entry.settleResolve = resolve;
      entry.settleReject = reject;
    });

    this.activeTurns.set(turnId, entry);

    const abortFn = (): boolean => {
      if (!entry.stateReceived) {
        return false;
      }
      if (!entry.aborted) {
        entry.aborted = true;
        if (this.isConnected()) {
          try {
            this.sendFrame({ type: 'turn_abort', turn_id: turnId });
          } catch {
            // Ignore send failure during abort.
          }
        }
        this.activeTurns.delete(turnId);
        entry.settleResolve();
      }
      return true;
    };

    const frame: ClientEvent = {
      type: 'audio_start',
      session_id: sessionId ?? this.sessionId,
      turn_id: turnId,
      no_audio_reply: Boolean(noAudioReply),
      state: state || {},
      messages: messages.slice(-20),
      ...(profile ? { profile } : {}),
      ...(interrupted
        ? {
            interrupted,
            ...(interrupted.heard_text ? { heard_text: interrupted.heard_text } : {})
          }
        : {}),
      ...(settings ? { settings } : {})
    };

    this.sendFrame(frame);

    return {
      controller: { abort: abortFn, isStateReceived: () => entry.stateReceived },
      completionPromise
    };
  }

  public sendAudioChunk(int16OrBytes: Int16Array | Uint8Array): void {
    if (!this.isConnected() || !int16OrBytes || int16OrBytes.byteLength === 0) return;
    const bytes =
      int16OrBytes instanceof Uint8Array
        ? int16OrBytes
        : new Uint8Array(
            int16OrBytes.buffer,
            int16OrBytes.byteOffset,
            int16OrBytes.byteLength
          );
    const audio_b64 = bytesToBase64(bytes);
    try {
      this.sendFrame({ type: 'audio_chunk', audio_b64 }, false);
    } catch {
      // Ignore transient chunk drop during disconnect.
    }
  }

  public cancelAudioStream(turnId?: string): void {
    if (turnId) {
      const entry = this.activeTurns.get(turnId);
      if (entry) {
        this.activeTurns.delete(turnId);
        entry.settleResolve();
      }
    }
    if (!this.isConnected()) return;
    try {
      this.sendFrame({ type: 'audio_cancel', turn_id: turnId });
    } catch {
      // Ignore close race.
    }
  }

  public async endAudioStream(turnId: string, options: EndAudioStreamOptions = {}): Promise<void> {
    if (!this.isConnected()) {
      throw new Error('WebSocket is not connected');
    }

    const entry = this.activeTurns.get(turnId);
    // Supersede earlier in-flight turns now that user speech is finalized.
    for (const [prevTurnId, prevEntry] of this.activeTurns.entries()) {
      if (prevTurnId !== turnId && !prevEntry.superseded) {
        prevEntry.superseded = true;
        prevEntry.settleResolve();
      }
    }

    const { state, messages, profile, interrupted, settings } = options;
    const frame: ClientEvent = {
      type: 'audio_end',
      turn_id: turnId,
      ...(state ? { state } : {}),
      ...(messages ? { messages: messages.slice(-20) } : {}),
      ...(profile ? { profile } : {}),
      ...(interrupted
        ? {
            interrupted,
            ...(interrupted.heard_text ? { heard_text: interrupted.heard_text } : {})
          }
        : {}),
      ...(settings ? { settings } : {})
    };

    this.sendFrame(frame);

    if (entry && options.completionPromise) {
      await options.completionPromise;
    }
  }

  public async sendTurn(
    options: SendTurnOptions,
    onEvent: TurnEventCallback
  ): Promise<TurnController> {
    if (!this.isConnected()) {
      throw new Error('WebSocket is not connected');
    }

    const {
      sessionId,
      turnId,
      audioBlob,
      text,
      state,
      messages = [],
      profile,
      interrupted,
      settings,
      noAudioReply = false,
      signal
    } = options;

    const audio_b64 = audioBlob ? await blobToBase64(audioBlob) : undefined;

    const entry: ActiveTurnEntry = {
      onEvent,
      stateReceived: false,
      superseded: false,
      aborted: false,
      settleResolve: () => {},
      settleReject: () => {}
    };

    const completionPromise = new Promise<void>((resolve, reject) => {
      entry.settleResolve = resolve;
      entry.settleReject = reject;
    });

    // Supersede earlier in-flight turns while still letting Phase B `state` events land.
    for (const [prevTurnId, prevEntry] of this.activeTurns.entries()) {
      if (prevTurnId !== turnId && !prevEntry.superseded) {
        prevEntry.superseded = true;
        prevEntry.settleResolve();
      }
    }

    this.activeTurns.set(turnId, entry);

    const abortFn = (): boolean => {
      if (!entry.stateReceived) {
        return false;
      }
      if (!entry.aborted) {
        entry.aborted = true;
        if (this.isConnected()) {
          try {
            this.sendFrame({ type: 'turn_abort', turn_id: turnId });
          } catch {
            // Ignore send failure during abort.
          }
        }
        this.activeTurns.delete(turnId);
        entry.settleResolve();
      }
      return true;
    };

    if (signal) {
      if (signal.aborted) {
        this.activeTurns.delete(turnId);
        return { abort: abortFn, isStateReceived: () => entry.stateReceived };
      }
      signal.addEventListener('abort', () => abortFn(), { once: true });
    }

    const frame: ClientEvent = {
      type: 'turn_start',
      session_id: sessionId ?? this.sessionId,
      turn_id: turnId,
      ...(text ? { text } : {}),
      ...(audio_b64 ? { audio_b64 } : {}),
      no_audio_reply: Boolean(noAudioReply),
      state: state || {},
      messages: messages.slice(-20),
      ...(profile ? { profile } : {}),
      ...(interrupted
        ? {
            interrupted,
            ...(interrupted.heard_text ? { heard_text: interrupted.heard_text } : {})
          }
        : {}),
      ...(settings ? { settings } : {})
    };

    try {
      this.sendFrame(frame);
    } catch (err) {
      this.activeTurns.delete(turnId);
      throw err;
    }

    await completionPromise;

    return {
      abort: abortFn,
      isStateReceived: () => entry.stateReceived
    };
  }

  public sendPlaybackDone(turnId: string): void {
    if (!turnId || !this.isConnected()) return;
    try {
      this.sendFrame({ type: 'playback_done', turn_id: turnId });
    } catch {
      // Ignore send failure.
    }
  }

  public sendUiAction(
    args: UiActionArgs,
    options: {
      actionId?: string;
      sessionId?: string | null;
      state?: Partial<ShoppingState>;
      messages?: ChatMessage[];
      timeoutMs?: number;
    } = {}
  ): Promise<UiActionResultData> {
    if (!this.isConnected()) {
      return Promise.reject(new Error('WebSocket is not connected'));
    }

    const actionId =
      options.actionId ||
      (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
        ? `ui_${crypto.randomUUID()}`
        : `ui_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`);
    const timeoutMs = options.timeoutMs ?? 15000;

    return new Promise<UiActionResultData>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pendingUiActions.delete(actionId);
        reject(new Error(`UI action '${args.action}' timed out`));
      }, timeoutMs);

      this.pendingUiActions.set(actionId, { resolve, reject, timer });

      const frame: ClientEvent = {
        type: 'ui_action',
        action_id: actionId,
        session_id: options.sessionId ?? this.sessionId,
        ...(options.state ? { state: options.state } : {}),
        ...(options.messages ? { messages: options.messages.slice(-20) } : {}),
        ...args
      };

      try {
        this.sendFrame(frame);
      } catch (err) {
        clearTimeout(timer);
        this.pendingUiActions.delete(actionId);
        reject(err instanceof Error ? err : new Error('Failed to send UI action'));
      }
    });
  }
}

export const sharedWsClient = new WSClient();
