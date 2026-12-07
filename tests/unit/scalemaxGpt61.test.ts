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
    expect(capturedBody.reasoning_effort).toBeUndefined(); // 'none' is omitted
    expect(events.length).toBeGreaterThan(0);
    expect(events[0].text).toBe('Added 1 kg potato.');
  });
});
