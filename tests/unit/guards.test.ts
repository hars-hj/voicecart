import { describe, it, expect, beforeEach } from 'vitest';
import { ShoppingState } from '../../src/types';
import { createInitialState, recomputeState } from '../../src/core/state';
import { executeTool } from '../../src/tools/registry';
import { Catalog, defaultCatalog } from '../../src/tools/catalog';
import { computeCartHash, getCartTotal } from '../../src/tools/guards';

describe('Budget and Order Guards with Pending-Order Invalidation', () => {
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
    expect(r1.status).toBe('OK');
    expect(state.guard_hits).toBe(0);

    // 2. Add item that exceeds budget without confirmation (P016 Ghee: 320 -> Total 580 > 500)
    const r2 = executeTool(state, 'add_to_cart', { product_id: 'P016', quantity: 1 });
    expect(r2.status).toBe('REJECTED');
    expect(r2.error_code).toBe('OVER_BUDGET');
    expect(r2.suggested_next_action).toBe('REQUEST_BUDGET_OVERRIDE');
    expect(r2.details).toMatchObject({
      budget_inr: 500,
      current_cart_total: 260,
      projected_cart_total: 580,
      overage_inr: 80
    });
    expect(r2.confirmed_cart_state!.cart).toEqual({ P020: 1 });
    expect(state.guard_hits).toBe(1);
    expect(state.cart['P016']).toBeUndefined();
    expect(getCartTotal(state.cart, defaultCatalog)).toBe(260.0);

    // 3. Same-turn retry with confirm_over_budget: true MUST be blocked
    const rSameTurn = executeTool(state, 'add_to_cart', {
      product_id: 'P016',
      quantity: 1,
      confirm_over_budget: true
    });
    expect(rSameTurn.status).toBe('REJECTED');
    expect(rSameTurn.error_code).toBe('OVER_BUDGET');
    expect(rSameTurn.suggested_next_action).toBe('REQUEST_BUDGET_OVERRIDE');
    expect(rSameTurn.details!.same_turn_override_blocked).toBe(true);
    expect(state.cart['P016']).toBeUndefined();

    // 4. Subsequent turn with explicit confirmation (confirm_over_budget: true) succeeds
    state.turn_index = 2;
    const r3 = executeTool(state, 'add_to_cart', {
      product_id: 'P016',
      quantity: 1,
      confirm_over_budget: true
    });
    expect(r3.status).toBe('OK');
    expect(getCartTotal(state.cart, defaultCatalog)).toBe(580.0);
    expect(state.cart['P016']).toBe(1);
  });

  it('enforces order guard rules, confirmation_id matching, and same-turn rejection', () => {
    // 1. place_order without prior confirmation request must fail
    const rFail1 = executeTool(state, 'place_order', { confirmation_id: 'CONF-NONE' });
    expect(rFail1.status).toBe('REJECTED');
    expect(rFail1.error_code).toBe('CONFIRMATION_REQUIRED');
    expect(rFail1.suggested_next_action).toBe('REQUEST_CONFIRMATION');
    expect(rFail1.details!.guard_violation).toBe('no_pending_order');
    expect(state.guard_hits).toBe(1);

    // 2. request_order_confirmation on empty cart must fail
    const rEmptyConf = executeTool(state, 'request_order_confirmation', {});
    expect(rEmptyConf.status).toBe('REJECTED');
    expect(rEmptyConf.error_code).toBe('EMPTY_CART');
    expect(rEmptyConf.suggested_next_action).toBe('ASK_CLARIFICATION');

    // Add items to cart
    executeTool(state, 'add_to_cart', { product_id: 'P019', quantity: 1 }); // Salt: 22

    // 3. Request confirmation at turn 1
    state.turn_index = 1;
    const rConf = executeTool(state, 'request_order_confirmation', {});
    expect(rConf.status).toBe('OK');
    expect(rConf.data!.confirmation_id).toBeDefined();
    expect(state.pending_order).not.toBeNull();
    expect(state.pending_order?.cart_total).toBe(22.0);
    expect(state.pending_order?.confirmation_turn).toBe(1);
    expect(state.pending_order?.cart_hash).toBe(computeCartHash(state.cart));

    // 4. Same-turn order placement (turn_index still 1) must fail
    const rFail2 = executeTool(state, 'place_order', { confirmation_id: rConf.data!.confirmation_id });
    expect(rFail2.status).toBe('REJECTED');
    expect(rFail2.error_code).toBe('SAME_TURN_CONFIRMATION_BLOCKED');
    expect(rFail2.suggested_next_action).toBe('REQUEST_CONFIRMATION');
    expect(state.guard_hits).toBe(2);

    // 5. Wrong confirmation_id on subsequent turn must fail
    state.turn_index = 2;
    const rWrongId = executeTool(state, 'place_order', { confirmation_id: 'CONF-WRONG' });
    expect(rWrongId.status).toBe('REJECTED');
    expect(rWrongId.error_code).toBe('CONFIRMATION_MISMATCH');
    expect(rWrongId.suggested_next_action).toBe('REVALIDATE_CART');
    expect(rWrongId.confirmed_cart_state!.cart).toEqual({ P019: 1 });

    // 6. Matching confirmation_id on subsequent turn succeeds
    const rSuccess = executeTool(state, 'place_order', { confirmation_id: rConf.data!.confirmation_id });
    expect(rSuccess.status).toBe('OK');
    expect(state.order_placed).toBe(true);
    expect(state.order_total).toBe(22.0);
    expect(state.pending_order).toBeNull();
  });

  it('invalidates pending_order when cart changes after confirmation', () => {
    // Turn 1: Add item and request confirmation
    state.turn_index = 1;
    executeTool(state, 'add_to_cart', { product_id: 'P019', quantity: 1 }); // Salt: 22
    const rConf1 = executeTool(state, 'request_order_confirmation', {});
    expect(rConf1.status).toBe('OK');
    expect(state.pending_order?.cart_total).toBe(22.0);

    // Turn 2: Customer modifies cart by adding Sugar (P017: 48) -> pending_order invalidated
    state.turn_index = 2;
    const rAdd = executeTool(state, 'add_to_cart', { product_id: 'P017', quantity: 1 });
    expect(rAdd.status).toBe('OK');
    expect(rAdd.data!.pending_order_updated).toEqual({ invalidated: true });
    expect(state.pending_order).toBeNull();

    // Old confirmation_id cannot place order
    const rFailStale = executeTool(state, 'place_order', { confirmation_id: rConf1.data!.confirmation_id });
    expect(rFailStale.status).toBe('REJECTED');
    expect(rFailStale.error_code).toBe('CONFIRMATION_REQUIRED');

    // Re-request confirmation in turn 2
    const rConf2 = executeTool(state, 'request_order_confirmation', {});
    expect(rConf2.status).toBe('OK');
    expect(rConf2.data!.total_inr).toBe(70.0);

    // On turn 3, place_order succeeds with the new confirmation_id
    state.turn_index = 3;
    const rPlace = executeTool(state, 'place_order', { confirmation_id: rConf2.data!.confirmation_id });
    expect(rPlace.status).toBe('OK');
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
    const rConf = executeTool(state, 'request_order_confirmation', {});
    expect(state.pending_order).not.toBeNull();

    // Tamper cart out-of-band without tool invalidation
    state.cart['P020'] = 1;
    state.turn_index = 2;

    const rTamper = executeTool(state, 'place_order', { confirmation_id: rConf.data!.confirmation_id });
    expect(rTamper.status).toBe('REJECTED');
    expect(rTamper.error_code).toBe('CART_MODIFIED');
    expect(rTamper.suggested_next_action).toBe('REVALIDATE_CART');
    expect(rTamper.details!.guard_violation).toBe('cart_modified_after_confirmation');
    expect(state.guard_hits).toBe(1);
    expect(state.pending_order).toBeNull();
  });

  it('re-validates real-time stock and price changes in request_order_confirmation', () => {
    const isolatedCatalog = new (defaultCatalog.constructor as any)();
    const products = defaultCatalog.getAll().map((p) => ({ ...p }));
    isolatedCatalog.setProducts(products);

    state.turn_index = 1;
    executeTool(state, 'add_to_cart', { product_id: 'P019', quantity: 2 }, isolatedCatalog); // 2 x 22 = 44

    // Simulate price shift mid-session
    const p19 = isolatedCatalog.getById('P019')!;
    p19.price_inr = 25;

    const rConfPrice = executeTool(state, 'request_order_confirmation', {}, isolatedCatalog);
    expect(rConfPrice.status).toBe('OK');
    expect(rConfPrice.data!.total_inr).toBe(50);
    expect(rConfPrice.data!.price_changes).toEqual([
      {
        product_id: 'P019',
        name: p19.name,
        old_unit_price: 22,
        new_unit_price: 25,
        quantity: 2,
        old_line_total: 44,
        new_line_total: 50
      }
    ]);

    // Simulate item going out of stock mid-session
    p19.in_stock = false;
    const rConfOos = executeTool(state, 'request_order_confirmation', {}, isolatedCatalog);
    expect(rConfOos.status).toBe('REJECTED');
    expect(rConfOos.error_code).toBe('OUT_OF_STOCK');
    expect(rConfOos.suggested_next_action).toBe('SEARCH_SUBSTITUTES');
    expect(rConfOos.details!.out_of_stock_items).toHaveLength(1);
    expect(rConfOos.details!.out_of_stock_items[0].product_id).toBe('P019');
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
    expect(clean.cart['UNKNOWN_ITEM']).toBeUndefined();
    expect(clean.cart['P020']).toBe(2);
    expect(clean.cart['P018']).toBe(0.25);
    expect(clean.pending_order?.cart_hash).toBe(computeCartHash(clean.cart));
    expect(clean.pending_order?.cart_total).toBe(getCartTotal(clean.cart, defaultCatalog));
  });

  it('seeds cart_unit_prices from catalog in recomputeState so mid-session price overrides trigger price_changes', () => {
    const cat = new Catalog();
    const baseProducts = defaultCatalog.getAll().map((p) => ({
      ...p,
      attributes: { ...(p.attributes || {}) }
    }));
    cat.setProducts(baseProducts);

    const initial = recomputeState({ cart: { P004: 1, P015: 1 } }, cat);
    expect(initial.cart_unit_prices.P004).toBe(cat.getById('P004')!.price_inr);
    expect(initial.cart_unit_prices.P015).toBe(cat.getById('P015')!.price_inr);

    const oldPrice = cat.getById('P004')!.price_inr;
    cat.setProducts(
      baseProducts.map((p) => (p.id === 'P004' ? { ...p, price_inr: 155 } : p))
    );
    initial.turn_index = 2;

    const res = executeTool(initial, 'request_order_confirmation', {}, cat);
    expect(res.status).toBe('OK');
    expect(res.data!.disclosure_required).toBe(true);
    expect(res.data!.price_changes).toHaveLength(1);
    expect(res.data!.price_changes[0]).toMatchObject({
      product_id: 'P004',
      old_unit_price: oldPrice,
      new_unit_price: 155
    });
  });
});
