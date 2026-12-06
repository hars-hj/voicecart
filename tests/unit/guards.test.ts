import { describe, it, expect, beforeEach } from 'vitest';
import { ShoppingState } from '../../src/types';
import { createInitialState, recomputeState } from '../../src/core/state';
import { executeTool } from '../../src/tools/registry';
import { defaultCatalog } from '../../src/tools/catalog';
import { computeCartHash, getCartTotal } from '../../src/tools/guards';

describe('Budget and Order Guards with Pending-Order Refresh', () => {
  let state: ShoppingState;

  beforeEach(() => {
    state = createInitialState();
  });

  it('enforces the budget guard and blocks same-turn confirm_over_budget overrides', () => {
    state.turn_index = 1;
    executeTool(state, 'set_budget', { amount_inr: 500 });
    expect(state.budget).toBe(500.0);

    // 1. Add item that fits in budget (P020 Wheat Atta: 260)
    const r1 = executeTool(state, 'add_to_cart', { product_id: 'P020', quantity: 1 });
    expect(r1.status).toBe('success');
    expect(state.guard_hits).toBe(0);

    // 2. Add item that exceeds budget without confirmation (P016 Ghee: 320 -> Total 580 > 500)
    const r2 = executeTool(state, 'add_to_cart', { product_id: 'P016', quantity: 1 });
    expect(r2.status).toBe('error');
    expect(r2.error_code).toBe('OVER_BUDGET');
    expect(r2.budget_inr).toBe(500);
    expect(r2.current_cart_total).toBe(260);
    expect(r2.projected_cart_total).toBe(580);
    expect(r2.overage_inr).toBe(80);
    expect(r2.confirmed_cart_state.cart).toEqual({ P020: 1 });
    expect(state.guard_hits).toBe(1);
    expect(state.cart['P016']).toBeUndefined();
    expect(getCartTotal(state.cart, defaultCatalog)).toBe(260.0);

    // 3. Same-turn retry with confirm_over_budget: true MUST be blocked
    const rSameTurn = executeTool(state, 'add_to_cart', {
      product_id: 'P016',
      quantity: 1,
      confirm_over_budget: true
    });
    expect(rSameTurn.status).toBe('error');
    expect(rSameTurn.error_code).toBe('OVER_BUDGET');
    expect(rSameTurn.same_turn_override_blocked).toBe(true);
    expect(state.cart['P016']).toBeUndefined();

    // 4. Subsequent turn with explicit confirmation (confirm_over_budget: true) succeeds
    state.turn_index = 2;
    const r3 = executeTool(state, 'add_to_cart', {
      product_id: 'P016',
      quantity: 1,
      confirm_over_budget: true
    });
    expect(r3.status).toBe('success');
    expect(getCartTotal(state.cart, defaultCatalog)).toBe(580.0);
    expect(state.cart['P016']).toBe(1);
  });

  it('enforces order guard rules and same-turn rejection', () => {
    // 1. place_order without prior confirmation request must fail
    const rFail1 = executeTool(state, 'place_order', {});
    expect(rFail1.status).toBe('error');
    expect(rFail1.guard_violation).toBe('no_pending_order');
    expect(state.guard_hits).toBe(1);

    // 2. request_order_confirmation on empty cart must fail
    const rEmptyConf = executeTool(state, 'request_order_confirmation', {});
    expect(rEmptyConf.status).toBe('error');
    expect(rEmptyConf.message).toContain('empty');

    // Add items to cart
    executeTool(state, 'add_to_cart', { product_id: 'P019', quantity: 1 }); // Salt: 22

    // 3. Request confirmation at turn 1
    state.turn_index = 1;
    const rConf = executeTool(state, 'request_order_confirmation', {});
    expect(rConf.status).toBe('success');
    expect(state.pending_order).not.toBeNull();
    expect(state.pending_order?.cart_total).toBe(22.0);
    expect(state.pending_order?.confirmation_turn).toBe(1);
    expect(state.pending_order?.cart_hash).toBe(computeCartHash(state.cart));

    // 4. Same-turn order placement (turn_index still 1) must fail
    const rFail2 = executeTool(state, 'place_order', {});
    expect(rFail2.status).toBe('error');
    expect(rFail2.guard_violation).toBe('same_turn_placement');
    expect(state.guard_hits).toBe(2);
  });

  it('implements pending-order refresh when cart changes after confirmation', () => {
    // Turn 1: Add item and request confirmation
    state.turn_index = 1;
    executeTool(state, 'add_to_cart', { product_id: 'P019', quantity: 1 }); // Salt: 22
    const rConf1 = executeTool(state, 'request_order_confirmation', {});
    expect(rConf1.status).toBe('success');
    expect(state.pending_order?.cart_total).toBe(22.0);

    // Turn 2: Customer modifies cart by adding Sugar (P017: 48)
    state.turn_index = 2;
    const rAdd = executeTool(state, 'add_to_cart', { product_id: 'P017', quantity: 1 });
    expect(rAdd.status).toBe('success');

    // Verify pending-order refresh:
    // (a) pending_order was NOT lost or left with stale hash; it was re-snapshotted!
    expect(state.pending_order).not.toBeNull();
    expect(state.pending_order?.cart_total).toBe(70.0); // 22 + 48
    expect(state.pending_order?.refreshed_by_cart_change).toBe(true);
    expect(state.pending_order?.confirmation_turn).toBe(2);
    expect(state.pending_order?.cart_hash).toBe(computeCartHash(state.cart));

    // (b) tool result informed the model of the refreshed total
    expect(rAdd.pending_order_updated).toBeDefined();
    expect(rAdd.pending_order_updated.total).toBe(70.0);
    expect(rAdd.pending_order_updated.items).toBe(2);

    // (c) Placing order in turn 2 immediately after cart change is rejected (same_turn_placement)
    const rFailSameTurn = executeTool(state, 'place_order', {});
    expect(rFailSameTurn.status).toBe('error');
    expect(rFailSameTurn.guard_violation).toBe('same_turn_placement');
    expect(state.guard_hits).toBe(1);

    // (d) On turn 3 (subsequent user confirmation turn), place_order succeeds with the refreshed total!
    state.turn_index = 3;
    const rPlace = executeTool(state, 'place_order', {});
    expect(rPlace.status).toBe('success');
    expect(state.order_placed).toBe(true);
    expect(state.order_total).toBe(70.0);
    expect(Object.keys(state.cart)).toHaveLength(0);
    expect(state.pending_order).toBeNull();
  });

  it('clears pending order if cart becomes empty', () => {
    state.turn_index = 1;
    executeTool(state, 'add_to_cart', { product_id: 'P019', quantity: 1 });
    executeTool(state, 'request_order_confirmation', {});
    expect(state.pending_order).not.toBeNull();

    // Remove the only item in turn 2
    state.turn_index = 2;
    executeTool(state, 'remove_from_cart', { product_id: 'P019' });
    expect(state.pending_order).toBeNull();
  });

  it('rejects order if cart was modified out of band (hash mismatch)', () => {
    state.turn_index = 1;
    executeTool(state, 'add_to_cart', { product_id: 'P019', quantity: 1 });
    executeTool(state, 'request_order_confirmation', {});
    expect(state.pending_order).not.toBeNull();

    // Tamper cart out-of-band without tool refresh
    state.cart['P020'] = 1;
    state.turn_index = 2;

    const rTamper = executeTool(state, 'place_order', {});
    expect(rTamper.status).toBe('error');
    expect(rTamper.guard_violation).toBe('cart_modified_after_confirmation');
    expect(state.guard_hits).toBe(1);
    expect(state.pending_order).toBeNull();
  });

  it('sanitizes and recomputes untrusted state accurately', () => {
    const dirtyState = {
      cart: {
        P001: 2,
        P008: 1, // out of stock, but in cart
        UNKNOWN_ITEM: 5, // invalid ID
        P020: 1.5, // fractional on non-fractional item!
        P018: 0.25 // fractional on loose item (allowed)
      },
      budget: 1000,
      turn_index: 3,
      guard_hits: 2,
      pending_order: {
        cart_hash: 'outdated_hash',
        cart_total: 9999,
        confirmation_turn: 2
      }
    };

    const clean = recomputeState(dirtyState as any, defaultCatalog);
    // UNKNOWN_ITEM dropped
    expect(clean.cart['UNKNOWN_ITEM']).toBeUndefined();
    // Non-fractional P020 coerced to integer
    expect(clean.cart['P020']).toBe(2);
    // Fractional P018 preserved
    expect(clean.cart['P018']).toBe(0.25);
    // Canonical cart hash recomputed
    expect(clean.pending_order?.cart_hash).toBe(computeCartHash(clean.cart));
    // Canonical cart total recomputed
    expect(clean.pending_order?.cart_total).toBe(getCartTotal(clean.cart, defaultCatalog));
  });
});
