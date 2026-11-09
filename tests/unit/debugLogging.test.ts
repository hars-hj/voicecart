import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { runToolLoop } from '../../src/core/llmLoop';
import { processTurn } from '../../src/core/orchestrator';
import { MockLLMAdapter } from '../../src/adapters/llm/mock';
import { MockTTSAdapter } from '../../src/adapters/tts/mock';
import { MockSTTAdapter } from '../../src/adapters/stt/mock';
import { ShoppingState } from '../../src/types';
import { computeScriptLetterRatios } from '../../src/util/telugu';

describe('DEBUG_LLM_INPUT Logging & Script Letter Ratios', () => {
  const originalEnv = process.env.DEBUG_LLM_INPUT;
  let consoleLogSpy: any;

  beforeEach(() => {
    consoleLogSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
  });

  afterEach(() => {
    process.env.DEBUG_LLM_INPUT = originalEnv;
    consoleLogSpy.mockRestore();
  });

  it('computes accurate Telugu-script and Roman-letter ratios', () => {
    // Pure English
    const rEn = computeScriptLetterRatios('Hello world');
    expect(rEn.romanLetters).toBe(10);
    expect(rEn.teluguLetters).toBe(0);
    expect(rEn.teluguRatio).toBe(0);
    expect(rEn.romanRatio).toBe(1);

    // Pure Telugu
    const rTe = computeScriptLetterRatios('నమస్కారం');
    expect(rTe.teluguLetters).toBeGreaterThan(0);
    expect(rTe.romanLetters).toBe(0);
    expect(rTe.teluguRatio).toBe(1);
    expect(rTe.romanRatio).toBe(0);

    // Codemix
    const rMix = computeScriptLetterRatios('రెండు packets పాలు');
    expect(rMix.teluguLetters).toBeGreaterThan(0);
    expect(rMix.romanLetters).toBeGreaterThan(0);
    expect(rMix.teluguRatio).toBeGreaterThan(0);
    expect(rMix.romanRatio).toBeGreaterThan(0);
    expect(Number((rMix.teluguRatio + rMix.romanRatio).toFixed(3))).toBe(1);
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
        text: 'మేము బాస్మతి బియ్యం మరియు సోనా మసూరి బియ్యం కలిగి ఉన్నాము.'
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
      pending_order: null,
      last_user_language: 'te'
    };

    await processTurn(
      {
        turn_id: 'test-turn-debug',
        text: 'బియ్యం కావాలి',
        state: initialState,
        messages: [],
        settings: {
          architecture: 'codemix'
        }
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

    // 1. user_language and full CURRENT_STATE block
    const call1 = debugModelCallLogs[0];
    expect(call1.user_language).toBe('te');
    expect(call1.current_state).toBeDefined();
    expect(call1.current_state.user_language).toBe('te');
    expect(call1.current_state.cart).toBeDefined();

    // 2. Lines of system prompt mentioning language, Telugu, English, or user_language
    expect(Array.isArray(call1.system_prompt_language_lines)).toBe(true);
    expect(call1.system_prompt_language_lines.length).toBeGreaterThan(0);
    for (const line of call1.system_prompt_language_lines) {
      expect(/language|telugu|english|user_language/i.test(line)).toBe(true);
    }

    // 3. Every tool result sent to model in iteration 2 with name, name_te, aliases, aliases_te
    const call2 = debugModelCallLogs[1];
    expect(call2.tool_results_sent.length).toBe(1);
    expect(call2.tool_results_sent[0].tool_name).toBe('search_products');
    const products = call2.tool_results_sent[0].result.products;
    expect(Array.isArray(products)).toBe(true);
    expect(products.length).toBeGreaterThan(0);
    // Verified full visibility of fields without truncation
    expect(products[0]).toHaveProperty('name');
    expect(products[0]).toHaveProperty('name_te');
    expect(products[0]).toHaveProperty('aliases');
    expect(products[0]).toHaveProperty('aliases_te');

    // 4. Model's raw reply text, Telugu-script ratio, Roman-letter ratio
    expect(call2.raw_reply).toContain('బాస్మతి');
    expect(call2.telugu_letter_ratio).toBeGreaterThan(0.7);
    expect(call2.roman_letter_ratio).toBeLessThan(0.3);

    // TTS sentence logs
    expect(debugTtsLogs.length).toBeGreaterThan(0);
    for (const ttsLog of debugTtsLogs) {
      expect(ttsLog.text).toBeDefined();
      expect(typeof ttsLog.telugu_script_ratio).toBe('number');
      expect(['te-IN', 'en-IN']).toContain(ttsLog.language_code);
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
