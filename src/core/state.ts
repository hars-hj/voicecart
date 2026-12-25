import { ShoppingState, CartLine } from '../types';
import { Catalog, defaultCatalog } from '../tools/catalog';
import { getCartTotal, getCartLines, getRemainingBudget, computeCartHash } from '../tools/guards';

/**
 * Creates an empty, pristine ShoppingState.
 */
export function createInitialState(): ShoppingState {
  return {
    cart: {},
    cart_unit_prices: {},
    budget: null,
    preferences: {},
    instructions: [],
    last_search: [],
    last_recommendations: [],
    last_order_product_ids: [],
    pending_order: null,
    pending_over_budget_turn: null,
    pending_clear_cart_turn: null,
    order_placed: false,
    order_total: null,
    turn_index: 0,
    confirmation_turn_index: null,
    guard_hits: 0
  };
}

/**
 * Validates and recomputes untrusted state received from client (Section 7.2):
 * - Drops unknown product IDs
 * - Coerces quantities (positive, fractional only where allowed)
 * - Recomputes cart total from canonical catalog
 * - Recomputes pending_order hash and total if pending_order is present
 */
export function recomputeState(
  rawState: Partial<ShoppingState> | undefined,
  catalog: Catalog = defaultCatalog
): ShoppingState {
  const base = createInitialState();
  if (!rawState || typeof rawState !== 'object') {
    return base;
  }

  // 1. Sanitize cart
  const cleanCart: Record<string, number> = {};
  if (rawState.cart && typeof rawState.cart === 'object') {
    for (const [pid, rawQty] of Object.entries(rawState.cart)) {
      const prod = catalog.getById(pid);
      if (!prod) continue; // Drop unknown product IDs

      let qty = typeof rawQty === 'number' ? rawQty : parseFloat(String(rawQty));
      if (isNaN(qty) || qty <= 0) continue;

      if (!prod.fractional) {
        qty = Math.round(qty);
        if (qty <= 0) continue;
      } else {
        qty = Math.round(qty * 1e6) / 1e6;
      }

      cleanCart[prod.id] = qty;
    }
  }
  base.cart = cleanCart;
  const cleanUnitPrices: Record<string, number> = {};
  for (const pid of Object.keys(cleanCart)) {
    const pVal = rawState.cart_unit_prices?.[pid];
    if (typeof pVal === 'number' && Number.isFinite(pVal) && pVal >= 0) {
      cleanUnitPrices[pid] = pVal;
    } else {
      const prod = catalog.getById(pid);
      if (prod) {
        cleanUnitPrices[pid] = prod.price_inr;
      }
    }
  }
  base.cart_unit_prices = cleanUnitPrices;

  // 2. Budget
  if (typeof rawState.budget === 'number' && rawState.budget > 0) {
    base.budget = rawState.budget;
  }

  // 3. Preferences and instructions
  if (rawState.preferences && typeof rawState.preferences === 'object') {
    base.preferences = { ...rawState.preferences };
  }
  if (Array.isArray(rawState.instructions)) {
    base.instructions = rawState.instructions.map(String);
  }

  // 4. Last search & recommendations (with legacy last_shown fallback)
  if (Array.isArray(rawState.last_search)) {
    base.last_search = rawState.last_search.slice(0, 10);
  } else if (Array.isArray(rawState.last_shown)) {
    base.last_search = rawState.last_shown.slice(0, 10);
  }
  if (Array.isArray(rawState.last_recommendations)) {
    base.last_recommendations = rawState.last_recommendations.slice(0, 10);
  }
  if (Array.isArray(rawState.last_order_product_ids)) {
    base.last_order_product_ids = Array.from(
      new Set(
        rawState.last_order_product_ids
          .map((id) => String(id || '').trim())
          .filter(Boolean)
      )
    );
  }
  if (typeof rawState.pending_over_budget_turn === 'number') {
    base.pending_over_budget_turn = rawState.pending_over_budget_turn;
  }
  if (typeof rawState.pending_clear_cart_turn === 'number') {
    base.pending_clear_cart_turn = rawState.pending_clear_cart_turn;
  }

  // 5. Turn index & guard hits
  base.turn_index = typeof rawState.turn_index === 'number' && rawState.turn_index >= 0
    ? rawState.turn_index
    : 0;

  base.guard_hits = typeof rawState.guard_hits === 'number' && rawState.guard_hits >= 0
    ? rawState.guard_hits
    : 0;

  base.confirmation_turn_index = typeof rawState.confirmation_turn_index === 'number'
    ? rawState.confirmation_turn_index
    : null;

  base.order_placed = Boolean(rawState.order_placed);
  base.order_total = typeof rawState.order_total === 'number' ? rawState.order_total : null;

  // 6. Pending order recompute
  const activeKeys = Object.keys(cleanCart);
  if (rawState.pending_order && activeKeys.length > 0) {
    const canonicalHash = computeCartHash(cleanCart);
    const canonicalTotal = getCartTotal(cleanCart, catalog);
    base.pending_order = {
      confirmation_id:
        typeof rawState.pending_order.confirmation_id === 'string' && rawState.pending_order.confirmation_id
          ? rawState.pending_order.confirmation_id
          : `CONF-${canonicalHash.slice(0, 8).toUpperCase()}`,
      cart_hash: canonicalHash,
      cart_total: canonicalTotal,
      confirmation_turn: typeof rawState.pending_order.confirmation_turn === 'number'
        ? rawState.pending_order.confirmation_turn
        : base.turn_index,
      refreshed_by_cart_change: Boolean(rawState.pending_order.refreshed_by_cart_change),
      items_count: activeKeys.length
    };
  } else {
    base.pending_order = null;
    base.confirmation_turn_index = null;
  }

  // 7. Last cart action preservation
  if (rawState.last_cart_action && typeof rawState.last_cart_action === 'object') {
    const act = rawState.last_cart_action;
    if (['add', 'update', 'replace', 'remove'].includes(act.action) && typeof act.product_id === 'string') {
      base.last_cart_action = {
        action: act.action as any,
        product_id: act.product_id,
        previous_product_id: typeof act.previous_product_id === 'string' ? act.previous_product_id : undefined,
        quantity: typeof act.quantity === 'number' ? act.quantity : undefined,
        timestamp: typeof act.timestamp === 'number' ? act.timestamp : undefined
      };
    }
  }

  return base;
}
