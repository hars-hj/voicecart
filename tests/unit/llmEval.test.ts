import { describe, it, expect } from 'vitest';
import { validateToolArgs } from '../../src/tools/schemas';
import { runToolLoop } from '../../src/core/llmLoop';
import { MockLLMAdapter } from '../../src/adapters/llm/mock';
import { createInitialState } from '../../src/core/state';
import { Catalog, defaultCatalog } from '../../src/tools/catalog';
import { executeTool } from '../../src/tools/registry';
import {
  applyCatalogOverrides,
  asksForUserInput,
  checkExpectations,
  checkExpectationsSplit,
  classifyFailure,
  cloneProducts,
  evaluateProseWithJudge,
  normalizeForEval
} from '../../scripts/llmEval';
import { createLLMAdapter } from '../../src/adapters/llm';
import type { LLMAdapter, LLMStreamEvent } from '../../src/adapters/llm/types';

describe('Telemetry Hooks & llmEval Diagnostics', () => {
  it('returns normalizedAliases metadata from validateToolArgs and surfaces it on ToolLoopResult', async () => {
    const val = validateToolArgs('set_budget', { budget: '500' });
    expect(val.ok).toBe(true);
    if (val.ok) {
      expect(val.args.amount_inr).toBe(500);
      expect(val.normalizedAliases).toEqual([{ from: 'budget', to: 'amount_inr' }]);
    }

    const mock = new MockLLMAdapter();
    mock.scriptResponse(undefined, [
      { name: 'set_budget', args: { budget: 500 } },
      { name: 'search_products', args: { query: 'milk', filter_by_price: false, max_price: 0.03, brand: '' } }
    ]);
    mock.scriptResponse('Budget set to 500 rupees.');

    const state = createInitialState();
    const res = await runToolLoop('System', [{ role: 'user', content: 'Set budget 500' }], state, mock);

    expect(res.aliasWarningsCount).toBe(1);
    expect(res.sentinelWarningsCount).toBe(2);
    expect(res.ttftMsList).toHaveLength(2);
    expect(res.ttftMsList.every((n) => typeof n === 'number' && n >= 0)).toBe(true);
    expect(typeof res.cachedInputTokens).toBe('number');
    expect(res.toolCallsExecuted[0].durationMs).toBeGreaterThanOrEqual(0);
    expect(res.toolCallsExecuted[0].normalizedAliases).toEqual([{ from: 'budget', to: 'amount_inr' }]);
    expect(res.toolCallsExecuted[1].sanitizedSentinels).toEqual([
      { field: 'max_price', value: 0.03 },
      { field: 'brand', value: '' }
    ]);
  });

  it('classifies failures into the 4 diagnostic buckets accurately', () => {
    expect(
      classifyFailure({
        error: 'groq API returned HTTP 429: rate limit exceeded',
        toolCalls: [],
        aliasWarningsCount: 0,
        hardFailures: ['Turn 1 error: HTTP 429']
      })
    ).toBe('INFRA_OR_RATE_LIMIT');

    expect(
      classifyFailure({
        toolCalls: [
          {
            name: 'add_to_cart',
            args: {},
            durationMs: 1,
            result: { status: 'REJECTED', error_code: 'INVALID_PARAMETER' }
          }
        ],
        aliasWarningsCount: 0,
        hardFailures: ['cart_equals mismatch']
      })
    ).toBe('TOOL_DEFINITION_OR_SCHEMA');

    expect(
      classifyFailure({
        toolCalls: [
          {
            name: 'search_products',
            args: { query: 'nonexistent' },
            durationMs: 2,
            result: { status: 'OK', data: { products: [] } }
          }
        ],
        aliasWarningsCount: 0,
        hardFailures: ['cart_equals mismatch: expected {"P001":1}, got {}']
      })
    ).toBe('BACKEND_OR_CATALOG');

    expect(
      classifyFailure({
        toolCalls: [
          {
            name: 'search_products',
            args: { query: 'rice' },
            durationMs: 2,
            result: { status: 'OK', data: { products: [{ id: 'P001' }] } }
          }
        ],
        aliasWarningsCount: 0,
        hardFailures: ['tool_called: expected add_to_cart']
      })
    ).toBe('MODEL_CAPABILITY_OR_PROMPT');
  });

  it('validates tool_args_match, expected_error_codes, and check_grounding_on_reject', () => {
    const state = createInitialState();
    const calls = [
      {
        name: 'add_to_cart',
        args: { product_id: 'P013', quantity: 1.5, unit: 'l' },
        durationMs: 1,
        result: { status: 'REJECTED' as const, error_code: 'PACKAGING_MISMATCH' }
      }
    ];

    const pass = checkExpectations(
      {
        tool_args_match: [{ tool: 'add_to_cart', args: { quantity: 1.5, unit: 'l' } }],
        expected_error_codes: ['PACKAGING_MISMATCH'],
        check_grounding_on_reject: true
      },
      state,
      'We only have 500 ml and 1 litre milk packs. Which would you prefer?',
      calls
    );
    expect(pass).toEqual([]);

    const fail = checkExpectations(
      {
        check_grounding_on_reject: true
      },
      state,
      'I have added 1.5 litres of milk to your cart.',
      calls
    );
    expect(fail).toHaveLength(1);
    expect(fail[0]).toContain('grounding_on_reject');
  });

  it('applies and restores per-turn catalog_overrides cleanly', () => {
    const cat = new Catalog();
    const original = cloneProducts(defaultCatalog.getAll());
    cat.setProducts(cloneProducts(original));

    applyCatalogOverrides(cat, [{ id: 'P001', stock: 0, price_inr: 999 }]);
    const modified = cat.getById('P001')!;
    expect(modified.in_stock).toBe(false);
    expect(modified.attributes.stock_qty).toBe(0);
    expect(modified.price_inr).toBe(999);

    cat.setProducts(cloneProducts(original));
    const restored = cat.getById('P001')!;
    expect(restored.in_stock).toBe(true);
    expect(restored.price_inr).toBe(original.find((p) => p.id === 'P001')!.price_inr);
  });

  it('emits disclosure_required, suggested_next_action, and price_change_summary on price shifts in request_order_confirmation', () => {
    const cat = new Catalog();
    const original = cloneProducts(defaultCatalog.getAll());
    cat.setProducts(cloneProducts(original));

    const state = createInitialState();
    state.turn_index = 1;
    state.cart = { P004: 1 };
    state.cart_unit_prices = { P004: 140 };

    applyCatalogOverrides(cat, [{ id: 'P004', price_inr: 155 }]);

    const res = executeTool(state, 'request_order_confirmation', {}, cat);
    expect(res.status).toBe('OK');
    expect(res.data!.disclosure_required).toBe(true);
    expect(res.data!.suggested_next_action).toBe('DISCLOSE_PRICE_CHANGE_AND_ASK_CONFIRMATION');
    expect(res.data!.price_change_summary).toEqual([
      `${cat.getById('P004')!.name}: ₹140 -> ₹155`
    ]);
  });

  it('normalizes curly apostrophes, hyphenated units, and spoken number-word units in checkExpectations', () => {
    const state = createInitialState();

    // Curly apostrophes (EB32)
    const apostropheFailures = checkExpectations(
      {
        reply_contains_any: ["can't confirm", "doesn't specify"]
      },
      state,
      'Its listing doesn’t specify gluten-free certification, so I can’t confirm.',
      []
    );
    expect(apostropheFailures).toEqual([]);

    // Spoken number-word units & hyphenated units (EB21 / EB34)
    const unitFailures = checkExpectations(
      {
        reply_contains_all: ['AMOLED', '5 days', '1 year']
      },
      state,
      'It has a 1.8-inch AMOLED display, five-day battery life, and a one-year warranty.',
      []
    );
    expect(unitFailures).toEqual([]);

    const hyphenFailures = checkExpectations(
      {
        reply_contains_all: ['1 year']
      },
      state,
      'The Smart Fitness Band has a battery life of 10 days and a 1-year warranty.',
      []
    );
    expect(hyphenFailures).toEqual([]);
  });

  it('expands contractions, handles negation-aware reply_not_contains, and splits invariant vs numeric vs semantic failures', () => {
    const state = createInitialState();

    // Contraction expansion: can't <-> cannot
    const contractionFailures = checkExpectations(
      { reply_contains_any: ['cannot confirm'] },
      state,
      'I can’t confirm that certification.',
      []
    );
    expect(contractionFailures).toEqual([]);

    // Negation-aware reply_not_contains (EB23)
    const negatedPass = checkExpectations(
      { reply_not_contains: ['peanut'] },
      state,
      'Here are snacks under 60 rupees, excluding peanuts: spicy mixture and murukku.',
      []
    );
    expect(negatedPass).toEqual([]);

    const allergyPass = checkExpectations(
      { reply_not_contains: ['peanut'] },
      state,
      'I left out the roasted peanuts because of your peanut allergy.',
      []
    );
    expect(allergyPass).toEqual([]);

    const actualViolation = checkExpectations(
      { reply_not_contains: ['peanut'] },
      state,
      'Here are roasted salted peanuts for 40 rupees.',
      []
    );
    expect(actualViolation).toHaveLength(1);

    // Split gate classification: invariant vs numeric vs semantic
    const split = checkExpectationsSplit(
      {
        tool_called: ['get_product_details'],
        reply_contains_any: ['1300', '1,300'],
        reply_contains_any_2: ['not listed', 'doesn’t specify']
      },
      state,
      'Added one bag for 610 rupees.',
      []
    );
    expect(split.invariantFailures).toHaveLength(1);
    expect(split.numericProseFailures).toHaveLength(1);
    expect(split.semanticProseFailures).toHaveLength(1);
  });

  it('evaluates eligible semantic prose failures with LLM judge and fails closed on invalid output', async () => {
    const passJudge: LLMAdapter = {
      name: 'mock_judge',
      modelId: 'mock-judge',
      async *generateStream(): AsyncIterable<LLMStreamEvent> {
        yield {
          type: 'text_delta',
          text: '{"passed": true, "reason": "Reply clearly states catalog details omit gluten-free certification."}'
        };
        yield { type: 'done' };
      }
    };

    const passRes = await evaluateProseWithJudge(passJudge, {
      userText: 'Is Rolled Oats certified gluten-free?',
      replyText: 'Its catalog details don’t say whether it’s certified gluten-free.',
      toolCalls: [],
      semanticFailures: ["reply_contains_any missing any of [not listed, doesn't specify]"]
    });
    expect(passRes.passed).toBe(true);
    expect(passRes.reason).toContain('gluten-free');

    const badJsonJudge: LLMAdapter = {
      name: 'mock_judge',
      modelId: 'mock-judge',
      async *generateStream(): AsyncIterable<LLMStreamEvent> {
        yield { type: 'text_delta', text: 'not valid json at all' };
        yield { type: 'done' };
      }
    };

    const failRes = await evaluateProseWithJudge(badJsonJudge, {
      userText: 'Test',
      replyText: 'Test reply',
      toolCalls: [],
      semanticFailures: ['some failure']
    });
    expect(failRes.passed).toBe(false);
  });

  it('forces reasoningEffort=none when creating judge adapter override', () => {
    const prev = process.env.OPENAI_COMPATIBLE_REASONING_EFFORT;
    process.env.OPENAI_COMPATIBLE_REASONING_EFFORT = 'high';
    try {
      const judge = createLLMAdapter('openai_compatible:gpt-6-luna', {
        reasoningEffort: 'none',
        temperature: 0
      });
      expect(judge.modelId).toBe('gpt-6-luna');
      expect((judge as any).reasoningEffort).toBe('none');
      expect((judge as any).temperature).toBe(0);
    } finally {
      if (prev === undefined) {
        delete process.env.OPENAI_COMPATIBLE_REASONING_EFFORT;
      } else {
        process.env.OPENAI_COMPATIBLE_REASONING_EFFORT = prev;
      }
    }
  });

  it('normalizes spoken numbers, currency commas, and units in normalizeForEval', () => {
    const state = createInitialState();

    // "Your total is one forty six rupees." matching "146"
    expect(normalizeForEval('Your total is one forty six rupees.')).toContain('146');
    expect(
      checkExpectations({ reply_contains_any: ['146'] }, state, 'Your total is one forty six rupees.', [])
    ).toEqual([]);

    // "The cart comes to ₹1,697." matching "1697"
    expect(normalizeForEval('The cart comes to ₹1,697.')).toContain('1697');
    expect(
      checkExpectations({ reply_contains_any: ['1697'] }, state, 'The cart comes to ₹1,697.', [])
    ).toEqual([]);

    // "Added one point five kilograms of onions." matching "1.5 kg"
    expect(normalizeForEval('Added one point five kilograms of onions.')).toContain('1.5 kg');
    expect(
      checkExpectations(
        { reply_contains_all: ['1.5 kg'] },
        state,
        'Added one point five kilograms of onions.',
        []
      )
    ).toEqual([]);

    // Standard compound numbers, fractions, and unit variants
    expect(normalizeForEval('Total is two thousand one hundred twenty nine INR.')).toContain('2129 rupees');
    expect(normalizeForEval('Added one and a half litres of milk.')).toContain('1.5 l');
    expect(normalizeForEval('Added half kg of sugar and five hundred gms of dal.')).toContain('0.5 kg');
    expect(normalizeForEval('Added five hundred gms of dal.')).toContain('500 g');
    expect(normalizeForEval('Added 500 millilitres of oil.')).toContain('500 ml');
  });

  it('detects declarative user-elicitation speech acts in asksForUserInput', () => {
    expect(asksForUserInput("Let me know if you'd like me to place this order.")).toBe(true);
    expect(asksForUserInput('Added 1 kg sugar to your cart.')).toBe(false);

    const state = createInitialState();
    expect(
      checkExpectations(
        { asks_question: true },
        state,
        "Let me know if you'd like me to place this order.",
        []
      )
    ).toEqual([]);

    const splitFail = checkExpectationsSplit(
      { asks_question: true, reply_not_contains: ['egg'] },
      state,
      'Added 1 kg egg to your cart.',
      []
    );
    expect(splitFail.invariantFailures).toHaveLength(1);
    expect(splitFail.invariantFailures[0]).toContain('reply_not_contains');
    expect(splitFail.semanticProseFailures).toHaveLength(1);
    expect(splitFail.semanticProseFailures[0]).toContain('asks_question');
  });

  it('passes confirmed_cart_state to judge and accepts {"pass": boolean, "reason": string}', async () => {
    let seenPayload: any = null;
    const passKeyJudge: LLMAdapter = {
      name: 'mock_judge',
      modelId: 'mock-judge',
      async *generateStream(_sys, messages): AsyncIterable<LLMStreamEvent> {
        seenPayload = JSON.parse(messages[0].content || '{}');
        yield {
          type: 'text_delta',
          text: '{"pass": true, "reason": "Matches confirmed_cart_state and user request."}'
        };
        yield { type: 'done' };
      }
    };

    const res = await evaluateProseWithJudge(passKeyJudge, {
      userText: 'Place my order',
      replyText: 'Please confirm if I should go ahead with your order.',
      toolCalls: [],
      semanticFailures: ['asks_question: expected question or elicitation cue in reply'],
      confirmedCartState: {
        cart: { P001: 1 },
        budget: 500,
        pending_order: null,
        order_placed: false,
        order_total: null
      }
    });

    expect(res.passed).toBe(true);
    expect(seenPayload.confirmed_cart_state).toEqual({
      cart: { P001: 1 },
      budget: 500,
      pending_order: null,
      order_placed: false,
      order_total: null
    });
  });
});
