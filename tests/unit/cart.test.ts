import { describe, it, expect, beforeEach } from 'vitest';
import { ShoppingState } from '../../src/types';
import { createInitialState } from '../../src/core/state';
import { executeTool } from '../../src/tools/registry';
import { defaultCatalog } from '../../src/tools/catalog';
import { getCartTotal } from '../../src/tools/guards';

describe('Cart & Tool Execution unit tests (tests/unit/cart.test.ts)', () => {
  let state: ShoppingState;

  beforeEach(() => {
    state = createInitialState();
  });

  it('enforces fractional quantity rules', () => {
    // Fractional on packaged item (P001) must fail with PACKAGING_MISMATCH
    const res1 = executeTool(state, 'add_to_cart', {
      product_id: 'P001',
      quantity: 1.5
    });
    expect(res1.status).toBe('REJECTED');
    expect(res1.error_code).toBe('PACKAGING_MISMATCH');
    expect(res1.suggested_next_action).toBe('OFFER_VARIANTS');
    expect(res1.message).toContain('fractional quantities');
    expect(state.cart['P001']).toBeUndefined();

    // Fractional on loose item (P018 Jaggery) must succeed
    const res2 = executeTool(state, 'add_to_cart', {
      product_id: 'P018',
      quantity: 0.25
    });
    expect(res2.status).toBe('OK');
    expect(state.cart['P018']).toBe(0.25);
    expect(getCartTotal(state.cart, defaultCatalog)).toBe(27.5); // 110 * 0.25

    // Fractional on loose tomatoes (P026, 30/kg)
    const res3 = executeTool(state, 'add_to_cart', {
      product_id: 'P026',
      quantity: 0.5
    });
    expect(res3.status).toBe('OK');
    expect(state.cart['P026']).toBe(0.5);
    expect(getCartTotal(state.cart, defaultCatalog)).toBe(42.5); // 27.5 + 15
  });

  it('handles item addition, line stacking, and invalid inputs', () => {
    // Add 1 pack of P020 Atta (260)
    const res1 = executeTool(state, 'add_to_cart', {
      product_id: 'P020',
      quantity: 1
    });
    expect(res1.status).toBe('OK');
    expect(res1.data!.cart_total_inr).toBe(260);
    expect(res1.confirmed_cart_state!.cart_total_inr).toBe(260);

    // Stack another 2 packs -> total 3
    const res2 = executeTool(state, 'add_to_cart', {
      product_id: 'P020',
      quantity: 2
    });
    expect(res2.status).toBe('OK');
    expect(state.cart['P020']).toBe(3);
    expect(res2.data!.line_total_inr).toBe(780);
    expect(res2.data!.cart_total_inr).toBe(780);

    // Out of stock item (P008 Chana Dal)
    const resOos = executeTool(state, 'add_to_cart', {
      product_id: 'P008',
      quantity: 1
    });
    expect(resOos.status).toBe('REJECTED');
    expect(resOos.error_code).toBe('OUT_OF_STOCK');
    expect(resOos.suggested_next_action).toBe('SEARCH_SUBSTITUTES');
    expect(resOos.message).toContain('OUT OF STOCK');

    // Unknown product ID
    const resUnknown = executeTool(state, 'add_to_cart', {
      product_id: 'P999',
      quantity: 1
    });
    expect(resUnknown.status).toBe('REJECTED');
    expect(resUnknown.error_code).toBe('PRODUCT_NOT_FOUND');
    expect(resUnknown.suggested_next_action).toBe('ASK_CLARIFICATION');

    // Zero or negative quantity
    const resZero = executeTool(state, 'add_to_cart', {
      product_id: 'P020',
      quantity: 0
    });
    expect(resZero.status).toBe('REJECTED');
    expect(resZero.error_code).toBe('INVALID_PARAMETER');
    expect(resZero.suggested_next_action).toBe('ASK_CLARIFICATION');
  });

  it('updates quantities and rejects quantity 0 (routing deletions to remove_from_cart)', () => {
    executeTool(state, 'add_to_cart', { product_id: 'P020', quantity: 2 }); // Atta 2x = 520
    executeTool(state, 'add_to_cart', { product_id: 'P019', quantity: 3 }); // Salt 3x @ 22 = 66

    // Update quantity of Atta to 1
    const resUpdate = executeTool(state, 'update_quantity', {
      product_id: 'P020',
      quantity: 1
    });
    expect(resUpdate.status).toBe('OK');
    expect(state.cart['P020']).toBe(1);
    expect(resUpdate.data!.line_total_inr).toBe(260);
    expect(resUpdate.data!.cart_total_inr).toBe(326); // 260 + 66

    // Update quantity of Salt to 0 -> rejected; cart unchanged
    const resZero = executeTool(state, 'update_quantity', {
      product_id: 'P019',
      quantity: 0
    });
    expect(resZero.status).toBe('REJECTED');
    expect(resZero.error_code).toBe('INVALID_PARAMETER');
    expect(resZero.suggested_next_action).toBe('ASK_CLARIFICATION');
    expect(resZero.confirmed_cart_state!.cart).toEqual({ P020: 1, P019: 3 });
    expect(state.cart['P019']).toBe(3);

    // Delete Salt via remove_from_cart
    const resRemove = executeTool(state, 'remove_from_cart', {
      product_id: 'P019'
    });
    expect(resRemove.status).toBe('OK');
    expect(state.cart['P019']).toBeUndefined();
    expect(resRemove.data!.cart_total_inr).toBe(260);
  });

  it('removes items completely via remove_from_cart', () => {
    executeTool(state, 'add_to_cart', { product_id: 'P020', quantity: 1 });
    const res = executeTool(state, 'remove_from_cart', { product_id: 'P020' });
    expect(res.status).toBe('OK');
    expect(state.cart['P020']).toBeUndefined();
    expect(res.data!.cart_total_inr).toBe(0);

    // Removing item not in cart
    const resFail = executeTool(state, 'remove_from_cart', { product_id: 'P020' });
    expect(resFail.status).toBe('REJECTED');
    expect(resFail.error_code).toBe('PRODUCT_NOT_FOUND');
    expect(resFail.suggested_next_action).toBe('ASK_CLARIFICATION');
  });

  it('views cart lines, totals, and remaining budget', () => {
    executeTool(state, 'set_budget', { amount_inr: 500 });
    executeTool(state, 'add_to_cart', { product_id: 'P020', quantity: 1 }); // Atta: 260
    executeTool(state, 'add_to_cart', { product_id: 'P017', quantity: 2 }); // Sugar: 2x 48 = 96 -> Total 356

    const resView = executeTool(state, 'view_cart', {});
    expect(resView.status).toBe('OK');
    expect(resView.data!.cart_total).toBe(356);
    expect(resView.data!.budget).toBe(500);
    expect(resView.data!.remaining).toBe(144);
    expect(resView.data!.lines).toHaveLength(2);
    expect(resView.confirmed_cart_state!.cart_total_inr).toBe(356);
  });

  it('compares 2 or 3 products side by side with derived unit rates', () => {
    // Compare P001 (Annapurna 5 kg @ 320) and P003 (Sunrise 5 kg @ 295)
    const resCompare = executeTool(state, 'compare_products', {
      product_ids: ['P001', 'P003']
    });

    expect(resCompare.status).toBe('OK');
    expect(resCompare.data!.comparison).toHaveLength(2);
    expect(resCompare.data!.comparison[0].id).toBe('P001');
    expect(resCompare.data!.comparison[0].unit_rate.rate_per_unit).toBe(64.0);
    expect(resCompare.data!.comparison[1].id).toBe('P003');
    expect(resCompare.data!.comparison[1].unit_rate.rate_per_unit).toBe(59.0);
    expect(resCompare.data!.lowest_total_price_id).toBe('P003');
    expect(resCompare.data!.best_unit_value_id).toBe('P003');

    // Verify state.last_search was recorded
    expect(state.last_search).toHaveLength(2);
    expect(state.last_search[0].product_id).toBe('P001');
    expect(state.last_search[1].product_id).toBe('P003');

    // Incompatible unit bases -> best_unit_value_id is null with note
    const resMixed = executeTool(state, 'compare_products', {
      product_ids: ['P001', 'P013'] // 5 kg vs 500 ml
    });
    expect(resMixed.status).toBe('OK');
    expect(resMixed.data!.best_unit_value_id).toBeNull();
    expect(resMixed.data!.unit_comparison_note).toBeDefined();

    // Tie on price -> array of IDs
    const allProds = defaultCatalog.getAll();
    const samePricePair = allProds.filter((p) => p.price_inr === allProds[0].price_inr);
    expect(samePricePair.length).toBeGreaterThanOrEqual(2);
    const resTie = executeTool(state, 'compare_products', {
      product_ids: [samePricePair[0].id, samePricePair[1].id]
    });
    expect(Array.isArray(resTie.data!.lowest_total_price_id)).toBe(true);

    // Fails with < 2 product IDs
    const resFail = executeTool(state, 'compare_products', {
      product_ids: ['P001']
    });
    expect(resFail.status).toBe('REJECTED');
    expect(resFail.error_code).toBe('INVALID_PARAMETER');
    expect(resFail.suggested_next_action).toBe('ASK_CLARIFICATION');
  });

  it('validates preferences, normalizes arrays, deduplicates instructions, and supports clear/remove tools', () => {
    // 1. Valid diet preference
    const resPref = executeTool(state, 'save_preference', {
      key: 'diet',
      value: 'veg'
    });
    expect(resPref.status).toBe('OK');
    expect(state.preferences['diet']).toBe('veg');

    // 2. Invalid diet value & unknown key rejected without mutating state.preferences
    const badDiet = executeTool(state, 'save_preference', {
      key: 'diet',
      value: 'vegetarian'
    });
    expect(badDiet.status).toBe('REJECTED');
    expect(badDiet.error_code).toBe('INVALID_PARAMETER');
    expect(badDiet.suggested_next_action).toBe('ASK_CLARIFICATION');
    expect(state.preferences['diet']).toBe('veg');

    const badKey = executeTool(state, 'save_preference', {
      key: 'unknown_key',
      value: 'foo'
    });
    expect(badKey.status).toBe('REJECTED');
    expect(badKey.error_code).toBe('INVALID_PARAMETER');
    expect(state.preferences['unknown_key']).toBeUndefined();

    // 3. brand_preference normalized to string[]
    const resBrand = executeTool(state, 'save_preference', {
      key: 'brand_preference',
      value: 'Amul, Heritage, Amul'
    });
    expect(resBrand.status).toBe('OK');
    expect(state.preferences['brand_preference']).toEqual(['Amul', 'Heritage']);

    // 4. remove_preference deletes existing key and handles missing key safely
    const remExisting = executeTool(state, 'remove_preference', { key: 'brand_preference' });
    expect(remExisting.status).toBe('OK');
    expect(remExisting.data!.existed).toBe(true);
    expect(state.preferences['brand_preference']).toBeUndefined();

    const remMissing = executeTool(state, 'remove_preference', { key: 'avoided_ingredients' });
    expect(remMissing.status).toBe('OK');
    expect(remMissing.data!.existed).toBe(false);

    // 5. clear_budget resets budget and pending_over_budget_turn
    executeTool(state, 'set_budget', { amount_inr: 500 });
    state.pending_over_budget_turn = 1;
    const clearedBudget = executeTool(state, 'clear_budget', {});
    expect(clearedBudget.status).toBe('OK');
    expect(clearedBudget.data!.budget_inr).toBeNull();
    expect(clearedBudget.data!.remaining_budget).toBeNull();
    expect(state.budget).toBeNull();
    expect(state.pending_over_budget_turn).toBeNull();

    // 6. save_instruction deduplicates case-insensitively and clear_instructions empties list
    const resInst1 = executeTool(state, 'save_instruction', {
      text: 'Keep spoken answers under ten words'
    });
    expect(resInst1.status).toBe('OK');
    expect(resInst1.data!.deduplicated).toBe(false);

    const resInstDup = executeTool(state, 'save_instruction', {
      text: '  keep spoken answers under ten words  '
    });
    expect(resInstDup.status).toBe('OK');
    expect(resInstDup.data!.deduplicated).toBe(true);
    expect(state.instructions).toHaveLength(1);

    const clearedInst = executeTool(state, 'clear_instructions', {});
    expect(clearedInst.status).toBe('OK');
    expect(state.instructions).toEqual([]);
  });

  it('returns product specs, unit rate, and available variants via get_product_details', () => {
    const res = executeTool(state, 'get_product_details', { product_id: 'P013' });
    expect(res.status).toBe('OK');
    expect(res.data!.product.id).toBe('P013');
    expect(res.data!.product.unit_rate).toBeDefined();
    expect(Array.isArray(res.data!.available_variants)).toBe(true);
    expect(res.data!.available_variants.some((v: any) => v.product_id === 'P014')).toBe(true);

    const missing = executeTool(state, 'get_product_details', { product_id: 'P999' });
    expect(missing.status).toBe('REJECTED');
    expect(missing.error_code).toBe('PRODUCT_NOT_FOUND');
    expect(missing.suggested_next_action).toBe('ASK_CLARIFICATION');
  });

  it('handles clear_cart across empty, unconfirmed, and confirmed states and clears pending_order', () => {
    // 1. Empty cart -> no-op success
    const emptyRes = executeTool(state, 'clear_cart', {});
    expect(emptyRes.status).toBe('OK');
    expect(emptyRes.data!.already_empty).toBe(true);
    expect(emptyRes.confirmed_cart_state!.cart_total_inr).toBe(0);

    // Populate cart and create pending_order
    executeTool(state, 'add_to_cart', { product_id: 'P001', quantity: 1 });
    executeTool(state, 'request_order_confirmation', {});
    expect(state.pending_order).not.toBeNull();

    // 2. Non-empty without confirm=true -> REJECTED / CONFIRMATION_REQUIRED, cart & pending_order preserved
    const unconfirmed = executeTool(state, 'clear_cart', { confirm: false });
    expect(unconfirmed.status).toBe('REJECTED');
    expect(unconfirmed.error_code).toBe('CONFIRMATION_REQUIRED');
    expect(unconfirmed.suggested_next_action).toBe('REQUEST_CONFIRMATION');
    expect(unconfirmed.details!.items_count).toBe(1);
    expect(state.cart['P001']).toBe(1);
    expect(state.pending_order).not.toBeNull();

    // 3. Same-turn confirm=true is still blocked until a later turn
    const sameTurnConfirm = executeTool(state, 'clear_cart', { confirm: true });
    expect(sameTurnConfirm.status).toBe('REJECTED');
    expect(sameTurnConfirm.error_code).toBe('CONFIRMATION_REQUIRED');
    expect(state.cart['P001']).toBe(1);

    // 4. Confirmed clear_cart on a later turn -> empties cart, clears pending_order, total = 0
    state.turn_index += 1;
    const confirmed = executeTool(state, 'clear_cart', { confirm: true });
    expect(confirmed.status).toBe('OK');
    expect(confirmed.data!.cleared).toBe(true);
    expect(state.cart).toEqual({});
    expect(state.pending_order).toBeNull();
    expect(state.pending_clear_cart_turn).toBeNull();
    expect(confirmed.confirmed_cart_state!.cart_total_inr).toBe(0);
  });

  it('blocks same-turn clear_cart with confirm=true when no prior confirmation was requested', () => {
    state.turn_index = 2;
    executeTool(state, 'add_to_cart', { product_id: 'P001', quantity: 1 });

    // LLM eagerly passes confirm: true on first request -> deterministically rejected
    const firstTry = executeTool(state, 'clear_cart', { confirm: true });
    expect(firstTry.status).toBe('REJECTED');
    expect(firstTry.error_code).toBe('CONFIRMATION_REQUIRED');
    expect(firstTry.suggested_next_action).toBe('REQUEST_CONFIRMATION');
    expect(state.cart['P001']).toBe(1);

    // Later turn confirmation succeeds
    state.turn_index = 3;
    const secondTry = executeTool(state, 'clear_cart', { confirm: true });
    expect(secondTry.status).toBe('OK');
    expect(state.cart).toEqual({});
  });
});
