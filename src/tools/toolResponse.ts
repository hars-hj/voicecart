import { CartLine, ShoppingState, ToolResult } from '../types';
import { Catalog } from './catalog';
import { getCartLines, getCartTotal, getRemainingBudget } from './guards';

export const TOOL_ERROR_CODES = [
  'PACKAGING_MISMATCH',
  'OUT_OF_STOCK',
  'OVER_BUDGET',
  'PRODUCT_NOT_FOUND',
  'EMPTY_CART',
  'CONFIRMATION_REQUIRED',
  'CONFIRMATION_MISMATCH',
  'CART_MODIFIED',
  'SAME_TURN_CONFIRMATION_BLOCKED',
  'INVALID_PARAMETER'
] as const;

export type ToolErrorCode = (typeof TOOL_ERROR_CODES)[number];

export const SUGGESTED_NEXT_ACTIONS = [
  'OFFER_VARIANTS',
  'SEARCH_SUBSTITUTES',
  'REQUEST_BUDGET_OVERRIDE',
  'REQUEST_CONFIRMATION',
  'DISCLOSE_PRICE_CHANGE_AND_ASK_CONFIRMATION',
  'REVALIDATE_CART',
  'ASK_CLARIFICATION'
] as const;

export type SuggestedNextAction = (typeof SUGGESTED_NEXT_ACTIONS)[number];

export interface ConfirmedCartState {
  cart: Record<string, number>;
  cart_lines: CartLine[];
  cart_total_inr: number;
  remaining_budget_inr: number | null;
}

export function buildConfirmedCartState(state: ShoppingState, catalog: Catalog): ConfirmedCartState {
  const total = getCartTotal(state.cart, catalog);
  return {
    cart: { ...state.cart },
    cart_lines: getCartLines(state.cart, catalog),
    cart_total_inr: total,
    remaining_budget_inr: getRemainingBudget(state.budget, total)
  };
}

export function buildToolSuccess(
  data: Record<string, any>,
  confirmedCartState?: ConfirmedCartState
): ToolResult {
  return {
    status: 'OK',
    data,
    ...(confirmedCartState ? { confirmed_cart_state: confirmedCartState } : {})
  };
}

export function buildToolRejection(params: {
  error_code: ToolErrorCode;
  message: string;
  details?: Record<string, any>;
  suggested_next_action: SuggestedNextAction;
  confirmed_cart_state?: ConfirmedCartState;
}): ToolResult {
  return {
    status: 'REJECTED',
    error_code: params.error_code,
    message: params.message,
    details: params.details ?? {},
    suggested_next_action: params.suggested_next_action,
    ...(params.confirmed_cart_state ? { confirmed_cart_state: params.confirmed_cart_state } : {})
  };
}
