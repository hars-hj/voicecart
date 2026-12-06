import { describe, it, expect, beforeEach } from 'vitest';
import { executeTool, executeToolAsync, TOOL_DEFINITIONS } from '../../src/tools/registry';
import { defaultCatalog } from '../../src/tools/catalog';
import { createInitialState } from '../../src/core/state';
import { ShoppingState } from '../../src/types';

describe('Batch Search & Batch Add to Cart Tools (tests/unit/addItems.test.ts)', () => {
  let state: ShoppingState;
  const catalog = defaultCatalog;

  beforeEach(() => {
    state = createInitialState();
  });

  it('removes add_items and exposes batch_search_products and batch_add_to_cart without transcript', () => {
    const names = TOOL_DEFINITIONS.map((t) => t.name);
    expect(names).not.toContain('add_items');
    expect(names).toContain('batch_search_products');
    expect(names).toContain('batch_add_to_cart');

    for (const def of TOOL_DEFINITIONS) {
      const props = (def.parameters as any)?.properties || {};
      expect(props.transcript).toBeUndefined();
    }
  });

  it('batch_search_products resolves multiple queries in one async round-trip and updates last_search', async () => {
    const res = await executeToolAsync(
      state,
      'batch_search_products',
      {
        items: [
          { query: 'potato' },
          { query: 'sugar' },
          { query: 'milk', diet: 'veg' }
        ]
      },
      catalog
    );

    expect(res.status).toBe('OK');
    expect(res.data!.results).toHaveLength(3);
    expect(res.data!.results[0].query).toBe('potato');
    expect(res.data!.results[0].products.length).toBeGreaterThan(0);
    expect(res.data!.results[0].products[0].product_id).toBeDefined();
    expect(res.data!.results[1].query).toBe('sugar');
    expect(res.data!.results[1].products.length).toBeGreaterThan(0);
    expect(res.data!.results[2].query).toBe('milk');
    expect(res.data!.results[2].products.length).toBeGreaterThan(0);

    expect(Array.isArray(state.last_search)).toBe(true);
    expect(state.last_search.length).toBeGreaterThan(0);
    expect(state.last_search[0].rank).toBe(1);
  });

  it('batch_add_to_cart adds multiple verified product_ids and returns updated cart state', async () => {
    const searchRes = await executeToolAsync(
      state,
      'batch_search_products',
      { items: [{ query: 'potato' }, { query: 'sugar' }] },
      catalog
    );

    const potatoId = searchRes.data!.results[0].products[0].product_id;
    const sugarId = searchRes.data!.results[1].products[0].product_id;

    const addRes = executeTool(
      state,
      'batch_add_to_cart',
      {
        items: [
          { product_id: potatoId, quantity: 1 },
          { product_id: sugarId, quantity: 2 }
        ]
      },
      catalog
    );

    expect(addRes.status).toBe('OK');
    expect(state.cart[potatoId]).toBe(1);
    expect(state.cart[sugarId]).toBe(2);
    expect(addRes.data!.items_processed).toHaveLength(2);
    expect(addRes.data!.items_processed[0].status).toBe('OK');
    expect(addRes.data!.items_processed[1].status).toBe('OK');
    expect(addRes.confirmed_cart_state!.cart_total_inr).toBeGreaterThan(0);
  });

  it('batch_add_to_cart rejects raw text queries and rank pointers (requires verified product_id)', () => {
    state.last_search = [
      { rank: 1, product_id: 'P001', name: 'Sona Masoori Rice', price: 295, pack: '5 kg' }
    ];

    const res = executeTool(
      state,
      'batch_add_to_cart',
      {
        items: [
          { product_id: 'potato', quantity: 1 },
          { product_id: '#1', quantity: 1 }
        ]
      },
      catalog
    );

    expect(res.status).toBe('REJECTED');
    expect(res.error_code).toBe('PRODUCT_NOT_FOUND');
    expect(res.suggested_next_action).toBe('ASK_CLARIFICATION');
    expect(res.details!.items_processed[0]).toMatchObject({
      status: 'REJECTED',
      error_code: 'PRODUCT_NOT_FOUND'
    });
    expect(res.details!.items_processed[1]).toMatchObject({
      status: 'REJECTED',
      error_code: 'PRODUCT_NOT_FOUND'
    });
    expect(Object.keys(state.cart)).toHaveLength(0);
  });

  it('batch_add_to_cart enforces fractional/packaging rules and processes valid items independently', () => {
    const packagedProd = catalog.getAll().find((p) => p.in_stock && !p.fractional);
    const looseProd = catalog.getAll().find((p) => p.in_stock && p.fractional);
    expect(packagedProd).toBeDefined();
    expect(looseProd).toBeDefined();

    const res = executeTool(
      state,
      'batch_add_to_cart',
      {
        items: [
          { product_id: packagedProd!.id, quantity: 1.5 }, // Invalid: non-fractional pack
          { product_id: looseProd!.id, quantity: 0.5 } // Valid: loose fractional item
        ]
      },
      catalog
    );

    expect(res.status).toBe('OK');
    expect(state.cart[packagedProd!.id]).toBeUndefined();
    expect(state.cart[looseProd!.id]).toBe(0.5);
    expect(res.data!.items_processed[0].status).toBe('REJECTED');
    expect(res.data!.items_processed[0].error_code).toBe('PACKAGING_MISMATCH');
    expect(res.data!.items_processed[0].suggested_next_action).toBe('OFFER_VARIANTS');
    expect(res.data!.items_processed[1].status).toBe('OK');
  });

  it('batch_add_to_cart enforces out-of-stock and budget guards', () => {
    const outOfStockProd = catalog.getAll().find((p) => !p.in_stock);
    const inStockProd = catalog.getAll().find((p) => p.in_stock && p.price_inr > 50);
    expect(outOfStockProd).toBeDefined();
    expect(inStockProd).toBeDefined();

    state.budget = 10;

    const res = executeTool(
      state,
      'batch_add_to_cart',
      {
        items: [
          { product_id: outOfStockProd!.id, quantity: 1 },
          { product_id: inStockProd!.id, quantity: 1 }
        ]
      },
      catalog
    );

    expect(res.status).toBe('REJECTED');
    expect(res.details!.items_processed[0]).toMatchObject({
      status: 'REJECTED',
      error_code: 'OUT_OF_STOCK',
      suggested_next_action: 'SEARCH_SUBSTITUTES'
    });
    expect(res.details!.items_processed[1]).toMatchObject({
      status: 'REJECTED',
      error_code: 'OVER_BUDGET',
      suggested_next_action: 'REQUEST_BUDGET_OVERRIDE'
    });
    expect(Object.keys(state.cart)).toHaveLength(0);
  });

  it('rejects legacy add_items calls as unknown tool', () => {
    const res = executeTool(
      state,
      'add_items',
      { items: [{ text: '1 kg potato', query: 'potato', quantity: 1 }] },
      catalog
    );
    expect(res.status).toBe('REJECTED');
    expect(res.error_code).toBe('INVALID_PARAMETER');
    expect(res.suggested_next_action).toBe('ASK_CLARIFICATION');
  });
});
