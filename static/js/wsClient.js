// static/js/wsClient.js
// Native WebSocket client for /ws turn streaming, abort signaling, and session sync.

export class WSClient {
  constructor(options = {}) {
    this.path = options.path || '/ws';
    this.reconnectBaseMs = options.reconnectBaseMs || 1000;
    this.reconnectMaxMs = options.reconnectMaxMs || 15000;
    this.pingIntervalMs = options.pingIntervalMs || 25000;

    this.ws = null;
    this.shouldReconnect = false;
    this.reconnectAttempts = 0;
    this.reconnectTimer = null;
    this.pingTimer = null;
    this.sessionSyncHandlers = new Set();
    this.activeTurns = new Map(); // turnId -> { onEvent, stateReceived, settleResolve, settleReject }
  }

  getUrl() {
    const protocol = typeof location !== 'undefined' && location.protocol === 'https:' ? 'wss:' : 'ws:';
    const host = typeof location !== 'undefined' ? location.host : 'localhost:3000';
    return `${protocol}//${host}${this.path}`;
  }

  isConnected() {
    return Boolean(this.ws && this.ws.readyState === WebSocket.OPEN);
  }

  onSessionSync(handler) {
    if (typeof handler === 'function') {
      this.sessionSyncHandlers.add(handler);
    }
    return () => this.sessionSyncHandlers.delete(handler);
  }

  connect() {
    if (typeof WebSocket === 'undefined') return;
    this.shouldReconnect = true;
    this._clearReconnectTimer();

    if (this.ws && (this.ws.readyState === WebSocket.OPEN || this.ws.readyState === WebSocket.CONNECTING)) {
      return;
    }

    const url = this.getUrl();
    console.log(`[Browser:WS] Connecting to ${url}...`);

    try {
      const socket = new WebSocket(url);
      this.ws = socket;

      socket.addEventListener('open', () => {
        if (this.ws !== socket) return;
        console.log('[Browser:WS] Connected');
        this.reconnectAttempts = 0;
        this._startPing();
      });

      socket.addEventListener('message', (event) => {
        if (this.ws !== socket) return;
        this._handleMessage(event.data);
      });

      socket.addEventListener('close', (event) => {
        if (this.ws !== socket) return;
        console.warn(`[Browser:WS] Disconnected (code=${event.code}, reason=${event.reason || 'none'})`);
        this._stopPing();
        this.ws = null;

        // Fail/resolve any in-flight turns on unexpected disconnect
        for (const [turnId, entry] of this.activeTurns.entries()) {
          this.activeTurns.delete(turnId);
          entry.settleReject(new Error('WebSocket disconnected during turn'));
        }

        if (this.shouldReconnect) {
          this._scheduleReconnect();
        }
      });

      socket.addEventListener('error', (err) => {
        if (this.ws !== socket) return;
        console.warn('[Browser:WS] Socket error:', err?.message || err);
      });
    } catch (err) {
      console.warn('[Browser:WS] Failed to open WebSocket:', err?.message || err);
      if (this.shouldReconnect) {
        this._scheduleReconnect();
      }
    }
  }

  reconnect() {
    this.disconnect();
    this.connect();
  }

  disconnect() {
    this.shouldReconnect = false;
    this._clearReconnectTimer();
    this._stopPing();
    if (this.ws) {
      try {
        this.ws.close(1000, 'Client disconnect');
      } catch (_) {}
      this.ws = null;
    }
  }

  _startPing() {
    this._stopPing();
    this.pingTimer = setInterval(() => {
      if (this.isConnected()) {
        try {
          this.ws.send(JSON.stringify({ type: 'ping' }));
        } catch (_) {}
      }
    }, this.pingIntervalMs);
  }

  _stopPing() {
    if (this.pingTimer) {
      clearInterval(this.pingTimer);
      this.pingTimer = null;
    }
  }

  _clearReconnectTimer() {
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }

  _scheduleReconnect() {
    this._clearReconnectTimer();
    const delay = Math.min(this.reconnectMaxMs, this.reconnectBaseMs * Math.pow(2, this.reconnectAttempts));
    this.reconnectAttempts += 1;
    this.reconnectTimer = setTimeout(() => {
      if (this.shouldReconnect) {
        this.connect();
      }
    }, delay);
  }

  _handleMessage(rawData) {
    let msg;
    try {
      msg = JSON.parse(rawData);
    } catch (err) {
      console.warn('[Browser:WS] Failed to parse message:', err);
      return;
    }

    if (!msg || typeof msg !== 'object') return;

    if (msg.type === 'pong') return;

    if (msg.type === 'session_sync') {
      for (const handler of this.sessionSyncHandlers) {
        try {
          handler(msg.data);
        } catch (err) {
          console.warn('[Browser:WS] session_sync handler error:', err);
        }
      }
      return;
    }

    const turnId = msg.turn_id || msg.data?.turn_id;
    if (!turnId) return;

    const entry = this.activeTurns.get(turnId);
    if (!entry) return;

    const eventName = msg.type;
    const data = msg.data && typeof msg.data === 'object' ? { ...msg.data, turn_id: msg.data.turn_id || turnId } : msg.data;

    if (entry.superseded) {
      if (eventName === 'state' && typeof entry.onEvent === 'function') {
        entry.stateReceived = true;
        entry.onEvent(eventName, data, turnId);
      }
      if (eventName === 'done' || eventName === 'error') {
        this.activeTurns.delete(turnId);
      }
      return;
    }

    if (eventName === 'state') {
      entry.stateReceived = true;
    }

    if (typeof entry.onEvent === 'function') {
      entry.onEvent(eventName, data, turnId);
    }

    if (eventName === 'done' || eventName === 'error') {
      this.activeTurns.delete(turnId);
      entry.settleResolve();
    }
  }

  _bytesToBase64(bytes) {
    let binary = '';
    const chunkSize = 0x8000;
    for (let i = 0; i < bytes.length; i += chunkSize) {
      binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
    }
    return btoa(binary);
  }

  async _blobToBase64(blob) {
    const buffer = await blob.arrayBuffer();
    return this._bytesToBase64(new Uint8Array(buffer));
  }

  startAudioStream(options, onEvent) {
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

    const entry = {
      onEvent,
      stateReceived: false,
      superseded: false,
      aborted: false,
      settleResolve: () => {},
      settleReject: () => {}
    };

    const completionPromise = new Promise((resolve, reject) => {
      entry.settleResolve = resolve;
      entry.settleReject = reject;
    });

    this.activeTurns.set(turnId, entry);

    const abortFn = () => {
      if (!entry.stateReceived) {
        console.warn(`[Browser:WS] Cannot abort turn ${turnId} stream before 'state' event has arrived.`);
        return false;
      }
      if (!entry.aborted) {
        entry.aborted = true;
        if (this.isConnected()) {
          try {
            this.ws.send(JSON.stringify({ type: 'turn_abort', turn_id: turnId }));
          } catch (_) {}
        }
        this.activeTurns.delete(turnId);
        entry.settleResolve();
      }
      return true;
    };

    this.ws.send(JSON.stringify({
      type: 'audio_start',
      session_id: sessionId,
      turn_id: turnId,
      no_audio_reply: Boolean(noAudioReply),
      state: state || {},
      messages: (messages || []).slice(-20),
      ...(profile ? { profile } : {}),
      ...(interrupted ? { interrupted, ...(interrupted.heard_text ? { heard_text: interrupted.heard_text } : {}) } : {}),
      ...(settings ? { settings } : {})
    }));

    return {
      controller: { abort: abortFn, isStateReceived: () => entry.stateReceived },
      completionPromise
    };
  }

  sendAudioChunk(int16OrBytes) {
    if (!this.isConnected() || !int16OrBytes || int16OrBytes.byteLength === 0) return;
    const bytes = int16OrBytes instanceof Uint8Array
      ? int16OrBytes
      : new Uint8Array(int16OrBytes.buffer, int16OrBytes.byteOffset, int16OrBytes.byteLength);
    const audio_b64 = this._bytesToBase64(bytes);
    try {
      this.ws.send(JSON.stringify({ type: 'audio_chunk', audio_b64 }));
    } catch (_) {}
  }

  cancelAudioStream(turnId) {
    if (turnId) {
      const entry = this.activeTurns.get(turnId);
      if (entry) {
        this.activeTurns.delete(turnId);
        entry.settleResolve();
      }
    }
    if (!this.isConnected()) return;
    try {
      this.ws.send(JSON.stringify({ type: 'audio_cancel', turn_id: turnId }));
    } catch (_) {}
  }

  async endAudioStream(turnId, options = {}) {
    if (!this.isConnected()) {
      throw new Error('WebSocket is not connected');
    }

    const entry = this.activeTurns.get(turnId);
    // Supersede earlier in-flight turns now that user speech is finalized
    for (const [prevTurnId, prevEntry] of this.activeTurns.entries()) {
      if (prevTurnId !== turnId && !prevEntry.superseded) {
        prevEntry.superseded = true;
        prevEntry.settleResolve();
      }
    }

    const { state, messages, profile, interrupted, settings } = options;
    this.ws.send(JSON.stringify({
      type: 'audio_end',
      turn_id: turnId,
      ...(state ? { state } : {}),
      ...(messages ? { messages: messages.slice(-20) } : {}),
      ...(profile ? { profile } : {}),
      ...(interrupted ? { interrupted, ...(interrupted.heard_text ? { heard_text: interrupted.heard_text } : {}) } : {}),
      ...(settings ? { settings } : {})
    }));

    if (entry && options.completionPromise) {
      await options.completionPromise;
    }
  }

  /**
   * Sends a turn over WebSocket and resolves when 'done' or 'error' completes.
   * Matches the { abort, isStateReceived } contract of SSE sendTurn.
   */
  async sendTurn(options, onEvent) {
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

    let audio_b64;
    if (audioBlob) {
      audio_b64 = await this._blobToBase64(audioBlob);
    }

    const entry = {
      onEvent,
      stateReceived: false,
      superseded: false,
      aborted: false,
      settleResolve: () => {},
      settleReject: () => {}
    };

    const completionPromise = new Promise((resolve, reject) => {
      entry.settleResolve = resolve;
      entry.settleReject = reject;
    });

    // Supersede any earlier in-flight turns so their promises settle while still allowing Phase B state events
    for (const [prevTurnId, prevEntry] of this.activeTurns.entries()) {
      if (prevTurnId !== turnId && !prevEntry.superseded) {
        prevEntry.superseded = true;
        prevEntry.settleResolve();
      }
    }

    this.activeTurns.set(turnId, entry);

    const abortFn = () => {
      if (!entry.stateReceived) {
        console.warn(`[Browser:WS] Cannot abort turn ${turnId} stream before 'state' event has arrived.`);
        return false;
      }
      if (!entry.aborted) {
        entry.aborted = true;
        if (this.isConnected()) {
          try {
            this.ws.send(JSON.stringify({ type: 'turn_abort', turn_id: turnId }));
          } catch (_) {}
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

    const messagePayload = {
      type: 'turn_start',
      session_id: sessionId,
      turn_id: turnId,
      ...(text ? { text } : {}),
      ...(audio_b64 ? { audio_b64 } : {}),
      no_audio_reply: Boolean(noAudioReply),
      state: state || {},
      messages: (messages || []).slice(-20),
      ...(profile ? { profile } : {}),
      ...(interrupted ? { interrupted, ...(interrupted.heard_text ? { heard_text: interrupted.heard_text } : {}) } : {}),
      ...(settings ? { settings } : {})
    };

    try {
      this.ws.send(JSON.stringify(messagePayload));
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

  sendPlaybackDone(turnId) {
    if (!turnId || !this.isConnected()) return;
    try {
      this.ws.send(JSON.stringify({ type: 'playback_done', turn_id: turnId }));
    } catch (_) {}
  }
}

export const sharedWsClient = new WSClient();
