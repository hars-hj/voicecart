import crypto from 'crypto';
import { ShoppingState, ToolResult } from '../types';
import { Catalog, defaultCatalog } from './catalog';
import {
  addToCart,
  updateQuantity,
  removeFromCart,
  replaceCartItem,
  viewCart,
  compareProducts,
  batchAddToCart,
  getProductDetails,
  clearCart
} from './cart';
import {
  getCartTotal,
  getCartLines,
  getRemainingBudget,
  computeCartHash,
  checkOrderGuard
} from './guards';
import {
  buildConfirmedCartState,
  buildToolRejection,
  buildToolSuccess
} from './toolResponse';

export const TOOL_DEFINITIONS = [
  {
    name: 'search_products',
    description: 'Search the product catalog by name, brand, Indian grocery aliases (e.g. dal, atta, poha, jeera), or tags (e.g. breakfast, spicy). Search by query alone for specific items; only pass filters when explicitly requested by the user.',
    parameters: {
      type: 'object',
      properties: {
        query: {
          type: 'string',
          description: 'Product name, alias, keyword, or tag to search for'
        },
        filter_by_price: {
          type: 'boolean',
          description: "Set to true ONLY when the customer explicitly asks to filter search results under a specific price cap (e.g., 'rice under 150 rupees'). Leave false for normal searches."
        },
        max_price: {
          type: 'number',
          description: 'Maximum price in INR. Only applied when filter_by_price is true; ignored otherwise.'
        },
        in_stock_only: {
          type: 'boolean',
          description: 'If true, only returns currently in-stock products, except exact matches'
        },
        diet: {
          type: 'string',
          enum: ['any', 'veg', 'non_veg'],
          description: "Dietary filter. Leave as 'any' unless the customer explicitly asks for vegetarian or non-veg items."
        },
        brand: {
          type: 'string',
          description: 'Optional brand filter (e.g. Amul, Heritage, Aashirvaad)'
        },
        sort_by: {
          type: 'string',
          enum: ['relevance', 'price_asc', 'price_desc', 'unit_price_asc'],
          description: 'Sort order for results (default: "relevance"). Use price_asc or unit_price_asc for cheapest/best-value queries.'
        }
      },
      required: ['query']
    }
  },
  {
    name: 'get_product_details',
    description:
      'Get full product specifications, attributes, certifications, shelf life, contents/ingredients, packaging options/available variants, price, unit rate, warranty, and real-time stock status for a known product_id. Always call this when asked about attributes, certifications, shelf life, ingredients, or technical specs, even if the product was just returned by search_products.',
    parameters: {
      type: 'object',
      properties: {
        product_id: {
          type: 'string',
          description: 'Catalog product ID (e.g. "P013")'
        }
      },
      required: ['product_id']
    }
  },
  {
    name: 'recommend_complementary',
    description: 'Recommend genuinely relevant cross-category products that pair well with an item (e.g. tea powder or bread for milk). Never returns unrelated items or substitutes.',
    parameters: {
      type: 'object',
      properties: {
        product_id: {
          type: 'string',
          description: 'Catalog product ID to complement (e.g. "P013")'
        },
        limit: {
          type: 'number',
          description: 'Max recommendations to return (default 3)'
        }
      },
      required: ['product_id']
    }
  },
  {
    name: 'compare_products',
    description:
      'Compare 2 or 3 products side by side, including pack size, total price, and calculated price per kg, litre, or piece. When summarizing the comparison, include each product’s price along with the backend-computed winners.',
    parameters: {
      type: 'object',
      properties: {
        product_ids: {
          type: 'array',
          items: { type: 'string' },
          description: 'List of 2 to 3 product IDs (e.g. ["P001", "P003"])'
        }
      },
      required: ['product_ids']
    }
  },
  {
    name: 'add_to_cart',
    description: 'Add an item to the shopping cart. If already present, increases quantity. Checks stock, fractional rules, and budget limits.',
    parameters: {
      type: 'object',
      properties: {
        product_id: {
          type: 'string',
          description: 'Catalog product ID (e.g. "P005")'
        },
        quantity: {
          type: 'number',
          description: 'Customer requested quantity in the specified unit (e.g. 1 with unit="kg" for "1 kg" even if the SKU is a 500 g pack, 2 for packs, 1.5 for litres). Never convert weight/volume into pack counts yourself.'
        },
        unit: {
          type: 'string',
          enum: ['pack', 'piece', 'kg', 'g', 'l', 'ml'],
          description: 'Unit of the requested quantity (default: "pack")'
        },
        confirm_over_budget: {
          type: 'boolean',
          description: 'Set to true only if customer explicitly authorized exceeding their stated budget'
        }
      },
      required: ['product_id', 'quantity']
    }
  },
  {
    name: 'batch_search_products',
    description: 'Search the product catalog for 1 to 6 items in a single batch call. Returns top matching verified products (product_id, name, pack size, price, stock status) for each query. Search by query alone for specific items; only pass filters when explicitly requested by the user.',
    parameters: {
      type: 'object',
      properties: {
        items: {
          type: 'array',
          description: 'List of 1 to 6 product search queries to resolve in parallel',
          minItems: 1,
          maxItems: 6,
          items: {
            type: 'object',
            properties: {
              query: {
                type: 'string',
                description: 'Product name, alias, keyword, or tag to search for'
              },
              filter_by_price: {
                type: 'boolean',
                description: "Set to true ONLY when the customer explicitly asks to filter search results under a specific price cap (e.g., 'rice under 150 rupees'). Leave false for normal searches."
              },
              max_price: {
                type: 'number',
                description: 'Maximum price in INR. Only applied when filter_by_price is true; ignored otherwise.'
              },
              in_stock_only: {
                type: 'boolean',
                description: 'If true, only returns currently in-stock products, except exact matches'
              },
              diet: {
                type: 'string',
                enum: ['any', 'veg', 'non_veg'],
                description: "Dietary filter. Leave as 'any' unless the customer explicitly asks for vegetarian or non-veg items."
              },
              brand: {
                type: 'string',
                description: 'Optional brand filter'
              },
              sort_by: {
                type: 'string',
                enum: ['relevance', 'price_asc', 'price_desc', 'unit_price_asc'],
                description: 'Sort order for results (default: "relevance")'
              }
            },
            required: ['query']
          }
        }
      },
      required: ['items']
    }
  },
  {
    name: 'batch_add_to_cart',
    description: 'Add 1 to 6 verified products to the shopping cart in a single batch call. Only accepts verified product_id values from search results; enforces stock, packaging/fractional rules, and budget limits per item.',
    parameters: {
      type: 'object',
      properties: {
        items: {
          type: 'array',
          description: 'List of 1 to 6 verified items to add to the cart',
          minItems: 1,
          maxItems: 6,
          items: {
            type: 'object',
            properties: {
              product_id: {
                type: 'string',
                description: 'Verified catalog product ID (e.g. "P005")'
              },
              quantity: {
                type: 'number',
                description: 'Customer requested quantity in the specified unit (e.g. 1 with unit="kg" for "1 kg" even if the SKU is 500 g). Never convert weight/volume into pack counts yourself.'
              },
              unit: {
                type: 'string',
                enum: ['pack', 'piece', 'kg', 'g', 'l', 'ml'],
                description: 'Unit of the requested quantity (default: "pack")'
              }
            },
            required: ['product_id', 'quantity']
          }
        },
        confirm_over_budget: {
          type: 'boolean',
          description: 'Set to true only if customer explicitly authorized exceeding their stated budget'
        }
      },
      required: ['items']
    }
  },
  {
    name: 'update_quantity',
    description: 'Update the quantity of an item already in the cart. Quantity must be greater than 0; use remove_from_cart to delete an item.',
    parameters: {
      type: 'object',
      properties: {
        product_id: {
          type: 'string',
          description: 'Catalog product ID'
        },
        quantity: {
          type: 'number',
          description: 'New positive quantity in the specified unit'
        },
        unit: {
          type: 'string',
          enum: ['pack', 'piece', 'kg', 'g', 'l', 'ml'],
          description: 'Unit of the requested quantity (default: "pack")'
        }
      },
      required: ['product_id', 'quantity']
    }
  },
  {
    name: 'remove_from_cart',
    description: 'Remove an item completely from the cart.',
    parameters: {
      type: 'object',
      properties: {
        product_id: {
          type: 'string',
          description: 'Catalog product ID to remove'
        }
      },
      required: ['product_id']
    }
  },
  {
    name: 'clear_cart',
    description:
      'Remove all items from the shopping cart. Always call with confirm=false on the customer’s initial request so the backend returns CONFIRMATION_REQUIRED; only pass confirm=true after the customer explicitly confirms in a later turn.',
    parameters: {
      type: 'object',
      properties: {
        confirm: {
          type: 'boolean',
          description:
            'Never set to true on the first clear_cart request. Set to true only after the customer explicitly confirms clearing the cart in a later turn (default: false)'
        }
      }
    }
  },
  {
    name: 'replace_cart_item',
    description: 'Substitute or replace an item in the cart with another item (e.g. changing pack sizes or switching brands). Atomically removes the old item and adds the new item.',
    parameters: {
      type: 'object',
      properties: {
        old_product_id: {
          type: 'string',
          description: 'Catalog product ID currently in cart to replace (e.g. "P013")'
        },
        new_product_id: {
          type: 'string',
          description: 'Catalog product ID of the replacement item (e.g. "P014")'
        },
        quantity: {
          type: 'number',
          description: 'Requested quantity of the new replacement item in the specified unit'
        },
        unit: {
          type: 'string',
          enum: ['pack', 'piece', 'kg', 'g', 'l', 'ml'],
          description: 'Unit of the requested quantity (default: "pack")'
        },
        confirm_over_budget: {
          type: 'boolean',
          description: 'Set to true only if customer explicitly authorized exceeding their stated budget'
        }
      },
      required: ['old_product_id', 'new_product_id', 'quantity']
    }
  },
  {
    name: 'view_cart',
    description: 'View all items in the shopping cart, line totals, total cost, and remaining budget.',
    parameters: {
      type: 'object',
      properties: {}
    }
  },
  {
    name: 'set_budget',
    description: 'Record or update the customer\'s shopping budget in rupees.',
    parameters: {
      type: 'object',
      properties: {
        amount_inr: {
          type: 'number',
          description: 'Total budget in rupees (e.g. 500 or 900)'
        }
      },
      required: ['amount_inr']
    }
  },
  {
    name: 'clear_budget',
    description: 'Clear the customer\'s shopping budget so no budget limit applies.',
    parameters: {
      type: 'object',
      properties: {}
    }
  },
  {
    name: 'save_preference',
    description: 'Record a persistent customer preference for diet, brand_preference, avoided_ingredients, or default_pack_size.',
    parameters: {
      type: 'object',
      properties: {
        key: {
          type: 'string',
          enum: ['diet', 'brand_preference', 'avoided_ingredients', 'default_pack_size'],
          description: 'Preference key name'
        },
        value: {
          type: 'string',
          description: 'Preference value ("veg"|"non_veg" for diet; brand/ingredient name(s) for brand_preference/avoided_ingredients; pack descriptor for default_pack_size)'
        }
      },
      required: ['key', 'value']
    }
  },
  {
    name: 'remove_preference',
    description: 'Remove a previously saved customer preference by key.',
    parameters: {
      type: 'object',
      properties: {
        key: {
          type: 'string',
          enum: ['diet', 'brand_preference', 'avoided_ingredients', 'default_pack_size'],
          description: 'Preference key name to remove'
        }
      },
      required: ['key']
    }
  },
  {
    name: 'save_instruction',
    description: 'Record a persistent standing customer instruction or detail for this conversation (e.g. response style or how to address the customer by name).',
    parameters: {
      type: 'object',
      properties: {
        text: {
          type: 'string',
          description: 'The standing instruction text'
        }
      },
      required: ['text']
    }
  },
  {
    name: 'clear_instructions',
    description: 'Clear all standing customer instructions for this conversation.',
    parameters: {
      type: 'object',
      properties: {}
    }
  },
  {
    name: 'request_order_confirmation',
    description: 'Snapshot the cart and prepare an order confirmation summary for the customer to confirm in their next message. Call this immediately whenever the customer asks to place/checkout or review the updated confirmation total, and immediately in the same turn whenever a cart mutation invalidates a pending confirmation.',
    parameters: {
      type: 'object',
      properties: {}
    }
  },
  {
    name: 'place_order',
    description: 'Finalize and place the order after the customer explicitly confirms in a subsequent message following request_order_confirmation.',
    parameters: {
      type: 'object',
      properties: {}
    }
  },
  {
    name: 'get_order_history',
    description: 'Fetch the customer’s recent completed orders (order_id, date, total, and items with verified product_id, name, quantity, and unit_price_inr). Call this when asked what they ordered previously or to reorder a past order.',
    parameters: {
      type: 'object',
      properties: {
        limit: {
          type: 'number',
          minimum: 1,
          maximum: 10,
          description: 'Number of recent orders to return (integer 1 to 10, default 5)'
        }
      }
    }
  }
];

export interface OrderHistoryItem {
  product_id: string;
  product_name: string;
  quantity: number;
  unit_price_inr: number;
}

export interface OrderHistoryProvider {
  listOrders(params: {
    sessionId: string;
    userId?: string | null;
    limit?: number;
  }): Promise<
    Array<{
      id: string;
      created_at: string;
      total_inr: number;
      items: OrderHistoryItem[];
    }>
  >;
}

export interface ToolExecutionContext {
  userText?: string;
  sessionId?: string;
  userId?: string | null;
  turnId?: string;
  sessionStore?: OrderHistoryProvider | null;
}

function extractSearchOptions(item: Record<string, any>, state?: ShoppingState) {
  const filterByPrice = item?.filter_by_price === true;
  let maxPrice: number | undefined = undefined;
  if (filterByPrice && item?.max_price !== undefined && item?.max_price !== null) {
    const num = parseFloat(String(item.max_price));
    if (!isNaN(num) && num > 0) maxPrice = num;
  }

  const rawDiet = item?.diet;
  const savedDiet = state?.preferences?.diet;
  const effectiveDiet =
    rawDiet === 'veg' || rawDiet === 'non_veg'
      ? rawDiet
      : savedDiet === 'veg' || savedDiet === 'non_veg'
        ? savedDiet
        : undefined;

  return {
    filter_by_price: filterByPrice,
    max_price: maxPrice,
    in_stock_only: item?.in_stock_only === true,
    diet: effectiveDiet,
    brand_preference: item?.brand,
    sort_by: item?.sort_by,
    limit: 5
  };
}

function buildBatchSearchResult(
  state: ShoppingState,
  catalog: Catalog,
  searchResults: Array<{ query: string; res: ReturnType<Catalog['search']> }>
): ToolResult {
  const seenIds = new Set<string>();
  const lastSearch: NonNullable<ShoppingState['last_search']> = [];

  const results = searchResults.map(({ query, res }) => {
    const rankedProducts = res.products.map((p, idx) => {
      if (!seenIds.has(p.id)) {
        seenIds.add(p.id);
        lastSearch.push({
          rank: lastSearch.length + 1,
          product_id: p.id,
          name: p.name,
          price: p.price_inr,
          pack: p.pack,
          unit_rate: catalog.deriveUnitRate(p)
        });
      }
      return {
        ...p,
        product_id: p.id,
        rank: idx + 1
      };
    });

    const entry: Record<string, any> = {
      query,
      matches_count: res.matches_count,
      products: rankedProducts
    };
    if (res.requested_item_unavailable) {
      entry.requested_item_unavailable = res.requested_item_unavailable;
    }
    if (res.suggested_alternatives) {
      entry.suggested_alternatives = res.suggested_alternatives;
    }
    if (res.filtered_out_of_stock) {
      entry.filtered_out_of_stock = res.filtered_out_of_stock;
    }
    if (res.filter_fallback) {
      entry.filter_fallback = res.filter_fallback;
    }
    return entry;
  });

  state.last_search = lastSearch;

  return buildToolSuccess({
    results
  });
}

export async function executeToolAsync(
  state: ShoppingState,
  name: string,
  rawArgs: Record<string, any> = {},
  catalog: Catalog = defaultCatalog,
  context?: ToolExecutionContext
): Promise<ToolResult> {
  const args = rawArgs || {};

  try {
    if (name === 'search_products') {
      const query = String(args.query || '');
      const res = await catalog.searchAsync(query, extractSearchOptions(args, state));

      state.last_search = res.products.map((p, idx) => ({
        rank: idx + 1,
        product_id: p.id,
        name: p.name,
        price: p.price_inr,
        pack: p.pack,
        unit_rate: catalog.deriveUnitRate(p)
      }));

      const payloadData: Record<string, any> = {
        matches_count: res.matches_count,
        products: res.products.map((p, idx) => ({
          ...p,
          product_id: p.id,
          rank: idx + 1
        }))
      };
      if (res.requested_item_unavailable) {
        payloadData.requested_item_unavailable = res.requested_item_unavailable;
      }
      if (res.suggested_alternatives) {
        payloadData.suggested_alternatives = res.suggested_alternatives;
      }
      if (res.filtered_out_of_stock) {
        payloadData.filtered_out_of_stock = res.filtered_out_of_stock;
      }
      if (res.filter_fallback) {
        payloadData.filter_fallback = res.filter_fallback;
      }
      return buildToolSuccess(payloadData);
    }

    if (name === 'batch_search_products') {
      const items = Array.isArray(args.items) ? args.items : [];
      const searchResults = await Promise.all(
        items.map(async (item: any) => {
          const query = String(item?.query || '');
          const res = await catalog.searchAsync(query, extractSearchOptions(item, state));
          return { query, res };
        })
      );

      return buildBatchSearchResult(state, catalog, searchResults);
    }

    if (name === 'get_order_history') {
      if (!context?.sessionStore || !context?.sessionId) {
        return buildToolSuccess({
          orders: [],
          note: 'Order history is unavailable in stateless mode.'
        });
      }

      const parsedLimit =
        args.limit !== undefined && args.limit !== null ? Number(args.limit) : 5;
      const limit = Number.isInteger(parsedLimit)
        ? Math.max(1, Math.min(10, parsedLimit))
        : 5;

      const rawOrders = await context.sessionStore.listOrders({
        sessionId: context.sessionId,
        userId: context.userId ?? null,
        limit
      });

      const orders = rawOrders.slice(0, limit).map((o) => ({
        order_id: o.id,
        created_at: o.created_at,
        total_inr: o.total_inr,
        items: (o.items || []).map((it) => ({
          product_id: it.product_id,
          name: it.product_name,
          quantity: it.quantity,
          unit_price_inr: it.unit_price_inr
        }))
      }));

      const seenProductIds = new Set<string>();
      for (const order of orders) {
        for (const item of order.items) {
          const pid = String(item.product_id || '').trim();
          if (pid) seenProductIds.add(pid);
        }
      }
      state.last_order_product_ids = Array.from(seenProductIds);

      return buildToolSuccess({ orders });
    }

    if (
      name === 'place_order' &&
      context?.sessionId &&
      typeof (catalog as any).placeOrderTransaction === 'function'
    ) {
      const cartHash = computeCartHash(state.cart);
      const idempotencyKey = `${context.sessionId}:${context.turnId || state.turn_index}:${cartHash}`;
      const txRes = await (catalog as any).placeOrderTransaction({
        sessionId: context.sessionId,
        userId: context.userId ?? null,
        state,
        idempotencyKey,
        confirmationId: args.confirmation_id
      });
      return txRes.toolResult;
    }

    return executeTool(state, name, rawArgs, catalog, context);
  } catch (err: any) {
    return buildToolRejection({
      error_code: 'INVALID_PARAMETER',
      message: err?.message || 'An unexpected error occurred during tool execution.',
      details: { tool: name },
      suggested_next_action: 'ASK_CLARIFICATION',
      confirmed_cart_state: buildConfirmedCartState(state, catalog)
    });
  }
}

export function executeTool(
  state: ShoppingState,
  name: string,
  rawArgs: Record<string, any> = {},
  catalog: Catalog = defaultCatalog,
  context?: ToolExecutionContext
): ToolResult {
  const args = rawArgs || {};

  try {
    switch (name) {
      case 'search_products': {
        const query = String(args.query || '');
        const res = catalog.search(query, extractSearchOptions(args, state));

        // Record results in state.last_search (rank 1..n)
        state.last_search = res.products.map((p, idx) => ({
          rank: idx + 1,
          product_id: p.id,
          name: p.name,
          price: p.price_inr,
          pack: p.pack,
          unit_rate: catalog.deriveUnitRate(p)
        }));

        const payloadData: Record<string, any> = {
          matches_count: res.matches_count,
          products: res.products.map((p, idx) => ({
            ...p,
            product_id: p.id,
            rank: idx + 1
          }))
        };

        if (res.requested_item_unavailable) {
          payloadData.requested_item_unavailable = res.requested_item_unavailable;
        }
        if (res.suggested_alternatives) {
          payloadData.suggested_alternatives = res.suggested_alternatives;
        }
        if (res.filtered_out_of_stock) {
          payloadData.filtered_out_of_stock = res.filtered_out_of_stock;
        }
        if (res.filter_fallback) {
          payloadData.filter_fallback = res.filter_fallback;
        }

        return buildToolSuccess(payloadData);
      }

      case 'get_product_details': {
        return getProductDetails(catalog, args.product_id);
      }

      case 'compare_products': {
        return compareProducts(state, catalog, args.product_ids);
      }

      case 'recommend_complementary': {
        const pid = String(args.product_id || '').trim();
        let limit = 3;
        if (args.limit) {
          const parsed = parseInt(String(args.limit), 10);
          if (!isNaN(parsed) && parsed > 0) limit = parsed;
        }

        const recommendations = catalog.getComplementary(pid, limit);

        if (recommendations.length > 0) {
          state.last_recommendations = recommendations.map((p, idx) => ({
            rank: idx + 1,
            product_id: p.id,
            name: p.name,
            price: p.price_inr,
            pack: p.pack,
            unit_rate: catalog.deriveUnitRate(p)
          }));
        }

        return buildToolSuccess({
          target_product_id: pid,
          recommendations: recommendations.map((p, idx) => ({
            ...p,
            product_id: p.id,
            rank: idx + 1
          }))
        });
      }

      case 'batch_search_products': {
        const items = Array.isArray(args.items) ? args.items : [];
        const searchResults = items.map((item: any) => {
          const query = String(item?.query || '');
          const res = catalog.search(query, extractSearchOptions(item, state));
          return { query, res };
        });

        return buildBatchSearchResult(state, catalog, searchResults);
      }

      case 'batch_add_to_cart': {
        const items = Array.isArray(args.items) ? args.items : [];
        return batchAddToCart(
          state,
          catalog,
          items,
          args.confirm_over_budget === true
        );
      }

      case 'add_to_cart': {
        return addToCart(
          state,
          catalog,
          args.product_id,
          args.quantity,
          args.confirm_over_budget === true,
          args.unit || 'pack'
        );
      }

      case 'update_quantity': {
        return updateQuantity(state, catalog, args.product_id, args.quantity, args.unit || 'pack');
      }

      case 'remove_from_cart': {
        return removeFromCart(state, catalog, args.product_id);
      }

      case 'clear_cart': {
        return clearCart(state, catalog, args.confirm === true);
      }

      case 'replace_cart_item': {
        return replaceCartItem(
          state,
          catalog,
          args.old_product_id,
          args.new_product_id,
          args.quantity,
          args.confirm_over_budget === true,
          args.unit || 'pack'
        );
      }

      case 'view_cart': {
        return viewCart(state, catalog);
      }

      case 'set_budget': {
        const rawAmount = args.amount_inr;
        const amount = parseFloat(String(rawAmount ?? ''));
        if (isNaN(amount) || amount <= 0) {
          return buildToolRejection({
            error_code: 'INVALID_PARAMETER',
            message: `Invalid budget amount '${rawAmount}'. Budget must be greater than 0.`,
            details: { field: 'amount_inr', value: rawAmount },
            suggested_next_action: 'ASK_CLARIFICATION',
            confirmed_cart_state: buildConfirmedCartState(state, catalog)
          });
        }
        state.budget = amount;
        const confirmedState = buildConfirmedCartState(state, catalog);
        return buildToolSuccess(
          {
            budget_inr: state.budget,
            cart_total_inr: confirmedState.cart_total_inr,
            remaining_budget_inr: confirmedState.remaining_budget_inr
          },
          confirmedState
        );
      }

      case 'clear_budget': {
        state.budget = null;
        state.pending_over_budget_turn = null;
        const confirmedState = buildConfirmedCartState(state, catalog);
        return buildToolSuccess(
          {
            budget_inr: null,
            current_cart_total: confirmedState.cart_total_inr,
            remaining_budget: null
          },
          confirmedState
        );
      }

      case 'save_preference': {
        const key = String(args.key || '').trim();
        const allowedKeys = new Set(['diet', 'brand_preference', 'avoided_ingredients', 'default_pack_size']);
        if (!allowedKeys.has(key)) {
          return buildToolRejection({
            error_code: 'INVALID_PARAMETER',
            message: `Invalid preference key '${key}'. Allowed keys: diet, brand_preference, avoided_ingredients, default_pack_size.`,
            details: { field: 'key', value: key },
            suggested_next_action: 'ASK_CLARIFICATION',
            confirmed_cart_state: buildConfirmedCartState(state, catalog)
          });
        }

        let normalizedValue: string | string[];
        if (key === 'diet') {
          if (args.value !== 'veg' && args.value !== 'non_veg') {
            return buildToolRejection({
              error_code: 'INVALID_PARAMETER',
              message: `Invalid value '${args.value}' for 'diet'. Must be 'veg' or 'non_veg'.`,
              details: { field: 'value', key, value: args.value },
              suggested_next_action: 'ASK_CLARIFICATION',
              confirmed_cart_state: buildConfirmedCartState(state, catalog)
            });
          }
          normalizedValue = args.value;
        } else if (key === 'default_pack_size') {
          if (typeof args.value !== 'string' || !args.value.trim()) {
            return buildToolRejection({
              error_code: 'INVALID_PARAMETER',
              message: `Invalid value for 'default_pack_size'. Must be a non-empty string.`,
              details: { field: 'value', key, value: args.value },
              suggested_next_action: 'ASK_CLARIFICATION',
              confirmed_cart_state: buildConfirmedCartState(state, catalog)
            });
          }
          normalizedValue = args.value.trim();
        } else {
          const items = Array.isArray(args.value)
            ? args.value.map((v: any) => String(v || '').trim()).filter(Boolean)
            : typeof args.value === 'string'
              ? args.value
                  .split(',')
                  .map((v: string) => v.trim())
                  .filter(Boolean)
              : [];
          if (items.length === 0) {
            return buildToolRejection({
              error_code: 'INVALID_PARAMETER',
              message: `Invalid value for '${key}'. Must be a non-empty string or array of strings.`,
              details: { field: 'value', key, value: args.value },
              suggested_next_action: 'ASK_CLARIFICATION',
              confirmed_cart_state: buildConfirmedCartState(state, catalog)
            });
          }
          normalizedValue = Array.from(new Set(items));
        }

        state.preferences[key] = normalizedValue;
        return buildToolSuccess({
          saved: { [key]: normalizedValue },
          all_preferences: { ...state.preferences }
        });
      }

      case 'remove_preference': {
        const key = String(args.key || '').trim();
        const allowedKeys = new Set(['diet', 'brand_preference', 'avoided_ingredients', 'default_pack_size']);
        if (!allowedKeys.has(key)) {
          return buildToolRejection({
            error_code: 'INVALID_PARAMETER',
            message: `Invalid preference key '${key}'.`,
            details: { field: 'key', value: key },
            suggested_next_action: 'ASK_CLARIFICATION',
            confirmed_cart_state: buildConfirmedCartState(state, catalog)
          });
        }
        const existed = Object.prototype.hasOwnProperty.call(state.preferences, key);
        delete state.preferences[key];
        return buildToolSuccess({
          removed_key: key,
          existed,
          all_preferences: { ...state.preferences }
        });
      }

      case 'save_instruction': {
        const text = String(args.text || '').trim();
        if (!text) {
          return buildToolRejection({
            error_code: 'INVALID_PARAMETER',
            message: 'Instruction text is required.',
            details: { field: 'text' },
            suggested_next_action: 'ASK_CLARIFICATION',
            confirmed_cart_state: buildConfirmedCartState(state, catalog)
          });
        }
        const lower = text.toLowerCase();
        const alreadyExists = state.instructions.some((inst) => inst.trim().toLowerCase() === lower);
        if (!alreadyExists) {
          state.instructions.push(text);
        }
        return buildToolSuccess({
          saved_instruction: text,
          deduplicated: alreadyExists,
          all_instructions: [...state.instructions]
        });
      }

      case 'clear_instructions': {
        state.instructions = [];
        return buildToolSuccess({
          all_instructions: []
        });
      }

      case 'request_order_confirmation': {
        const activeItems = Object.keys(state.cart).filter((k) => state.cart[k] > 0);
        if (activeItems.length === 0) {
          return buildToolRejection({
            error_code: 'EMPTY_CART',
            message: 'Cannot request order confirmation because the cart is empty.',
            details: {},
            suggested_next_action: 'ASK_CLARIFICATION',
            confirmed_cart_state: buildConfirmedCartState(state, catalog)
          });
        }

        const outOfStockItems: Array<{
          product_id: string;
          name: string;
          requested_quantity: number;
          available_stock: number;
        }> = [];
        const priceChanges: Array<{
          product_id: string;
          name: string;
          old_unit_price: number;
          new_unit_price: number;
          quantity: number;
          old_line_total: number;
          new_line_total: number;
        }> = [];

        state.cart_unit_prices = state.cart_unit_prices || {};

        for (const pid of activeItems) {
          const qty = state.cart[pid];
          const prod = catalog.getById(pid);
          const rawStockQty = prod?.attributes?.stock_qty;
          const hasNumericStock = typeof rawStockQty === 'number';
          const neededUnits = prod?.fractional ? Math.max(1, Math.ceil(qty)) : Math.round(qty);
          const availableStock = !prod || !prod.in_stock ? 0 : hasNumericStock ? rawStockQty : neededUnits;

          if (!prod || !prod.in_stock || (hasNumericStock && rawStockQty < neededUnits)) {
            outOfStockItems.push({
              product_id: pid,
              name: prod?.name || pid,
              requested_quantity: qty,
              available_stock: availableStock
            });
            continue;
          }

          const prevPrice = state.cart_unit_prices[pid];
          if (typeof prevPrice === 'number' && prevPrice !== prod.price_inr) {
            priceChanges.push({
              product_id: pid,
              name: prod.name,
              old_unit_price: prevPrice,
              new_unit_price: prod.price_inr,
              quantity: qty,
              old_line_total: Math.round(prevPrice * qty * 100) / 100,
              new_line_total: Math.round(prod.price_inr * qty * 100) / 100
            });
          }
          state.cart_unit_prices[pid] = prod.price_inr;
        }

        if (outOfStockItems.length > 0) {
          state.pending_order = null;
          state.confirmation_turn_index = null;
          return buildToolRejection({
            error_code: 'OUT_OF_STOCK',
            message: `One or more items in your cart are out of stock or have insufficient stock: ${outOfStockItems.map((i) => i.name).join(', ')}.`,
            details: { out_of_stock_items: outOfStockItems },
            suggested_next_action: 'SEARCH_SUBSTITUTES',
            confirmed_cart_state: buildConfirmedCartState(state, catalog)
          });
        }

        const hash = computeCartHash(state.cart);
        const total = getCartTotal(state.cart, catalog);
        const confirmationId = `CONF-${crypto.randomBytes(6).toString('hex').toUpperCase()}`;

        state.pending_order = {
          confirmation_id: confirmationId,
          cart_hash: hash,
          cart_total: total,
          confirmation_turn: state.turn_index,
          refreshed_by_cart_change: false,
          items_count: activeItems.length
        };
        state.confirmation_turn_index = state.turn_index;

        const overBudget = state.budget !== null && state.budget !== undefined && total > state.budget;
        const priceChangeSummary = priceChanges.map(
          (pc) => `${pc.name}: ₹${pc.old_unit_price} -> ₹${pc.new_unit_price}`
        );

        return buildToolSuccess(
          {
            confirmation_id: confirmationId,
            cart_hash: hash,
            message:
              priceChanges.length > 0
                ? 'Order confirmation requested. Note: item prices have changed; please disclose the price changes and new total to the customer and ask for explicit confirmation.'
                : 'Order confirmation requested. Please read back the cart and total to the customer and ask for explicit confirmation.',
            pending_order: state.pending_order,
            cart_summary: getCartLines(state.cart, catalog),
            total_inr: total,
            price_changes: priceChanges,
            ...(priceChanges.length > 0
              ? {
                  disclosure_required: true,
                  suggested_next_action: 'DISCLOSE_PRICE_CHANGE_AND_ASK_CONFIRMATION',
                  price_change_summary: priceChangeSummary
                }
              : {}),
            ...(overBudget
              ? {
                  over_budget: true,
                  budget_inr: state.budget,
                  overage_inr: Math.round((total - state.budget!) * 100) / 100
                }
              : {})
          },
          buildConfirmedCartState(state, catalog)
        );
      }

      case 'place_order': {
        const check = checkOrderGuard(state, args.confirmation_id, catalog);
        if (!check.allowed) {
          return buildToolRejection({
            error_code: check.error_code || 'CONFIRMATION_REQUIRED',
            message: check.message || 'Order guard check failed.',
            details: { guard_violation: check.guard_violation },
            suggested_next_action: check.suggested_next_action || 'REQUEST_CONFIRMATION',
            confirmed_cart_state: check.confirmed_cart_state || buildConfirmedCartState(state, catalog)
          });
        }

        const activeItems = Object.keys(state.cart).filter((k) => state.cart[k] > 0);
        const outOfStockItems: Array<{ product_id: string; name: string; requested_quantity: number; available_stock: number }> = [];
        for (const pid of activeItems) {
          const qty = state.cart[pid];
          const prod = catalog.getById(pid);
          const rawStockQty = prod?.attributes?.stock_qty;
          const hasNumericStock = typeof rawStockQty === 'number';
          const neededUnits = prod?.fractional ? Math.max(1, Math.ceil(qty)) : Math.round(qty);
          const availableStock = !prod || !prod.in_stock ? 0 : hasNumericStock ? rawStockQty : neededUnits;
          if (!prod || !prod.in_stock || (hasNumericStock && rawStockQty < neededUnits)) {
            outOfStockItems.push({
              product_id: pid,
              name: prod?.name || pid,
              requested_quantity: qty,
              available_stock: availableStock
            });
          }
        }
        if (outOfStockItems.length > 0) {
          state.pending_order = null;
          state.confirmation_turn_index = null;
          return buildToolRejection({
            error_code: 'OUT_OF_STOCK',
            message: `Cannot place order: ${outOfStockItems.map((i) => i.name).join(', ')} is out of stock.`,
            details: { out_of_stock_items: outOfStockItems },
            suggested_next_action: 'SEARCH_SUBSTITUTES',
            confirmed_cart_state: buildConfirmedCartState(state, catalog)
          });
        }

        const finalTotal = getCartTotal(state.cart, catalog);
        const orderedItems = getCartLines(state.cart, catalog);
        const orderId = `ORD-${Date.now()}`;

        state.order_placed = true;
        state.order_total = finalTotal;
        state.pending_order = null;
        state.confirmation_turn_index = null;
        state.cart = {};
        state.cart_unit_prices = {};

        return buildToolSuccess(
          {
            message: 'Order placed successfully!',
            order_total_inr: finalTotal,
            order_event: {
              id: orderId,
              items: orderedItems,
              total: finalTotal
            }
          },
          buildConfirmedCartState(state, catalog)
        );
      }

      default:
        return buildToolRejection({
          error_code: 'INVALID_PARAMETER',
          message: `Unknown tool '${name}'.`,
          details: { tool: name },
          suggested_next_action: 'ASK_CLARIFICATION',
          confirmed_cart_state: buildConfirmedCartState(state, catalog)
        });
    }
  } catch (err: any) {
    return buildToolRejection({
      error_code: 'INVALID_PARAMETER',
      message: err?.message || 'An unexpected error occurred during tool execution.',
      details: { tool: name },
      suggested_next_action: 'ASK_CLARIFICATION',
      confirmed_cart_state: buildConfirmedCartState(state, catalog)
    });
  }
}
