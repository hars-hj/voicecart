import { describe, it, expect } from 'vitest';
import { validateToolArgs } from '../../src/tools/schemas';
import { runToolLoop } from '../../src/core/llmLoop';
import { MockLLMAdapter } from '../../src/adapters/llm/mock';
import { createInitialState } from '../../src/core/state';
import { Catalog, defaultCatalog } from '../../src/tools/catalog';
import { executeTool } from '../../src/tools/registry';
import {
  applyCatalogOverrides,
  checkExpectations,
  classifyFailure,
  cloneProducts
} from '../../scripts/llmEval';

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
});
