import { CatalogProduct, CartUnit, ShoppingState, ToolResult } from '../types';
import { Catalog } from './catalog';
import {
  getCartTotal,
  getRemainingBudget,
  checkBudgetGuard,
  handlePendingOrderRefresh
} from './guards';
import {
  buildConfirmedCartState,
  buildToolRejection,
  buildToolSuccess
} from './toolResponse';

export { buildConfirmedCartState };

interface ParsedPackMeasure {
  kind: 'mass' | 'volume';
  baseAmount: number; // grams for mass, ml for volume
}

function parsePackMeasure(packStr: string): ParsedPackMeasure | null {
  const pack = (packStr || '').toLowerCase();

  const mKg = pack.match(/(\d+(?:\.\d+)?)\s*kg/);
  if (mKg) {
    const val = parseFloat(mKg[1]);
    if (val > 0) return { kind: 'mass', baseAmount: val * 1000 };
  }

  const mG = pack.match(/(\d+(?:\.\d+)?)\s*g\b/);
  if (mG) {
    const val = parseFloat(mG[1]);
    if (val > 0) return { kind: 'mass', baseAmount: val };
  }

  const mL = pack.match(/(\d+(?:\.\d+)?)\s*l\b/);
  if (mL) {
    const val = parseFloat(mL[1]);
    if (val > 0) return { kind: 'volume', baseAmount: val * 1000 };
  }

  const mMl = pack.match(/(\d+(?:\.\d+)?)\s*ml\b/);
  if (mMl) {
    const val = parseFloat(mMl[1]);
    if (val > 0) return { kind: 'volume', baseAmount: val };
  }

  if (pack.includes('per kg') || pack.includes('loose')) {
    return { kind: 'mass', baseAmount: 1000 };
  }

  return null;
}

function findAvailablePackVariants(catalog: Catalog, prod: CatalogProduct) {
  const targetType = prod.taxonomy?.product_type;
  const variants = catalog
    .getAll()
    .filter((p) => {
      if (p.id === prod.id || !p.in_stock) return false;
      if (targetType && p.taxonomy?.product_type) {
        return p.taxonomy.product_type === targetType;
      }
      return p.subcategory === prod.subcategory;
    })
    .sort((a, b) => {
      const aSameBrand = a.brand.toLowerCase() === prod.brand.toLowerCase() ? 0 : 1;
      const bSameBrand = b.brand.toLowerCase() === prod.brand.toLowerCase() ? 0 : 1;
      if (aSameBrand !== bSameBrand) return aSameBrand - bSameBrand;
      return a.price_inr - b.price_inr;
    })
    .slice(0, 5)
    .map((p) => ({
      product_id: p.id,
      name: p.name,
      brand: p.brand,
      pack: p.pack,
      price_inr: p.price_inr
    }));

  return variants;
}

function buildPackagingMismatchError(
  state: ShoppingState,
  catalog: Catalog,
  prod: CatalogProduct,
  requestedQuantity: number,
  requestedUnit: CartUnit
): ToolResult {
  const variants = findAvailablePackVariants(catalog, prod);
  return buildToolRejection({
    error_code: 'PACKAGING_MISMATCH',
    message: `Cannot fulfill ${requestedQuantity} ${requestedUnit} of '${prod.name}' (pack size: ${prod.pack}).`,
    details: {
      product_id: prod.id,
      requested_quantity: requestedQuantity,
      requested_unit: requestedUnit,
      sku_pack_size: prod.pack,
      available_variants: variants
    },
    suggested_next_action: 'OFFER_VARIANTS',
    confirmed_cart_state: buildConfirmedCartState(state, catalog)
  });
}

type ResolvePackResult =
  | { ok: true; packQty: number }
  | { ok: false; error: ToolResult };

function resolvePackQuantity(
  state: ShoppingState,
  catalog: Catalog,
  prod: CatalogProduct,
  qty: number,
  unit: CartUnit = 'pack'
): ResolvePackResult {
  if (unit === 'pack' || unit === 'piece') {
    if (!prod.fractional && !Number.isInteger(qty)) {
      return {
        ok: false,
        error: buildToolRejection({
          error_code: 'PACKAGING_MISMATCH',
          message: `Product '${prod.name}' is sold by pack only; fractional quantities like ${qty} are not permitted.`,
          details: {
            product_id: prod.id,
            requested_quantity: qty,
            requested_unit: unit,
            sku_pack_size: prod.pack,
            available_variants: findAvailablePackVariants(catalog, prod)
          },
          suggested_next_action: 'OFFER_VARIANTS',
          confirmed_cart_state: buildConfirmedCartState(state, catalog)
        })
      };
    }
    return { ok: true, packQty: qty };
  }

  const reqMeasure: { kind: 'mass' | 'volume'; baseAmount: number } =
    unit === 'kg'
      ? { kind: 'mass', baseAmount: qty * 1000 }
      : unit === 'g'
        ? { kind: 'mass', baseAmount: qty }
        : unit === 'l'
          ? { kind: 'volume', baseAmount: qty * 1000 }
          : { kind: 'volume', baseAmount: qty };

  const skuMeasure = parsePackMeasure(prod.pack);
  if (!skuMeasure || skuMeasure.kind !== reqMeasure.kind) {
    return {
      ok: false,
      error: buildPackagingMismatchError(state, catalog, prod, qty, unit)
    };
  }

  if (prod.fractional) {
    const loosePacks = reqMeasure.baseAmount / skuMeasure.baseAmount;
    return { ok: true, packQty: Math.round(loosePacks * 1e6) / 1e6 };
  }

  const packs = reqMeasure.baseAmount / skuMeasure.baseAmount;
  const rounded = Math.round(packs);
  if (rounded < 1 || Math.abs(packs - rounded) > 1e-6) {
    return {
      ok: false,
      error: buildPackagingMismatchError(state, catalog, prod, qty, unit)
    };
  }

  return { ok: true, packQty: rounded };
}

export function resolveProductFromStateOrCatalog(
  state: ShoppingState,
  catalog: Catalog,
  rawIdOrRank: string
) {
  const pid = String(rawIdOrRank || '').trim();
  if (!pid) return undefined;

  const direct = catalog.getById(pid);
  if (direct) return direct;

  // Check if model passed a last_shown rank (e.g. "1", "#2", "rank 1", "first")
  const ordinalMap: Record<string, number> = {
    first: 1,
    second: 2,
    third: 3,
    fourth: 4,
    fifth: 5
  };
  let rankNum: number | undefined = ordinalMap[pid.toLowerCase()];
  if (!rankNum) {
    const m = pid.match(/^(?:#|rank\s*)?(\d+)$/i);
    if (m) rankNum = parseInt(m[1], 10);
  }
  const pools = [state.last_search, state.last_recommendations, state.last_shown];
  if (rankNum) {
    for (const pool of pools) {
      if (!Array.isArray(pool)) continue;
      const shown = pool.find((item) => item.rank === rankNum);
      if (shown) {
        const byShown = catalog.getById(shown.product_id);
        if (byShown) return byShown;
      }
    }
  }

  const searchRes = catalog.search(pid, { limit: 1 });
  return searchRes.products[0];
}

export function addToCart(
  state: ShoppingState,
  catalog: Catalog,
  productId: string,
  rawQuantity: number | string,
  confirmOverBudget = false,
  unit: CartUnit = 'pack'
): ToolResult {
  const pid = String(productId || '').trim();
  const rawQty = parseFloat(String(rawQuantity));

  if (isNaN(rawQty) || rawQty <= 0) {
    return buildToolRejection({
      error_code: 'INVALID_PARAMETER',
      message: `Invalid quantity '${rawQuantity}'. Quantity must be greater than 0.`,
      details: { field: 'quantity', value: rawQuantity },
      suggested_next_action: 'ASK_CLARIFICATION',
      confirmed_cart_state: buildConfirmedCartState(state, catalog)
    });
  }

  const prod = resolveProductFromStateOrCatalog(state, catalog, pid);
  if (!prod) {
    return buildToolRejection({
      error_code: 'PRODUCT_NOT_FOUND',
      message: `Unknown product ID '${pid}'.`,
      details: { product_id: pid },
      suggested_next_action: 'ASK_CLARIFICATION',
      confirmed_cart_state: buildConfirmedCartState(state, catalog)
    });
  }

  if (!prod.in_stock) {
    return buildToolRejection({
      error_code: 'OUT_OF_STOCK',
      message: `Product '${prod.name}' (${prod.id}) is OUT OF STOCK.`,
      details: { product_id: prod.id, name: prod.name, in_stock: false },
      suggested_next_action: 'SEARCH_SUBSTITUTES',
      confirmed_cart_state: buildConfirmedCartState(state, catalog)
    });
  }

  const resolved = resolvePackQuantity(state, catalog, prod, rawQty, unit);
  if (!resolved.ok) {
    return resolved.error;
  }
  const qty = resolved.packQty;

  const itemCost = Math.round(prod.price_inr * qty * 100) / 100;
  const budgetCheck = checkBudgetGuard(state, itemCost, catalog, confirmOverBudget);
  if (budgetCheck.overBudget) {
    return budgetCheck.error;
  }

  // Update cart
  state.cart[prod.id] = Math.round(((state.cart[prod.id] || 0) + qty) * 1e6) / 1e6;
  state.cart_unit_prices = state.cart_unit_prices || {};
  state.cart_unit_prices[prod.id] = prod.price_inr;
  state.last_cart_action = {
    action: 'add',
    product_id: prod.id,
    quantity: qty,
    timestamp: Date.now()
  };

  // Pending-order refresh check
  const refresh = handlePendingOrderRefresh(state, catalog);

  const totalLineQty = state.cart[prod.id];
  const lineTotal = Math.round(totalLineQty * prod.price_inr * 100) / 100;
  const confirmedState = buildConfirmedCartState(state, catalog);

  return buildToolSuccess(
    {
      product_id: prod.id,
      name: prod.name,
      added_quantity: qty,
      total_line_quantity: totalLineQty,
      line_total_inr: lineTotal,
      cart_total_inr: confirmedState.cart_total_inr,
      ...(refresh ? { pending_order_updated: refresh } : {})
    },
    confirmedState
  );
}

export function updateQuantity(
  state: ShoppingState,
  catalog: Catalog,
  productId: string,
  rawQuantity: number | string,
  unit: CartUnit = 'pack'
): ToolResult {
  const pid = String(productId || '').trim();
  const rawQty = parseFloat(String(rawQuantity));

  if (isNaN(rawQty) || rawQty <= 0) {
    return buildToolRejection({
      error_code: 'INVALID_PARAMETER',
      message: `Invalid quantity '${rawQuantity}'. Quantity must be greater than 0; use remove_from_cart to delete an item.`,
      details: { field: 'quantity', value: rawQuantity },
      suggested_next_action: 'ASK_CLARIFICATION',
      confirmed_cart_state: buildConfirmedCartState(state, catalog)
    });
  }

  const prod = resolveProductFromStateOrCatalog(state, catalog, pid);
  if (!prod) {
    return buildToolRejection({
      error_code: 'PRODUCT_NOT_FOUND',
      message: `Unknown product ID '${pid}'.`,
      details: { product_id: pid },
      suggested_next_action: 'ASK_CLARIFICATION',
      confirmed_cart_state: buildConfirmedCartState(state, catalog)
    });
  }

  const resolved = resolvePackQuantity(state, catalog, prod, rawQty, unit);
  if (!resolved.ok) {
    return resolved.error;
  }
  const qty = resolved.packQty;

  state.cart[prod.id] = Math.round(qty * 1e6) / 1e6;
  state.cart_unit_prices = state.cart_unit_prices || {};
  state.cart_unit_prices[prod.id] = prod.price_inr;
  state.last_cart_action = {
    action: 'update',
    product_id: prod.id,
    quantity: qty,
    timestamp: Date.now()
  };

  const refresh = handlePendingOrderRefresh(state, catalog);
  const confirmedState = buildConfirmedCartState(state, catalog);

  return buildToolSuccess(
    {
      product_id: prod.id,
      name: prod.name,
      new_quantity: qty,
      line_total_inr: Math.round(qty * prod.price_inr * 100) / 100,
      cart_total_inr: confirmedState.cart_total_inr,
      ...(refresh ? { pending_order_updated: refresh } : {})
    },
    confirmedState
  );
}

export function removeFromCart(
  state: ShoppingState,
  catalog: Catalog,
  productId: string
): ToolResult {
  let pid = String(productId || '').trim();
  let prod = catalog.getById(pid);
  if (!prod) {
    const searchRes = catalog.search(pid, { limit: 1 });
    if (searchRes.products.length > 0) {
      prod = searchRes.products[0];
      pid = prod.id;
    }
  }

  if (state.cart[pid] === undefined) {
    return buildToolRejection({
      error_code: 'PRODUCT_NOT_FOUND',
      message: `Product '${pid}' was not in the cart.`,
      details: { product_id: pid },
      suggested_next_action: 'ASK_CLARIFICATION',
      confirmed_cart_state: buildConfirmedCartState(state, catalog)
    });
  }

  delete state.cart[pid];
  if (state.cart_unit_prices) {
    delete state.cart_unit_prices[pid];
  }
  state.last_cart_action = {
    action: 'remove',
    product_id: pid,
    quantity: 0,
    timestamp: Date.now()
  };
  const refresh = handlePendingOrderRefresh(state, catalog);
  const confirmedState = buildConfirmedCartState(state, catalog);

  return buildToolSuccess(
    {
      removed_product_id: pid,
      cart_total_inr: confirmedState.cart_total_inr,
      ...(refresh ? { pending_order_updated: refresh } : {})
    },
    confirmedState
  );
}

export function replaceCartItem(
  state: ShoppingState,
  catalog: Catalog,
  oldProductId: string,
  newProductId: string,
  rawQuantity: number | string,
  confirmOverBudget = false,
  unit: CartUnit = 'pack'
): ToolResult {
  const oldPid = String(oldProductId || '').trim();
  const newPid = String(newProductId || '').trim();
  const rawNewQty = parseFloat(String(rawQuantity));

  if (isNaN(rawNewQty) || rawNewQty <= 0) {
    return buildToolRejection({
      error_code: 'INVALID_PARAMETER',
      message: `Invalid quantity '${rawQuantity}'. Quantity must be greater than 0.`,
      details: { field: 'quantity', value: rawQuantity },
      suggested_next_action: 'ASK_CLARIFICATION',
      confirmed_cart_state: buildConfirmedCartState(state, catalog)
    });
  }

  // Find old product
  let oldProd = resolveProductFromStateOrCatalog(state, catalog, oldPid);

  // Check if old product is in cart; only fall back to state.last_cart_action
  // when oldPid was empty or did not resolve to a specific catalog product.
  let actualOldId = oldProd ? oldProd.id : oldPid;
  if (state.cart[actualOldId] === undefined) {
    if (
      (!oldPid || !oldProd) &&
      state.last_cart_action &&
      state.cart[state.last_cart_action.product_id] !== undefined
    ) {
      actualOldId = state.last_cart_action.product_id;
      oldProd = catalog.getById(actualOldId);
    } else {
      return buildToolRejection({
        error_code: 'PRODUCT_NOT_FOUND',
        message: `Product '${oldPid}' is not currently in the cart.`,
        details: { product_id: oldPid },
        suggested_next_action: 'ASK_CLARIFICATION',
        confirmed_cart_state: buildConfirmedCartState(state, catalog)
      });
    }
  }

  // Find new product
  const newProd = resolveProductFromStateOrCatalog(state, catalog, newPid);
  if (!newProd) {
    return buildToolRejection({
      error_code: 'PRODUCT_NOT_FOUND',
      message: `Unknown product ID '${newPid}'.`,
      details: { product_id: newPid },
      suggested_next_action: 'ASK_CLARIFICATION',
      confirmed_cart_state: buildConfirmedCartState(state, catalog)
    });
  }

  if (!newProd.in_stock) {
    return buildToolRejection({
      error_code: 'OUT_OF_STOCK',
      message: `Product '${newProd.name}' (${newProd.id}) is OUT OF STOCK.`,
      details: { product_id: newProd.id, name: newProd.name, in_stock: false },
      suggested_next_action: 'SEARCH_SUBSTITUTES',
      confirmed_cart_state: buildConfirmedCartState(state, catalog)
    });
  }

  const resolved = resolvePackQuantity(state, catalog, newProd, rawNewQty, unit);
  if (!resolved.ok) {
    return resolved.error;
  }
  const newQty = resolved.packQty;

  const oldQty = state.cart[actualOldId] || 0;
  const oldPrice = oldProd ? oldProd.price_inr : 0;
  const oldTotal = Math.round(oldPrice * oldQty * 100) / 100;
  const newTotal = Math.round(newProd.price_inr * newQty * 100) / 100;
  const netDelta = Math.round((newTotal - oldTotal) * 100) / 100;

  if (netDelta > 0) {
    const budgetCheck = checkBudgetGuard(state, netDelta, catalog, confirmOverBudget);
    if (budgetCheck.overBudget) {
      return budgetCheck.error;
    }
  }

  // Atomic swap: remove old item, add new item
  delete state.cart[actualOldId];
  if (state.cart_unit_prices) {
    delete state.cart_unit_prices[actualOldId];
  }
  state.cart[newProd.id] = Math.round(newQty * 1e6) / 1e6;
  state.cart_unit_prices = state.cart_unit_prices || {};
  state.cart_unit_prices[newProd.id] = newProd.price_inr;

  state.last_cart_action = {
    action: 'replace',
    product_id: newProd.id,
    previous_product_id: actualOldId,
    quantity: newQty,
    timestamp: Date.now()
  };

  const refresh = handlePendingOrderRefresh(state, catalog);
  const confirmedState = buildConfirmedCartState(state, catalog);

  return buildToolSuccess(
    {
      replaced_product_id: actualOldId,
      replaced_name: oldProd ? oldProd.name : actualOldId,
      product_id: newProd.id,
      name: newProd.name,
      quantity: newQty,
      line_total_inr: newTotal,
      cart_total_inr: confirmedState.cart_total_inr,
      ...(refresh ? { pending_order_updated: refresh } : {})
    },
    confirmedState
  );
}

export function viewCart(state: ShoppingState, catalog: Catalog): ToolResult {
  const confirmedState = buildConfirmedCartState(state, catalog);
  return buildToolSuccess(
    {
      lines: confirmedState.cart_lines,
      cart_total: confirmedState.cart_total_inr,
      budget: state.budget,
      remaining: confirmedState.remaining_budget_inr
    },
    confirmedState
  );
}

export function compareProducts(
  state: ShoppingState,
  catalog: Catalog,
  productIds: string[]
): ToolResult {
  if (!Array.isArray(productIds) || productIds.length < 2) {
    return buildToolRejection({
      error_code: 'INVALID_PARAMETER',
      message: 'compare_products requires at least 2 product IDs.',
      details: { field: 'product_ids' },
      suggested_next_action: 'ASK_CLARIFICATION',
      confirmed_cart_state: buildConfirmedCartState(state, catalog)
    });
  }

  const compared: any[] = [];
  const stateLastSearch: any[] = [];

  for (let rank = 1; rank <= Math.min(productIds.length, 3); rank++) {
    const pid = productIds[rank - 1];
    const p = catalog.getById(pid);
    if (p) {
      const unitRate = catalog.deriveUnitRate(p);
      compared.push({
        rank,
        id: p.id,
        product_id: p.id,
        name: p.name,
        brand: p.brand,
        pack: p.pack,
        price_inr: p.price_inr,
        in_stock: p.in_stock,
        rating: p.rating,
        diet: p.diet,
        category: p.category,
        subcategory: p.subcategory,
        unit_rate: unitRate,
        attributes: p.attributes
      });

      stateLastSearch.push({
        rank,
        product_id: p.id,
        name: p.name,
        price: p.price_inr,
        pack: p.pack,
        unit_rate: unitRate
      });
    }
  }

  state.last_search = stateLastSearch;

  let lowest_total_price_id: string | string[] | null = null;
  let best_unit_value_id: string | string[] | null = null;
  let unit_comparison_note: string | undefined;

  if (compared.length > 0) {
    const minPrice = Math.min(...compared.map((c) => c.price_inr));
    const lowestPriceIds = compared.filter((c) => c.price_inr === minPrice).map((c) => c.id);
    lowest_total_price_id = lowestPriceIds.length === 1 ? lowestPriceIds[0] : lowestPriceIds;

    const unitRates = compared.map((c) => c.unit_rate);
    const allHaveUnitRate = unitRates.every((ur) => ur && typeof ur.rate_per_unit === 'number');
    if (allHaveUnitRate) {
      const firstUnit = unitRates[0].unit;
      const sameUnitBasis = unitRates.every((ur) => ur.unit === firstUnit);
      if (sameUnitBasis) {
        const minRate = Math.min(...unitRates.map((ur) => ur.rate_per_unit));
        const bestUnitIds = compared
          .filter((c) => c.unit_rate.rate_per_unit === minRate)
          .map((c) => c.id);
        best_unit_value_id = bestUnitIds.length === 1 ? bestUnitIds[0] : bestUnitIds;
      } else {
        unit_comparison_note = 'Compared products do not share a comparable unit basis.';
      }
    } else {
      unit_comparison_note = 'Unit rate is unavailable for one or more compared products.';
    }
  }

  return buildToolSuccess({
    comparison: compared,
    lowest_total_price_id,
    best_unit_value_id,
    ...(unit_comparison_note ? { unit_comparison_note } : {})
  });
}

export interface BatchAddItemInput {
  product_id: string;
  quantity: number | string;
  unit?: CartUnit;
}

/**
 * Adds 1 to 6 verified product_ids to the cart in a single turn.
 * Only accepts verified catalog product_ids (never raw text queries or rank pointers)
 * and enforces the same deterministic stock, packaging/fractional, and budget checks as add_to_cart.
 */
export function batchAddToCart(
  state: ShoppingState,
  catalog: Catalog,
  items: BatchAddItemInput[],
  confirmOverBudget = false
): ToolResult {
  if (!Array.isArray(items) || items.length === 0) {
    return buildToolRejection({
      error_code: 'INVALID_PARAMETER',
      message: 'batch_add_to_cart requires a non-empty array of items.',
      details: { field: 'items' },
      suggested_next_action: 'ASK_CLARIFICATION',
      confirmed_cart_state: buildConfirmedCartState(state, catalog)
    });
  }

  const itemResults: any[] = [];

  for (const item of items) {
    const pid = String(item?.product_id || '').trim();
    const prod = pid ? catalog.getById(pid) : undefined;
    if (!prod) {
      itemResults.push({
        status: 'REJECTED',
        error_code: 'PRODUCT_NOT_FOUND',
        message: `Unknown product ID '${pid}'. Only verified product_ids from search results are allowed.`,
        details: { product_id: pid },
        suggested_next_action: 'ASK_CLARIFICATION'
      });
      continue;
    }

    const addRes = addToCart(state, catalog, prod.id, item.quantity, confirmOverBudget, item.unit || 'pack');
    if (addRes.status === 'OK') {
      itemResults.push({
        status: 'OK',
        data: {
          product_id: prod.id,
          name: prod.name,
          added_quantity: addRes.data?.added_quantity,
          total_line_quantity: addRes.data?.total_line_quantity,
          price_inr: prod.price_inr,
          line_total_inr: addRes.data?.line_total_inr
        }
      });
    } else {
      itemResults.push({
        status: 'REJECTED',
        error_code: addRes.error_code,
        message: addRes.message,
        details: addRes.details || { product_id: prod.id, name: prod.name },
        suggested_next_action: addRes.suggested_next_action
      });
    }
  }

  const successCount = itemResults.filter((r) => r.status === 'OK').length;
  const confirmedState = buildConfirmedCartState(state, catalog);

  if (successCount > 0) {
    return buildToolSuccess(
      {
        items_processed: itemResults,
        message: `Processed ${itemResults.length} items (${successCount} added).`
      },
      confirmedState
    );
  }

  const firstFailure = itemResults[0];
  return buildToolRejection({
    error_code: firstFailure?.error_code || 'INVALID_PARAMETER',
    message: firstFailure?.message || `Processed ${itemResults.length} items (0 added).`,
    details: { items_processed: itemResults },
    suggested_next_action: firstFailure?.suggested_next_action || 'ASK_CLARIFICATION',
    confirmed_cart_state: confirmedState
  });
}

/**
 * Looks up full product details, unit rate, stock status, and available pack-size variants.
 */
export function getProductDetails(catalog: Catalog, productId: string): ToolResult {
  const pid = String(productId || '').trim();
  const prod = pid ? catalog.getById(pid) : undefined;
  if (!prod) {
    return buildToolRejection({
      error_code: 'PRODUCT_NOT_FOUND',
      message: `Product '${pid}' was not found in the catalog.`,
      details: { product_id: pid },
      suggested_next_action: 'ASK_CLARIFICATION'
    });
  }

  return buildToolSuccess({
    product: {
      ...prod,
      product_id: prod.id,
      unit_rate: catalog.deriveUnitRate(prod)
    },
    available_variants: findAvailablePackVariants(catalog, prod)
  });
}

/**
 * Clears all items from the cart after explicit confirmation (when non-empty).
 */
export function clearCart(
  state: ShoppingState,
  catalog: Catalog,
  confirm = false
): ToolResult {
  const activeItems = Object.keys(state.cart).filter((k) => state.cart[k] > 0);
  if (activeItems.length === 0) {
    return buildToolSuccess(
      {
        already_empty: true,
        message: 'Cart is already empty.'
      },
      buildConfirmedCartState(state, catalog)
    );
  }

  const hasPriorConfirmationPrompt =
    state.pending_clear_cart_turn !== null &&
    state.pending_clear_cart_turn !== undefined &&
    state.turn_index > state.pending_clear_cart_turn;

  if (!confirm || !hasPriorConfirmationPrompt) {
    state.pending_clear_cart_turn = state.turn_index;
    const confirmedState = buildConfirmedCartState(state, catalog);
    return buildToolRejection({
      error_code: 'CONFIRMATION_REQUIRED',
      message:
        confirm && !hasPriorConfirmationPrompt
          ? `Cannot clear cart in the same turn (${activeItems.length} item(s) totaling ₹${confirmedState.cart_total_inr}). Ask the customer to confirm in a later turn first.`
          : `Cart has ${activeItems.length} item(s) totaling ₹${confirmedState.cart_total_inr}. Ask the customer to confirm before clearing the cart.`,
      details: {
        items_count: activeItems.length,
        cart_total_inr: confirmedState.cart_total_inr
      },
      suggested_next_action: 'REQUEST_CONFIRMATION',
      confirmed_cart_state: confirmedState
    });
  }

  state.cart = {};
  state.cart_unit_prices = {};
  state.pending_order = null;
  state.pending_clear_cart_turn = null;
  state.confirmation_turn_index = null;
  state.last_cart_action = {
    action: 'remove',
    product_id: '*',
    quantity: 0,
    timestamp: Date.now()
  };

  return buildToolSuccess(
    {
      cleared: true,
      message: 'Cart cleared.'
    },
    buildConfirmedCartState(state, catalog)
  );
}
