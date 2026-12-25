import { describe, it, expect, vi } from 'vitest';
import { z } from 'zod';
import { validateToolArgs, TOOL_ARG_SCHEMAS } from '../../src/tools/schemas';
import { TOOL_DEFINITIONS, executeToolAsync } from '../../src/tools/registry';
import { runToolLoop, READ_ONLY_TOOLS } from '../../src/core/llmLoop';
import { MockLLMAdapter } from '../../src/adapters/llm/mock';
import { ResilientLLMAdapter } from '../../src/adapters/llm/resilience';
import { createInitialState } from '../../src/core/state';
import { defaultCatalog } from '../../src/tools/catalog';
import { addToCart } from '../../src/tools/cart';

describe('Tool Schemas, Self-Correction & Rank Resolution', () => {
  it('validates tool arguments and catches malformed JSON or missing fields', () => {
    const ok = validateToolArgs('add_to_cart', { product_id: 'P001', quantity: '2' });
    expect(ok.ok).toBe(true);
    if (ok.ok) {
      expect(ok.args.quantity).toBe(2);
    }

    const badCompare = validateToolArgs('compare_products', { product_ids: ['P001'] });
    expect(badCompare.ok).toBe(false);
    if (!badCompare.ok) {
      expect(badCompare.error_code).toBe('INVALID_PARAMETER');
      expect(badCompare.suggested_next_action).toBe('ASK_CLARIFICATION');
      expect(badCompare.message).toContain('2 to 3');
    }

    const badJson = validateToolArgs('set_budget', {
      __parse_error: 'Unexpected token',
      __raw_arguments: '{bad'
    });
    expect(badJson.ok).toBe(false);
    if (!badJson.ok) {
      expect(badJson.error_code).toBe('INVALID_PARAMETER');
    }

    const legacyAddItems = validateToolArgs('add_items', {
      items: [{ text: '1 kg potato', query: 'potato', quantity: 1 }]
    });
    expect(legacyAddItems.ok).toBe(false);
    if (!legacyAddItems.ok) {
      expect(legacyAddItems.error_code).toBe('INVALID_PARAMETER');
    }

    const batchSearchOk = validateToolArgs('batch_search_products', {
      items: [{ query: 'milk', max_price: '100' }, { query: 'bread' }]
    });
    expect(batchSearchOk.ok).toBe(true);

    const batchAddOk = validateToolArgs('batch_add_to_cart', {
      items: [{ product_id: 'P001', quantity: '2' }]
    });
    expect(batchAddOk.ok).toBe(true);
    if (batchAddOk.ok) {
      expect(batchAddOk.args.items[0].quantity).toBe(2);
      expect(batchAddOk.args.items[0].unit).toBe('pack');
      expect(batchAddOk.args.confirm_over_budget).toBe(false);
    }

    const addWithUnit = validateToolArgs('add_to_cart', {
      product_id: 'P014',
      quantity: 1.5,
      unit: 'l'
    });
    expect(addWithUnit.ok).toBe(true);
    if (addWithUnit.ok) {
      expect(addWithUnit.args.unit).toBe('l');
    }

    const badUnit = validateToolArgs('add_to_cart', {
      product_id: 'P014',
      quantity: 1,
      unit: 'gallon'
    });
    expect(badUnit.ok).toBe(false);
    if (!badUnit.ok) {
      expect(badUnit.error_code).toBe('INVALID_PARAMETER');
    }

    const detailsOk = validateToolArgs('get_product_details', { product_id: 'P013' });
    expect(detailsOk.ok).toBe(true);

    const detailsMissing = validateToolArgs('get_product_details', {});
    expect(detailsMissing.ok).toBe(false);

    const clearDefault = validateToolArgs('clear_cart', {});
    expect(clearDefault.ok).toBe(true);
    if (clearDefault.ok) {
      expect(clearDefault.args.confirm).toBe(false);
    }

    const updateZero = validateToolArgs('update_quantity', { product_id: 'P001', quantity: 0 });
    expect(updateZero.ok).toBe(false);
    if (!updateZero.ok) {
      expect(updateZero.error_code).toBe('INVALID_PARAMETER');
    }

    const placeEmpty = validateToolArgs('place_order', {});
    expect(placeEmpty.ok).toBe(true);
    const placeWithId = validateToolArgs('place_order', { confirmation_id: 'CONF-123456' });
    expect(placeWithId.ok).toBe(true);
  });

  it('feeds Zod validation errors back into runToolLoop so the LLM can self-correct', async () => {
    const mock = new MockLLMAdapter();
    // Step 1: invalid compare_products (only 1 id)
    mock.scriptResponse(undefined, [
      { name: 'compare_products', args: { product_ids: ['P001'] } }
    ]);
    // Step 2: model corrects itself with 2 ids
    mock.scriptResponse(undefined, [
      { name: 'compare_products', args: { product_ids: ['P001', 'P003'] } }
    ]);
    // Step 3: final spoken reply
    mock.scriptResponse('The five kilo Sona Masoori rice is 295 rupees.');

    const state = createInitialState();
    const toolsObserved: Array<{ name: string; ok: boolean }> = [];

    const res = await runToolLoop(
      'System',
      [{ role: 'user', content: 'Compare rice' }],
      state,
      mock,
      {
        callbacks: {
          onTool: (t) => toolsObserved.push({ name: t.name, ok: t.ok })
        }
      }
    );

    expect(res.modelCallsCount).toBe(3);
    expect(toolsObserved).toEqual([
      { name: 'compare_products', ok: false },
      { name: 'compare_products', ok: true }
    ]);
    expect(res.toolCallsExecuted[0].result.status).toBe('REJECTED');
    expect(res.toolCallsExecuted[0].result.error_code).toBe('INVALID_PARAMETER');
    expect(res.toolCallsExecuted[0].result.suggested_next_action).toBe('ASK_CLARIFICATION');
    expect(res.toolCallsExecuted[1].result.status).toBe('OK');
  });

  it('resolves last_search and last_recommendations rank pointers in addToCart and preserves both on parallel calls', async () => {
    const state = createInitialState();
    state.last_search = [
      { rank: 1, product_id: 'P001', name: 'Item 1', price: 320, pack: '5 kg' },
      { rank: 2, product_id: 'P020', name: 'Item 2', price: 260, pack: '5 kg' }
    ];

    const r1 = addToCart(state, defaultCatalog, '#2', 1);
    expect(r1.status).toBe('OK');
    expect(r1.data!.product_id).toBe('P020');

    const r2 = addToCart(state, defaultCatalog, 'first', 1);
    expect(r2.status).toBe('OK');
    expect(r2.data!.product_id).toBe('P001');

    // Parallel search_products + recommend_complementary in the same turn must not overwrite each other
    const { executeToolAsync } = await import('../../src/tools/registry');
    await Promise.all([
      executeToolAsync(state, 'search_products', { query: 'milk' }, defaultCatalog),
      executeToolAsync(state, 'recommend_complementary', { product_id: 'P013', limit: 2 }, defaultCatalog)
    ]);

    expect(state.last_search.length).toBeGreaterThan(0);
    expect(state.last_search[0].rank).toBe(1);
    expect(state.last_recommendations.length).toBeGreaterThan(0);
    expect(state.last_recommendations[0].rank).toBe(1);
  });

  it('retries once on transient HTTP 503 via ResilientLLMAdapter', async () => {
    const inner = new MockLLMAdapter();
    let calls = 0;
    inner.setHandler(() => {
      calls++;
      if (calls === 1) {
        throw new Error('Sarvam API returned HTTP 503: Service Unavailable');
      }
      return [{ type: 'text_delta', text: 'Recovered cleanly.' }, { type: 'done' }];
    });

    const resilient = new ResilientLLMAdapter(inner, { maxRetries: 1, baseDelayMs: 10 });
    const events: string[] = [];
    for await (const ev of resilient.generateStream('sys', [], [])) {
      if (ev.type === 'text_delta' && ev.text) events.push(ev.text);
    }

    expect(calls).toBe(2);
    expect(events.join('')).toBe('Recovered cleanly.');
  });

  it('exposes no alias keys in LLM-facing TOOL_DEFINITIONS', () => {
    const forbiddenAliasesByTool: Record<string, string[]> = {
      search_products: ['dept', 'type', 'use', 'brand_preference'],
      batch_search_products: ['dept', 'type', 'use', 'brand_preference'],
      recommend_complementary: ['id'],
      replace_cart_item: ['replace_product_id', 'old_id', 'product_id', 'new_id'],
      set_budget: ['budget_inr', 'budget']
    };

    for (const def of TOOL_DEFINITIONS) {
      const props = (def.parameters as any)?.properties || {};
      const itemProps = props.items?.items?.properties || {};
      const forbidden = forbiddenAliasesByTool[def.name] || [];

      for (const alias of forbidden) {
        expect(props[alias]).toBeUndefined();
        expect(itemProps[alias]).toBeUndefined();
      }
    }
  });

  it('maintains 1:1 parity between TOOL_DEFINITIONS and TOOL_ARG_SCHEMAS, including save_preference.value as string', () => {
    const defNames = TOOL_DEFINITIONS.map((t) => t.name).sort();
    const schemaNames = Object.keys(TOOL_ARG_SCHEMAS).sort();
    expect(defNames).toEqual(schemaNames);

    for (const def of TOOL_DEFINITIONS) {
      const rawSchema = TOOL_ARG_SCHEMAS[def.name];
      const zodSchema = (rawSchema instanceof z.ZodEffects ? rawSchema.innerType() : rawSchema) as z.ZodObject<any>;
      const defProps = Object.keys((def.parameters as any)?.properties || {}).sort();
      const zodProps = Object.keys(zodSchema.shape).sort();
      expect(zodProps).toEqual(defProps);

      if (def.name === 'batch_search_products' || def.name === 'batch_add_to_cart') {
        const defItemProps = Object.keys((def.parameters as any).properties.items.items.properties).sort();
        const zodArray = zodSchema.shape.items as z.ZodArray<z.ZodObject<any>>;
        const zodItemProps = Object.keys(zodArray.element.shape).sort();
        expect(zodItemProps).toEqual(defItemProps);
      }
    }

    const savePrefDef = TOOL_DEFINITIONS.find((t) => t.name === 'save_preference')!;
    expect((savePrefDef.parameters as any).properties.value.type).toBe('string');

    expect(validateToolArgs('save_preference', { key: 'diet', value: 'veg' }).ok).toBe(true);
    expect(validateToolArgs('save_preference', { key: 'diet', value: 'vegetarian' }).ok).toBe(false);
    expect(validateToolArgs('save_preference', { key: 'unknown_key', value: 'veg' }).ok).toBe(false);
    expect(validateToolArgs('save_preference', { key: 'brand_preference', value: ['Amul', 'Heritage'] }).ok).toBe(true);
    expect(validateToolArgs('save_preference', { key: 'diet', value: 123 as any }).ok).toBe(false);
    expect(validateToolArgs('save_preference', { key: 'diet', value: true as any }).ok).toBe(false);
    expect(validateToolArgs('save_preference', { key: 'diet', value: ['veg'] as any }).ok).toBe(false);
    expect(validateToolArgs('remove_preference', { key: 'diet' }).ok).toBe(true);
    expect(validateToolArgs('remove_preference', { key: 'bad' }).ok).toBe(false);
    expect(validateToolArgs('clear_budget', {}).ok).toBe(true);
    expect(validateToolArgs('clear_instructions', {}).ok).toBe(true);
  });

  it('normalizes legacy aliases in pre-validation middleware with a warning log', () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

    try {
      const searchRes = validateToolArgs('search_products', {
        query: 'milk',
        brand_preference: 'Amul'
      });
      expect(searchRes.ok).toBe(true);
      if (searchRes.ok) {
        expect(searchRes.args.brand).toBe('Amul');
        expect(searchRes.args.brand_preference).toBeUndefined();
      }

      const batchSearchRes = validateToolArgs('batch_search_products', {
        items: [{ query: 'milk', brand_preference: 'Heritage' }]
      });
      expect(batchSearchRes.ok).toBe(true);
      if (batchSearchRes.ok) {
        expect(batchSearchRes.args.items[0].brand).toBe('Heritage');
        expect(batchSearchRes.args.items[0].brand_preference).toBeUndefined();
      }

      const recRes = validateToolArgs('recommend_complementary', { id: 'P013' });
      expect(recRes.ok).toBe(true);
      if (recRes.ok) {
        expect(recRes.args.product_id).toBe('P013');
        expect(recRes.args.id).toBeUndefined();
      }

      const replaceRes = validateToolArgs('replace_cart_item', {
        old_id: 'P001',
        new_id: 'P002',
        quantity: 1
      });
      expect(replaceRes.ok).toBe(true);
      if (replaceRes.ok) {
        expect(replaceRes.args.old_product_id).toBe('P001');
        expect(replaceRes.args.new_product_id).toBe('P002');
        expect(replaceRes.args.old_id).toBeUndefined();
        expect(replaceRes.args.new_id).toBeUndefined();
      }

      const budgetRes = validateToolArgs('set_budget', { budget_inr: 500 });
      expect(budgetRes.ok).toBe(true);
      if (budgetRes.ok) {
        expect(budgetRes.args.amount_inr).toBe(500);
        expect(budgetRes.args.budget_inr).toBeUndefined();
      }

      expect(warnSpy).toHaveBeenCalled();
    } finally {
      warnSpy.mockRestore();
    }
  });

  it('strips un-gated max_price and empty string filters when filter_by_price is false/omitted, and enforces max_price > 0 when filter_by_price is true', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const searchVal = validateToolArgs('search_products', {
        query: 'milk',
        max_price: 0,
        brand: ''
      });
      expect(searchVal.ok).toBe(true);
      if (searchVal.ok) {
        expect(searchVal.args.filter_by_price).toBe(false);
        expect(searchVal.args.max_price).toBeUndefined();
        expect(searchVal.args.brand).toBeUndefined();
        expect((searchVal.args as Record<string, unknown>).category).toBeUndefined();
        expect(searchVal.sanitizedSentinels).toEqual([
          { field: 'max_price', value: 0 },
          { field: 'brand', value: '' }
        ]);

        const state = createInitialState();
        const execRes = await executeToolAsync(state, 'search_products', searchVal.args, defaultCatalog);
        expect(execRes.status).toBe('OK');
        expect(execRes.data!.products.length).toBeGreaterThan(0);
      }

      const decimalVal = validateToolArgs('search_products', {
        query: 'milk',
        filter_by_price: false,
        max_price: 0.03
      });
      expect(decimalVal.ok).toBe(true);
      if (decimalVal.ok) {
        expect(decimalVal.args.max_price).toBeUndefined();
        expect(decimalVal.sanitizedSentinels).toEqual([{ field: 'max_price', value: 0.03 }]);
        const state = createInitialState();
        const execRes = await executeToolAsync(state, 'search_products', decimalVal.args, defaultCatalog);
        expect(execRes.status).toBe('OK');
        expect(execRes.data!.products.length).toBeGreaterThan(0);
      }

      const batchVal = validateToolArgs('batch_search_products', {
        items: [
          { query: 'milk', max_price: 0, brand: '' },
          { query: 'onions', filter_by_price: false, max_price: 0.03, brand: ' ' }
        ]
      });
      expect(batchVal.ok).toBe(true);
      if (batchVal.ok) {
        expect(batchVal.args.items[0].max_price).toBeUndefined();
        expect(batchVal.args.items[0].brand).toBeUndefined();
        expect(batchVal.args.items[1].max_price).toBeUndefined();
        expect(batchVal.args.items[1].brand).toBeUndefined();
        expect(batchVal.sanitizedSentinels).toHaveLength(4);

        const state = createInitialState();
        const execBatch = await executeToolAsync(state, 'batch_search_products', batchVal.args, defaultCatalog);
        expect(execBatch.status).toBe('OK');
        expect(execBatch.data!.results[0].products.length).toBeGreaterThan(0);
        expect(execBatch.data!.results[1].products.length).toBeGreaterThan(0);
      }

      const gatedOk = validateToolArgs('search_products', {
        query: 'rice',
        filter_by_price: true,
        max_price: 150
      });
      expect(gatedOk.ok).toBe(true);
      if (gatedOk.ok) {
        const state = createInitialState();
        const execGated = await executeToolAsync(state, 'search_products', gatedOk.args, defaultCatalog);
        expect(execGated.status).toBe('OK');
        expect(execGated.data!.products.length).toBeGreaterThan(0);
        expect(execGated.data!.products.every((p: any) => p.price_inr <= 150)).toBe(true);
      }

      const gatedZero = validateToolArgs('search_products', {
        query: 'rice',
        filter_by_price: true,
        max_price: 0
      });
      expect(gatedZero.ok).toBe(false);
      if (!gatedZero.ok) expect(gatedZero.error_code).toBe('INVALID_PARAMETER');

      const gatedMissing = validateToolArgs('search_products', {
        query: 'rice',
        filter_by_price: true
      });
      expect(gatedMissing.ok).toBe(false);
      if (!gatedMissing.ok) expect(gatedMissing.error_code).toBe('INVALID_PARAMETER');
    } finally {
      warnSpy.mockRestore();
    }
  });

  it('keeps strict fail-closed INVALID_PARAMETER validation on mutating tools for <= 0 values', () => {
    const budgetZero = validateToolArgs('set_budget', { amount_inr: 0 });
    expect(budgetZero.ok).toBe(false);
    if (!budgetZero.ok) expect(budgetZero.error_code).toBe('INVALID_PARAMETER');

    const addZero = validateToolArgs('add_to_cart', { product_id: 'P014', quantity: 0 });
    expect(addZero.ok).toBe(false);
    if (!addZero.ok) expect(addZero.error_code).toBe('INVALID_PARAMETER');

    const updateZero = validateToolArgs('update_quantity', { product_id: 'P014', quantity: 0 });
    expect(updateZero.ok).toBe(false);
    if (!updateZero.ok) expect(updateZero.error_code).toBe('INVALID_PARAMETER');
  });

  it('supports diet="any" on search_products and batch_search_products while falling back to state.preferences.diet and keeping save_preference strict', async () => {
    const searchAny = validateToolArgs('search_products', { query: 'eggs', diet: 'any' });
    expect(searchAny.ok).toBe(true);
    if (searchAny.ok) {
      const state = createInitialState();
      const res = await executeToolAsync(state, 'search_products', searchAny.args, defaultCatalog);
      expect(res.status).toBe('OK');
      expect(res.data!.products.some((p: any) => p.id === 'P027')).toBe(true);
    }

    const batchAny = validateToolArgs('batch_search_products', {
      items: [{ query: 'eggs', diet: 'any' }]
    });
    expect(batchAny.ok).toBe(true);
    if (batchAny.ok) {
      const state = createInitialState();
      const res = await executeToolAsync(state, 'batch_search_products', batchAny.args, defaultCatalog);
      expect(res.status).toBe('OK');
      expect(res.data!.results[0].products.some((p: any) => p.id === 'P027')).toBe(true);
    }

    // Saved preference 'veg' overrides diet='any'
    const stateVeg = createInitialState();
    stateVeg.preferences = { diet: 'veg' };
    const resVegFallback = await executeToolAsync(stateVeg, 'search_products', { query: 'eggs', diet: 'any' }, defaultCatalog);
    expect(resVegFallback.status).toBe('OK');
    expect(resVegFallback.data!.products.some((p: any) => p.id === 'P027')).toBe(false);

    // Explicit diet='veg' filters out P027
    const stateNoPref = createInitialState();
    const resExplicitVeg = await executeToolAsync(stateNoPref, 'search_products', { query: 'eggs', diet: 'veg' }, defaultCatalog);
    expect(resExplicitVeg.status).toBe('OK');
    expect(resExplicitVeg.data!.products.some((p: any) => p.id === 'P027')).toBe(false);

    // save_preference still rejects 'any'
    const saveAny = validateToolArgs('save_preference', { key: 'diet', value: 'any' });
    expect(saveAny.ok).toBe(false);
    if (!saveAny.ok) expect(saveAny.error_code).toBe('INVALID_PARAMETER');
  });

  it('does not expose category parameter on search_products or batch_search_products and ignores hallucinated category', async () => {
    const searchDef = TOOL_DEFINITIONS.find((t) => t.name === 'search_products');
    const batchDef = TOOL_DEFINITIONS.find((t) => t.name === 'batch_search_products');
    expect(searchDef?.parameters.properties).not.toHaveProperty('category');
    expect(batchDef?.parameters.properties.items.items.properties).not.toHaveProperty('category');

    const state = createInitialState();
    const res = await executeToolAsync(
      state,
      'search_products',
      { query: 'Assorted Indian Traditional Sweets Box', category: 'sweeteners' },
      defaultCatalog
    );
    expect(res.status).toBe('OK');
    expect(res.data!.products.some((p: any) => p.id === 'P112')).toBe(true);
  });

  it('registers get_order_history as the 21st read-only tool with stateless and postgres behavior', async () => {
    expect(TOOL_DEFINITIONS).toHaveLength(21);
    expect(Object.keys(TOOL_ARG_SCHEMAS)).toHaveLength(21);
    expect(READ_ONLY_TOOLS.has('get_order_history')).toBe(true);

    const defVal = validateToolArgs('get_order_history', {});
    expect(defVal.ok).toBe(true);
    if (defVal.ok) {
      expect(defVal.args.limit).toBe(5);
    }
    expect(validateToolArgs('get_order_history', { limit: 0 }).ok).toBe(false);
    expect(validateToolArgs('get_order_history', { limit: 11 }).ok).toBe(false);
    expect(validateToolArgs('get_order_history', { limit: 2.5 }).ok).toBe(false);
    expect(validateToolArgs('get_order_history', { limit: 3 }).ok).toBe(true);

    const state = createInitialState();
    const statelessRes = await executeToolAsync(state, 'get_order_history', { limit: 5 }, defaultCatalog);
    expect(statelessRes.status).toBe('OK');
    expect(statelessRes.data!.orders).toEqual([]);
    expect(statelessRes.data!.note).toContain('stateless mode');

    const mockStore = {
      async listOrders({ limit }: { sessionId: string; userId?: string | null; limit?: number }) {
        expect(limit).toBe(2);
        return [
          {
            id: 'ORD-101',
            created_at: '2026-12-20T10:00:00.000Z',
            total_inr: 102,
            items: [
              {
                product_id: 'P013',
                product_name: 'Toned Milk 500 ml',
                quantity: 2,
                unit_price_inr: 27
              },
              {
                product_id: 'P017',
                product_name: 'Sugar 1 kg',
                quantity: 1,
                unit_price_inr: 48
              }
            ]
          }
        ];
      }
    };

    const pgRes = await executeToolAsync(state, 'get_order_history', { limit: 2 }, defaultCatalog, {
      sessionId: 'sess-1',
      userId: 'user-1',
      sessionStore: mockStore
    });
    expect(pgRes.status).toBe('OK');
    expect(state.last_order_product_ids).toEqual(['P013', 'P017']);
    expect(pgRes.data!.orders).toEqual([
      {
        order_id: 'ORD-101',
        created_at: '2026-12-20T10:00:00.000Z',
        total_inr: 102,
        items: [
          { product_id: 'P013', name: 'Toned Milk 500 ml', quantity: 2, unit_price_inr: 27 },
          { product_id: 'P017', name: 'Sugar 1 kg', quantity: 1, unit_price_inr: 48 }
        ]
      }
    ]);
  });
});
