// client/src/services/cartActions.ts
// Centralized product and cart UI action hooks.
// Phase 3 keeps direct mutation actions intentionally passive until Phase 4 introduces
// deterministic backend `{ type: 'ui_action' }` WebSocket events in this single module.

import { useVoiceCartStore } from '../store/useVoiceCartStore';

export interface ProductActionTarget {
  product_id: string;
  name: string;
}

export interface CartActionTarget {
  product_id: string;
  name: string;
}

export interface CartActionsAdapter {
  addProduct: (product: ProductActionTarget) => void;
  updateQuantity: (line: CartActionTarget, nextQty: number) => void;
  removeItem: (line: CartActionTarget) => void;
  clearCart: () => void;
  proceedToCheckout: () => void;
  confirmOrder: () => void;
}

function notifyPhase4(message: string): void {
  useVoiceCartStore.getState().showToast(message);
}

export const cartActions: CartActionsAdapter = {
  addProduct(product) {
    notifyPhase4(`Say "add ${product.name}" to add it. Direct buttons connect in Phase 4.`);
  },
  updateQuantity(line, nextQty) {
    notifyPhase4(
      `Say "set ${line.name} to ${nextQty}" to update it. Direct steppers connect in Phase 4.`
    );
  },
  removeItem(line) {
    notifyPhase4(`Say "remove ${line.name}" to remove it. Direct buttons connect in Phase 4.`);
  },
  clearCart() {
    notifyPhase4('Say "clear my cart" to empty it. Direct actions connect in Phase 4.');
  },
  proceedToCheckout() {
    notifyPhase4('Say "checkout" to review your order. Direct checkout connects in Phase 4.');
  },
  confirmOrder() {
    notifyPhase4(
      'Say "yes, place the order" to confirm. Direct confirm connects in Phase 4.'
    );
  }
};
