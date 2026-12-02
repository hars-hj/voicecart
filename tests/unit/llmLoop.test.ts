import { describe, it, expect, beforeEach } from 'vitest';
import { runToolLoop, hasToolSyntaxLeak } from '../../src/core/llmLoop';
import { MockLLMAdapter } from '../../src/adapters/llm/mock';
import { createInitialState } from '../../src/core/state';
import { ShoppingState } from '../../src/types';
import { defaultCatalog } from '../../src/tools/catalog';

describe('Tool Loop unit tests', () => {
  let mock: MockLLMAdapter;
  let state: ShoppingState;

  beforeEach(() => {
    mock = new MockLLMAdapter();
    state = createInitialState();
  });

  it('detects tool-syntax leaks in replies', () => {
    expect(hasToolSyntaxLeak('Calling default_api:search_products')).toBe(true);
    expect(hasToolSyntaxLeak('Here is the item: <tool_call>')).toBe(true);
    expect(hasToolSyntaxLeak('function_call: add_to_cart')).toBe(true);
    expect(hasToolSyntaxLeak('{"name": "add_to_cart", "arguments": {"quantity": 1}}')).toBe(true);
    expect(hasToolSyntaxLeak('Sure, I added one packet of toor dal to your cart.')).toBe(false);
  });

  it('executes tool call and returns final reply', async () => {
    // Step 1: Model calls add_to_cart
    mock.scriptResponse(undefined, [
      { name: 'add_to_cart', args: { product_id: 'P020', quantity: 1 } }
    ]);
    // Step 2: Model speaks final confirmation
    mock.scriptResponse('Added whole wheat atta to your cart. Total is 260 rupees.');

    const toolsEmitted: any[] = [];
    const res = await runToolLoop(
      'System prompt',
      [{ role: 'user', content: 'Add whole wheat atta' }],
      state,
      mock,
      {
        callbacks: {
          onTool: (t) => toolsEmitted.push(t)
        }
      }
    );

    expect(res.replyText).toBe('Added whole wheat atta to your cart. Total is 260 rupees.');
    expect(res.modelCallsCount).toBe(2);
    expect(toolsEmitted).toHaveLength(1);
    expect(toolsEmitted[0].name).toBe('add_to_cart');
    expect(toolsEmitted[0].ok).toBe(true);
    expect(state.cart['P020']).toBe(1);
  });

  it('handles multi-tool execution in a single step (parallel tool calls)', async () => {
    // Model calls add_to_cart for Atta and Salt in the same step
    mock.scriptResponse(undefined, [
      { name: 'add_to_cart', args: { product_id: 'P020', quantity: 1 } },
      { name: 'add_to_cart', args: { product_id: 'P019', quantity: 2 } }
    ]);
    mock.scriptResponse('Added atta and 2 salt packets.');

    const res = await runToolLoop('System', [], state, mock);
    expect(res.modelCallsCount).toBe(2);
    expect(state.cart['P020']).toBe(1);
    expect(state.cart['P019']).toBe(2);
  });

  it('throws an error on tool loop overflow (exceeding 6 calls)', async () => {
    // Script 7 consecutive tool calls without ever returning a text reply
    for (let i = 0; i < 7; i++) {
      mock.scriptResponse(undefined, [{ name: 'view_cart', args: {} }]);
    }

    await expect(runToolLoop('System', [], state, mock, { maxCalls: 6 })).rejects.toThrow(
      /Tool loop overflow/i
    );
  });
});
