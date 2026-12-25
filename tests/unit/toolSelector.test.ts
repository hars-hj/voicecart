import { describe, it, expect } from 'vitest';
import { createInitialState, recomputeState } from '../../src/core/state';
import { TOOL_DEFINITIONS } from '../../src/tools/registry';
import { selectToolsForTurn } from '../../src/tools/toolSelector';
import { runToolLoop } from '../../src/core/llmLoop';
import { LLMAdapter, ChatMessage, LLMStreamEvent } from '../../src/adapters/llm/types';
import { computeCartHash } from '../../src/tools/guards';

const BUCKET_1 = [
  'search_products',
  'batch_search_products',
  'view_cart',
  'get_order_history',
  'set_budget',
  'save_preference',
  'save_instruction'
];

const BUCKET_2 = [
  'update_quantity',
  'remove_from_cart',
  'replace_cart_item',
  'clear_cart',
  'request_order_confirmation'
];

const BUCKET_5 = [
  'add_to_cart',
  'batch_add_to_cart',
  'get_product_details',
  'compare_products',
  'recommend_complementary'
];

function toolNames(state: ReturnType<typeof createInitialState>): string[] {
  return selectToolsForTurn(state).map((t) => t.name);
}

function expectDeterministicOrder(names: string[]) {
  const allOrder = TOOL_DEFINITIONS.map((t) => t.name);
  const expected = allOrder.filter((n) => names.includes(n));
  expect(names).toEqual(expected);
}

describe('selectToolsForTurn (Buckets 1–5)', () => {
  it('returns exact 7 Bucket-1 tools on a fresh Turn 1 state', () => {
    const state = createInitialState();
    const names = toolNames(state);
    expect(names).toHaveLength(7);
    expect(new Set(names)).toEqual(new Set(BUCKET_1));
    expectDeterministicOrder(names);
  });

  it('unlocks Bucket 5 after search_products populates last_search', () => {
    const state = createInitialState();
    state.last_search = [{ rank: 1, product_id: 'P001', name: 'Sona Masoori Rice', price: 295, pack: '5 kg' }];
    const names = toolNames(state);
    expect(names).toHaveLength(12);
    expect(new Set(names)).toEqual(new Set([...BUCKET_1, ...BUCKET_5]));
    expectDeterministicOrder(names);
  });

  it('unlocks Bucket 5 after get_order_history populates last_order_product_ids even with empty cart and last_search', () => {
    const state = createInitialState();
    state.last_order_product_ids = ['P013', 'P017'];
    const names = toolNames(state);
    expect(names).toHaveLength(12);
    expect(new Set(names)).toEqual(new Set([...BUCKET_1, ...BUCKET_5]));
    expectDeterministicOrder(names);
  });

  it('unlocks Bucket 2 and Bucket 5 when cart has items', () => {
    const state = createInitialState();
    state.cart = { P013: 1 };
    const names = toolNames(state);
    expect(names).toHaveLength(17);
    expect(new Set(names)).toEqual(new Set([...BUCKET_1, ...BUCKET_2, ...BUCKET_5]));
    expectDeterministicOrder(names);
  });

  it('keeps place_order hidden on the same turn as confirmation and unlocks it on a later turn', () => {
    const state = createInitialState();
    state.cart = { P019: 1 };
    state.turn_index = 2;
    state.confirmation_turn_index = 2;
    state.pending_order = {
      confirmation_id: 'CONF-TEST01',
      cart_hash: computeCartHash(state.cart),
      cart_total: 22,
      confirmation_turn: 2,
      items_count: 1
    };

    const sameTurnNames = toolNames(state);
    expect(sameTurnNames).not.toContain('place_order');
    expectDeterministicOrder(sameTurnNames);

    state.turn_index = 3;
    const nextTurnNames = toolNames(state);
    expect(nextTurnNames).toContain('place_order');
    expect(nextTurnNames).toHaveLength(18);
    expectDeterministicOrder(nextTurnNames);
  });

  it('toggles Bucket 4 undo tools based on budget, preferences, and instructions', () => {
    const state = createInitialState();
    expect(toolNames(state)).not.toContain('clear_budget');
    expect(toolNames(state)).not.toContain('remove_preference');
    expect(toolNames(state)).not.toContain('clear_instructions');

    state.budget = 500;
    expect(toolNames(state)).toContain('clear_budget');
    expect(toolNames(state)).not.toContain('remove_preference');
    expect(toolNames(state)).not.toContain('clear_instructions');

    state.preferences = { diet: 'veg' };
    expect(toolNames(state)).toContain('remove_preference');

    state.instructions = ['Speak briefly'];
    expect(toolNames(state)).toContain('clear_instructions');
    expectDeterministicOrder(toolNames(state));

    state.budget = null;
    state.preferences = {};
    state.instructions = [];
    expect(toolNames(state)).toHaveLength(7);
  });

  it('defaults and deduplicates last_order_product_ids in recomputeState', () => {
    const fromEmpty = recomputeState({});
    expect(fromEmpty.last_order_product_ids).toEqual([]);

    const fromDupes = recomputeState({ last_order_product_ids: ['P013', ' P017 ', 'P013', ''] });
    expect(fromDupes.last_order_product_ids).toEqual(['P013', 'P017']);
  });
});

describe('runToolLoop dynamic tool binding & confirmation_id injection', () => {
  it('re-evaluates selectToolsForTurn between iterations so Iteration 1 unlocks Iteration 2 tools', async () => {
    const seenToolCounts: number[] = [];
    const seenToolNamesPerCall: string[][] = [];
    let callIdx = 0;

    const spyAdapter: LLMAdapter = {
      name: 'spy-mock',
      async *generateStream(
        _sys: string,
        _msgs: ChatMessage[],
        tools: any[]
      ): AsyncGenerator<LLMStreamEvent, void, unknown> {
        callIdx++;
        seenToolCounts.push(tools.length);
        seenToolNamesPerCall.push(tools.map((t) => t.name));

        if (callIdx === 1) {
          yield {
            type: 'tool_call',
            tool_call_id: 'c1',
            tool_name: 'search_products',
            tool_args: { query: 'salt' }
          };
          yield { type: 'done' };
          return;
        }
        if (callIdx === 2) {
          yield {
            type: 'tool_call',
            tool_call_id: 'c2',
            tool_name: 'add_to_cart',
            tool_args: { product_id: 'P019', quantity: 1 }
          };
          yield { type: 'done' };
          return;
        }
        yield { type: 'text_delta', text: 'Added salt to your cart.' };
        yield { type: 'done' };
      }
    };

    const state = createInitialState();
    const res = await runToolLoop(
      'System',
      [{ role: 'user', content: 'Add salt' }],
      state,
      spyAdapter,
      { dynamicToolBinding: true }
    );

    expect(res.modelCallsCount).toBe(3);
    expect(seenToolCounts).toEqual([7, 12, 17]);
    expect(seenToolNamesPerCall[0]).not.toContain('add_to_cart');
    expect(seenToolNamesPerCall[1]).toContain('add_to_cart');
    expect(seenToolNamesPerCall[1]).not.toContain('request_order_confirmation');
    expect(seenToolNamesPerCall[2]).toContain('request_order_confirmation');
  });

  it('injects pending_order.confirmation_id when LLM invokes place_order with empty args', async () => {
    let callIdx = 0;
    const spyAdapter: LLMAdapter = {
      name: 'spy-place-order',
      async *generateStream(
        _sys: string,
        _msgs: ChatMessage[],
        tools: any[]
      ): AsyncGenerator<LLMStreamEvent, void, unknown> {
        callIdx++;
        if (callIdx === 1) {
          expect(tools.map((t) => t.name)).toContain('place_order');
          yield {
            type: 'tool_call',
            tool_call_id: 'c_place',
            tool_name: 'place_order',
            tool_args: {}
          };
          yield { type: 'done' };
          return;
        }
        yield { type: 'text_delta', text: 'Your order is placed.' };
        yield { type: 'done' };
      }
    };

    const state = createInitialState();
    state.cart = { P019: 1 };
    state.turn_index = 2;
    state.confirmation_turn_index = 1;
    state.pending_order = {
      confirmation_id: 'CONF-INJECT99',
      cart_hash: computeCartHash(state.cart),
      cart_total: 22,
      confirmation_turn: 1,
      items_count: 1
    };

    const res = await runToolLoop(
      'System',
      [{ role: 'user', content: 'Yes, confirm.' }],
      state,
      spyAdapter,
      { dynamicToolBinding: true }
    );

    expect(res.toolCallsExecuted[0].name).toBe('place_order');
    expect(res.toolCallsExecuted[0].result.status).toBe('OK');
    expect(state.order_placed).toBe(true);
    expect(state.order_total).toBe(22);
    expect(state.pending_order).toBeNull();
  });

  it('binds all 21 tools statically when DYNAMIC_TOOL_BINDING is disabled', async () => {
    const prevEnv = process.env.DYNAMIC_TOOL_BINDING;
    delete process.env.DYNAMIC_TOOL_BINDING;

    try {
      const seenToolCounts: number[] = [];
      let callIdx = 0;

      const spyAdapter: LLMAdapter = {
        name: 'spy-static',
        async *generateStream(
          _sys: string,
          _msgs: ChatMessage[],
          tools: any[]
        ): AsyncGenerator<LLMStreamEvent, void, unknown> {
          callIdx++;
          seenToolCounts.push(tools.length);
          if (callIdx === 1) {
            yield {
              type: 'tool_call',
              tool_call_id: 'c1',
              tool_name: 'search_products',
              tool_args: { query: 'salt' }
            };
            yield { type: 'done' };
            return;
          }
          yield { type: 'text_delta', text: 'Found salt.' };
          yield { type: 'done' };
        }
      };

      const state = createInitialState();
      await runToolLoop('System', [{ role: 'user', content: 'Find salt' }], state, spyAdapter);
      expect(seenToolCounts).toEqual([TOOL_DEFINITIONS.length, TOOL_DEFINITIONS.length]);
    } finally {
      if (prevEnv === undefined) {
        delete process.env.DYNAMIC_TOOL_BINDING;
      } else {
        process.env.DYNAMIC_TOOL_BINDING = prevEnv;
      }
    }
  });
});
