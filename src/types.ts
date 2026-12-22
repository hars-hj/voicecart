export type SortByMode = 'relevance' | 'price_asc' | 'price_desc' | 'unit_price_asc';
export type DietType = 'veg' | 'non_veg' | 'na';

export interface ProductTaxonomy {
  department: 'grocery' | 'personal_care' | 'household' | 'electronics' | 'gifts';
  category: string;
  subcategory: string;
  product_type: string;
  intended_use: string;
}

export interface ShoppingIntent {
  raw_query: string;
  normalized_query: string;
  department?: 'grocery' | 'personal_care' | 'household' | 'electronics' | 'gifts';
  category?: string;
  product_type?: string;
  intended_use?: string;
  requested_quantity?: number;
  requested_unit?: string;
  brand_preference?: string;
  diet?: DietType;
  max_price?: number;
  is_ambiguous?: boolean;
  clarification_prompt?: string;
}

export interface ComplementaryRecommendation {
  product: CatalogProduct;
  reason: string;
  relationship: string;
  in_budget: boolean;
  budget_shortfall?: number;
}

export interface CatalogProduct {
  id: string;
  name: string;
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
  tags: string[];
  attributes: Record<string, string | number>;
  taxonomy?: ProductTaxonomy;
}

export interface UnitRate {
  rate_per_unit: number;
  unit: string;
  pack_size: string;
}

export interface CartLine {
  product_id: string;
  name: string;
  qty: number;
  unit_price: number;
  line_total: number;
}

export interface PendingOrder {
  confirmation_id: string;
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
  price?: number;
  pack?: string;
  unit_rate?: UnitRate | null;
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
  cart_unit_prices?: Record<string, number>;
  budget: number | null;
  preferences: Record<string, any>;
  instructions: string[];
  last_search: LastShownItem[];
  last_recommendations: LastShownItem[];
  last_order_product_ids: string[];
  last_shown?: LastShownItem[];
  pending_order: PendingOrder | null;
  pending_over_budget_turn?: number | null;
  pending_clear_cart_turn?: number | null;
  order_placed: boolean;
  order_total: number | null;
  turn_index: number;
  confirmation_turn_index?: number | null;
  guard_hits: number;
  last_cart_action?: CartActionPointer;
}

export type CartUnit = 'pack' | 'piece' | 'kg' | 'g' | 'l' | 'ml';

export interface ToolResult {
  status: 'OK' | 'REJECTED';
  data?: Record<string, any>;
  message?: string;
  error_code?: string;
  details?: Record<string, any>;
  suggested_next_action?: string;
  confirmed_cart_state?: {
    cart: Record<string, number>;
    cart_lines: CartLine[];
    cart_total_inr: number;
    remaining_budget_inr: number | null;
  };
  guard_violation?: string;
  [key: string]: any;
}
