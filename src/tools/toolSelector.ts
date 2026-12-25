import { ShoppingState } from '../types';
import { TOOL_DEFINITIONS } from './registry';

export type ToolDefinition = (typeof TOOL_DEFINITIONS)[number];

const BUCKET_1_ALWAYS = new Set<string>([
  'search_products',
  'batch_search_products',
  'view_cart',
  'get_order_history',
  'set_budget',
  'save_preference',
  'save_instruction'
]);

const BUCKET_2_CART = new Set<string>([
  'update_quantity',
  'remove_from_cart',
  'replace_cart_item',
  'clear_cart',
  'request_order_confirmation'
]);

const BUCKET_3_CHECKOUT = new Set<string>(['place_order']);

const BUCKET_5_KNOWN_ID = new Set<string>([
  'add_to_cart',
  'batch_add_to_cart',
  'get_product_details',
  'compare_products',
  'recommend_complementary'
]);

/**
 * Pure, deterministic state-gated tool selector.
 * Preserves the exact ordering of TOOL_DEFINITIONS for KV-cache prefix stability.
 */
export function selectToolsForTurn(state: ShoppingState): ToolDefinition[] {
  const hasCartItems = Object.keys(state.cart).length > 0;
  const canPlaceOrder =
    state.pending_order !== null &&
    state.turn_index > (state.confirmation_turn_index ?? state.pending_order.confirmation_turn);
  const hasBudget = state.budget !== null;
  const hasPreferences = Object.keys(state.preferences).length > 0;
  const hasInstructions = state.instructions.length > 0;
  const hasKnownProducts =
    state.last_search.length > 0 ||
    state.last_recommendations.length > 0 ||
    hasCartItems ||
    (state.last_order_product_ids?.length ?? 0) > 0;

  return TOOL_DEFINITIONS.filter((tool) => {
    const name = tool.name;
    if (BUCKET_1_ALWAYS.has(name)) return true;
    if (BUCKET_2_CART.has(name)) return hasCartItems;
    if (BUCKET_3_CHECKOUT.has(name)) return canPlaceOrder;
    if (name === 'clear_budget') return hasBudget;
    if (name === 'remove_preference') return hasPreferences;
    if (name === 'clear_instructions') return hasInstructions;
    if (BUCKET_5_KNOWN_ID.has(name)) return hasKnownProducts;
    return false;
  });
}
