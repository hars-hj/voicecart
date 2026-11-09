export type DietType = 'veg' | 'non_veg' | 'na';

export interface CatalogProduct {
  id: string;
  name: string;
  name_te?: string;
  brand: string;
  category: string;
  subcategory: string;
  pack: string;
  price_inr: number;
  in_stock: boolean;
  rating: number;
  diet: DietType;
  fractional: boolean;
  aliases: string[];
  aliases_te: string[];
  tags: string[];
  attributes: Record<string, string | number>;
}

export interface UnitRate {
  rate_per_unit: number;
  unit: string;
  pack_size: string;
}

export interface CartLine {
  product_id: string;
  name: string;
  name_te?: string;
  qty: number;
  unit_price: number;
  line_total: number;
}

export interface PendingOrder {
  cart_hash: string;
  cart_total: number;
  confirmation_turn: number;
  refreshed_by_cart_change?: boolean;
  items_count?: number;
}

export interface LastShownItem {
  rank: number;
  product_id: string;
  name?: string;
  name_te?: string;
  price?: number;
}

export interface CartActionPointer {
  action: 'add' | 'update' | 'replace' | 'remove';
  product_id: string;
  previous_product_id?: string;
  quantity?: number;
  timestamp?: number;
}

export interface ShoppingState {
  cart: Record<string, number>; // product_id -> quantity
  budget: number | null;
  preferences: Record<string, any>;
  instructions: string[];
  last_shown: LastShownItem[];
  pending_order: PendingOrder | null;
  order_placed: boolean;
  order_total: number | null;
  turn_index: number;
  confirmation_turn_index?: number | null;
  guard_hits: number;
  last_user_language?: 'te' | 'en' | 'mixed';
  last_cart_action?: CartActionPointer;
}

export interface ToolResult {
  status: 'success' | 'error';
  message?: string;
  error_code?: string;
  guard_violation?: string;
  [key: string]: any;
}
