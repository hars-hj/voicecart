import crypto from 'crypto';
import { ShoppingState, CartLine } from '../types';
import { Catalog } from './catalog';
import {
  buildConfirmedCartState,
  buildToolRejection,
  SuggestedNextAction,
  ToolErrorCode
} from './toolResponse';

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
 * Enforces a subsequent-turn guard on confirm_over_budget: true so the LLM cannot
 * silently auto-retry in the same turn without user approval.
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

  if (newTotal > state.budget) {
    const hasPriorOverBudgetTurn =
      state.pending_over_budget_turn !== null &&
      state.pending_over_budget_turn !== undefined &&
      state.turn_index > state.pending_over_budget_turn;

    if (confirmOverBudget && hasPriorOverBudgetTurn) {
      state.pending_over_budget_turn = null;
      return { overBudget: false };
    }

    state.pending_over_budget_turn = state.turn_index;
    state.guard_hits = (state.guard_hits || 0) + 1;

    const remaining = getRemainingBudget(state.budget, currentTotal);
    const overage = Math.round((newTotal - state.budget) * 100) / 100;

    return {
      overBudget: true,
      error: buildToolRejection({
        error_code: 'OVER_BUDGET',
        message: confirmOverBudget
          ? `Cannot override budget on the same turn; ask the customer to confirm exceeding ₹${state.budget} first.`
          : `Adding item (₹${itemCost}) would bring cart total to ₹${newTotal}, exceeding your budget of ₹${state.budget}.`,
        details: {
          budget_inr: state.budget,
          current_cart_total: currentTotal,
          projected_cart_total: newTotal,
          overage_inr: overage,
          ...(confirmOverBudget ? { same_turn_override_blocked: true } : {})
        },
        suggested_next_action: 'REQUEST_BUDGET_OVERRIDE',
        confirmed_cart_state: {
          cart: { ...state.cart },
          cart_lines: getCartLines(state.cart, catalog),
          cart_total_inr: currentTotal,
          remaining_budget_inr: remaining
        }
      })
    };
  }

  return { overBudget: false };
}

/**
 * Invalidates pending_order whenever the cart changes so stale confirmations
 * can never be used after a cart mutation.
 */
export function handlePendingOrderRefresh(
  state: ShoppingState,
  _catalog?: Catalog
): { invalidated: boolean } | null {
  if (!state.pending_order) {
    return null;
  }

  state.pending_order = null;
  state.confirmation_turn_index = null;
  return { invalidated: true };
}

export function checkOrderGuard(
  state: ShoppingState,
  confirmationId?: string,
  catalog?: Catalog
): {
  allowed: boolean;
  error_code?: ToolErrorCode;
  suggested_next_action?: SuggestedNextAction;
  guard_violation?: string;
  message?: string;
  confirmed_cart_state?: any;
} {
  const confirmedState = catalog
    ? buildConfirmedCartState(state, catalog)
    : {
        cart: { ...state.cart },
        cart_lines: [],
        cart_total_inr: 0,
        remaining_budget_inr: state.budget
      };

  // 1. Pending order exists
  if (!state.pending_order) {
    state.guard_hits = (state.guard_hits || 0) + 1;
    return {
      allowed: false,
      error_code: 'CONFIRMATION_REQUIRED',
      suggested_next_action: 'REQUEST_CONFIRMATION',
      guard_violation: 'no_pending_order',
      message: 'Cannot place order: No pending order exists. You must first call request_order_confirmation and get user confirmation.',
      confirmed_cart_state: confirmedState
    };
  }

  // 2. Provided confirmation_id matches pending_order.confirmation_id
  const providedId = typeof confirmationId === 'string' ? confirmationId.trim() : '';
  if (!providedId || providedId !== state.pending_order.confirmation_id) {
    state.guard_hits = (state.guard_hits || 0) + 1;
    return {
      allowed: false,
      error_code: 'CONFIRMATION_MISMATCH',
      suggested_next_action: 'REVALIDATE_CART',
      guard_violation: 'confirmation_mismatch',
      message: `Cannot place order: confirmation_id '${providedId}' does not match the pending order confirmation.`,
      confirmed_cart_state: confirmedState
    };
  }

  // 3. Cart hash matches
  const currentHash = computeCartHash(state.cart);
  if (currentHash !== state.pending_order.cart_hash) {
    state.guard_hits = (state.guard_hits || 0) + 1;
    state.pending_order = null;
    state.confirmation_turn_index = null;
    return {
      allowed: false,
      error_code: 'CART_MODIFIED',
      suggested_next_action: 'REVALIDATE_CART',
      guard_violation: 'cart_modified_after_confirmation',
      message: 'Cannot place order: Cart was modified after confirmation was requested. Please request confirmation again.',
      confirmed_cart_state: confirmedState
    };
  }

  // 4. At least one new user turn has arrived since confirmation_turn
  const confTurn = state.confirmation_turn_index ?? state.pending_order.confirmation_turn;
  if (confTurn === null || confTurn === undefined || state.turn_index <= confTurn) {
    state.guard_hits = (state.guard_hits || 0) + 1;
    return {
      allowed: false,
      error_code: 'SAME_TURN_CONFIRMATION_BLOCKED',
      suggested_next_action: 'REQUEST_CONFIRMATION',
      guard_violation: 'same_turn_placement',
      message: 'Cannot place order in the same turn that confirmation was requested. The customer must confirm in a later message.',
      confirmed_cart_state: confirmedState
    };
  }

  return { allowed: true };
}
