// client/src/services/cartActions.ts
// Centralized product, cart, budget, preference, and checkout UI action dispatcher.
// All mutations route deterministically through backend `{ type: 'ui_action' }` handlers.

import { voiceController } from './voiceController';
import type { BatchAddItemArg } from '../types/protocol';

export type CartUnit = 'pack' | 'piece' | 'kg' | 'g' | 'l' | 'ml';
export type PreferenceKey =
  | 'diet'
  | 'brand_preference'
  | 'avoided_ingredients'
  | 'default_pack_size';

export interface ProductActionTarget {
  product_id: string;
  name: string;
  fractional?: boolean;
}

export interface CartActionTarget {
  product_id: string;
  name: string;
  fractional?: boolean;
}

export const cartActions = {
  addProduct(product: ProductActionTarget) {
    const unit: CartUnit = product.fractional ? 'kg' : 'pack';
    return voiceController.sendUiAction(
      {
        action: 'add_to_cart',
        product_id: product.product_id,
        quantity: 1,
        unit
      },
      { busyKey: `add:${product.product_id}` }
    );
  },

  reorder(orderId: string, items: BatchAddItemArg[], confirmOverBudget = false) {
    return voiceController.sendUiAction(
      {
        action: 'batch_add_to_cart',
        items,
        ...(confirmOverBudget ? { confirm_over_budget: true } : {})
      },
      { busyKey: `reorder:${orderId}` }
    );
  },

  updateQuantity(line: CartActionTarget, nextQty: number) {
    const unit: CartUnit = line.fractional ? 'kg' : 'pack';
    return voiceController.sendUiAction(
      {
        action: 'update_quantity',
        product_id: line.product_id,
        quantity: nextQty,
        unit
      },
      { busyKey: `line:${line.product_id}`, quietSuccess: true }
    );
  },

  removeItem(line: CartActionTarget) {
    return voiceController.sendUiAction(
      {
        action: 'remove_from_cart',
        product_id: line.product_id
      },
      { busyKey: `line:${line.product_id}` }
    );
  },

  clearCart() {
    return voiceController.sendUiAction(
      {
        action: 'clear_cart',
        confirm: false
      },
      { busyKey: 'cart:clear' }
    );
  },

  setBudget(amountInr: number) {
    return voiceController.sendUiAction(
      {
        action: 'set_budget',
        amount_inr: amountInr
      },
      { busyKey: 'budget' }
    );
  },

  clearBudget() {
    return voiceController.sendUiAction(
      {
        action: 'clear_budget'
      },
      { busyKey: 'budget' }
    );
  },

  savePreference(key: PreferenceKey, value: string | string[]) {
    return voiceController.sendUiAction(
      {
        action: 'save_preference',
        key,
        value
      },
      { busyKey: `pref:${key}` }
    );
  },

  removePreference(key: PreferenceKey) {
    return voiceController.sendUiAction(
      {
        action: 'remove_preference',
        key
      },
      { busyKey: `pref:${key}` }
    );
  },

  saveInstruction(text: string) {
    return voiceController.sendUiAction(
      {
        action: 'save_instruction',
        text
      },
      { busyKey: 'instructions' }
    );
  },

  clearInstructions() {
    return voiceController.sendUiAction(
      {
        action: 'clear_instructions'
      },
      { busyKey: 'instructions' }
    );
  },

  proceedToCheckout() {
    return voiceController.sendUiAction(
      {
        action: 'request_order_confirmation'
      },
      { busyKey: 'checkout' }
    );
  },

  confirmOrder(confirmationId: string) {
    return voiceController.sendUiAction(
      {
        action: 'place_order',
        confirmation_id: confirmationId
      },
      { busyKey: 'checkout' }
    );
  }
};
