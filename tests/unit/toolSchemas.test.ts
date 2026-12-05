import { describe, it, expect } from 'vitest';
import { validateToolArgs } from '../../src/tools/schemas';
import { runToolLoop } from '../../src/core/llmLoop';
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
      expect(badCompare.error_code).toBe('invalid_tool_args');
      expect(badCompare.message).toContain('2 to 3');
    }

    const badJson = validateToolArgs('set_budget', {
      __parse_error: 'Unexpected token',
      __raw_arguments: '{bad'
    });
    expect(badJson.ok).toBe(false);
    if (!badJson.ok) {
      expect(badJson.error_code).toBe('invalid_tool_json');
    }

    const legacyAddItems = validateToolArgs('add_items', {
      items: [{ text: '1 kg potato', query: 'potato', quantity: 1 }]
    });
    expect(legacyAddItems.ok).toBe(false);
    if (!legacyAddItems.ok) {
      expect(legacyAddItems.error_code).toBe('unknown_tool');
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
      expect(batchAddOk.args.confirm_over_budget).toBe(false);
    }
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
    expect(res.toolCallsExecuted[0].result.error_code).toBe('invalid_tool_args');
    expect(res.toolCallsExecuted[1].result.status).toBe('success');
  });

  it('resolves last_shown rank pointers (e.g. "1", "#2", "first") in addToCart', () => {
    const state = createInitialState();
    state.last_shown = [
      { rank: 1, product_id: 'P001', name: 'Item 1', price: 320, pack: '5 kg' },
      { rank: 2, product_id: 'P020', name: 'Item 2', price: 260, pack: '5 kg' }
    ];

    const r1 = addToCart(state, defaultCatalog, '#2', 1);
    expect(r1.status).toBe('success');
    expect(r1.product_id).toBe('P020');

    const r2 = addToCart(state, defaultCatalog, 'first', 1);
    expect(r2.status).toBe('success');
    expect(r2.product_id).toBe('P001');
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
});
