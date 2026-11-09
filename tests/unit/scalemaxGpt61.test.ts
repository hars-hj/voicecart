import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { createLLMAdapter } from '../../src/adapters/llm/index';
import { ScaleMaxLLMAdapter } from '../../src/adapters/llm/scalemax';

describe('ScaleMax gpt-6.1-terra Adapter', () => {
  const originalFetch = global.fetch;

  beforeEach(() => {
    vi.restoreAllMocks();
  });

  afterEach(() => {
    global.fetch = originalFetch;
  });

  it('creates a ScaleMaxLLMAdapter with model gpt-6.1-terra', () => {
    const adapter = createLLMAdapter('gpt-6.1-terra');
    expect(adapter).toBeInstanceOf(ScaleMaxLLMAdapter);
    expect((adapter as ScaleMaxLLMAdapter).modelId).toBe('gpt-6.1-terra');
  });

  it('prioritizes SCALEMAX_APIKEY_gptmodels for gpt-6.1-terra', () => {
    const origGptKey = process.env.SCALEMAX_APIKEY_gptmodels;
    const origStdKey = process.env.SCALEMAX_APIKEY;

    try {
      process.env.SCALEMAX_APIKEY_gptmodels = 'key_from_gptmodels';
      process.env.SCALEMAX_APIKEY = 'key_standard';

      const adapter = new ScaleMaxLLMAdapter({
        modelId: 'gpt-6.1-terra'
      });

      expect((adapter as any).apiKey).toBe('key_from_gptmodels');
    } finally {
      process.env.SCALEMAX_APIKEY_gptmodels = origGptKey;
      process.env.SCALEMAX_APIKEY = origStdKey;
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

    const adapter = new ScaleMaxLLMAdapter({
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
