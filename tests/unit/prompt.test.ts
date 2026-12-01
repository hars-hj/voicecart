import { describe, it, expect } from 'vitest';
import { createInitialState } from '../../src/core/state';
import { buildCurrentStateDict, buildTurnSystemPrompt, loadBaseSystemPrompt } from '../../src/core/prompt';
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

  it('appends compact JSON to the base prompt', () => {
    const state = createInitialState();
    const prompt = buildTurnSystemPrompt(state, defaultCatalog);
    expect(prompt).toContain('CURRENT_STATE: {');
    expect(prompt).toContain('"cart_total":0');
  });
});
