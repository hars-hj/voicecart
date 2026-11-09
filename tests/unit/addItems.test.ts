import { describe, it, expect, beforeEach } from 'vitest';
import { executeTool } from '../../src/tools/registry';
import { addItems } from '../../src/tools/cart';
import { defaultCatalog } from '../../src/tools/catalog';
import { createInitialState } from '../../src/core/state';
import { ShoppingState } from '../../src/types';

describe('Swap-Proof add_items Tool (tests/unit/addItems.test.ts)', () => {
  let state: ShoppingState;
  const catalog = defaultCatalog;

  beforeEach(() => {
    state = createInitialState();
  });

  // Test 1: Transcript "add 1 kg potato and 1.5 kg sugar"; model sends {text:"1 kg potato", query:"potato", quantity:1.5, unit:"kg"} and {text:"1.5 kg sugar", query:"sugar", quantity:1, unit:"kg"}. Expect cart potato 1 and sugar 1.5, with two quantity_corrected warnings.
  it('Test 1: Corrects model swapped quantities using parsed numbers from transcript', () => {
    const transcript = 'add 1 kg potato and 1.5 kg sugar';
    const items = [
      { text: '1 kg potato', query: 'potato', quantity: 1.5, unit: 'kg' },
      { text: '1.5 kg sugar', query: 'sugar', quantity: 1, unit: 'kg' }
    ];

    const res = executeTool(state, 'add_items', { items, transcript }, catalog);

    expect(res.status).toBe('success');

    // Potatoes (P059) expected quantity 1
    // Sugar (P017) expected quantity 1.5
    expect(state.cart['P059']).toBe(1);
    expect(state.cart['P017']).toBe(1.5);

    // Expect two quantity_corrected warnings
    expect(res.warnings).toBeDefined();
    expect(res.warnings.length).toBe(2);
    expect(res.warnings[0]).toMatchObject({
      type: 'quantity_corrected',
      model: { quantity: 1.5 },
      parsed: { quantity: 1 }
    });
    expect(res.warnings[1]).toMatchObject({
      type: 'quantity_corrected',
      model: { quantity: 1 },
      parsed: { quantity: 1.5 }
    });
  });

  // Test 2: Same transcript; model sends text "1.5 kg potato" (not in transcript). Expect text_not_in_transcript and nothing added for that item.
  it('Test 2: Rejects item whose text is not in the transcript with text_not_in_transcript', () => {
    const transcript = 'add 1 kg potato and 1.5 kg sugar';
    const items = [
      { text: '1.5 kg potato', query: 'potato', quantity: 1.5, unit: 'kg' }
    ];

    const res = executeTool(state, 'add_items', { items, transcript }, catalog);

    expect(state.cart['P027']).toBeUndefined();
    expect(res.items_processed).toBeDefined();
    expect(res.items_processed[0]).toMatchObject({
      status: 'error',
      error: 'text_not_in_transcript'
    });
  });

  // Test 3: Reversed order: "add 1.5 kg sugar and 1 kg potato".
  it('Test 3: Handles items requested in reversed order cleanly', () => {
    const transcript = 'add 1.5 kg sugar and 1 kg potato';
    const items = [
      { text: '1.5 kg sugar', query: 'sugar', quantity: 1.5, unit: 'kg' },
      { text: '1 kg potato', query: 'potato', quantity: 1, unit: 'kg' }
    ];

    const res = executeTool(state, 'add_items', { items, transcript }, catalog);

    expect(res.status).toBe('success');
    expect(state.cart['P017']).toBe(1.5);
    expect(state.cart['P059']).toBe(1);
  });

  // Test 4: Number words: "add two kilos of rice and half a kilo of onions".
  it('Test 4: Parses natural English number words (e.g. "two", "half a")', () => {
    const transcript = 'add two kilos of rice and half a kilo of onions';
    const items = [
      { text: 'two kilos of rice', query: 'rice', quantity: 1, unit: 'kg' }, // model said 1, parsed should be 2
      { text: 'half a kilo of onions', query: 'onions', quantity: 1, unit: 'kg' } // model said 1, parsed should be 0.5
    ];

    const res = executeTool(state, 'add_items', { items, transcript }, catalog);

    expect(res.status).toBe('success');
    // Onions loose (P025) -> 0.5 kg
    expect(state.cart['P025']).toBe(0.5);

    // Two corrections were applied
    expect(res.warnings).toBeDefined();
    expect(res.warnings.some((w: any) => w.parsed.quantity === 2)).toBe(true);
    expect(res.warnings.some((w: any) => w.parsed.quantity === 0.5)).toBe(true);
  });

  // Test 5: Mixed Telugu-English text where no number can be parsed: the model's values are kept.
  it('Test 5: Preserves model values when no number can be parsed (e.g. Telugu text)', () => {
    const transcript = 'add కొంచెం sugar and రెండు packets milk';
    const items = [
      { text: 'కొంచెం sugar', query: 'sugar', quantity: 1, unit: 'pack' }
    ];

    const res = executeTool(state, 'add_items', { items, transcript }, catalog);

    expect(res.status).toBe('success');
    expect(state.cart['P017']).toBe(1);
    // No quantity_corrected warning recorded since model value was preserved
    const qtyWarnings = (res.warnings || []).filter((w: any) => w.type === 'quantity_corrected');
    expect(qtyWarnings.length).toBe(0);
  });

  // Test 6: Same item repeated and one invalid item among valid ones: the valid items are still added.
  it('Test 6: Processes items independently, accumulating repeated items and skipping invalid items', () => {
    const transcript = 'add 1 kg potato and 2 kg sugar and 1 kg potato';
    const items = [
      { text: '1 kg potato', query: 'potato', quantity: 1, unit: 'kg' },
      { text: '10 kg gold', query: 'gold', quantity: 10, unit: 'kg' }, // Invalid: not in transcript
      { text: '1 kg potato', query: 'potato', quantity: 1, unit: 'kg' }
    ];

    const res = executeTool(state, 'add_items', { items, transcript }, catalog);

    // Valid items are added (1 + 1 = 2 kg potato)
    expect(state.cart['P059']).toBe(2);

    // Invalid item is flagged as error
    expect(res.items_processed).toBeDefined();
    expect(res.items_processed[1]).toMatchObject({
      status: 'error',
      error: 'text_not_in_transcript'
    });
  });

  it('Rejects item when query is not in item.text with query_not_in_text', () => {
    const transcript = 'add 1 kg potato and 1.5 kg sugar';
    const items = [
      { text: '1 kg potato', query: 'sugar', quantity: 1, unit: 'kg' } // Mismatched query
    ];

    const res = executeTool(state, 'add_items', { items, transcript }, catalog);

    expect(res.items_processed[0]).toMatchObject({
      status: 'error',
      error: 'query_not_in_text'
    });
  });
});
