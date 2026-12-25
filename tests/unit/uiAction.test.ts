import http from 'http';
import { AddressInfo } from 'net';
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import WebSocket from 'ws';
import { createApp } from '../../src/server';
import { attachWebSocketServer, AttachedWebSocketServer } from '../../src/api/ws';
import { SessionTurnManager } from '../../src/api/sessionTurnManager';
import { createInitialState } from '../../src/core/state';
import { defaultCatalog } from '../../src/tools/catalog';
import { ShoppingState } from '../../src/types';

function waitForMessage(
  ws: WebSocket,
  predicate: (msg: any) => boolean,
  timeoutMs = 3000
): Promise<any> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      ws.off('message', onMsg);
      reject(new Error('Timed out waiting for WebSocket message'));
    }, timeoutMs);

    const onMsg = (raw: WebSocket.RawData) => {
      const parsed = JSON.parse(raw.toString('utf8'));
      if (predicate(parsed)) {
        clearTimeout(timer);
        ws.off('message', onMsg);
        resolve(parsed);
      }
    };
    ws.on('message', onMsg);
  });
}

async function sendUiActionAndWait(ws: WebSocket, payload: Record<string, any>) {
  const actionId = payload.action_id || `ui_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
  const events: any[] = [];
  const onMsg = (raw: WebSocket.RawData) => {
    const parsed = JSON.parse(raw.toString('utf8'));
    if (parsed.turn_id === actionId) {
      events.push(parsed);
    }
  };
  ws.on('message', onMsg);

  const resultPromise = waitForMessage(
    ws,
    (msg) => msg.type === 'ui_action_result' && msg.turn_id === actionId
  );
  ws.send(JSON.stringify({ type: 'ui_action', action_id: actionId, ...payload }));
  const result = await resultPromise;
  ws.off('message', onMsg);

  const stateMsg = events.find((e) => e.type === 'state');
  return { result: result.data, stateMsg: stateMsg?.data, events };
}

describe('WebSocket ui_action deterministic handler', () => {
  let server: http.Server;
  let attached: AttachedWebSocketServer;
  let baseUrl: string;

  beforeEach(async () => {
    const app = createApp({ sessionStore: null });
    server = http.createServer(app);
    attached = attachWebSocketServer(server, {
      catalog: defaultCatalog,
      sessionStore: null
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const port = (server.address() as AddressInfo).port;
    baseUrl = `ws://127.0.0.1:${port}/ws`;
  });

  afterEach(async () => {
    await attached.close();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it('adds, updates, removes cart items, invalidates pending_order, and records UI context notes', async () => {
    const ws = new WebSocket(baseUrl);
    await waitForMessage(ws, (m) => m.type === 'session_sync');

    // Add Sugar 1 kg (P017, ₹48)
    const addRes = await sendUiActionAndWait(ws, {
      action: 'add_to_cart',
      product_id: 'P017',
      quantity: 1,
      unit: 'pack'
    });
    expect(addRes.result.ok).toBe(true);
    expect(addRes.stateMsg.cart_total).toBe(48);
    expect(addRes.result.context_note).toContain('[User updated cart via UI:');
    expect(addRes.result.context_note).toContain('Sugar 1 kg');
    expect(addRes.result.context_note).toContain('₹48');
    // Confirm state event was emitted before ui_action_result
    expect(addRes.events.map((e) => e.type)).toEqual(['state', 'ui_action_result']);

    // Update qty to 2
    const updRes = await sendUiActionAndWait(ws, {
      action: 'update_quantity',
      product_id: 'P017',
      quantity: 2,
      unit: 'pack',
      state: addRes.stateMsg.state
    });
    expect(updRes.result.ok).toBe(true);
    expect(updRes.stateMsg.cart_total).toBe(96);

    // Request checkout confirmation
    const confRes = await sendUiActionAndWait(ws, {
      action: 'request_order_confirmation',
      state: updRes.stateMsg.state
    });
    expect(confRes.result.ok).toBe(true);
    expect(confRes.stateMsg.state.pending_order?.confirmation_id).toMatch(/^CONF-/);

    // Mutate cart via remove_from_cart -> must invalidate pending_order
    const remRes = await sendUiActionAndWait(ws, {
      action: 'remove_from_cart',
      product_id: 'P017',
      state: confRes.stateMsg.state
    });
    expect(remRes.result.ok).toBe(true);
    expect(remRes.stateMsg.cart_total).toBe(0);
    expect(remRes.stateMsg.state.pending_order).toBeNull();
    expect(remRes.result.context_note).toContain('removed Sugar 1 kg');

    ws.close();
  });

  it('enforces OVER_BUDGET guard without mutating cart and permits later-turn override', async () => {
    const ws = new WebSocket(baseUrl);
    await waitForMessage(ws, (m) => m.type === 'session_sync');

    const budgetRes = await sendUiActionAndWait(ws, {
      action: 'set_budget',
      amount_inr: 100
    });
    expect(budgetRes.result.ok).toBe(true);
    expect(budgetRes.stateMsg.state.budget).toBe(100);

    // Same-turn override attempt without prior rejection must still be blocked
    const sameTurnRes = await sendUiActionAndWait(ws, {
      action: 'add_to_cart',
      product_id: 'P001', // ₹320
      quantity: 1,
      unit: 'pack',
      confirm_over_budget: true,
      state: budgetRes.stateMsg.state
    });
    expect(sameTurnRes.result.ok).toBe(false);
    expect(sameTurnRes.result.error_code).toBe('OVER_BUDGET');
    expect(sameTurnRes.stateMsg.cart_total).toBe(0);
    expect(sameTurnRes.stateMsg.state.pending_over_budget_turn).toBeTypeOf('number');

    // Subsequent user tap overriding budget succeeds
    const overrideRes = await sendUiActionAndWait(ws, {
      action: 'add_to_cart',
      product_id: 'P001',
      quantity: 1,
      unit: 'pack',
      confirm_over_budget: true,
      state: sameTurnRes.stateMsg.state
    });
    expect(overrideRes.result.ok).toBe(true);
    expect(overrideRes.stateMsg.cart_total).toBe(320);

    ws.close();
  });

  it('enforces clear_cart confirmation and order guard on checkout -> place_order', async () => {
    const ws = new WebSocket(baseUrl);
    await waitForMessage(ws, (m) => m.type === 'session_sync');

    const addRes = await sendUiActionAndWait(ws, {
      action: 'add_to_cart',
      product_id: 'P013', // Toned Milk ₹27
      quantity: 2,
      unit: 'pack'
    });
    expect(addRes.stateMsg.cart_total).toBe(54);

    // clear_cart without prior prompt is rejected
    const clearPrompt = await sendUiActionAndWait(ws, {
      action: 'clear_cart',
      confirm: false,
      state: addRes.stateMsg.state
    });
    expect(clearPrompt.result.ok).toBe(false);
    expect(clearPrompt.result.error_code).toBe('CONFIRMATION_REQUIRED');
    expect(clearPrompt.stateMsg.cart_total).toBe(54);

    // Place order without confirmation must fail
    const badPlace = await sendUiActionAndWait(ws, {
      action: 'place_order',
      confirmation_id: 'CONF-FAKE',
      state: clearPrompt.stateMsg.state
    });
    expect(badPlace.result.ok).toBe(false);
    expect(badPlace.result.error_code).toBe('CONFIRMATION_REQUIRED');

    // Request confirmation then place order with wrong ID -> mismatch
    const confRes = await sendUiActionAndWait(ws, {
      action: 'request_order_confirmation',
      state: badPlace.stateMsg.state
    });
    const confId = confRes.stateMsg.state.pending_order.confirmation_id;

    const mismatch = await sendUiActionAndWait(ws, {
      action: 'place_order',
      confirmation_id: 'CONF-WRONG',
      state: confRes.stateMsg.state
    });
    expect(mismatch.result.ok).toBe(false);
    expect(mismatch.result.error_code).toBe('CONFIRMATION_MISMATCH');

    // Place order with valid confirmation_id on later turn -> succeeds
    const placed = await sendUiActionAndWait(ws, {
      action: 'place_order',
      confirmation_id: confId,
      state: mismatch.stateMsg.state
    });
    expect(placed.result.ok).toBe(true);
    expect(placed.stateMsg.cart_total).toBe(0);
    expect(placed.result.order_event?.total).toBe(54);
    expect(placed.result.context_note).toContain('[User placed order via UI:');

    // Add again and verify clear_cart confirmation succeeds on later turn
    const addAgain = await sendUiActionAndWait(ws, {
      action: 'add_to_cart',
      product_id: 'P013',
      quantity: 1,
      unit: 'pack',
      state: placed.stateMsg.state
    });
    const clear1 = await sendUiActionAndWait(ws, {
      action: 'clear_cart',
      confirm: false,
      state: addAgain.stateMsg.state
    });
    expect(clear1.result.ok).toBe(false);
    const clear2 = await sendUiActionAndWait(ws, {
      action: 'clear_cart',
      confirm: true,
      state: clear1.stateMsg.state
    });
    expect(clear2.result.ok).toBe(true);
    expect(clear2.stateMsg.cart_total).toBe(0);

    ws.close();
  });

  it('manages preferences and standing instructions deterministically', async () => {
    const ws = new WebSocket(baseUrl);
    await waitForMessage(ws, (m) => m.type === 'session_sync');

    const savePref = await sendUiActionAndWait(ws, {
      action: 'save_preference',
      key: 'diet',
      value: 'veg'
    });
    expect(savePref.result.ok).toBe(true);
    expect(savePref.stateMsg.state.preferences.diet).toBe('veg');

    const remPref = await sendUiActionAndWait(ws, {
      action: 'remove_preference',
      key: 'diet',
      state: savePref.stateMsg.state
    });
    expect(remPref.result.ok).toBe(true);
    expect(remPref.stateMsg.state.preferences.diet).toBeUndefined();

    const saveInst = await sendUiActionAndWait(ws, {
      action: 'save_instruction',
      text: 'Keep replies concise',
      state: remPref.stateMsg.state
    });
    expect(saveInst.result.ok).toBe(true);
    expect(saveInst.stateMsg.state.instructions).toEqual(['Keep replies concise']);

    const clearInst = await sendUiActionAndWait(ws, {
      action: 'clear_instructions',
      state: saveInst.stateMsg.state
    });
    expect(clearInst.result.ok).toBe(true);
    expect(clearInst.stateMsg.state.instructions).toEqual([]);

    ws.close();
  });

  it('serializes ui_action behind an active session task and preserves guard turns in postgres mode', async () => {
    const manager = new SessionTurnManager();
    const order: string[] = [];
    let storedState: ShoppingState = createInitialState();
    storedState.budget = 100;
    const storedMessages: Array<{ role: 'user' | 'assistant'; text: string }> = [];

    const mockStore: any = {
      async withSessionLock(_id: string, fn: () => Promise<any>) {
        order.push('lock_enter');
        const out = await fn();
        order.push('lock_exit');
        return out;
      },
      async loadSession(id: string) {
        return {
          sessionId: id,
          userId: null,
          user: null,
          state: structuredClone(storedState),
          messages: [...storedMessages]
        };
      },
      async saveTurnOutcome(params: any) {
        storedState = structuredClone(params.state);
        if (params.userText) {
          storedMessages.push({ role: 'user', text: params.userText });
        }
      }
    };

    const sessionRecord: any = { sessionId: 'pg-sess-1', userId: null, user: null, state: storedState, messages: [] };
    const emitted: any[] = [];
    const emit = (type: string, tid: string, data: any) => emitted.push({ type, tid, data });

    // Hold execChain briefly to prove ui_action waits behind prior work
    const rt = manager.getRuntime('pg-sess-1');
    let releaseBlocker!: () => void;
    rt.execChain = new Promise<void>((resolve) => {
      releaseBlocker = () => {
        order.push('voice_done');
        resolve();
      };
    });

    const p1 = manager.handleUiAction(
      'pg-sess-1',
      { type: 'ui_action', action_id: 'a1', action: 'add_to_cart', product_id: 'P001', quantity: 1, unit: 'pack' },
      { catalog: defaultCatalog, sessionStore: mockStore, sessionRecord },
      emit
    );

    expect(order).toEqual([]);
    releaseBlocker();
    await p1;
    expect(order).toEqual(['voice_done', 'lock_enter', 'lock_exit']);
    expect(emitted.find((e) => e.tid === 'a1' && e.type === 'ui_action_result')?.data.error_code).toBe(
      'OVER_BUDGET'
    );

    // Next tap overrides budget using runtime-tracked pendingOverBudgetTurn (no DB columns required)
    await manager.handleUiAction(
      'pg-sess-1',
      {
        type: 'ui_action',
        action_id: 'a2',
        action: 'add_to_cart',
        product_id: 'P001',
        quantity: 1,
        unit: 'pack',
        confirm_over_budget: true
      },
      { catalog: defaultCatalog, sessionStore: mockStore, sessionRecord },
      emit
    );
    expect(emitted.find((e) => e.tid === 'a2' && e.type === 'ui_action_result')?.data.ok).toBe(true);
    expect(storedState.cart.P001).toBe(1);
    expect(storedMessages.at(-1)?.text).toContain('[User updated cart via UI:');
  });

  it('reorders via ui_action batch_add_to_cart, reports skipped OUT_OF_STOCK items, and enforces OVER_BUDGET', async () => {
    const ws = new WebSocket(baseUrl);
    await waitForMessage(ws, (m) => m.type === 'session_sync');

    const outOfStockProduct = defaultCatalog.getAll().find((p) => !p.in_stock);
    expect(outOfStockProduct).toBeDefined();

    const batchRes = await sendUiActionAndWait(ws, {
      action: 'batch_add_to_cart',
      items: [
        { product_id: 'P013', quantity: 2, unit: 'pack' }, // Toned Milk ₹27 * 2 = ₹54
        { product_id: outOfStockProduct!.id, quantity: 1, unit: 'pack' }
      ]
    });
    expect(batchRes.result.ok).toBe(true);
    expect(batchRes.stateMsg.cart_total).toBe(54);
    expect(batchRes.result.context_note).toContain('[User updated cart via UI:');
    expect(batchRes.result.context_note).toContain('skipped');
    const processed = batchRes.result.data?.items_processed;
    expect(Array.isArray(processed)).toBe(true);
    expect(processed[0].status).toBe('OK');
    expect(processed[1].status).toBe('REJECTED');
    expect(processed[1].error_code).toBe('OUT_OF_STOCK');

    // Enforce OVER_BUDGET on batch_add_to_cart
    const setBudget = await sendUiActionAndWait(ws, {
      action: 'set_budget',
      amount_inr: 100,
      state: batchRes.stateMsg.state
    });
    expect(setBudget.result.ok).toBe(true);

    const overBudgetBatch = await sendUiActionAndWait(ws, {
      action: 'batch_add_to_cart',
      items: [{ product_id: 'P001', quantity: 1, unit: 'pack' }], // ₹320
      state: setBudget.stateMsg.state
    });
    expect(overBudgetBatch.result.ok).toBe(false);
    expect(overBudgetBatch.result.error_code).toBe('OVER_BUDGET');
    expect(overBudgetBatch.stateMsg.cart_total).toBe(54);

    // Override on subsequent turn succeeds
    const overrideBatch = await sendUiActionAndWait(ws, {
      action: 'batch_add_to_cart',
      items: [{ product_id: 'P001', quantity: 1, unit: 'pack' }],
      confirm_over_budget: true,
      state: overBudgetBatch.stateMsg.state
    });
    expect(overrideBatch.result.ok).toBe(true);
    expect(overrideBatch.stateMsg.cart_total).toBe(374);

    ws.close();
  });
});
