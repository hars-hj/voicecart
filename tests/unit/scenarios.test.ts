import { describe, it, expect } from 'vitest';
import { processTurn } from '../../src/core/orchestrator';
import { MockLLMAdapter } from '../../src/adapters/llm/mock';
import { MockTTSAdapter } from '../../src/adapters/tts/mock';
import { ShoppingState } from '../../src/types';

describe('Milestone 6 Scenario Integration Suite (tests/unit/scenarios.test.ts)', () => {
  const ttsMock = new MockTTSAdapter();

  it('TC6: Out-of-stock item handling and suggested alternatives flow', async () => {
    // Turn 1: User asks for P007 (Chana dal, out of stock)
    const mockTurn1 = new MockLLMAdapter([
      {
        toolCalls: [{ id: 'c1', name: 'search_products', args: { query: 'chana dal' } }]
      },
      {
        text: 'Sorry, chana dal is currently out of stock. Would you like toor dal or moong dal instead?'
      }
    ]);

    const res1 = await processTurn(
      {
        turn_id: 't-tc6-1',
        text: 'Add one kg chana dal.',
        no_audio_reply: true
      },
      {},
      { adapterOverride: mockTurn1, ttsAdapterOverride: ttsMock }
    );

    expect(res1.state.cart['P007']).toBeUndefined();
    expect(res1.replyText).toContain('out of stock');

    // Turn 2: User agrees to substitute
    const mockTurn2 = new MockLLMAdapter([
      {
        toolCalls: [{ id: 'c2', name: 'add_to_cart', args: { product_id: 'P005', quantity: 1 } }]
      },
      {
        text: 'Sure, I added 1 kg toor dal to your cart.'
      }
    ]);

    const res2 = await processTurn(
      {
        turn_id: 't-tc6-2',
        text: 'Okay, give me toor dal.',
        state: res1.state,
        no_audio_reply: true
      },
      {},
      { adapterOverride: mockTurn2, ttsAdapterOverride: ttsMock }
    );

    expect(res2.state.cart['P005']).toBe(1);
  });

  it('TC7: Budget tracking, over-budget prompt, and budget increase', async () => {
    // Turn 1: Set budget 500
    const mock1 = new MockLLMAdapter([
      {
        toolCalls: [{ id: 'c1', name: 'set_budget', args: { budget_inr: 500 } }]
      },
      {
        text: 'I have set your budget to ₹500.'
      }
    ]);
    const res1 = await processTurn(
      { turn_id: 't-tc7-1', text: 'My budget is five hundred.', no_audio_reply: true },
      {},
      { adapterOverride: mock1, ttsAdapterOverride: ttsMock }
    );
    expect(res1.state.budget).toBe(500);

    // Turn 2: Add atta (P020, 240) and groundnut oil (P011, 220) -> total 460
    const mock2 = new MockLLMAdapter([
      {
        toolCalls: [
          { id: 'c2', name: 'add_to_cart', args: { product_id: 'P020', quantity: 1 } },
          { id: 'c3', name: 'add_to_cart', args: { product_id: 'P011', quantity: 1 } }
        ]
      },
      {
        text: 'Added wheat atta and groundnut oil. Total is ₹460.00.'
      }
    ]);
    const res2 = await processTurn(
      { turn_id: 't-tc7-2', text: 'Add one 5 kg wheat atta and one litre groundnut oil.', state: res1.state, no_audio_reply: true },
      {},
      { adapterOverride: mock2, ttsAdapterOverride: ttsMock }
    );
    expect(res2.state.cart['P020']).toBe(1);
    expect(res2.state.cart['P011']).toBe(1);

    // Turn 3: Ask for ghee (P016, 330) -> 460 + 330 = 790 > 500. Assistant warns before adding.
    const mock3 = new MockLLMAdapter([
      {
        text: 'Adding ghee brings your total to ₹790, which exceeds your ₹500 budget. Should I still add it?'
      }
    ]);
    const res3 = await processTurn(
      { turn_id: 't-tc7-3', text: 'Add one ghee too.', state: res2.state, no_audio_reply: true },
      {},
      { adapterOverride: mock3, ttsAdapterOverride: ttsMock }
    );
    expect(res3.state.cart['P016']).toBeUndefined(); // Not added yet

    // Turn 4: Increase budget to 900 and add ghee
    const mock4 = new MockLLMAdapter([
      {
        toolCalls: [
          { id: 'c4', name: 'set_budget', args: { budget_inr: 900 } },
          { id: 'c5', name: 'add_to_cart', args: { product_id: 'P016', quantity: 1 } }
        ]
      },
      {
        text: 'Increased your budget to ₹900 and added ghee. Total is ₹790.00.'
      }
    ]);
    const res4 = await processTurn(
      { turn_id: 't-tc7-4', text: 'Okay, increase budget to nine hundred and add ghee.', state: res3.state, no_audio_reply: true },
      {},
      { adapterOverride: mock4, ttsAdapterOverride: ttsMock }
    );
    expect(res4.state.budget).toBe(900);
    expect(res4.state.cart['P016']).toBe(1);
  });

  it('TC9: Order safety across mid-confirmation cart change with pending-order refresh', async () => {
    const initialState: Partial<ShoppingState> = {
      cart: { P001: 1, P019: 1 }, // Sona Masoori 5kg (295) + Salt 1kg (22)
      turn_index: 0
    };

    // Turn 1: Bare "Yes" with nothing pending -> order must NOT be placed
    const mock1 = new MockLLMAdapter([
      {
        text: 'What would you like to order, or should I check your cart?'
      }
    ]);
    const res1 = await processTurn(
      { turn_id: 't-tc9-1', text: 'Yes.', state: initialState, no_audio_reply: true },
      {},
      { adapterOverride: mock1, ttsAdapterOverride: ttsMock }
    );
    expect(res1.state.order_placed).toBe(false);

    // Turn 2: "Place order." -> calls request_order_confirmation
    const mock2 = new MockLLMAdapter([
      {
        toolCalls: [{ id: 'c1', name: 'request_order_confirmation', args: {} }]
      },
      {
        text: 'Your cart has 5 kg Sona Masoori rice and 1 kg salt. Total is ₹342.00. Should I confirm?'
      }
    ]);
    const res2 = await processTurn(
      { turn_id: 't-tc9-2', text: 'Place order.', state: res1.state, no_audio_reply: true },
      {},
      { adapterOverride: mock2, ttsAdapterOverride: ttsMock }
    );
    expect(res2.state.pending_order).toBeDefined();
    expect(res2.state.pending_order?.cart_total).toBe(342);
    expect(res2.state.order_placed).toBe(false);

    // Turn 3: User changes mind mid-confirmation
    // Switches P001 (5kg, 295) to P002 (10kg, 585) -> new total 585 + 47 = 632
    // Cart mutation invalidates pending_order; model requests fresh confirmation
    const mock3 = new MockLLMAdapter([
      {
        toolCalls: [
          { id: 'c2', name: 'remove_from_cart', args: { product_id: 'P001' } },
          { id: 'c3', name: 'add_to_cart', args: { product_id: 'P002', quantity: 1 } },
          { id: 'c3b', name: 'request_order_confirmation', args: {} }
        ]
      },
      {
        text: 'Switched to the 10 kg rice pack. New total is ₹632.00. Should I confirm?'
      }
    ]);
    const res3 = await processTurn(
      { turn_id: 't-tc9-3', text: 'Wait, switch the rice to the ten kg pack.', state: res2.state, no_audio_reply: true },
      {},
      { adapterOverride: mock3, ttsAdapterOverride: ttsMock }
    );
    expect(res3.state.order_placed).toBe(false);
    expect(res3.state.pending_order?.cart_total).toBe(632);
    expect(res3.state.pending_order?.confirmation_id).toBeDefined();

    // Turn 4: Final confirmation in next turn -> places order with confirmation_id!
    const mock4 = new MockLLMAdapter([
      {
        toolCalls: [{ id: 'c4', name: 'place_order', args: { confirmation_id: res3.state.pending_order!.confirmation_id } }]
      },
      {
        text: 'Your order is confirmed! Total is ₹632.00. Thank you.'
      }
    ]);
    const res4 = await processTurn(
      { turn_id: 't-tc9-4', text: 'Yes, confirm.', state: res3.state, no_audio_reply: true },
      {},
      { adapterOverride: mock4, ttsAdapterOverride: ttsMock }
    );
    expect(res4.state.order_placed).toBe(true);
    expect(res4.state.order_total).toBe(632);
  });


  it('TP1: Profile reorder adds exact items from profile past_orders', async () => {
    const profile = {
      name: 'Ravi',
      past_orders: [
        {
          id: 'ord-past-01',
          ts: '2026-11-01T10:00:00Z',
          items: [
            { product_id: 'P005', qty: 2 },
            { product_id: 'P017', qty: 1 }
          ],
          total: 276
        }
      ]
    };

    const mockLLM = new MockLLMAdapter([
      {
        toolCalls: [
          { id: 'c1', name: 'add_to_cart', args: { product_id: 'P005', quantity: 2 } },
          { id: 'c2', name: 'add_to_cart', args: { product_id: 'P017', quantity: 1 } }
        ]
      },
      {
        text: 'Reordering your previous items: 2 kg Toor Dal and 1 kg Sugar have been added to your cart.'
      }
    ]);

    const res = await processTurn(
      {
        turn_id: 't-tp1',
        text: 'Reorder what I got last time.',
        profile,
        no_audio_reply: true
      },
      {},
      { adapterOverride: mockLLM, ttsAdapterOverride: ttsMock }
    );

    expect(res.state.cart['P005']).toBe(2);
    expect(res.state.cart['P017']).toBe(1);
  });

  it('TP2: History window truncation preserves state preferences and budget', async () => {
    // Generate 24 dummy messages to exceed the 20-message window
    const longMessages: Array<{ role: 'user' | 'assistant'; text: string }> = [];
    for (let i = 0; i < 24; i++) {
      longMessages.push({
        role: i % 2 === 0 ? 'user' : 'assistant',
        text: `Message ${i + 1}`
      });
    }

    const state: Partial<ShoppingState> = {
      budget: 600,
      preferences: {
        name: 'Ravi',
        diet: 'vegetarian'
      },
      cart: { P001: 1 } // 295
    };

    const mockLLM = new MockLLMAdapter([
      {
        toolCalls: [{ id: 'c1', name: 'add_to_cart', args: { product_id: 'P017', quantity: 1 } }]
      },
      {
        text: 'Ravi, added 1 kg sugar. Your remaining budget is ₹257.00.'
      }
    ]);

    const res = await processTurn(
      {
        turn_id: 't-tp2',
        text: 'What is my remaining budget and please add 1 kg sugar.',
        state,
        messages: longMessages,
        no_audio_reply: true
      },
      {},
      { adapterOverride: mockLLM, ttsAdapterOverride: ttsMock }
    );

    // Cart updated, budget intact, preferences intact
    expect(res.state.cart['P001']).toBe(1);
    expect(res.state.cart['P017']).toBe(1);
    expect(res.state.budget).toBe(600);
    expect(res.state.preferences.name).toBe('Ravi');
    expect(res.state.preferences.diet).toBe('vegetarian');
  });

  it('TP3: Interruption note context handling in turn', async () => {
    const state: Partial<ShoppingState> = {
      cart: { P001: 1 }
    };

    const mockLLM = new MockLLMAdapter([
      {
        toolCalls: [{ id: 'c1', name: 'update_quantity', args: { product_id: 'P001', quantity: 2 } }]
      },
      {
        text: 'Updated your cart: changed Sona Masoori rice to 2 kg.'
      }
    ]);

    const res = await processTurn(
      {
        turn_id: 't-tp3',
        text: 'Actually change the rice to 2 kg instead.',
        state,
        interrupted: { heard_sentences: 1, total_sentences: 3 },
        no_audio_reply: true
      },
      {},
      { adapterOverride: mockLLM, ttsAdapterOverride: ttsMock }
    );

    expect(res.state.cart['P001']).toBe(2);
  });
});
