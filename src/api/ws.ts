import crypto from 'crypto';
import http from 'http';
import { WebSocketServer, WebSocket, RawData } from 'ws';
import { config } from '../config';
import { verifySignedCookie } from '../core/auth';
import { TurnRequestPayload } from '../core/orchestrator';
import { PostgresSessionStore, SessionRecord } from '../core/sessionStore';
import { createInitialState } from '../core/state';
import { LLMAdapter } from '../adapters/llm';
import { createSTTAdapter, SarvamSTTWsClient, STTAdapter } from '../adapters/stt';
import { TTSAdapter } from '../adapters/tts';
import { Catalog, defaultCatalog } from '../tools/catalog';
import { getCartLines, getCartTotal } from '../tools/guards';
import { SESSION_COOKIE_NAME } from './middleware/session';
import { SessionTurnManager } from './sessionTurnManager';

export interface WebSocketServerDeps {
  catalog?: Catalog;
  sessionStore?: PostgresSessionStore | null;
  turnManager?: SessionTurnManager;
  llmAdapterOverride?: LLMAdapter;
  sttAdapterOverride?: STTAdapter;
  ttsAdapterOverride?: TTSAdapter;
  sttWsFactory?: () => SarvamSTTWsClient;
}

export interface AttachedWebSocketServer {
  wss: WebSocketServer;
  close: () => Promise<void>;
}

function parseCookieHeader(cookieHeader?: string): Record<string, string> {
  const cookies: Record<string, string> = {};
  if (!cookieHeader) return cookies;

  for (const part of cookieHeader.split(';')) {
    const eqIdx = part.indexOf('=');
    if (eqIdx <= 0) continue;
    const key = part.slice(0, eqIdx).trim();
    const rawVal = part.slice(eqIdx + 1).trim();
    try {
      cookies[key] = decodeURIComponent(rawVal);
    } catch {
      cookies[key] = rawVal;
    }
  }
  return cookies;
}

function isOriginAllowed(origin: string | undefined): boolean {
  if (config.allowedOrigins.length === 0) return true;
  if (!origin) return true;
  return config.allowedOrigins.includes(origin);
}

function sendJson(ws: WebSocket, payload: Record<string, any>): void {
  if (ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify(payload));
  }
}

function buildSessionSyncPayload(session: SessionRecord | null, catalog: Catalog) {
  if (!session) {
    return {
      mode: 'stateless',
      session_id: null,
      user: null,
      state: createInitialState(),
      cart_lines: [],
      cart_total: 0,
      messages: []
    };
  }
  return {
    mode: 'postgres',
    session_id: session.sessionId,
    user: session.user,
    state: session.state,
    cart_lines: getCartLines(session.state.cart, catalog),
    cart_total: getCartTotal(session.state.cart, catalog),
    messages: session.messages
  };
}

function buildTurnPayload(msg: any, turnId: string): TurnRequestPayload {
  const payload: TurnRequestPayload = {
    session_id: msg.session_id,
    turn_id: turnId,
    text: typeof msg.text === 'string' ? msg.text : undefined,
    no_audio_reply: Boolean(msg.no_audio_reply),
    state: msg.state,
    messages: msg.messages,
    profile: msg.profile,
    interrupted: msg.interrupted,
    settings: msg.settings
  };
  if (msg.heard_text) {
    (payload as any).heard_text = msg.heard_text;
  }
  return payload;
}

interface ActiveAudioStream {
  turnId: string;
  payload: TurnRequestPayload;
  totalBytes: number;
  cancelled: boolean;
}

export function attachWebSocketServer(
  server: http.Server,
  deps: WebSocketServerDeps = {}
): AttachedWebSocketServer {
  const catalog = deps.catalog || defaultCatalog;
  const sessionStore = deps.sessionStore || null;
  const turnManager = deps.turnManager || new SessionTurnManager();
  const maxAudioBytes = config.limits.maxRequestMb * 1024 * 1024;

  const wss = new WebSocketServer({
    noServer: true,
    maxPayload: Math.max(4 * 1024 * 1024, maxAudioBytes * 2)
  });

  const handleUpgrade = (req: http.IncomingMessage, socket: any, head: Buffer) => {
    const pathname = (req.url || '').split('?')[0];
    if (pathname !== '/ws') {
      socket.destroy();
      return;
    }

    if (!isOriginAllowed(req.headers.origin)) {
      socket.write('HTTP/1.1 403 Forbidden\r\n\r\n');
      socket.destroy();
      return;
    }

    wss.handleUpgrade(req, socket, head, (ws) => {
      wss.emit('connection', ws, req);
    });
  };

  server.on('upgrade', handleUpgrade);

  // Server-side heartbeat to detect dead connections
  const heartbeatInterval = setInterval(() => {
    for (const client of wss.clients) {
      const alive = (client as any).__vsaAlive;
      if (alive === false) {
        client.terminate();
        continue;
      }
      (client as any).__vsaAlive = false;
      if (client.readyState === WebSocket.OPEN) {
        client.ping();
      }
    }
  }, 30000);

  wss.on('connection', async (ws: WebSocket, req: http.IncomingMessage) => {
    (ws as any).__vsaAlive = true;
    ws.on('pong', () => {
      (ws as any).__vsaAlive = true;
    });

    let activeSession: SessionRecord | null = null;

    if (sessionStore) {
      try {
        const cookies = parseCookieHeader(req.headers.cookie);
        const signed = cookies[SESSION_COOKIE_NAME];
        const rawToken = verifySignedCookie(signed, config.sessionSecret);
        activeSession = await sessionStore.getOrCreateSession(rawToken);
      } catch (err: any) {
        console.error('[API:WS] Failed to resolve session on connect:', err?.message || err);
        sendJson(ws, {
          type: 'error',
          data: {
            code: 'session_error',
            recoverable: true,
            message: 'Failed to load session.'
          }
        });
      }
    }

    const sessionKey = activeSession ? activeSession.sessionId : `stateless_${crypto.randomUUID()}`;

    sendJson(ws, {
      type: 'session_sync',
      data: buildSessionSyncPayload(activeSession, catalog)
    });

    let activeAudioStream: ActiveAudioStream | null = null;
    let sttWsClient: SarvamSTTWsClient | null = null;

    const getSttWsClient = (): SarvamSTTWsClient => {
      if (!sttWsClient) {
        sttWsClient = deps.sttWsFactory ? deps.sttWsFactory() : new SarvamSTTWsClient();
      }
      return sttWsClient;
    };

    const emitTurnEvent = (eventName: string, tid: string, data: any) => {
      sendJson(ws, {
        type: eventName,
        turn_id: tid,
        data
      });
    };

    ws.on('close', () => {
      if (activeAudioStream) {
        activeAudioStream.cancelled = true;
        activeAudioStream = null;
      }
      if (sttWsClient) {
        sttWsClient.close();
        sttWsClient = null;
      }
      turnManager.cleanupSession(sessionKey);
    });

    ws.on('message', async (raw: RawData) => {
      let msg: any;
      try {
        msg = JSON.parse(raw.toString('utf8'));
      } catch {
        sendJson(ws, {
          type: 'error',
          data: { code: 'invalid_json', recoverable: true, message: 'Invalid JSON frame.' }
        });
        return;
      }

      if (!msg || typeof msg !== 'object') return;

      if (msg.type === 'ping') {
        sendJson(ws, { type: 'pong' });
        return;
      }

      if (msg.type === 'turn_abort') {
        turnManager.handleTurnAbort(sessionKey, String(msg.turn_id || ''));
        return;
      }

      if (msg.type === 'playback_done') {
        turnManager.handlePlaybackDone(sessionKey, String(msg.turn_id || ''));
        return;
      }

      if (msg.type === 'ui_action') {
        void turnManager.handleUiAction(
          sessionKey,
          msg,
          {
            catalog,
            sessionStore,
            sessionRecord: activeSession
          },
          emitTurnEvent
        );
        return;
      }

      if (msg.type === 'audio_start') {
        const turnId = String(msg.turn_id || `turn_${Date.now()}`);
        activeAudioStream = {
          turnId,
          payload: buildTurnPayload(msg, turnId),
          totalBytes: 0,
          cancelled: false
        };
        const streamClient = getSttWsClient();
        void streamClient.startUtterance((partialText) => {
          if (activeAudioStream && !activeAudioStream.cancelled && activeAudioStream.turnId === turnId) {
            sendJson(ws, {
              type: 'stt_partial',
              turn_id: turnId,
              data: { turn_id: turnId, text: partialText }
            });
          }
        });
        return;
      }

      if (msg.type === 'audio_chunk') {
        if (!activeAudioStream || activeAudioStream.cancelled) return;
        if (typeof msg.audio_b64 === 'string' && msg.audio_b64.length > 0) {
          const chunkBuf = Buffer.from(msg.audio_b64, 'base64');
          activeAudioStream.totalBytes += chunkBuf.length;
          if (activeAudioStream.totalBytes > maxAudioBytes) {
            const turnId = activeAudioStream.turnId;
            activeAudioStream.cancelled = true;
            sttWsClient?.cancelUtterance();
            activeAudioStream = null;
            sendJson(ws, {
              type: 'error',
              turn_id: turnId,
              data: {
                turn_id: turnId,
                code: 'payload_too_large',
                recoverable: true,
                spoken_key: 'error',
                message: `Audio exceeds ${config.limits.maxRequestMb} MB limit.`
              }
            });
            return;
          }
          sttWsClient?.sendAudioChunk(chunkBuf);
        }
        return;
      }

      if (msg.type === 'audio_cancel') {
        if (activeAudioStream && (!msg.turn_id || activeAudioStream.turnId === String(msg.turn_id))) {
          activeAudioStream.cancelled = true;
          sttWsClient?.cancelUtterance();
          activeAudioStream = null;
        }
        return;
      }

      if (msg.type === 'audio_end') {
        const stream = activeAudioStream;
        activeAudioStream = null;
        if (!stream || stream.cancelled) return;

        // Merge any fresh metadata provided at speech end (e.g., interrupted/heard_text/state/messages)
        if (msg.interrupted !== undefined) stream.payload.interrupted = msg.interrupted;
        if (msg.heard_text !== undefined) (stream.payload as any).heard_text = msg.heard_text;
        if (msg.state !== undefined) stream.payload.state = msg.state;
        if (msg.messages !== undefined) stream.payload.messages = msg.messages;
        if (msg.profile !== undefined) stream.payload.profile = msg.profile;
        if (msg.settings !== undefined) stream.payload.settings = msg.settings;

        const restFallbackAdapter =
          deps.sttAdapterOverride || createSTTAdapter(stream.payload.settings?.stt_provider);
        const streamClient = getSttWsClient();

        try {
          const sttRes = await streamClient.endUtterance(restFallbackAdapter);
          const transcribed = (sttRes.text || '').trim();
          console.log(
            `[API:WS] Streaming STT finalized (turn=${stream.turnId}, stt_ms=${sttRes.stt_ms}ms, fallback=${sttRes.usedFallback}, text="${transcribed}")`
          );

          const letters = transcribed.match(/\p{L}/gu) || [];
          if (letters.length < 2) {
            sendJson(ws, {
              type: 'error',
              turn_id: stream.turnId,
              data: {
                turn_id: stream.turnId,
                code: 'empty_transcript',
                recoverable: true,
                spoken_key: 'didnt_catch',
                message: 'Empty or unintelligible speech.'
              }
            });
            return;
          }

          stream.payload.text = transcribed;
          stream.payload.audioBuffer = undefined;

          void turnManager.handleTurnStart(
            sessionKey,
            stream.payload,
            {
              catalog,
              sessionStore,
              sessionRecord: activeSession,
              llmAdapterOverride: deps.llmAdapterOverride,
              sttAdapterOverride: deps.sttAdapterOverride,
              ttsAdapterOverride: deps.ttsAdapterOverride
            },
            emitTurnEvent
          );
        } catch (err: any) {
          sendJson(ws, {
            type: 'error',
            turn_id: stream.turnId,
            data: {
              turn_id: stream.turnId,
              code: 'stt_error',
              recoverable: true,
              spoken_key: 'error',
              message: err?.message || 'Speech-to-text failure.'
            }
          });
        }
        return;
      }

      if (msg.type !== 'turn_start') return;

      const turnId = String(msg.turn_id || `turn_${Date.now()}`);
      const payload = buildTurnPayload(msg, turnId);

      if (typeof msg.audio_b64 === 'string' && msg.audio_b64.length > 0) {
        const audioBuf = Buffer.from(msg.audio_b64, 'base64');
        if (audioBuf.length > maxAudioBytes) {
          sendJson(ws, {
            type: 'error',
            turn_id: turnId,
            data: {
              turn_id: turnId,
              code: 'payload_too_large',
              recoverable: true,
              spoken_key: 'error',
              message: `Audio exceeds ${config.limits.maxRequestMb} MB limit.`
            }
          });
          return;
        }
        payload.audioBuffer = audioBuf;
      }

      void turnManager.handleTurnStart(
        sessionKey,
        payload,
        {
          catalog,
          sessionStore,
          sessionRecord: activeSession,
          llmAdapterOverride: deps.llmAdapterOverride,
          sttAdapterOverride: deps.sttAdapterOverride,
          ttsAdapterOverride: deps.ttsAdapterOverride
        },
        emitTurnEvent
      );
    });
  });

  return {
    wss,
    close: () =>
      new Promise<void>((resolve) => {
        clearInterval(heartbeatInterval);
        server.off('upgrade', handleUpgrade);
        for (const client of wss.clients) {
          try {
            client.terminate();
          } catch {}
        }
        wss.close(() => resolve());
      })
  };
}
