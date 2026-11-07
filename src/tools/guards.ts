import crypto from 'crypto';
import { ShoppingState, PendingOrder, CartLine } from '../types';
import { Catalog } from './catalog';

/**
 * Computes a deterministic MD5 hash of the cart contents.
 * Sorted list of [productId, round(quantity, 6)] serialized to JSON.
 */
export function computeCartHash(cart: Record<string, number>): string {
  const items = Object.entries(cart)
    .filter(([_, qty]) => qty > 1e-6)
    .map(([pid, qty]) => [pid, Math.round(qty * 1e6) / 1e6])
    .sort((a, b) => (a[0] as string).localeCompare(b[0] as string));

  const raw = JSON.stringify(items);
  return crypto.createHash('md5').update(raw, 'utf8').digest('hex');
}

/**
 * Calculates cart total from canonical catalog prices.
 */
export function getCartTotal(cart: Record<string, number>, catalog: Catalog): number {
  let total = 0.0;
  for (const [pid, qty] of Object.entries(cart)) {
    if (qty <= 0) continue;
    const prod = catalog.getById(pid);
    if (prod) {
      total += prod.price_inr * qty;
    }
  }
  return Math.round(total * 100) / 100;
}

/**
 * Generates structured cart lines with current unit prices and line totals.
 */
export function getCartLines(cart: Record<string, number>, catalog: Catalog): CartLine[] {
  const lines: CartLine[] = [];
  for (const [pid, qty] of Object.entries(cart)) {
    if (qty <= 0) continue;
    const prod = catalog.getById(pid);
    if (prod) {
      const lineTotal = Math.round(prod.price_inr * qty * 100) / 100;
      lines.push({
        product_id: pid,
        name: prod.name,
        name_te: prod.name_te,
        qty,
        unit_price: prod.price_inr,
        line_total: lineTotal
      });
    }
  }
  return lines;
}

/**
 * Calculates remaining budget if budget is set.
 */
export function getRemainingBudget(budget: number | null, cartTotal: number): number | null {
  if (budget === null || budget === undefined) {
    return null;
  }
  return Math.round((budget - cartTotal) * 100) / 100;
}

/**
 * Checks budget guard before adding to cart.
 * Returns null if allowed, or error object if over budget without confirmation.
 */
export function checkBudgetGuard(
  state: ShoppingState,
  itemCost: number,
  catalog: Catalog,
  confirmOverBudget: boolean
): { overBudget: boolean; error?: any } {
  if (state.budget === null || state.budget === undefined) {
    return { overBudget: false };
  }

  const currentTotal = getCartTotal(state.cart, catalog);
  const newTotal = Math.round((currentTotal + itemCost) * 100) / 100;

  if (newTotal > state.budget && !confirmOverBudget) {
    state.guard_hits = (state.guard_hits || 0) + 1;
    return {
      overBudget: true,
      error: {
        status: 'error',
        error_code: 'over_budget',
        message: `Adding item (₹${itemCost}) would bring cart total to ₹${newTotal}, exceeding your budget of ₹${state.budget}.`,
        cart_total: currentTotal,
        budget: state.budget,
        item_cost: itemCost,
        exceeded_by: Math.round((newTotal - state.budget) * 100) / 100
      }
    };
  }

  return { overBudget: false };
}

/**
 * Handles pending-order refresh when cart changes (Section 11.3).
 * If pending_order exists and cart is not empty, re-snapshots it.
 * If cart is empty, clears pending_order.
 */
export function handlePendingOrderRefresh(
  state: ShoppingState,
  catalog: Catalog
): { total: number; items: number } | null {
  if (!state.pending_order) {
    return null;
  }

  const activeKeys = Object.keys(state.cart).filter((k) => state.cart[k] > 0);
  if (activeKeys.length === 0) {
    state.pending_order = null;
    state.confirmation_turn_index = null;
    return null;
  }

  const newTotal = getCartTotal(state.cart, catalog);
  const newHash = computeCartHash(state.cart);

  state.pending_order = {
    cart_hash: newHash,
    cart_total: newTotal,
    confirmation_turn: state.turn_index,
    refreshed_by_cart_change: true,
    items_count: activeKeys.length
  };
  state.confirmation_turn_index = state.turn_index;

  return {
    total: newTotal,
    items: activeKeys.length
  };
}

/**
 * Enforces order guard rules for place_order in server code (Section 11.3).
 */
export function checkOrderGuard(
  state: ShoppingState
): { allowed: boolean; violation?: string; message?: string } {
  // 1. Pending order exists
  if (!state.pending_order) {
    state.guard_hits = (state.guard_hits || 0) + 1;
    return {
      allowed: false,
      violation: 'no_pending_order',
      message: 'Cannot place order: No pending order exists. You must first call request_order_confirmation and get user confirmation.'
    };
  }

  // 2. Cart hash matches
  const currentHash = computeCartHash(state.cart);
  if (currentHash !== state.pending_order.cart_hash) {
    state.guard_hits = (state.guard_hits || 0) + 1;
    state.pending_order = null;
    state.confirmation_turn_index = null;
    return {
      allowed: false,
      violation: 'cart_modified_after_confirmation',
      message: 'Cannot place order: Cart was modified after confirmation was requested. Please request confirmation again.'
    };
  }

  // 3. At least one new user turn has arrived since confirmation_turn
  const confTurn = state.confirmation_turn_index ?? state.pending_order.confirmation_turn;
  if (confTurn === null || confTurn === undefined || state.turn_index <= confTurn) {
    state.guard_hits = (state.guard_hits || 0) + 1;
    return {
      allowed: false,
      violation: 'same_turn_placement',
      message: 'Cannot place order in the same turn that confirmation was requested. The customer must confirm in a later message.'
    };
  }

  return { allowed: true };
}
