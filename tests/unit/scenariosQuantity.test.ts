import { describe, it, expect } from 'vitest';
import { processTurn } from '../../src/core/orchestrator';
import { MockLLMAdapter } from '../../src/adapters/llm/mock';
import { MockTTSAdapter } from '../../src/adapters/tts/mock';
import { ShoppingState } from '../../src/types';

describe('Shopping Quantity & Substitution Multi-Turn Scenarios (tests/unit/scenariosQuantity.test.ts)', () => {
  const ttsMock = new MockTTSAdapter();

  it('End-to-end regression: Milk Substitution Bug (P013 500ml replaced by P014 1L without accumulating)', async () => {
    // Turn 1: User adds 1 packet of toned milk (P013, 500ml, ₹27)
    const mockTurn1 = new MockLLMAdapter([
      {
        toolCalls: [{ id: 'c1', name: 'add_to_cart', args: { product_id: 'P013', quantity: 1 } }]
      },
      {
        text: 'Added 1 packet of Heritage Toned Milk to your cart. Total is ₹27.00.'
      }
    ]);

    const res1 = await processTurn(
      {
        turn_id: 't-milk-1',
        text: 'Add one packet of toned milk.',
        no_audio_reply: true
      },
      {},
      { adapterOverride: mockTurn1, ttsAdapterOverride: ttsMock }
    );

    expect(res1.state.cart['P013']).toBe(1);
    expect(res1.state.cart['P014']).toBeUndefined();
    expect(res1.state.last_cart_action).toMatchObject({
      action: 'add',
      product_id: 'P013',
      quantity: 1
    });

    // Turn 2: User says "Change that to the 1-litre pack."
    // Assistant uses replace_cart_item to substitute P013 with P014 atomically
    const mockTurn2 = new MockLLMAdapter([
      {
        toolCalls: [
          {
            id: 'c2',
            name: 'replace_cart_item',
            args: { old_product_id: 'P013', new_product_id: 'P014', quantity: 1 }
          }
        ]
      },
      {
        text: 'Changed to 1-litre packet of Heritage Full Cream Milk. Total is ₹68.00.'
      }
    ]);

    const res2 = await processTurn(
      {
        turn_id: 't-milk-2',
        text: 'Change that to the 1-litre pack.',
        state: res1.state,
        no_audio_reply: true
      },
      {},
      {
        historyMessages: [
          { role: 'user', content: 'Add one packet of toned milk.' },
          { role: 'assistant', content: res1.replyText }
        ],
        adapterOverride: mockTurn2,
        ttsAdapterOverride: ttsMock
      }
    );

    // CRITICAL REGRESSION ASSERTION:
    // P013 must be completely removed from the cart, not accumulated with P014!
    expect(res2.state.cart['P013']).toBeUndefined();
    expect(res2.state.cart['P014']).toBe(1);
    expect(res2.state.last_cart_action).toMatchObject({
      action: 'replace',
      product_id: 'P014',
      previous_product_id: 'P013',
      quantity: 1
    });
  });

  it('Volume modification: "Actually, make it two litres" scales packet count based on pack size', async () => {
    // Initial state: User has 1 packet of P013 (500 ml packet, ₹27)
    const initialState: ShoppingState = {
      cart: { P013: 1 },
      budget: null,
      preferences: {},
      instructions: [],
      last_shown: [],
      pending_order: null,
      order_placed: false,
      order_total: null,
      turn_index: 2,
      guard_hits: 0,
      last_user_language: 'en',
      last_cart_action: {
        action: 'add',
        product_id: 'P013',
        quantity: 1
      }
    };

    // User asks for 2 litres: 2000 ml / 500 ml = 4 packets of P013
    const mockTurn = new MockLLMAdapter([
      {
        toolCalls: [{ id: 'c1', name: 'update_quantity', args: { product_id: 'P013', quantity: 4 } }]
      },
      {
        text: 'Updated Heritage Toned Milk to 4 packets (2 litres). Total is ₹108.00.'
      }
    ]);

    const res = await processTurn(
      {
        turn_id: 't-volume-1',
        text: 'Actually, make it two litres.',
        state: initialState,
        no_audio_reply: true
      },
      {},
      { adapterOverride: mockTurn, ttsAdapterOverride: ttsMock }
    );

    expect(res.state.cart['P013']).toBe(4);
    expect(res.state.last_cart_action).toMatchObject({
      action: 'update',
      product_id: 'P013',
      quantity: 4
    });
  });

  it('Delta addition: "Add another litre" increments package count correctly', async () => {
    // Initial state: Cart has 1 packet of P013 (500 ml)
    const initialState: ShoppingState = {
      cart: { P013: 1 },
      budget: null,
      preferences: {},
      instructions: [],
      last_shown: [],
      pending_order: null,
      order_placed: false,
      order_total: null,
      turn_index: 2,
      guard_hits: 0,
      last_user_language: 'en',
      last_cart_action: { action: 'add', product_id: 'P013', quantity: 1 }
    };

    // Adding 1 more litre requires +2 packets of 500 ml
    const mockTurn = new MockLLMAdapter([
      {
        toolCalls: [{ id: 'c1', name: 'add_to_cart', args: { product_id: 'P013', quantity: 2 } }]
      },
      {
        text: 'Added 2 more packets of Heritage Toned Milk. Total is ₹81.00.'
      }
    ]);

    const res = await processTurn(
      {
        turn_id: 't-delta-1',
        text: 'Add another litre.',
        state: initialState,
        no_audio_reply: true
      },
      {},
      { adapterOverride: mockTurn, ttsAdapterOverride: ttsMock }
    );

    expect(res.state.cart['P013']).toBe(3); // 1 + 2 = 3 packets (1.5 litres)
  });

  it('Explicit packet count: "I want two packets instead" overrides physical volume calculations', async () => {
    // Initial state: Cart has 4 packets (2 litres)
    const initialState: ShoppingState = {
      cart: { P013: 4 },
      budget: null,
      preferences: {},
      instructions: [],
      last_shown: [],
      pending_order: null,
      order_placed: false,
      order_total: null,
      turn_index: 3,
      guard_hits: 0,
      last_user_language: 'en',
      last_cart_action: { action: 'update', product_id: 'P013', quantity: 4 }
    };

    const mockTurn = new MockLLMAdapter([
      {
        toolCalls: [{ id: 'c1', name: 'update_quantity', args: { product_id: 'P013', quantity: 2 } }]
      },
      {
        text: 'Updated to 2 packets of Heritage Toned Milk. Total is ₹54.00.'
      }
    ]);

    const res = await processTurn(
      {
        turn_id: 't-override-1',
        text: 'I want two packets instead.',
        state: initialState,
        no_audio_reply: true
      },
      {},
      { adapterOverride: mockTurn, ttsAdapterOverride: ttsMock }
    );

    expect(res.state.cart['P013']).toBe(2);
  });

  it('Brand substitution: "Give me the cheaper one" replaces brand atomically', async () => {
    // Initial state: Cart has Annapurna Rice 5 kg (P001, ₹320)
    const initialState: ShoppingState = {
      cart: { P001: 1 },
      budget: null,
      preferences: {},
      instructions: [],
      last_shown: [
        { rank: 1, product_id: 'P001', name: 'Annapurna Sona Masoori Rice', price: 320 },
        { rank: 2, product_id: 'P003', name: 'Sunrise Sona Masoori Rice', price: 295 }
      ],
      pending_order: null,
      order_placed: false,
      order_total: null,
      turn_index: 2,
      guard_hits: 0,
      last_user_language: 'en',
      last_cart_action: { action: 'add', product_id: 'P001', quantity: 1 }
    };

    // User chooses cheaper brand (Sunrise Rice P003, ₹295)
    const mockTurn = new MockLLMAdapter([
      {
        toolCalls: [
          {
            id: 'c1',
            name: 'replace_cart_item',
            args: { old_product_id: 'P001', new_product_id: 'P003', quantity: 1 }
          }
        ]
      },
      {
        text: 'Replaced Annapurna Rice with Sunrise Rice 5 kg. Total is ₹295.00.'
      }
    ]);

    const res = await processTurn(
      {
        turn_id: 't-brand-1',
        text: 'Give me the cheaper one.',
        state: initialState,
        no_audio_reply: true
      },
      {},
      { adapterOverride: mockTurn, ttsAdapterOverride: ttsMock }
    );

    expect(res.state.cart['P001']).toBeUndefined();
    expect(res.state.cart['P003']).toBe(1);
  });

  it('Option A: Unavailable pack volume handling (clarifies available pack sizes without adding fractional packs)', async () => {
    // User asks for 750 ml of milk. Catalog has 500 ml (P013) and 1 L (P014).
    const mockTurn = new MockLLMAdapter([
      {
        text: 'Milk is available in 500 ml and 1-litre packets. Would you like two 500 ml packets or one 1-litre packet?'
      }
    ]);

    const res = await processTurn(
      {
        turn_id: 't-unavail-1',
        text: 'I want 750 ml of milk.',
        no_audio_reply: true
      },
      {},
      { adapterOverride: mockTurn, ttsAdapterOverride: ttsMock }
    );

    // No items should be added to the cart
    expect(Object.keys(res.state.cart).length).toBe(0);
    expect(res.replyText).toContain('500 ml and 1-litre packets');
  });

  it('Telugu Codemix Substitution: "ఆ 1-litre ప్యాకెట్ కి మార్చండి" replaces P013 with P014', async () => {
    // Initial state: Telugu user with P013 (₹27) in cart
    const initialState: ShoppingState = {
      cart: { P013: 1 },
      budget: null,
      preferences: {},
      instructions: [],
      last_shown: [],
      pending_order: null,
      order_placed: false,
      order_total: null,
      turn_index: 2,
      guard_hits: 0,
      last_user_language: 'te',
      last_cart_action: { action: 'add', product_id: 'P013', quantity: 1 }
    };

    const mockTurn = new MockLLMAdapter([
      {
        toolCalls: [
          {
            id: 'c1',
            name: 'replace_cart_item',
            args: { old_product_id: 'P013', new_product_id: 'P014', quantity: 1 }
          }
        ]
      },
      {
        text: '1-litre ప్యాకెట్‌కి మార్చాను. మొత్తం ₹68.00 అవుతుంది.'
      }
    ]);

    const res = await processTurn(
      {
        turn_id: 't-te-sub-1',
        text: 'ఆ 1-litre ప్యాకెట్ కి మార్చండి.',
        state: initialState,
        no_audio_reply: true
      },
      {},
      { adapterOverride: mockTurn, ttsAdapterOverride: ttsMock }
    );

    expect(res.state.cart['P013']).toBeUndefined();
    expect(res.state.cart['P014']).toBe(1);
    expect(res.state.last_user_language).toBe('te');
  });
});
