import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { createLLMAdapter } from '../../src/adapters/llm/index';
import { OpenAICompatibleLLMAdapter } from '../../src/adapters/llm/openaiCompatible';

describe('ScaleMax gpt-6.1-terra Adapter', () => {
  const originalFetch = global.fetch;

  beforeEach(() => {
    vi.restoreAllMocks();
  });

  afterEach(() => {
    global.fetch = originalFetch;
  });

  it('creates an OpenAICompatibleLLMAdapter with model gpt-6.1-terra', () => {
    const adapter = createLLMAdapter('openai_compatible:gpt-6.1-terra');
    expect(adapter).toBeInstanceOf(OpenAICompatibleLLMAdapter);
    expect((adapter as OpenAICompatibleLLMAdapter).modelId).toBe('gpt-6.1-terra');
  });

  it('reads OPENAI_COMPATIBLE_API_KEY from environment', () => {
    const origKey = process.env.OPENAI_COMPATIBLE_API_KEY;

    try {
      process.env.OPENAI_COMPATIBLE_API_KEY = 'key_from_openai_compatible';

      const adapter = new OpenAICompatibleLLMAdapter({
        modelId: 'gpt-6.1-terra'
      });

      expect((adapter as any).apiKey).toBe('key_from_openai_compatible');
    } finally {
      process.env.OPENAI_COMPATIBLE_API_KEY = origKey;
    }
  });

  it('sends correct model gpt-6.1-terra in OpenAI chat completions payload', async () => {
    let capturedBody: any = null;

    global.fetch = vi.fn(async (_url: any, opts: any) => {
      capturedBody = JSON.parse(opts.body);
      const sseStream = new ReadableStream({
        start(controller) {
          const chunk = JSON.stringify({
            id: 'chatcmpl-test',
            object: 'chat.completion.chunk',
            choices: [{
              delta: { content: 'Added 1 kg potato.' },
              index: 0
            }]
          });
          controller.enqueue(new TextEncoder().encode(`data: ${chunk}\n\ndata: [DONE]\n\n`));
          controller.close();
        }
      });

      return {
        ok: true,
        status: 200,
        body: sseStream
      } as any;
    });

    const adapter = new OpenAICompatibleLLMAdapter({
      modelId: 'gpt-6.1-terra',
      apiKey: 'test-scalemax-key',
      reasoningEffort: 'none'
    });

    const events = [];
    for await (const ev of adapter.generateStream('System prompt', [{ role: 'user', content: 'Add potato' }], [])) {
      events.push(ev);
    }

    expect(capturedBody).not.toBeNull();
    expect(capturedBody.model).toBe('gpt-6.1-terra');
    expect(capturedBody.reasoning_effort).toBe('none');
    expect(events.length).toBeGreaterThan(0);
    expect(events[0].text).toBe('Added 1 kg potato.');
  });

  it('omits reasoning_effort when set to off and falls back on 400 if endpoint rejects reasoning_effort', async () => {
    const capturedBodies: any[] = [];

    global.fetch = vi.fn(async (_url: any, opts: any) => {
      const body = JSON.parse(opts.body);
      capturedBodies.push(body);
      if (capturedBodies.length === 2 && body.reasoning_effort === 'none') {
        return {
          ok: false,
          status: 400,
          text: async () => '{"error":"Unknown parameter: reasoning_effort"}'
        } as any;
      }
      const sseStream = new ReadableStream({
        start(controller) {
          const chunk = JSON.stringify({
            id: 'chatcmpl-test',
            object: 'chat.completion.chunk',
            choices: [{ delta: { content: 'OK' }, index: 0 }]
          });
          controller.enqueue(new TextEncoder().encode(`data: ${chunk}\n\ndata: [DONE]\n\n`));
          controller.close();
        }
      });
      return { ok: true, status: 200, body: sseStream } as any;
    });

    const offAdapter = new OpenAICompatibleLLMAdapter({
      modelId: 'gpt-6.1-terra',
      apiKey: 'test-scalemax-key',
      reasoningEffort: 'off'
    });
    for await (const _ev of offAdapter.generateStream('Sys', [{ role: 'user', content: 'Hi' }], [])) {
      // drain
    }
    expect(capturedBodies[0].reasoning_effort).toBeUndefined();

    const noneFallbackAdapter = new OpenAICompatibleLLMAdapter({
      modelId: 'gpt-6-luna',
      apiKey: 'test-scalemax-key',
      reasoningEffort: 'none'
    });
    const evs = [];
    for await (const ev of noneFallbackAdapter.generateStream('Sys', [{ role: 'user', content: 'Hi' }], [])) {
      evs.push(ev);
    }
    expect(capturedBodies[1].reasoning_effort).toBe('none');
    expect(capturedBodies[2].reasoning_effort).toBeUndefined();
    expect(evs[0].text).toBe('OK');
  });
});
