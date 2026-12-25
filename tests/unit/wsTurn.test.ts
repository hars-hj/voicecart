import http from 'http';
import { AddressInfo } from 'net';
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import WebSocket from 'ws';
import { createApp } from '../../src/server';
import { attachWebSocketServer, AttachedWebSocketServer } from '../../src/api/ws';
import { MockLLMAdapter } from '../../src/adapters/llm/mock';
import { MockTTSAdapter } from '../../src/adapters/tts/mock';
import { LLMAdapterOptions } from '../../src/adapters/llm/types';

function collectMessages(ws: WebSocket): any[] {
  const msgs: any[] = [];
  ws.on('message', (raw) => {
    msgs.push(JSON.parse(raw.toString('utf8')));
  });
  return msgs;
}

function waitForMessage(
  ws: WebSocket,
  predicate: (msg: any) => boolean,
  timeoutMs = 3000
): Promise<any> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      ws.off('message', onMsg);
      reject(new Error('Timed out waiting for WebSocket message'));
    }, timeoutMs);

    const onMsg = (raw: WebSocket.RawData) => {
      const parsed = JSON.parse(raw.toString('utf8'));
      if (predicate(parsed)) {
        clearTimeout(timer);
        ws.off('message', onMsg);
        resolve(parsed);
      }
    };
    ws.on('message', onMsg);
  });
}

describe('WebSocket /ws endpoint', () => {
  let server: http.Server;
  let attached: AttachedWebSocketServer;
  let baseUrl: string;
  let llmAdapter: MockLLMAdapter;

  beforeEach(async () => {
    llmAdapter = new MockLLMAdapter([
      {
        text: 'Hello! I can help you shop today. What would you like?',
        toolCalls: [],
        finishReason: 'stop'
      }
    ]);
    const ttsAdapter = new MockTTSAdapter();

    const app = createApp();
    server = http.createServer(app);
    attached = attachWebSocketServer(server, {
      llmAdapterOverride: llmAdapter,
      ttsAdapterOverride: ttsAdapter
    });

    await new Promise<void>((resolve) => {
      server.listen(0, '127.0.0.1', () => resolve());
    });
    const addr = server.address() as AddressInfo;
    baseUrl = `ws://127.0.0.1:${addr.port}`;
  });

  afterEach(async () => {
    await attached.close();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it('sends session_sync on connect and responds to ping with pong', async () => {
    const ws = new WebSocket(`${baseUrl}/ws`);
    const syncPromise = waitForMessage(ws, (m) => m.type === 'session_sync');

    await new Promise<void>((resolve) => ws.once('open', () => resolve()));
    const syncMsg = await syncPromise;
    expect(syncMsg.data.mode).toBe('stateless');
    expect(syncMsg.data.state).toBeDefined();

    const pongPromise = waitForMessage(ws, (m) => m.type === 'pong');
    ws.send(JSON.stringify({ type: 'ping' }));
    const pongMsg = await pongPromise;
    expect(pongMsg.type).toBe('pong');

    ws.close();
  });

  it('streams turn events with state emitted before any sentence audio', async () => {
    const ws = new WebSocket(`${baseUrl}/ws`);
    const allMsgs = collectMessages(ws);
    await new Promise<void>((resolve) => ws.once('open', () => resolve()));

    const donePromise = waitForMessage(ws, (m) => m.type === 'done' && m.turn_id === 'ws-turn-1');
    ws.send(
      JSON.stringify({
        type: 'turn_start',
        turn_id: 'ws-turn-1',
        text: 'Hi there',
        state: {},
        messages: []
      })
    );

    const doneMsg = await donePromise;
    expect(doneMsg.data.assistant_text).toContain('Hello!');

    const turnEvents = allMsgs.filter((m) => m.turn_id === 'ws-turn-1').map((m) => m.type);
    const stateIdx = turnEvents.indexOf('state');
    const firstSentenceIdx = turnEvents.indexOf('sentence');
    const doneIdx = turnEvents.indexOf('done');

    expect(stateIdx).toBeGreaterThanOrEqual(0);
    expect(firstSentenceIdx).toBeGreaterThan(stateIdx);
    expect(doneIdx).toBeGreaterThan(firstSentenceIdx);

    ws.close();
  });

  it('aborts an in-flight turn when turn_abort is received', async () => {
    let resolveChatStarted!: () => void;
    const chatStarted = new Promise<void>((r) => {
      resolveChatStarted = r;
    });
    let resolveAborted!: () => void;
    const abortedPromise = new Promise<void>((r) => {
      resolveAborted = r;
    });

    let observedAbort = false;
    const slowLlm = {
      name: 'mock',
      modelId: 'mock-slow',
      async *generateStream(_sys: string, _msgs: any[], _tools: any[], options?: LLMAdapterOptions) {
        resolveChatStarted();
        await new Promise<void>((_resolve, reject) => {
          if (options?.signal?.aborted) {
            observedAbort = true;
            resolveAborted();
            reject(options.signal.reason || new Error('Aborted'));
            return;
          }
          options?.signal?.addEventListener('abort', () => {
            observedAbort = true;
            resolveAborted();
            reject(options.signal?.reason || new Error('Aborted'));
          });
        });
      }
    };

    await attached.close();
    attached = attachWebSocketServer(server, {
      llmAdapterOverride: slowLlm as any,
      ttsAdapterOverride: new MockTTSAdapter()
    });

    const ws = new WebSocket(`${baseUrl}/ws`);
    await waitForMessage(ws, (m) => m.type === 'session_sync');

    ws.send(
      JSON.stringify({
        type: 'turn_start',
        turn_id: 'ws-abort-1',
        text: 'Check apples',
        state: {},
        messages: []
      })
    );

    await chatStarted;
    ws.send(JSON.stringify({ type: 'turn_abort', turn_id: 'ws-abort-1' }));

    await Promise.race([
      abortedPromise,
      new Promise((_, reject) => setTimeout(() => reject(new Error('Abort timeout')), 2000))
    ]);
    expect(observedAbort).toBe(true);

    ws.close();
  });

  it('rejects upgrade requests to paths other than /ws', async () => {
    const ws = new WebSocket(`${baseUrl}/other`);
    const closedOrErrored = await new Promise<boolean>((resolve) => {
      ws.once('error', () => resolve(true));
      ws.once('close', () => resolve(true));
    });
    expect(closedOrErrored).toBe(true);
  });
});
