import { describe, it, expect, beforeEach } from 'vitest';
import { Catalog, defaultCatalog, parsePackMetric } from '../../src/tools/catalog';
import {
  addToCart,
  updateQuantity,
  removeFromCart,
  replaceCartItem
} from '../../src/tools/cart';
import { executeTool } from '../../src/tools/registry';
import { ShoppingState } from '../../src/types';

describe('Shopping Quantity Architecture & Pack Parsing (tests/unit/cartQuantity.test.ts)', () => {
  let catalog: Catalog;
  let state: ShoppingState;

  beforeEach(() => {
    catalog = defaultCatalog;
    state = {
      cart: {},
      budget: null,
      preferences: {},
      instructions: [],
      last_search: [],
      last_recommendations: [],
      pending_order: null,
      order_placed: false,
      order_total: null,
      turn_index: 1,
      guard_hits: 0
    };
  });

  describe('parsePackMetric', () => {
    it('correctly parses volume units (ml, l)', () => {
      const ml = parsePackMetric('500 ml packet');
      expect(ml).not.toBeNull();
      expect(ml?.magnitude).toBe(500);
      expect(ml?.unit).toBe('ml');
      expect(ml?.normalized_base).toBe(500);
      expect(ml?.dimension).toBe('volume');

      const l = parsePackMetric('1 L packet');
      expect(l).not.toBeNull();
      expect(l?.magnitude).toBe(1);
      expect(l?.unit).toBe('l');
      expect(l?.normalized_base).toBe(1000);
      expect(l?.dimension).toBe('volume');

      const pouch = parsePackMetric('5 L tin');
      expect(pouch?.magnitude).toBe(5);
      expect(pouch?.unit).toBe('l');
      expect(pouch?.normalized_base).toBe(5000);
    });

    it('correctly parses mass units (kg, g, loose)', () => {
      const kg = parsePackMetric('5 kg bag');
      expect(kg?.magnitude).toBe(5);
      expect(kg?.unit).toBe('kg');
      expect(kg?.normalized_base).toBe(5000);
      expect(kg?.dimension).toBe('mass');

      const g = parsePackMetric('500 g');
      expect(g?.magnitude).toBe(500);
      expect(g?.unit).toBe('g');
      expect(g?.normalized_base).toBe(500);
      expect(g?.dimension).toBe('mass');

      const loose = parsePackMetric('loose per kg');
      expect(loose?.magnitude).toBe(1);
      expect(loose?.unit).toBe('kg');
      expect(loose?.normalized_base).toBe(1000);
      expect(loose?.dimension).toBe('mass');
    });

    it('correctly parses piece count units', () => {
      const piece = parsePackMetric('1 piece');
      expect(piece?.magnitude).toBe(1);
      expect(piece?.unit).toBe('piece');
      expect(piece?.dimension).toBe('count');
    });

    it('returns null for empty or unrecognized pack strings', () => {
      expect(parsePackMetric('')).toBeNull();
      expect(parsePackMetric('mystery box')).toBeNull();
    });
  });

  describe('replaceCartItem', () => {
    it('atomically substitutes P013 (500 ml) for P014 (1 L) preventing duplicate accumulation', () => {
      // Step 1: User has 1 packet of P013 (₹27) in cart
      addToCart(state, catalog, 'P013', 1);
      expect(state.cart['P013']).toBe(1);
      expect(state.cart['P014']).toBeUndefined();

      // Step 2: User says "Change that to the 1-litre pack"
      const res = replaceCartItem(state, catalog, 'P013', 'P014', 1);
      expect(res.status).toBe('OK');
      expect(res.data!.replaced_product_id).toBe('P013');
      expect(res.data!.product_id).toBe('P014');
      expect(res.data!.quantity).toBe(1);
      expect(res.data!.cart_total_inr).toBe(68);

      // Verify state: P013 is completely gone, only P014 is present
      expect(state.cart['P013']).toBeUndefined();
      expect(state.cart['P014']).toBe(1);
      expect(state.last_cart_action).toEqual({
        action: 'replace',
        product_id: 'P014',
        previous_product_id: 'P013',
        quantity: 1,
        timestamp: expect.any(Number)
      });
    });

    it('falls back to state.last_cart_action if old_product_id is missing or ambiguous', () => {
      addToCart(state, catalog, 'P013', 1);
      expect(state.last_cart_action?.product_id).toBe('P013');

      // Call replace with empty old ID, relying on fallback
      const res = replaceCartItem(state, catalog, '', 'P014', 1);
      expect(res.status).toBe('OK');
      expect(res.data!.replaced_product_id).toBe('P013');
      expect(state.cart['P013']).toBeUndefined();
      expect(state.cart['P014']).toBe(1);
    });

    it('rejects with PRODUCT_NOT_FOUND instead of falling back when explicit old_product_id is a catalog SKU not in cart', () => {
      addToCart(state, catalog, 'P113', 1);
      expect(state.last_cart_action?.product_id).toBe('P113');

      const res = replaceCartItem(state, catalog, 'P012', 'P041', 1);
      expect(res.status).toBe('REJECTED');
      expect(res.error_code).toBe('PRODUCT_NOT_FOUND');
      expect(state.cart['P113']).toBe(1);
      expect(state.cart['P041']).toBeUndefined();
    });

    it('enforces budget guard on positive price deltas', () => {
      state.budget = 50; // budget is ₹50
      addToCart(state, catalog, 'P013', 1); // P013 is ₹27 -> remaining is ₹23
      expect(state.cart['P013']).toBe(1);

      // Replacing P013 (₹27) with P014 (₹68) increases total to ₹68 (net delta +₹41 > remaining ₹23)
      const resBlocked = replaceCartItem(state, catalog, 'P013', 'P014', 1, false);
      expect(resBlocked.status).toBe('REJECTED');
      expect(resBlocked.error_code).toBe('OVER_BUDGET');
      expect(resBlocked.suggested_next_action).toBe('REQUEST_BUDGET_OVERRIDE');
      // Verify cart was not modified
      expect(state.cart['P013']).toBe(1);
      expect(state.cart['P014']).toBeUndefined();

      // With confirm_over_budget = true on a subsequent turn, the substitution succeeds
      state.turn_index += 1;
      const resAllowed = replaceCartItem(state, catalog, 'P013', 'P014', 1, true);
      expect(resAllowed.status).toBe('OK');
      expect(state.cart['P013']).toBeUndefined();
      expect(state.cart['P014']).toBe(1);
    });

    it('rejects fractional quantities on non-fractional replacement products', () => {
      addToCart(state, catalog, 'P013', 1);
      const res = replaceCartItem(state, catalog, 'P013', 'P014', 0.5);
      expect(res.status).toBe('REJECTED');
      expect(res.error_code).toBe('PACKAGING_MISMATCH');
      expect(res.suggested_next_action).toBe('OFFER_VARIANTS');
      expect(res.message).toContain('fractional quantities like 0.5 are not permitted');
      expect(state.cart['P013']).toBe(1);
    });

    it('rejects out of stock replacement products', () => {
      addToCart(state, catalog, 'P005', 1); // Toor Dal (in stock)
      // P008 is Chana Dal (OUT OF STOCK)
      const res = replaceCartItem(state, catalog, 'P005', 'P008', 1);
      expect(res.status).toBe('REJECTED');
      expect(res.error_code).toBe('OUT_OF_STOCK');
      expect(res.suggested_next_action).toBe('SEARCH_SUBSTITUTES');
      expect(res.message).toContain('OUT OF STOCK');
      expect(state.cart['P005']).toBe(1);
    });

    it('invalidates pending order when substitution occurs', () => {
      addToCart(state, catalog, 'P013', 1);
      executeTool(state, 'request_order_confirmation', {}, catalog);
      expect(state.pending_order).not.toBeNull();

      // Replace P013 with P014 -> pending_order must be invalidated
      const res = replaceCartItem(state, catalog, 'P013', 'P014', 1);
      expect(res.status).toBe('OK');
      expect(res.data!.pending_order_updated).toMatchObject({ invalidated: true });
      expect(state.pending_order).toBeNull();
    });
  });

  describe('state.last_cart_action tracking across all cart tools', () => {
    it('records add action on addToCart', () => {
      addToCart(state, catalog, 'P001', 2);
      expect(state.last_cart_action).toMatchObject({
        action: 'add',
        product_id: 'P001',
        quantity: 2
      });
    });

    it('records update action and rejects quantity 0 on updateQuantity', () => {
      addToCart(state, catalog, 'P001', 1);
      updateQuantity(state, catalog, 'P001', 3);
      expect(state.last_cart_action).toMatchObject({
        action: 'update',
        product_id: 'P001',
        quantity: 3
      });

      const zeroRes = updateQuantity(state, catalog, 'P001', 0);
      expect(zeroRes.status).toBe('REJECTED');
      expect(zeroRes.error_code).toBe('INVALID_PARAMETER');
      expect(state.cart['P001']).toBe(3);
    });

    it('records remove action on removeFromCart', () => {
      addToCart(state, catalog, 'P001', 1);
      removeFromCart(state, catalog, 'P001');
      expect(state.last_cart_action).toMatchObject({
        action: 'remove',
        product_id: 'P001',
        quantity: 0
      });
    });

    it('executes replace_cart_item through central executeTool dispatcher', () => {
      addToCart(state, catalog, 'P013', 1);
      const res = executeTool(
        state,
        'replace_cart_item',
        {
          old_product_id: 'P013',
          new_product_id: 'P014',
          quantity: 1
        },
        catalog
      );

      expect(res.status).toBe('OK');
      expect(state.cart['P013']).toBeUndefined();
      expect(state.cart['P014']).toBe(1);
    });
  });

  describe('Deterministic Unit Conversion & PACKAGING_MISMATCH Enforcement', () => {
    it('adds integer packs when unit is "pack"', () => {
      const res = executeTool(
        state,
        'add_to_cart',
        { product_id: 'P014', quantity: 2, unit: 'pack' },
        catalog
      );
      expect(res.status).toBe('OK');
      expect(state.cart['P014']).toBe(2);
    });

    it('converts clean weight/volume requests into whole packs (2L on 1L SKU -> 2 packs)', () => {
      // P014 is Heritage Full Cream Milk 1 L
      const res = executeTool(
        state,
        'add_to_cart',
        { product_id: 'P014', quantity: 2, unit: 'l' },
        catalog
      );
      expect(res.status).toBe('OK');
      expect(state.cart['P014']).toBe(2);
      expect(res.data!.added_quantity).toBe(2);

      // 1000 ml on 500 ml SKU (P013) -> 2 packs
      const resMl = executeTool(
        state,
        'add_to_cart',
        { product_id: 'P013', quantity: 1000, unit: 'ml' },
        catalog
      );
      expect(resMl.status).toBe('OK');
      expect(state.cart['P013']).toBe(2);
    });

    it('rejects fractional pack counts (1.5 packs on a discrete SKU) without modifying cart', () => {
      const res = executeTool(
        state,
        'add_to_cart',
        { product_id: 'P014', quantity: 1.5, unit: 'pack' },
        catalog
      );
      expect(res.status).toBe('REJECTED');
      expect(res.error_code).toBe('PACKAGING_MISMATCH');
      expect(res.suggested_next_action).toBe('OFFER_VARIANTS');
      expect(res.message).toContain('fractional quantities like 1.5 are not permitted');
      expect(state.cart['P014']).toBeUndefined();
    });

    it('returns PACKAGING_MISMATCH with available_variants and unchanged cart when weight/volume does not divide cleanly', () => {
      // Seed cart with 1 pack of P001 so we verify confirmed_cart_state preserves existing cart
      executeTool(state, 'add_to_cart', { product_id: 'P001', quantity: 1, unit: 'pack' }, catalog);

      // Request 1.5L of P014 (1 L pack) -> cannot divide cleanly
      const res = executeTool(
        state,
        'add_to_cart',
        { product_id: 'P014', quantity: 1.5, unit: 'l' },
        catalog
      );

      expect(res.status).toBe('REJECTED');
      expect(res.error_code).toBe('PACKAGING_MISMATCH');
      expect(res.suggested_next_action).toBe('OFFER_VARIANTS');
      expect(res.details).toMatchObject({
        product_id: 'P014',
        requested_quantity: 1.5,
        requested_unit: 'l',
        sku_pack_size: '1 L packet'
      });
      expect(Array.isArray(res.details!.available_variants)).toBe(true);
      expect(res.details!.available_variants.some((v: any) => v.product_id === 'P013')).toBe(true);
      expect(res.confirmed_cart_state!.cart).toEqual({ P001: 1 });
      expect(state.cart['P014']).toBeUndefined();
      expect(state.cart['P001']).toBe(1);
    });

    it('enforces PACKAGING_MISMATCH inside batch_add_to_cart per item while adding valid items', () => {
      const res = executeTool(
        state,
        'batch_add_to_cart',
        {
          items: [
            { product_id: 'P014', quantity: 1.5, unit: 'l' },
            { product_id: 'P013', quantity: 1, unit: 'l' } // 1L on 500ml SKU -> 2 packs
          ]
        },
        catalog
      );

      expect(res.status).toBe('OK');
      expect(res.data!.items_processed[0]).toMatchObject({
        status: 'REJECTED',
        error_code: 'PACKAGING_MISMATCH',
        suggested_next_action: 'OFFER_VARIANTS'
      });
      expect(res.data!.items_processed[1]).toMatchObject({
        status: 'OK',
        data: { product_id: 'P013', added_quantity: 2 }
      });
      expect(state.cart['P014']).toBeUndefined();
      expect(state.cart['P013']).toBe(2);
      expect(res.confirmed_cart_state!.cart).toEqual({ P013: 2 });
    });
  });
});
