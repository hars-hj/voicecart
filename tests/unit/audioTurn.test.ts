import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { EventEmitter } from 'events';
import { turnRouter, setTestAdapterOverride, setTestSttAdapterOverride, setTestTtsAdapterOverride } from '../../src/api/turn';
import { MockLLMAdapter } from '../../src/adapters/llm/mock';
import { MockSTTAdapter } from '../../src/adapters/stt/mock';
import { MockTTSAdapter } from '../../src/adapters/tts/mock';

function createMockRes() {
  const emitter = new EventEmitter();
  const res: any = Object.assign(emitter, {
    statusCode: 200,
    headers: {} as Record<string, string>,
    chunks: [] as string[],
    headersSent: false,
    headersFlushed: false,
    status(code: number) {
      this.statusCode = code;
      return this;
    },
    json(data: any) {
      this.body = data;
      this.emit('finish');
      return this;
    },
    writeHead(code: number, headers: Record<string, string>) {
      this.statusCode = code;
      this.headers = { ...this.headers, ...headers };
      return this;
    },
    flushHeaders() {
      this.headersFlushed = true;
    },
    write(chunk: string) {
      this.chunks.push(chunk);
      this.emit('data', chunk);
      return true;
    },
    end(chunk?: string) {
      if (chunk) this.chunks.push(chunk);
      this.emit('finish');
      this.emit('close');
      return this;
    }
  });
  return res;
}

function parseSSEEvents(chunks: string[]): Array<{ event: string; data: any }> {
  const fullText = chunks.join('');
  const events: Array<{ event: string; data: any }> = [];
  const blocks = fullText.split('\n\n');

  for (const block of blocks) {
    const lines = block.split('\n');
    let eventName = '';
    let dataStr = '';

    for (const line of lines) {
      if (line.startsWith('event: ')) {
        eventName = line.slice(7).trim();
      } else if (line.startsWith('data: ')) {
        dataStr = line.slice(6).trim();
      }
    }

    if (eventName && dataStr) {
      try {
        events.push({ event: eventName, data: JSON.parse(dataStr) });
      } catch (e) {
        events.push({ event: eventName, data: dataStr });
      }
    }
  }

  return events;
}

describe('Audio Turn & Concurrent TTS Integration unit tests', () => {
  let mockLlm: MockLLMAdapter;
  let mockStt: MockSTTAdapter;
  let mockTts: MockTTSAdapter;

  beforeEach(() => {
    mockLlm = new MockLLMAdapter();
    mockStt = new MockSTTAdapter();
    mockTts = new MockTTSAdapter();

    setTestAdapterOverride(mockLlm);
    setTestSttAdapterOverride(mockStt);
    setTestTtsAdapterOverride(mockTts);
  });

  afterEach(() => {
    setTestAdapterOverride(null);
    setTestSttAdapterOverride(null);
    setTestTtsAdapterOverride(null);
  });

  it('transcribes uploaded audio and streams audio sentence events', async () => {
    // 1. Program STT transcript
    mockStt.setScriptedTranscripts(['Add two kg sugar']);

    // 2. Program LLM: calls add_to_cart for Sugar (P017: 48) x 2 = 96, then replies
    mockLlm.scriptResponse(undefined, [
      { name: 'add_to_cart', args: { product_id: 'P017', quantity: 2 } }
    ]);
    mockLlm.scriptResponse('Added two kg sugar to your cart. Total is 96 rupees.');

    const req: any = new EventEmitter();
    req.method = 'POST';
    req.url = '/api/turn';
    req.headers = {};
    req.body = {
      turn_id: 'turn_audio_1',
      no_audio_reply: false // audio requested!
    };
    req.files = {
      audio: [
        {
          fieldname: 'audio',
          originalname: 'input.wav',
          buffer: Buffer.from('RIFF_MOCK_AUDIO_DATA')
        }
      ]
    };

    const res = createMockRes();
    const route = turnRouter.stack.find((s: any) => s.route && s.route.path === '/api/turn')!;
    await route.route.stack[route.route.stack.length - 1].handle(req, res);

    expect(res.statusCode).toBe(200);
    const events = parseSSEEvents(res.chunks);
    const eventNames = events.map((e) => e.event);

    expect(eventNames).toContain('transcript');
    expect(eventNames).toContain('state');
    expect(eventNames).toContain('sentence');
    expect(eventNames).toContain('done');

    // Transcript check
    const transcriptEv = events.find((e) => e.event === 'transcript')!;
    expect(transcriptEv.data.text).toBe('Add two kg sugar');
    expect(transcriptEv.data).not.toHaveProperty('user_language');

    // State check
    const stateEv = events.find((e) => e.event === 'state')!;
    expect(stateEv.data.cart_total).toBe(96);
    expect(stateEv.data.cart_lines).toHaveLength(1);

    // Sentence event check: audio_b64 must be populated with valid audio!
    const sentenceEvs = events.filter((e) => e.event === 'sentence');
    expect(sentenceEvs.length).toBeGreaterThan(0);
    for (const sev of sentenceEvs) {
      expect(sev.data.audio_b64).toBeTruthy();
      expect(sev.data.mime).toBe('audio/wav');
    }

    // Metrics check
    const doneEv = events.find((e) => e.event === 'done')!;
    expect(doneEv.data.metrics).toBeDefined();
    expect(doneEv.data.metrics.llm_calls).toHaveLength(2);
  });

  it('rejects empty or unintelligible audio with didnt_catch without calling LLM', async () => {
    // STT returns empty string / single character
    mockStt.setScriptedTranscripts(['.']);

    const req: any = new EventEmitter();
    req.method = 'POST';
    req.url = '/api/turn';
    req.headers = {};
    req.body = {
      turn_id: 'turn_audio_empty',
      no_audio_reply: false
    };
    req.files = {
      audio: [
        {
          fieldname: 'audio',
          buffer: Buffer.from('RIFF_EMPTY_WAV')
        }
      ]
    };

    const res = createMockRes();
    const route = turnRouter.stack.find((s: any) => s.route && s.route.path === '/api/turn')!;
    await route.route.stack[route.route.stack.length - 1].handle(req, res);

    const events = parseSSEEvents(res.chunks);
    const errorEv = events.find((e) => e.event === 'error');

    expect(errorEv).toBeDefined();
    expect(errorEv?.data.code).toBe('empty_transcript');
    expect(errorEv?.data.spoken_key).toBe('didnt_catch');

    // Verify LLM was NOT called
    const stateEv = events.find((e) => e.event === 'state');
    expect(stateEv).toBeUndefined();
  });

  it('concurrently synthesizes multi-sentence replies in sequential order', async () => {
    mockLlm.scriptResponse(
      'First sentence is here. Second sentence comes next. Third sentence is this.'
    );

    const req: any = new EventEmitter();
    req.method = 'POST';
    req.url = '/api/turn';
    req.headers = {};
    req.body = {
      turn_id: 'turn_multi_sentence',
      text: 'Show me options',
      no_audio_reply: false
    };

    const res = createMockRes();
    const route = turnRouter.stack.find((s: any) => s.route && s.route.path === '/api/turn')!;
    await route.route.stack[route.route.stack.length - 1].handle(req, res);

    const events = parseSSEEvents(res.chunks);
    const sentenceEvs = events.filter((e) => e.event === 'sentence');

    expect(sentenceEvs.length).toBeGreaterThan(1);
    // Sentences must arrive in index order 0, 1, 2...
    for (let i = 0; i < sentenceEvs.length; i++) {
      expect(sentenceEvs[i].data.index).toBe(i);
      expect(sentenceEvs[i].data.audio_b64).toBeTruthy();
    }
  });

  it('falls back to empty audio if TTS permanently fails, keeping text intact', async () => {
    // Configure mock TTS to fail permanently (fail count = 5)
    mockTts.setFailCount(5);

    mockLlm.scriptResponse('This text should still appear even if TTS fails.');

    const req: any = new EventEmitter();
    req.body = {
      turn_id: 'turn_tts_fail',
      text: 'Hello',
      no_audio_reply: false
    };

    const res = createMockRes();
    const route = turnRouter.stack.find((s: any) => s.route && s.route.path === '/api/turn')!;
    await route.route.stack[route.route.stack.length - 1].handle(req, res);

    const events = parseSSEEvents(res.chunks);
    const sentenceEv = events.find((e) => e.event === 'sentence')!;

    expect(sentenceEv).toBeDefined();
    expect(sentenceEv.data.text).toBe('This text should still appear even if TTS fails.');
    expect(sentenceEv.data.audio_b64).toBe(''); // Empty fallback audio
  });
});
