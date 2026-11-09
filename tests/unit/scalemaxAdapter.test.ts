import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { ScaleMaxLLMAdapter } from '../../src/adapters/llm/scalemax';
import { createLLMAdapter } from '../../src/adapters/llm';
import { config } from '../../src/config';

describe('ScaleMax Gemini 3.8 Flash Adapter unit tests', () => {
  const originalFetch = global.fetch;

  afterEach(() => {
    global.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  it('initializes with gemini-3.8-flash and reasoning_effort=low by default', () => {
    const adapter = new ScaleMaxLLMAdapter({ apiKey: 'sm-test-key' });
    expect(adapter.name).toBe('scalemax');
    expect(adapter.modelId).toBe('gemini-3.8-flash');
  });

  it('converts tools to OpenAI function calling format', () => {
    const adapter = new ScaleMaxLLMAdapter({ apiKey: 'sm-test-key' });
    const tools = [
      {
        name: 'search_products',
        description: 'Search catalog',
        parameters: {
          type: 'object',
          properties: { query: { type: 'string' } },
          required: ['query']
        }
      }
    ];

    const converted = (adapter as any).convertTools(tools);
    expect(converted).toEqual([
      {
        type: 'function',
        function: {
          name: 'search_products',
          description: 'Search catalog',
          parameters: {
            type: 'object',
            properties: { query: { type: 'string' } },
            required: ['query']
          }
        }
      }
    ]);
  });

  it('converts system prompt, user, assistant tool calls, and tool outputs', () => {
    const adapter = new ScaleMaxLLMAdapter({ apiKey: 'sm-test-key' });
    const messages = [
      { role: 'user' as const, content: 'I want milk' },
      {
        role: 'assistant' as const,
        content: '',
        tool_calls: [
          {
            id: 'call_1',
            type: 'function' as const,
            function: { name: 'search_products', arguments: { query: 'milk' } }
          }
        ]
      },
      {
        role: 'tool' as const,
        tool_call_id: 'call_1',
        content: JSON.stringify({ status: 'success', products: ['P013'] })
      }
    ];

    const converted = (adapter as any).convertMessages('You are a shopping assistant.', messages);
    expect(converted).toHaveLength(4);
    expect(converted[0]).toEqual({ role: 'system', content: 'You are a shopping assistant.' });
    expect(converted[1]).toEqual({ role: 'user', content: 'I want milk' });
    expect(converted[2].role).toBe('assistant');
    expect(converted[2].tool_calls[0].function.name).toBe('search_products');
    expect(converted[3]).toEqual({
      role: 'tool',
      tool_call_id: 'call_1',
      content: JSON.stringify({ status: 'success', products: ['P013'] })
    });
  });

  it('streams text deltas, usage, and completes successfully', async () => {
    const ssePayload = [
      'data: {"choices": [{"delta": {"content": "Hello! "}}]}\n\n',
      'data: {"choices": [{"delta": {"content": "How can I help you?"}}]}\n\n',
      'data: {"usage": {"prompt_tokens": 15, "completion_tokens": 8}}\n\n',
      'data: [DONE]\n\n'
    ].join('');

    const encoder = new TextEncoder();
    const stream = new ReadableStream({
      start(controller) {
        controller.enqueue(encoder.encode(ssePayload));
        controller.close();
      }
    });

    global.fetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      body: stream
    });

    const adapter = new ScaleMaxLLMAdapter({ apiKey: 'sm-test-key' });
    const events: any[] = [];
    for await (const ev of adapter.generateStream('System prompt', [{ role: 'user', content: 'Hello' }], [])) {
      events.push(ev);
    }

    expect(events).toEqual([
      { type: 'text_delta', text: 'Hello! ' },
      { type: 'text_delta', text: 'How can I help you?' },
      { type: 'usage', input_tokens: 15, output_tokens: 8 },
      { type: 'done' }
    ]);

    // Verify request payload had reasoning_effort: 'low'
    const fetchCall = (global.fetch as any).mock.calls[0];
    const body = JSON.parse(fetchCall[1].body);
    expect(body.model).toBe('gemini-3.8-flash');
    expect(body.reasoning_effort).toBe('low');
    expect(body.stream).toBe(true);
  });

  it('accumulates split streaming tool call arguments and emits tool_call event', async () => {
    const ssePayload = [
      'data: {"choices": [{"delta": {"tool_calls": [{"index": 0, "id": "call_add_1", "function": {"name": "add_to_cart", "arguments": "{\\"product_id\\": \\"P013\\""}}]}}]}\n\n',
      'data: {"choices": [{"delta": {"tool_calls": [{"index": 0, "function": {"arguments": ", \\"quantity\\": 2}"}}]}}]}\n\n',
      'data: [DONE]\n\n'
    ].join('');

    const encoder = new TextEncoder();
    const stream = new ReadableStream({
      start(controller) {
        controller.enqueue(encoder.encode(ssePayload));
        controller.close();
      }
    });

    global.fetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      body: stream
    });

    const adapter = new ScaleMaxLLMAdapter({ apiKey: 'sm-test-key' });
    const events: any[] = [];
    for await (const ev of adapter.generateStream('System', [{ role: 'user', content: 'Add milk' }], [{ name: 'add_to_cart' }])) {
      events.push(ev);
    }

    const toolEvents = events.filter((e) => e.type === 'tool_call');
    expect(toolEvents).toHaveLength(1);
    expect(toolEvents[0]).toEqual({
      type: 'tool_call',
      tool_call_id: 'call_add_1',
      tool_name: 'add_to_cart',
      tool_args: { product_id: 'P013', quantity: 2 }
    });
  });

  it('automatically falls back to /token/v1 when /v1 returns 401', async () => {
    const ssePayload = 'data: {"choices": [{"delta": {"content": "Token budget success!"}}]}\n\ndata: [DONE]\n\n';
    const encoder = new TextEncoder();

    const fetchMock = vi.fn()
      .mockResolvedValueOnce({
        ok: false,
        status: 401,
        text: () => Promise.resolve('Invalid credit key, please use token endpoint')
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        body: new ReadableStream({
          start(controller) {
            controller.enqueue(encoder.encode(ssePayload));
            controller.close();
          }
        })
      });

    global.fetch = fetchMock;

    const adapter = new ScaleMaxLLMAdapter({
      apiKey: 'sm-token-key-abc',
      baseUrl: 'https://api.scalemax.pro/v1'
    });

    const events: any[] = [];
    for await (const ev of adapter.generateStream('System', [{ role: 'user', content: 'Hi' }], [])) {
      events.push(ev);
    }

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.calls[0][0]).toBe('https://api.scalemax.pro/v1/chat/completions');
    expect(fetchMock.mock.calls[1][0]).toBe('https://api.scalemax.pro/token/v1/chat/completions');
    expect(events.some((e) => e.type === 'text_delta' && e.text === 'Token budget success!')).toBe(true);
  });

  it('factory createLLMAdapter correctly instantiates ScaleMaxLLMAdapter for gemini-3.8-flash and scalemax profiles', () => {
    const adapter1 = createLLMAdapter('gemini-3.8-flash');
    expect(adapter1.name).toBe('scalemax');
    expect(adapter1.modelId).toBe('gemini-3.8-flash');

    const adapter2 = createLLMAdapter('gemini_scalemax');
    expect(adapter2.name).toBe('scalemax');

    const adapter3 = createLLMAdapter('scalemax');
    expect(adapter3.name).toBe('scalemax');
  });
});
