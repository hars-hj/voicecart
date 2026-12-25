import http from 'http';
import { AddressInfo } from 'net';
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import WebSocket, { WebSocketServer } from 'ws';
import { createApp } from '../../src/server';
import { attachWebSocketServer, AttachedWebSocketServer } from '../../src/api/ws';
import { SessionTurnManager } from '../../src/api/sessionTurnManager';
import { MockLLMAdapter } from '../../src/adapters/llm/mock';
import { MockTTSAdapter } from '../../src/adapters/tts/mock';
import { STTAdapter, STTResult } from '../../src/adapters/stt/types';
import {
  buildCatalogKeyterms,
  encodePcm16ToWav,
  SarvamSTTWsClient
} from '../../src/adapters/stt/sarvamWs';
import { LLMAdapterOptions } from '../../src/adapters/llm/types';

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

describe('Sarvam Realtime STT WebSocket & /ws audio streaming', () => {
  let mockSarvamServer: WebSocketServer;
  let mockSarvamUrl: string;
  let sarvamReceivedEvents: any[];
  let appServer: http.Server;
  let attached: AttachedWebSocketServer;
  let appWsUrl: string;
  let turnManager: SessionTurnManager;

  beforeEach(async () => {
    sarvamReceivedEvents = [];
    mockSarvamServer = new WebSocketServer({ port: 0, host: '127.0.0.1' });
    await new Promise<void>((resolve) => {
      mockSarvamServer.once('listening', () => resolve());
    });
    const sarvamAddr = mockSarvamServer.address() as AddressInfo;
    mockSarvamUrl = `ws://127.0.0.1:${sarvamAddr.port}`;
  });

  afterEach(async () => {
    if (attached) {
      await attached.close();
    }
    if (appServer) {
      await new Promise<void>((resolve) => appServer.close(() => resolve()));
    }
    if (mockSarvamServer) {
      await new Promise<void>((resolve) => mockSarvamServer.close(() => resolve()));
    }
  });

  async function startAppServer(options: {
    llmAdapter?: MockLLMAdapter;
    sttAdapterOverride?: STTAdapter;
    sttWsFactory?: () => SarvamSTTWsClient;
  } = {}) {
    turnManager = new SessionTurnManager();
    const llm =
      options.llmAdapter ||
      new MockLLMAdapter([
        {
          text: 'Added Sona Masoori Rice to your cart.',
          toolCalls: [],
          finishReason: 'stop'
        }
      ]);
    const tts = new MockTTSAdapter();
    const app = createApp();
    appServer = http.createServer(app);
    attached = attachWebSocketServer(appServer, {
      turnManager,
      llmAdapterOverride: llm,
      ttsAdapterOverride: tts,
      sttAdapterOverride: options.sttAdapterOverride,
      sttWsFactory:
        options.sttWsFactory ||
        (() =>
          new SarvamSTTWsClient({
            apiKey: 'test-key',
            wsUrl: mockSarvamUrl,
            keyterms: ['sona masoori', 'chawal']
          }))
    });

    await new Promise<void>((resolve) => {
      appServer.listen(0, '127.0.0.1', () => resolve());
    });
    const addr = appServer.address() as AddressInfo;
    appWsUrl = `ws://127.0.0.1:${addr.port}`;
  }

  it('1. Streaming lifecycle: audio_start -> audio_chunk -> audio_end emits stt_partial and runs turn once with transcript.final', async () => {
    mockSarvamServer.on('connection', (sock) => {
      sock.send(JSON.stringify({ event: 'session.begin' }));
      sock.on('message', (raw) => {
        const msg = JSON.parse(raw.toString('utf8'));
        sarvamReceivedEvents.push(msg);
        if (msg.event === 'audio_input') {
          sock.send(JSON.stringify({ event: 'transcript.partial', text: 'add sona' }));
        } else if (msg.event === 'speech_end') {
          sock.send(
            JSON.stringify({
              event: 'transcript.final',
              text: 'add sona masoori rice',
              language_code: 'en-IN'
            })
          );
        }
      });
    });

    await startAppServer();

    const ws = new WebSocket(`${appWsUrl}/ws`);
    await waitForMessage(ws, (m) => m.type === 'session_sync');

    const partialPromise = waitForMessage(ws, (m) => m.type === 'stt_partial');
    const transcriptPromise = waitForMessage(ws, (m) => m.type === 'transcript');
    const donePromise = waitForMessage(ws, (m) => m.type === 'done');

    ws.send(JSON.stringify({ type: 'audio_start', turn_id: 'stream-1' }));

    // 100 ms of 16 kHz mono 16-bit PCM = 3200 bytes
    const pcmChunk = Buffer.alloc(3200, 1);
    ws.send(JSON.stringify({ type: 'audio_chunk', audio_b64: pcmChunk.toString('base64') }));

    const partialMsg = await partialPromise;
    expect(partialMsg.data.text).toBe('add sona');

    ws.send(JSON.stringify({ type: 'audio_end', turn_id: 'stream-1' }));

    const transcriptMsg = await transcriptPromise;
    expect(transcriptMsg.data.text).toBe('add sona masoori rice');

    const doneMsg = await donePromise;
    expect(doneMsg.turn_id).toBe('stream-1');
    expect(doneMsg.data.assistant_text).toBe('Added Sona Masoori Rice to your cart.');

    expect(sarvamReceivedEvents.some((e) => e.event === 'speech_start')).toBe(true);
    expect(sarvamReceivedEvents.some((e) => e.event === 'audio_input')).toBe(true);
    expect(sarvamReceivedEvents.some((e) => e.event === 'speech_end')).toBe(true);

    ws.close();
  });

  it('2. STT-First Noise Guard (< 2 letters) emits empty_transcript and does NOT abort active Phase A turn', async () => {
    mockSarvamServer.on('connection', (sock) => {
      sock.send(JSON.stringify({ event: 'session.begin' }));
      sock.on('message', (raw) => {
        const msg = JSON.parse(raw.toString('utf8'));
        if (msg.event === 'speech_end') {
          sock.send(JSON.stringify({ event: 'transcript.final', text: 'a' }));
        }
      });
    });

    const slowLlm = new MockLLMAdapter();
    slowLlm.setHandler(async function* (_sys, _msgs, _tools, opts?: LLMAdapterOptions) {
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(resolve, 150);
        opts?.signal?.addEventListener('abort', () => {
          clearTimeout(timer);
          reject(new Error('aborted'));
        });
      });
      yield { type: 'text_delta', text: 'Turn 1 survived noise.' };
      yield { type: 'done' };
    });

    await startAppServer({ llmAdapter: slowLlm });

    const ws = new WebSocket(`${appWsUrl}/ws`);
    await waitForMessage(ws, (m) => m.type === 'session_sync');

    const turn1DonePromise = waitForMessage(ws, (m) => m.type === 'done' && m.turn_id === 't1');
    ws.send(JSON.stringify({ type: 'turn_start', turn_id: 't1', text: 'show me rice' }));

    // While Turn 1 is in PHASE_A_THINKING, send noisy 1-letter streaming utterance
    await new Promise((r) => setTimeout(r, 30));
    const emptyErrPromise = waitForMessage(
      ws,
      (m) => m.type === 'error' && m.turn_id === 't2-noise'
    );
    ws.send(JSON.stringify({ type: 'audio_start', turn_id: 't2-noise' }));
    ws.send(JSON.stringify({ type: 'audio_chunk', audio_b64: Buffer.alloc(1600).toString('base64') }));
    ws.send(JSON.stringify({ type: 'audio_end', turn_id: 't2-noise' }));

    const errMsg = await emptyErrPromise;
    expect(errMsg.data.code).toBe('empty_transcript');

    const turn1Done = await turn1DonePromise;
    expect(turn1Done.data.assistant_text).toBe('Turn 1 survived noise.');

    ws.close();
  });

  it('3. Misfire cancel (audio_cancel) discards buffered utterance without starting a turn', async () => {
    mockSarvamServer.on('connection', (sock) => {
      sock.send(JSON.stringify({ event: 'session.begin' }));
      sock.on('message', (raw) => {
        sarvamReceivedEvents.push(JSON.parse(raw.toString('utf8')));
      });
    });

    await startAppServer();

    const ws = new WebSocket(`${appWsUrl}/ws`);
    await waitForMessage(ws, (m) => m.type === 'session_sync');

    const receivedTypes: string[] = [];
    ws.on('message', (raw) => {
      receivedTypes.push(JSON.parse(raw.toString('utf8')).type);
    });

    ws.send(JSON.stringify({ type: 'audio_start', turn_id: 'misfire-1' }));
    ws.send(JSON.stringify({ type: 'audio_chunk', audio_b64: Buffer.alloc(1600).toString('base64') }));
    ws.send(JSON.stringify({ type: 'audio_cancel', turn_id: 'misfire-1' }));

    await new Promise((r) => setTimeout(r, 100));

    expect(receivedTypes).not.toContain('transcript');
    expect(receivedTypes).not.toContain('done');
    expect(sarvamReceivedEvents.some((e) => e.event === 'speech_end')).toBe(false);

    ws.close();
  });

  it('4. Keyterms helper extracts <= 50 unique catalog terms, each <= 64 chars, valid JSON array', () => {
    const terms = buildCatalogKeyterms();
    expect(Array.isArray(terms)).toBe(true);
    expect(terms.length).toBeGreaterThan(0);
    expect(terms.length).toBeLessThanOrEqual(50);

    const lowerSet = new Set<string>();
    for (const term of terms) {
      expect(typeof term).toBe('string');
      expect(term.length).toBeGreaterThan(0);
      expect(term.length).toBeLessThanOrEqual(64);
      lowerSet.add(term.toLowerCase());
    }
    expect(lowerSet.size).toBe(terms.length);

    const json = JSON.stringify(terms);
    expect(JSON.parse(json)).toEqual(terms);

    // Also verify URL encodes keyterms cleanly
    const client = new SarvamSTTWsClient({ apiKey: 'test', keyterms: terms });
    const parsedUrl = new URL(client.getConnectionUrl());
    expect(parsedUrl.searchParams.get('endpointing')).toBe('manual');
    expect(parsedUrl.searchParams.get('encoding')).toBe('linear16');
    expect(parsedUrl.searchParams.get('sample_rate')).toBe('16000');
    expect(JSON.parse(parsedUrl.searchParams.get('keyterms') || '[]')).toEqual(terms);
  });

  it('5. REST fallback wraps buffered PCM as WAV and delegates to SarvamSTTAdapter on WS failure', async () => {
    let capturedWavBuffer: Buffer | null = null;
    const mockRestFallback: STTAdapter = {
      name: 'mock-rest-fallback',
      async transcribe(wavBuffer: Buffer): Promise<STTResult> {
        capturedWavBuffer = wavBuffer;
        return {
          text: 'fallback transcript works',
          language_code: 'en-IN',
          duration_ms: 42
        };
      }
    };

    // Point WS client to an unreachable port so connect fails immediately
    const unreachableUrl = 'ws://127.0.0.1:1';
    await startAppServer({
      sttAdapterOverride: mockRestFallback,
      sttWsFactory: () =>
        new SarvamSTTWsClient({
          apiKey: 'test-key',
          wsUrl: unreachableUrl,
          connectTimeoutMs: 300,
          keyterms: []
        })
    });

    const ws = new WebSocket(`${appWsUrl}/ws`);
    await waitForMessage(ws, (m) => m.type === 'session_sync');

    const transcriptPromise = waitForMessage(ws, (m) => m.type === 'transcript');
    const donePromise = waitForMessage(ws, (m) => m.type === 'done');

    ws.send(JSON.stringify({ type: 'audio_start', turn_id: 'fallback-1' }));
    const pcmChunk = Buffer.alloc(3200, 7);
    ws.send(JSON.stringify({ type: 'audio_chunk', audio_b64: pcmChunk.toString('base64') }));
    ws.send(JSON.stringify({ type: 'audio_end', turn_id: 'fallback-1' }));

    const transcriptMsg = await transcriptPromise;
    expect(transcriptMsg.data.text).toBe('fallback transcript works');
    await donePromise;

    expect(capturedWavBuffer).not.toBeNull();
    expect(capturedWavBuffer!.subarray(0, 4).toString('ascii')).toBe('RIFF');
    expect(capturedWavBuffer!.subarray(8, 12).toString('ascii')).toBe('WAVE');
    expect(capturedWavBuffer!.length).toBe(44 + 3200);

    // Also verify encodePcm16ToWav directly
    const wav = encodePcm16ToWav(pcmChunk, 16000);
    expect(wav.readUInt32LE(24)).toBe(16000);
    expect(wav.readUInt16LE(34)).toBe(16);

    ws.close();
  });
});
