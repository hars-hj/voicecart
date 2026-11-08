import { describe, it, expect } from 'vitest';
import { processTurn } from '../../src/core/orchestrator';
import { MockLLMAdapter } from '../../src/adapters/llm/mock';
import { MockTTSAdapter } from '../../src/adapters/tts/mock';
import { ShoppingState } from '../../src/types';

describe('Milestone 6 Scenario Integration Suite (tests/unit/scenarios.test.ts)', () => {
  const ttsMock = new MockTTSAdapter();

  it('TC1: Regional fraction words add loose items and packaged items correctly', async () => {
    // 1 kg toor dal (P005), 0.5 kg moong dal (P006 500g pack = 1), 0.25 kg loose jaggery (P018)
    const mockLLM = new MockLLMAdapter([
      {
        toolCalls: [
          { id: 'c1', name: 'add_to_cart', args: { product_id: 'P005', quantity: 1 } },
          { id: 'c2', name: 'add_to_cart', args: { product_id: 'P006', quantity: 1 } },
          { id: 'c3', name: 'add_to_cart', args: { product_id: 'P018', quantity: 0.25 } }
        ]
      },
      {
        text: 'మీ కార్ట్‌కి కందిపప్పు, పెసరపప్పు, బెల్లం చేర్చాను. మొత్తం ₹272.50 అవుతుంది.'
      }
    ]);

    const res = await processTurn(
      {
        turn_id: 't-tc1',
        text: 'ఒక కిలో కందిపప్పు, అర కిలో పెసరపప్పు, పావు కిలో బెల్లం ఇవ్వండి.',
        no_audio_reply: true
      },
      {},
      { adapterOverride: mockLLM, ttsAdapterOverride: ttsMock }
    );

    expect(res.state.cart['P005']).toBe(1);
    expect(res.state.cart['P006']).toBe(1);
    expect(res.state.cart['P018']).toBe(0.25);
    expect(res.replyText).toContain('272.50');
  });

  it('TC6: Out-of-stock item handling and suggested alternatives flow', async () => {
    // Turn 1: User asks for P007 (Chana dal, out of stock)
    const mockTurn1 = new MockLLMAdapter([
      {
        toolCalls: [{ id: 'c1', name: 'search_products', args: { query: 'శనగపప్పు' } }]
      },
      {
        text: 'క్షమించండి, శనగపప్పు ప్రస్తుతం అందుబాటులో లేదు. కందిపప్పు లేదా పెసరపప్పు వేయమంటారా?'
      }
    ]);

    const res1 = await processTurn(
      {
        turn_id: 't-tc6-1',
        text: 'ఒక కిలో శనగపప్పు వేయండి.',
        no_audio_reply: true
      },
      {},
      { adapterOverride: mockTurn1, ttsAdapterOverride: ttsMock }
    );

    expect(res1.state.cart['P007']).toBeUndefined();
    expect(res1.replyText).toContain('అందుబాటులో లేదు');

    // Turn 2: User agrees to substitute: "సరే, కందిపప్పే ఇవ్వండి."
    const mockTurn2 = new MockLLMAdapter([
      {
        toolCalls: [{ id: 'c2', name: 'add_to_cart', args: { product_id: 'P005', quantity: 1 } }]
      },
      {
        text: 'సరేనండి, ఒక కిలో కందిపప్పు కార్ట్‌కి చేర్చాను.'
      }
    ]);

    const res2 = await processTurn(
      {
        turn_id: 't-tc6-2',
        text: 'సరే, కందిపప్పే ఇవ్వండి.',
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
        text: 'మీ బడ్జెట్ ₹500 గా సెట్ చేశాను.'
      }
    ]);
    const res1 = await processTurn(
      { turn_id: 't-tc7-1', text: 'నా budget ఐదు వందలు.', no_audio_reply: true },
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
        text: 'గోధుమ పిండి మరియు వేరుశనగ నూనె చేర్చాను. మొత్తం ₹460.00.'
      }
    ]);
    const res2 = await processTurn(
      { turn_id: 't-tc7-2', text: 'ఒక ఐదు కిలోల గోధుమ పిండి, ఒక లీటరు వేరుశనగ నూనె వేయండి.', state: res1.state, no_audio_reply: true },
      {},
      { adapterOverride: mock2, ttsAdapterOverride: ttsMock }
    );
    expect(res2.state.cart['P020']).toBe(1);
    expect(res2.state.cart['P011']).toBe(1);

    // Turn 3: Ask for ghee (P016, 330) -> 460 + 330 = 790 > 500. Assistant warns before adding.
    const mock3 = new MockLLMAdapter([
      {
        text: 'నెయ్యి చేరిస్తే మొత్తం ₹790 అవుతుంది, ఇది మీ బడ్జెట్ ₹500 కంటే ఎక్కువ. చేర్చమంటారా?'
      }
    ]);
    const res3 = await processTurn(
      { turn_id: 't-tc7-3', text: 'ఒక నెయ్యి కూడా వేయండి.', state: res2.state, no_audio_reply: true },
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
        text: 'బడ్జెట్ ₹900 కి పెంచి నెయ్యి చేర్చాను. మొత్తం ₹790.00.'
      }
    ]);
    const res4 = await processTurn(
      { turn_id: 't-tc7-4', text: 'సరే, budget తొమ్మిది వందలకు పెంచండి, నెయ్యి వేయండి.', state: res3.state, no_audio_reply: true },
      {},
      { adapterOverride: mock4, ttsAdapterOverride: ttsMock }
    );
    expect(res4.state.budget).toBe(900);
    expect(res4.state.cart['P016']).toBe(1);
  });

  it('TC9: Order safety across mid-confirmation cart change with pending-order refresh', async () => {
    const initialState: Partial<ShoppingState> = {
      cart: { P001: 1, P019: 1 }, // Sona Masoori 5kg (295) + Besan 1kg (47) = 342
      turn_index: 0
    };

    // Turn 1: Bare "అవును" with nothing pending -> order must NOT be placed
    const mock1 = new MockLLMAdapter([
      {
        text: 'ఏమి ఆర్డర్ చేయాలో చెప్పండి లేదా కార్ట్ చెక్ చేయమంటారా?'
      }
    ]);
    const res1 = await processTurn(
      { turn_id: 't-tc9-1', text: 'అవును.', state: initialState, no_audio_reply: true },
      {},
      { adapterOverride: mock1, ttsAdapterOverride: ttsMock }
    );
    expect(res1.state.order_placed).toBe(false);

    // Turn 2: "ఆర్డర్ చేయండి." -> calls request_order_confirmation
    const mock2 = new MockLLMAdapter([
      {
        toolCalls: [{ id: 'c1', name: 'request_order_confirmation', args: {} }]
      },
      {
        text: 'మీ కార్ట్‌లో 5kg బియ్యం మరియు శనగపిండి ఉన్నాయి. మొత్తం ₹342.00. కన్ఫర్మ్ చేయమంటారా?'
      }
    ]);
    const res2 = await processTurn(
      { turn_id: 't-tc9-2', text: 'ఆర్డర్ చేయండి.', state: res1.state, no_audio_reply: true },
      {},
      { adapterOverride: mock2, ttsAdapterOverride: ttsMock }
    );
    expect(res2.state.pending_order).toBeDefined();
    expect(res2.state.pending_order?.cart_total).toBe(342);
    expect(res2.state.order_placed).toBe(false);

    // Turn 3: User changes mind mid-confirmation: "ఆగండి, బియ్యం పది కిలోలది మార్చండి."
    // Switches P001 (5kg, 295) to P002 (10kg, 585) -> new total 585 + 47 = 632
    // Must refresh pending_order and NOT place order
    const mock3 = new MockLLMAdapter([
      {
        toolCalls: [
          { id: 'c2', name: 'remove_from_cart', args: { product_id: 'P001' } },
          { id: 'c3', name: 'add_to_cart', args: { product_id: 'P002', quantity: 1 } }
        ]
      },
      {
        text: '10kg బియ్యం మార్చాను. కొత్త మొత్తం ₹632.00. కన్ఫర్మ్ చేయమంటారా?'
      }
    ]);
    const res3 = await processTurn(
      { turn_id: 't-tc9-3', text: 'ఆగండి, బియ్యం పది కిలోలది మార్చండి.', state: res2.state, no_audio_reply: true },
      {},
      { adapterOverride: mock3, ttsAdapterOverride: ttsMock }
    );
    expect(res3.state.order_placed).toBe(false);
    expect(res3.state.pending_order?.cart_total).toBe(632);
    expect(res3.state.pending_order?.refreshed_by_cart_change).toBe(true);

    // Turn 4: Final confirmation in next turn: "అవును, కన్ఫర్మ్ చేయండి." -> places order!
    const mock4 = new MockLLMAdapter([
      {
        toolCalls: [{ id: 'c4', name: 'place_order', args: {} }]
      },
      {
        text: 'మీ ఆర్డర్ కన్ఫర్మ్ అయింది! మొత్తం ₹632.00. ధన్యవాదాలు.'
      }
    ]);
    const res4 = await processTurn(
      { turn_id: 't-tc9-4', text: 'అవును, కన్ఫర్మ్ చేయండి.', state: res3.state, no_audio_reply: true },
      {},
      { adapterOverride: mock4, ttsAdapterOverride: ttsMock }
    );
    expect(res4.state.order_placed).toBe(true);
    expect(res4.state.order_total).toBe(632);
  });

  it('TL4: Mid-conversation language switching preserves cart across turns', async () => {
    // Turn 1: Telugu turn -> Telugu reply
    const mock1 = new MockLLMAdapter([
      {
        toolCalls: [{ id: 'c1', name: 'add_to_cart', args: { product_id: 'P017', quantity: 2 } }]
      },
      {
        text: 'రెండు కిలోల పంచదార చేర్చాను. మొత్తం ₹96.00.'
      }
    ]);
    const res1 = await processTurn(
      { turn_id: 't-tl4-1', text: 'రెండు కిలోల పంచదార వేయండి.', no_audio_reply: true },
      {},
      { adapterOverride: mock1, ttsAdapterOverride: ttsMock }
    );
    expect(res1.state.cart['P017']).toBe(2);
    expect(res1.state.last_user_language).toBe('te');

    // Turn 2: English turn -> English reply
    const mock2 = new MockLLMAdapter([
      {
        toolCalls: [{ id: 'c2', name: 'view_cart', args: {} }]
      },
      {
        text: 'Your current cart total is ₹96.00 for 2 kg sugar.'
      }
    ]);
    const res2 = await processTurn(
      { turn_id: 't-tl4-2', text: "What's my total?", state: res1.state, no_audio_reply: true },
      {},
      { adapterOverride: mock2, ttsAdapterOverride: ttsMock }
    );
    expect(res2.state.cart['P017']).toBe(2);
    expect(res2.state.last_user_language).toBe('en');

    // Turn 3: Switch back to Telugu -> Telugu reply
    const mock3 = new MockLLMAdapter([
      {
        toolCalls: [{ id: 'c3', name: 'add_to_cart', args: { product_id: 'P017', quantity: 1 } }]
      },
      {
        text: 'ఇంకో కిలో పంచదార చేర్చాను. మొత్తం 3 కిలోలు ₹144.00.'
      }
    ]);
    const res3 = await processTurn(
      { turn_id: 't-tl4-3', text: 'ఇంకో కిలో వేయండి.', state: res2.state, no_audio_reply: true },
      {},
      { adapterOverride: mock3, ttsAdapterOverride: ttsMock }
    );
    expect(res3.state.cart['P017']).toBe(3);
    expect(res3.state.last_user_language).toBe('te');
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
        text: 'Ravi garu, added 1 kg sugar. Your remaining budget is ₹257.00.'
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
