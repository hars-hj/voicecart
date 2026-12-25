import { describe, it, expect } from 'vitest';
import { processTurn } from '../../src/core/orchestrator';
import { MockLLMAdapter } from '../../src/adapters/llm/mock';
import { MockTTSAdapter } from '../../src/adapters/tts/mock';
import { ShoppingState } from '../../src/types';

describe('Category-Aware Multi-Turn Scenarios (tests/unit/scenariosRecommendations.test.ts)', () => {
  const ttsMock = new MockTTSAdapter();

  it('Multi-turn: milk discovery strictly excludes shampoo, offers complementary bread, and updates cart only on explicit consent', async () => {
    // Turn 1: Customer asks for milk
    const mockTurn1 = new MockLLMAdapter([
      {
        toolCalls: [{ id: 'c1', name: 'search_products', args: { query: 'milk' } }]
      },
      {
        text: 'We have Heritage Toned Milk 500 ml for 27 rupees and Heritage Full Cream Milk 1 L for 68 rupees. Which would you prefer?'
      }
    ]);

    const res1 = await processTurn(
      {
        turn_id: 't-rec-1',
        text: 'I want milk.',
        no_audio_reply: true
      },
      {},
      { adapterOverride: mockTurn1, ttsAdapterOverride: ttsMock }
    );

    // Verify last_search contains only drinking milk, strictly NO shampoo P065
    const shownIds = res1.state.last_search.map((i) => i.product_id);
    expect(shownIds).toContain('P013');
    expect(shownIds).toContain('P014');
    expect(shownIds).not.toContain('P065');
    expect(Object.keys(res1.state.cart).length).toBe(0);

    // Turn 2: Customer selects toned milk
    const mockTurn2 = new MockLLMAdapter([
      {
        toolCalls: [{ id: 'c2', name: 'add_to_cart', args: { product_id: 'P013', quantity: 1 } }]
      },
      {
        text: 'Added 1 packet of Heritage Toned Milk to your cart. Total is ₹27.00.'
      }
    ]);

    const res2 = await processTurn(
      {
        turn_id: 't-rec-2',
        text: 'Add 1 packet of toned milk.',
        state: res1.state,
        messages: [
          { role: 'user', text: 'I want milk.' },
          { role: 'assistant', text: res1.replyText }
        ],
        no_audio_reply: true
      },
      {},
      {
        adapterOverride: mockTurn2,
        ttsAdapterOverride: ttsMock
      }
    );

    expect(res2.state.cart['P013']).toBe(1);

    // Turn 3: Customer asks for complementary recommendations
    const mockTurn3 = new MockLLMAdapter([
      {
        toolCalls: [{ id: 'c3', name: 'recommend_complementary', args: { product_id: 'P013', limit: 2 } }]
      },
      {
        text: 'Brown Bread and Red Label Tea Powder pair nicely with milk. Would you like me to add either?'
      }
    ]);

    const res3 = await processTurn(
      {
        turn_id: 't-rec-3',
        text: 'What else goes well with this?',
        state: res2.state,
        messages: [
          { role: 'user', text: 'Add 1 packet of toned milk.' },
          { role: 'assistant', text: res2.replyText }
        ],
        no_audio_reply: true
      },
      {},
      {
        adapterOverride: mockTurn3,
        ttsAdapterOverride: ttsMock
      }
    );

    // Crucial rule: Complementary recommendations NEVER modify cart without explicit consent!
    expect(res3.state.cart['P013']).toBe(1);
    expect(res3.state.cart['P029']).toBeUndefined();
    expect(res3.state.last_recommendations.some((i) => i.product_id === 'P029' || i.product_id === 'P028')).toBe(true);

    // Turn 4: Customer gives explicit consent to add the bread
    const mockTurn4 = new MockLLMAdapter([
      {
        toolCalls: [{ id: 'c4', name: 'add_to_cart', args: { product_id: 'P029', quantity: 1 } }]
      },
      {
        text: 'Added Brown Bread to your cart. Total is ₹72.00.'
      }
    ]);

    const res4 = await processTurn(
      {
        turn_id: 't-rec-4',
        text: 'Yes, add the brown bread as well.',
        state: res3.state,
        messages: [
          { role: 'user', text: 'What else goes well with this?' },
          { role: 'assistant', text: res3.replyText }
        ],
        no_audio_reply: true
      },
      {},
      {
        adapterOverride: mockTurn4,
        ttsAdapterOverride: ttsMock
      }
    );

    expect(res4.state.cart['P013']).toBe(1);
    expect(res4.state.cart['P029']).toBe(1);
    expect(res4.replyText).toContain('72.00');
  });

  it('Customer specifically requesting "coconut milk shampoo" discovers P065 and excludes drinking milk', async () => {
    const mockTurn = new MockLLMAdapter([
      {
        toolCalls: [{ id: 'c1', name: 'search_products', args: { query: 'coconut milk shampoo' } }]
      },
      {
        text: 'Found KeshShine Coconut Milk Shampoo 200 ml for 145 rupees.'
      }
    ]);

    const res = await processTurn(
      {
        turn_id: 't-shampoo-1',
        text: 'I need coconut milk shampoo.',
        no_audio_reply: true
      },
      {},
      { adapterOverride: mockTurn, ttsAdapterOverride: ttsMock }
    );

    const ids = res.state.last_search.map((i) => i.product_id);
    expect(ids).toContain('P065');
    expect(ids).not.toContain('P013');
    expect(ids).not.toContain('P014');
  });

  it('Auto-discovery fallback surfaces milk options when LLM responds conversationally without tool calls', async () => {
    // Model returns clarifying question without calling search_products
    const mockConversationalTurn = new MockLLMAdapter([
      {
        text: 'We have Toned Milk in 500 ml for 27 rupees and Full Cream Milk in 1 L for 68 rupees. Which one would you prefer?'
      }
    ]);

    let productsEmitted: any = null;

    const res = await processTurn(
      {
        turn_id: 't-inquiry-1',
        text: 'I want milk',
        no_audio_reply: true
      },
      {
        onProducts: (ev) => { productsEmitted = ev; }
      },
      { adapterOverride: mockConversationalTurn, ttsAdapterOverride: ttsMock }
    );

    // Verify auto-discovery safety net fired
    expect(productsEmitted).not.toBeNull();
    expect(productsEmitted.kind).toBe('search');
    const emittedIds = productsEmitted.items.map((i: any) => i.id);
    expect(emittedIds).toContain('P013');
    expect(emittedIds).toContain('P014');
    expect(emittedIds).not.toContain('P065');

    // Verify state.last_search was updated
    const shownIds = res.state.last_search.map((i) => i.product_id);
    expect(shownIds).toContain('P013');
    expect(shownIds).toContain('P014');
    expect(shownIds).not.toContain('P065');
  });

  it('Complementary recommendations emit kind="complementary" to distinguish from direct search', async () => {
    const mockCompTurn = new MockLLMAdapter([
      {
        toolCalls: [{ id: 'c1', name: 'recommend_complementary', args: { product_id: 'P013', limit: 2 } }]
      },
      {
        text: 'Brown Bread and Tea powder pair well with milk. Would you like either?'
      }
    ]);

    let productsEmitted: any = null;

    const res = await processTurn(
      {
        turn_id: 't-comp-1',
        text: 'What goes well with this?',
        no_audio_reply: true
      },
      {
        onProducts: (ev) => { productsEmitted = ev; }
      },
      { adapterOverride: mockCompTurn, ttsAdapterOverride: ttsMock }
    );

    expect(productsEmitted).not.toBeNull();
    expect(productsEmitted.kind).toBe('complementary');
    expect(productsEmitted.items.length).toBeGreaterThan(0);
    expect(productsEmitted.items.some((i: any) => i.id === 'P029' || i.id === 'P028')).toBe(true);
  });

  it('Cart total and cart review turns emit kind="clear" and do not surface random suggestions', async () => {
    // LLM answers cart total query directly without tool calls
    const mockTotalTurn = new MockLLMAdapter([
      {
        text: 'Your cart total is 107 rupees for 1 kg potatoes and 1.5 kg sugar.'
      }
    ]);

    let productsEmitted: any = null;

    const res = await processTurn(
      {
        turn_id: 't-cart-total-1',
        text: 'What is my cart total?',
        state: {
          cart: { P059: 1, P017: 1.5 },
          budget: null,
          preferences: {},
          instructions: [],
          last_search: [],
          last_recommendations: [],
          pending_order: null
        },
        no_audio_reply: true
      },
      {
        onProducts: (ev) => { productsEmitted = ev; }
      },
      { adapterOverride: mockTotalTurn, ttsAdapterOverride: ttsMock }
    );

    // Verify products emitted is a clear event with 0 items
    expect(productsEmitted).not.toBeNull();
    expect(productsEmitted.kind).toBe('clear');
    expect(productsEmitted.items).toHaveLength(0);

    // Verify state.last_search was not polluted with random household cleaning items
    expect(res.state.last_search).toHaveLength(0);
  });

  it('View cart turn emits kind="clear" and does not surface Glass Cleaner Spray', async () => {
    // Model calls view_cart tool
    const mockViewCartTurn = new MockLLMAdapter([
      {
        toolCalls: [{ id: 'vc1', name: 'view_cart', args: {} }]
      },
      {
        text: 'You have 1 kg potatoes and 1.5 kg sugar in your cart. The total is 107 rupees.'
      }
    ]);

    let productsEmitted: any = null;

    const res = await processTurn(
      {
        turn_id: 't-view-cart-1',
        text: 'View cart',
        state: {
          cart: { P059: 1, P017: 1.5 },
          budget: null,
          preferences: {},
          instructions: [],
          last_search: [],
          last_recommendations: [],
          pending_order: null
        },
        no_audio_reply: true
      },
      {
        onProducts: (ev) => { productsEmitted = ev; }
      },
      { adapterOverride: mockViewCartTurn, ttsAdapterOverride: ttsMock }
    );

    expect(productsEmitted).not.toBeNull();
    expect(productsEmitted.kind).toBe('clear');
    expect(productsEmitted.items).toHaveLength(0);
    expect(res.state.last_search.some((i) => (i.name || '').toLowerCase().includes('glass cleaner'))).toBe(false);
  });
});
