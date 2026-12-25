import http from 'http';
import { AddressInfo } from 'net';
import { describe, it, expect, afterEach } from 'vitest';
import { WebSocketServer } from 'ws';
import { SarvamTTSWsClient } from '../../src/voice/sarvamTtsWs';
import { processTurn } from '../../src/core/orchestrator';
import { LLMAdapter, LLMStreamEvent } from '../../src/adapters/llm/types';
import { MockTTSAdapter } from '../../src/adapters/tts/mock';

describe('SarvamTTSWsClient & Streaming Orchestrator Integration', () => {
  const cleanupFns: Array<() => Promise<void>> = [];

  afterEach(async () => {
    while (cleanupFns.length > 0) {
      await cleanupFns.pop()!();
    }
  });

  async function startMockSarvamWs(options: { failOnText?: boolean } = {}) {
    const server = http.createServer();
    const wss = new WebSocketServer({ server, path: '/text-to-speech/ws' });

    const receivedUrls: string[] = [];
    const receivedHeaders: Array<http.IncomingHttpHeaders> = [];
    const receivedFrames: any[] = [];

    wss.on('connection', (ws, req) => {
      receivedUrls.push(req.url || '');
      receivedHeaders.push(req.headers);

      ws.on('message', (raw) => {
        const frame = JSON.parse(raw.toString('utf8'));
        receivedFrames.push(frame);

        if (frame.type === 'flush') {
          if (options.failOnText) {
            ws.send(JSON.stringify({ type: 'error', data: { message: 'Simulated WS failure' } }));
            return;
          }
          const part1 = Buffer.from('MP3_CHUNK_1_');
          const part2 = Buffer.from('MP3_CHUNK_2');
          ws.send(JSON.stringify({ type: 'audio', data: { audio: part1.toString('base64') } }));
          ws.send(JSON.stringify({ type: 'audio', data: { audio: part2.toString('base64') } }));
          ws.send(JSON.stringify({ type: 'event', data: { event_type: 'final' } }));
        }
      });
    });

    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const addr = server.address() as AddressInfo;
    const wsUrl = `ws://127.0.0.1:${addr.port}/text-to-speech/ws`;

    cleanupFns.push(async () => {
      await new Promise<void>((resolve) => wss.close(() => resolve()));
      await new Promise<void>((resolve) => server.close(() => resolve()));
    });

    return { wsUrl, receivedUrls, receivedHeaders, receivedFrames };
  }

  it('sends model & send_completion_event=true in URL, Api-Subscription-Key header, initial config frame, and assembles MP3 chunks', async () => {
    const mock = await startMockSarvamWs();
    const client = new SarvamTTSWsClient({
      apiKey: 'test-sarvam-key',
      wsUrl: mock.wsUrl,
      model: 'bulbul:v3',
      speaker: 'ishita'
    });

    const res = await client.synthesizeSentence('Hello 146 rupees.');
    client.close();

    expect(mock.receivedUrls[0]).toContain('model=bulbul%3Av3');
    expect(mock.receivedUrls[0]).toContain('send_completion_event=true');
    expect(mock.receivedHeaders[0]['api-subscription-key']).toBe('test-sarvam-key');

    expect(mock.receivedFrames[0]).toEqual({
      type: 'config',
      data: {
        language_code: 'en-IN',
        speaker: 'ishita',
        speech_sample_rate: 22050,
        output_audio_codec: 'mp3',
        min_buffer_size: 50,
        max_chunk_length: 150
      }
    });
    expect(mock.receivedFrames[1]).toEqual({
      type: 'text',
      data: { text: 'Hello 146 rupees.' }
    });
    expect(mock.receivedFrames[2]).toEqual({ type: 'flush' });

    expect(res.mime).toBe('audio/mpeg');
    expect(Buffer.from(res.audio_b64, 'base64').toString('utf8')).toBe('MP3_CHUNK_1_MP3_CHUNK_2');
  });

  it('emits state before sentence events when streaming LLM deltas into SarvamTTSWsClient', async () => {
    const mock = await startMockSarvamWs();
    const wsClient = new SarvamTTSWsClient({
      apiKey: 'test-key',
      wsUrl: mock.wsUrl,
      model: 'bulbul:v3',
      speaker: 'ishita'
    });

    const llmAdapter: LLMAdapter = {
      name: 'mock-streaming',
      modelId: 'mock',
      async *generateStream(): AsyncIterable<LLMStreamEvent> {
        yield { type: 'text_delta', text: 'I added 1.5 kg rice. ' };
        yield { type: 'text_delta', text: 'Total is ₹146.' };
        yield { type: 'done' };
      }
    };

    const events: Array<{ type: string; data: any }> = [];
    await processTurn(
      {
        turn_id: 'ws-tts-1',
        text: 'Add rice',
        state: {},
        messages: []
      },
      {
        onState: (d) => events.push({ type: 'state', data: d }),
        onSentence: (d) => events.push({ type: 'sentence', data: d }),
        onDone: (d) => events.push({ type: 'done', data: d })
      },
      {
        llmAdapterOverride: llmAdapter,
        ttsWsClientOverride: wsClient
      }
    );

    const types = events.map((e) => e.type);
    const stateIdx = types.indexOf('state');
    const firstSentenceIdx = types.indexOf('sentence');
    expect(stateIdx).toBeGreaterThanOrEqual(0);
    expect(firstSentenceIdx).toBeGreaterThan(stateIdx);

    const sentences = events.filter((e) => e.type === 'sentence').map((e) => e.data);
    expect(sentences.length).toBe(2);
    expect(sentences[0].mime).toBe('audio/mpeg');
    expect(sentences[0].text).toBe('I added 1.5 kg rice.');
    expect(sentences[0].normalized_text).toBe('I added 1.5 kilograms rice.');
    expect(sentences[1].text).toBe('Total is ₹146.');
    expect(sentences[1].normalized_text).toBe('Total is 146 rupees.');
  });

  it('automatically falls back to REST TTSAdapter if SarvamTTSWsClient fails', async () => {
    const mock = await startMockSarvamWs({ failOnText: true });
    const wsClient = new SarvamTTSWsClient({
      apiKey: 'test-key',
      wsUrl: mock.wsUrl,
      model: 'bulbul:v3',
      speaker: 'ishita'
    });

    const llmAdapter: LLMAdapter = {
      name: 'mock-fallback',
      modelId: 'mock',
      async *generateStream(): AsyncIterable<LLMStreamEvent> {
        yield { type: 'text_delta', text: 'Your cart has 1 item.' };
        yield { type: 'done' };
      }
    };

    const sentences: any[] = [];
    await processTurn(
      {
        turn_id: 'ws-tts-fallback-1',
        text: 'View cart',
        state: {},
        messages: []
      },
      {
        onSentence: (d) => sentences.push(d)
      },
      {
        llmAdapterOverride: llmAdapter,
        ttsWsClientOverride: wsClient,
        ttsAdapterOverride: new MockTTSAdapter()
      }
    );

    expect(sentences.length).toBe(1);
    expect(sentences[0].mime).toBe('audio/wav');
    expect(sentences[0].audio_b64.length).toBeGreaterThan(0);
  });
});
