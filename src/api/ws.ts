import crypto from 'crypto';
import http from 'http';
import { WebSocketServer, WebSocket, RawData } from 'ws';
import { config } from '../config';
import { verifySignedCookie } from '../core/auth';
import { TurnRequestPayload } from '../core/orchestrator';
import { PostgresSessionStore, SessionRecord } from '../core/sessionStore';
import { createInitialState } from '../core/state';
import { LLMAdapter } from '../adapters/llm';
import { STTAdapter } from '../adapters/stt';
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

    ws.on('close', () => {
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

      if (msg.type !== 'turn_start') return;

      const turnId = String(msg.turn_id || `turn_${Date.now()}`);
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
        (eventName, tid, data) => {
          sendJson(ws, {
            type: eventName,
            turn_id: tid,
            data
          });
        }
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
