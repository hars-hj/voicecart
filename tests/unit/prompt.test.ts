import { describe, it, expect } from 'vitest';
import { createInitialState } from '../../src/core/state';
import {
  buildCurrentStateDict,
  buildStaticSystemPrompt,
  buildTurnSystemPrompt,
  formatUserTurnWithState,
  loadBaseSystemPrompt
} from '../../src/core/prompt';
import { processTurn } from '../../src/core/orchestrator';
import { MockLLMAdapter } from '../../src/adapters/llm/mock';
import { defaultCatalog } from '../../src/tools/catalog';

describe('Prompt & CURRENT_STATE Builder unit tests', () => {
  it('loads base system prompt correctly', () => {
    const en = loadBaseSystemPrompt();
    expect(en).toContain('You are a calm, professional voice shopping assistant');
    expect(en).toContain('CURRENT_STATE');
  });

  it('builds compact CURRENT_STATE dictionary with cart and budget', () => {
    const state = createInitialState();
    state.cart = { P001: 2 }; // 2x 320 = 640
    state.budget = 1000;
    state.preferences = { diet: 'vegetarian' };
    state.instructions = ['keep it brief'];

    const dict = buildCurrentStateDict(state, defaultCatalog, {
      profile: {
        name: 'Ravi',
        past_orders: [
          { id: 'ORD-1', items: [], total: 200 },
          { id: 'ORD-2', items: [], total: 300 }
        ]
      },
      interrupted: {
        heard_sentences: 1,
        total_sentences: 2
      }
    });

    expect(dict.cart_total).toBe(640);
    expect(dict.remaining_budget).toBe(360);
    expect(dict.preferences.diet).toBe('vegetarian');
    expect(dict.instructions).toContain('keep it brief');
    expect(dict.profile.name).toBe('Ravi');
    expect(dict.profile.past_orders).toHaveLength(2);
    expect(dict.interruption_note).toContain('The customer interrupted; only the first 1 of 2 sentences');
  });

  it('appends compact JSON to the base prompt via legacy helper', () => {
    const state = createInitialState();
    const prompt = buildTurnSystemPrompt(state, defaultCatalog);
    expect(prompt).toContain('CURRENT_STATE: {');
    expect(prompt).toContain('"cart_total":0');
  });

  it('formats user turn with CURRENT_STATE while keeping static system prompt invariant (ADR-002)', async () => {
    const capturedCalls: Array<{ systemPrompt: string; messages: any[] }> = [];
    const mockLlm = new MockLLMAdapter();
    mockLlm.setHandler((systemPrompt, messages) => {
      capturedCalls.push({ systemPrompt, messages });
      return [
        { type: 'text_delta', text: 'Okay.' },
        { type: 'done' }
      ];
    });

    const state1 = createInitialState();
    state1.cart = { P001: 1 };
    state1.budget = 500;

    const state2 = createInitialState();
    state2.cart = { P001: 2 };
    state2.budget = 1000;

    await processTurn(
      { turn_id: 't1', text: 'What is in my cart?', state: state1, no_audio_reply: true },
      {},
      { llmAdapterOverride: mockLlm }
    );
    await processTurn(
      { turn_id: 't2', text: 'What about now?', state: state2, no_audio_reply: true },
      {},
      { llmAdapterOverride: mockLlm }
    );

    expect(capturedCalls).toHaveLength(2);
    expect(capturedCalls[0].systemPrompt).toBe(buildStaticSystemPrompt());
    expect(capturedCalls[1].systemPrompt).toBe(capturedCalls[0].systemPrompt);
    expect(capturedCalls[0].systemPrompt).not.toContain('"cart_total":');

    const lastMsg1 = capturedCalls[0].messages[capturedCalls[0].messages.length - 1];
    const lastMsg2 = capturedCalls[1].messages[capturedCalls[1].messages.length - 1];
    expect(lastMsg1.role).toBe('user');
    expect(lastMsg1.content).toContain('CURRENT_STATE: {');
    expect(lastMsg1.content).toContain('"cart_total":320');
    expect(lastMsg1.content).toContain('Customer: What is in my cart?');
    expect(lastMsg2.content).toContain('"cart_total":640');

    const formatted = formatUserTurnWithState('Hello', state1, defaultCatalog);
    expect(formatted).toContain('CURRENT_STATE: {');
    expect(formatted).toContain('\n\nCustomer: Hello');
  });
});
