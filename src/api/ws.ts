import http from 'http';
import { WebSocketServer, WebSocket, RawData } from 'ws';
import { config } from '../config';
import { verifySignedCookie } from '../core/auth';
import { processTurn, TurnRequestPayload } from '../core/orchestrator';
import { PostgresSessionStore, SessionRecord } from '../core/sessionStore';
import { createInitialState } from '../core/state';
import { LLMAdapter } from '../adapters/llm';
import { STTAdapter } from '../adapters/stt';
import { TTSAdapter } from '../adapters/tts';
import { Catalog, defaultCatalog } from '../tools/catalog';
import { getCartLines, getCartTotal } from '../tools/guards';
import { RequestAbortedError } from '../util/abort';
import { SESSION_COOKIE_NAME } from './middleware/session';

export interface WebSocketServerDeps {
  catalog?: Catalog;
  sessionStore?: PostgresSessionStore | null;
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

    const activeControllers = new Map<string, AbortController>();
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

    sendJson(ws, {
      type: 'session_sync',
      data: buildSessionSyncPayload(activeSession, catalog)
    });

    ws.on('close', () => {
      for (const [turnId, controller] of activeControllers.entries()) {
        if (!controller.signal.aborted) {
          controller.abort(new RequestAbortedError(`WebSocket closed during turn ${turnId}`));
        }
      }
      activeControllers.clear();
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
        const abortTurnId = String(msg.turn_id || '');
        const controller = activeControllers.get(abortTurnId);
        if (controller && !controller.signal.aborted) {
          controller.abort(new RequestAbortedError('Client aborted turn via WebSocket'));
        }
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

      const abortController = new AbortController();
      activeControllers.set(turnId, abortController);

      const emitEvent = (eventName: string, data: any) => {
        sendJson(ws, {
          type: eventName,
          turn_id: turnId,
          data
        });
      };

      const callbacks = {
        onTranscript: (ev: any) => emitEvent('transcript', ev),
        onStatus: (ev: any) => emitEvent('status', ev),
        onTool: (ev: any) => emitEvent('tool', ev),
        onProducts: (ev: any) => emitEvent('products', ev),
        onState: (ev: any) => emitEvent('state', ev),
        onSentence: (ev: any) => emitEvent('sentence', ev),
        onDone: (ev: any) => emitEvent('done', ev),
        onError: (ev: any) => emitEvent('error', ev)
      };

      try {
        if (sessionStore && activeSession) {
          const sessionId = activeSession.sessionId;
          await sessionStore.withSessionLock(sessionId, async () => {
            const freshSession = await sessionStore.loadSession(sessionId);

            if (payload.interrupted && (payload as any).heard_text) {
              await sessionStore.updateTruncatedAssistantMessage(
                freshSession.sessionId,
                String((payload as any).heard_text)
              );
              freshSession.messages = (await sessionStore.loadSession(freshSession.sessionId)).messages;
            }

            await processTurn(payload, callbacks, {
              catalog,
              sessionId: freshSession.sessionId,
              userId: freshSession.userId,
              overrideState: freshSession.state,
              overrideMessages: freshSession.messages,
              onPersistTurn: async ({ state, userText, assistantText, turnId: tid }) => {
                await sessionStore.saveTurnOutcome({
                  sessionId: freshSession.sessionId,
                  state,
                  userText,
                  assistantText,
                  turnId: tid
                });
              },
              signal: abortController.signal,
              adapterOverride: deps.llmAdapterOverride,
              sttAdapterOverride: deps.sttAdapterOverride,
              ttsAdapterOverride: deps.ttsAdapterOverride
            });
          });
        } else {
          await processTurn(payload, callbacks, {
            catalog,
            signal: abortController.signal,
            adapterOverride: deps.llmAdapterOverride,
            sttAdapterOverride: deps.sttAdapterOverride,
            ttsAdapterOverride: deps.ttsAdapterOverride
          });
        }
      } catch (err: any) {
        if (!abortController.signal.aborted) {
          emitEvent('error', {
            turn_id: turnId,
            code: 'unhandled_error',
            recoverable: false,
            spoken_key: 'error',
            message: err?.message || 'Server error.'
          });
        }
      } finally {
        activeControllers.delete(turnId);
      }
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
