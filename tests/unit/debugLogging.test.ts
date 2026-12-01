import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { processTurn } from '../../src/core/orchestrator';
import { MockLLMAdapter } from '../../src/adapters/llm/mock';
import { MockTTSAdapter } from '../../src/adapters/tts/mock';
import { MockSTTAdapter } from '../../src/adapters/stt/mock';
import { ShoppingState } from '../../src/types';

describe('DEBUG_LLM_INPUT Logging', () => {
  const originalEnv = process.env.DEBUG_LLM_INPUT;
  let consoleLogSpy: any;

  beforeEach(() => {
    consoleLogSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
  });

  afterEach(() => {
    process.env.DEBUG_LLM_INPUT = originalEnv;
    consoleLogSpy.mockRestore();
  });

  it('outputs debug JSON lines for model calls and TTS sentences when DEBUG_LLM_INPUT=1', async () => {
    process.env.DEBUG_LLM_INPUT = '1';

    const mockAdapter = new MockLLMAdapter([
      {
        toolCalls: [
          {
            name: 'search_products',
            args: { query: 'rice' }
          }
        ]
      },
      {
        text: 'We have Basmati rice and Sona Masoori rice.'
      }
    ]);

    const mockTTS = new MockTTSAdapter();
    const mockSTT = new MockSTTAdapter();

    const initialState: ShoppingState = {
      cart: {},
      budget: null,
      preferences: {},
      instructions: [],
      last_shown: [],
      pending_order: null
    };

    await processTurn(
      {
        turn_id: 'test-turn-debug',
        text: 'I want rice',
        state: initialState,
        messages: []
      },
      {},
      {
        llmAdapterOverride: mockAdapter,
        ttsAdapterOverride: mockTTS,
        sttAdapterOverride: mockSTT
      }
    );

    const loggedLines = consoleLogSpy.mock.calls.map((call: any[]) => call[0]);

    // Parse JSON lines emitted
    const debugModelCallLogs = loggedLines
      .filter((l: string) => typeof l === 'string' && l.includes('"debug_type":"llm_model_call"'))
      .map((l: string) => JSON.parse(l));

    const debugTtsLogs = loggedLines
      .filter((l: string) => typeof l === 'string' && l.includes('"debug_type":"tts_sentence"'))
      .map((l: string) => JSON.parse(l));

    // Must have logged both model calls (iteration 1 and 2)
    expect(debugModelCallLogs.length).toBe(2);

    // 1. Full CURRENT_STATE block
    const call1 = debugModelCallLogs[0];
    expect(call1.current_state).toBeDefined();
    expect(call1.current_state.cart).toBeDefined();

    // 2. Every tool result sent to model in iteration 2
    const call2 = debugModelCallLogs[1];
    expect(call2.tool_results_sent.length).toBe(1);
    expect(call2.tool_results_sent[0].tool_name).toBe('search_products');
    const products = call2.tool_results_sent[0].result.products;
    expect(Array.isArray(products)).toBe(true);
    expect(products.length).toBeGreaterThan(0);
    expect(products[0]).toHaveProperty('name');

    // 3. Model's raw reply text
    expect(call2.raw_reply).toContain('Basmati');

    // TTS sentence logs
    expect(debugTtsLogs.length).toBeGreaterThan(0);
    for (const ttsLog of debugTtsLogs) {
      expect(ttsLog.text).toBeDefined();
      expect(ttsLog.language_code).toBe('en-IN');
      expect(ttsLog.speaker).toBeDefined();
    }
  });

  it('does NOT output debug JSON lines when DEBUG_LLM_INPUT is not set', async () => {
    delete process.env.DEBUG_LLM_INPUT;

    const mockAdapter = new MockLLMAdapter({
      turns: [{ text: 'Hello, how can I help you today?' }]
    });

    await processTurn(
      {
        turn_id: 'test-turn-no-debug',
        text: 'hello',
        state: { cart: {}, budget: null, preferences: {}, instructions: [], last_shown: [], pending_order: null },
        messages: [],
        no_audio_reply: true
      },
      {},
      { llmAdapterOverride: mockAdapter }
    );

    const loggedLines = consoleLogSpy.mock.calls.map((call: any[]) => call[0]);
    const debugLogs = loggedLines.filter((l: string) => typeof l === 'string' && (l.includes('"debug_type":"llm_model_call"') || l.includes('"debug_type":"tts_sentence"')));
    expect(debugLogs.length).toBe(0);
  });
});
