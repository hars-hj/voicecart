import { ShoppingState, ToolResult } from '../types';
import { Catalog } from './catalog';
import {
  getCartTotal,
  getCartLines,
  getRemainingBudget,
  checkBudgetGuard,
  handlePendingOrderRefresh
} from './guards';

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
  if (rankNum && Array.isArray(state.last_shown)) {
    const shown = state.last_shown.find((item) => item.rank === rankNum);
    if (shown) {
      const byShown = catalog.getById(shown.product_id);
      if (byShown) return byShown;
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
  allowFractional = false
): ToolResult {
  const pid = String(productId || '').trim();
  const qty = parseFloat(String(rawQuantity));

  if (isNaN(qty) || qty <= 0) {
    return {
      status: 'error',
      message: `Invalid quantity '${rawQuantity}'. Quantity must be greater than 0.`
    };
  }

  const prod = resolveProductFromStateOrCatalog(state, catalog, pid);
  if (!prod) {
    return {
      status: 'error',
      message: `Unknown product ID '${pid}'.`
    };
  }

  if (!prod.in_stock) {
    return {
      status: 'error',
      message: `Product '${prod.name}' (${prod.id}) is OUT OF STOCK.`,
      in_stock: false
    };
  }

  // Fractional rule enforcement
  if (!allowFractional && !prod.fractional && !Number.isInteger(qty)) {
    return {
      status: 'error',
      message: `Product '${prod.name}' is sold by pack only; fractional quantities like ${qty} are not permitted.`
    };
  }

  const itemCost = Math.round(prod.price_inr * qty * 100) / 100;
  const budgetCheck = checkBudgetGuard(state, itemCost, catalog, confirmOverBudget);
  if (budgetCheck.overBudget) {
    return budgetCheck.error;
  }

  // Update cart
  state.cart[prod.id] = Math.round(((state.cart[prod.id] || 0) + qty) * 1e6) / 1e6;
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
  const cartTotal = getCartTotal(state.cart, catalog);

  const res: ToolResult = {
    status: 'success',
    product_id: prod.id,
    name: prod.name,
    added_quantity: qty,
    total_line_quantity: totalLineQty,
    line_total_inr: lineTotal,
    cart_total_inr: cartTotal
  };

  if (refresh) {
    res.pending_order_updated = refresh;
  }

  return res;
}

export function updateQuantity(
  state: ShoppingState,
  catalog: Catalog,
  productId: string,
  rawQuantity: number | string
): ToolResult {
  const pid = String(productId || '').trim();
  const qty = parseFloat(String(rawQuantity));

  if (isNaN(qty) || qty < 0) {
    return {
      status: 'error',
      message: `Invalid quantity '${rawQuantity}'. Quantity cannot be negative.`
    };
  }

  const prod = resolveProductFromStateOrCatalog(state, catalog, pid);
  if (!prod) {
    return {
      status: 'error',
      message: `Unknown product ID '${pid}'.`
    };
  }

  // Fractional check if qty > 0
  if (qty > 0 && !prod.fractional && !Number.isInteger(qty)) {
    return {
      status: 'error',
      message: `Product '${prod.name}' is sold by pack only; fractional quantities like ${qty} are not permitted.`
    };
  }

  if (qty === 0) {
    delete state.cart[prod.id];
  } else {
    state.cart[prod.id] = Math.round(qty * 1e6) / 1e6;
  }
  state.last_cart_action = {
    action: qty === 0 ? 'remove' : 'update',
    product_id: prod.id,
    quantity: qty,
    timestamp: Date.now()
  };

  const refresh = handlePendingOrderRefresh(state, catalog);
  const cartTotal = getCartTotal(state.cart, catalog);

  const res: ToolResult = {
    status: 'success',
    product_id: prod.id,
    name: prod.name,
    new_quantity: qty,
    removed: qty === 0,
    cart_total_inr: cartTotal
  };

  if (qty > 0) {
    res.line_total_inr = Math.round(qty * prod.price_inr * 100) / 100;
  }

  if (refresh) {
    res.pending_order_updated = refresh;
  }

  return res;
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
    return {
      status: 'error',
      message: `Product '${pid}' was not in the cart.`
    };
  }

  delete state.cart[pid];
  state.last_cart_action = {
    action: 'remove',
    product_id: pid,
    quantity: 0,
    timestamp: Date.now()
  };
  const refresh = handlePendingOrderRefresh(state, catalog);
  const cartTotal = getCartTotal(state.cart, catalog);

  const res: ToolResult = {
    status: 'success',
    removed_product_id: pid,
    cart_total_inr: cartTotal
  };

  if (refresh) {
    res.pending_order_updated = refresh;
  }

  return res;
}

export function replaceCartItem(
  state: ShoppingState,
  catalog: Catalog,
  oldProductId: string,
  newProductId: string,
  rawQuantity: number | string,
  confirmOverBudget = false
): ToolResult {
  const oldPid = String(oldProductId || '').trim();
  const newPid = String(newProductId || '').trim();
  const newQty = parseFloat(String(rawQuantity));

  if (isNaN(newQty) || newQty <= 0) {
    return {
      status: 'error',
      message: `Invalid quantity '${rawQuantity}'. Quantity must be greater than 0.`
    };
  }

  // Find old product
  let oldProd = resolveProductFromStateOrCatalog(state, catalog, oldPid);

  // Check if old product is in cart; if oldPid wasn't found or isn't in cart, try state.last_cart_action as fallback
  let actualOldId = oldProd ? oldProd.id : oldPid;
  if (state.cart[actualOldId] === undefined) {
    if (state.last_cart_action && state.cart[state.last_cart_action.product_id] !== undefined) {
      actualOldId = state.last_cart_action.product_id;
      oldProd = catalog.getById(actualOldId);
    } else {
      return {
        status: 'error',
        message: `Product '${oldPid}' is not currently in the cart.`
      };
    }
  }

  // Find new product
  const newProd = resolveProductFromStateOrCatalog(state, catalog, newPid);
  if (!newProd) {
    return {
      status: 'error',
      message: `Unknown product ID '${newPid}'.`
    };
  }

  if (!newProd.in_stock) {
    return {
      status: 'error',
      message: `Product '${newProd.name}' (${newProd.id}) is OUT OF STOCK.`,
      in_stock: false
    };
  }

  // Fractional check on new product
  if (!newProd.fractional && !Number.isInteger(newQty)) {
    return {
      status: 'error',
      message: `Product '${newProd.name}' is sold by pack only; fractional quantities like ${newQty} are not permitted.`
    };
  }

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
  state.cart[newProd.id] = Math.round(newQty * 1e6) / 1e6;

  state.last_cart_action = {
    action: 'replace',
    product_id: newProd.id,
    previous_product_id: actualOldId,
    quantity: newQty,
    timestamp: Date.now()
  };

  const refresh = handlePendingOrderRefresh(state, catalog);
  const cartTotal = getCartTotal(state.cart, catalog);

  const res: ToolResult = {
    status: 'success',
    replaced_product_id: actualOldId,
    replaced_name: oldProd ? oldProd.name : actualOldId,
    product_id: newProd.id,
    name: newProd.name,
    quantity: newQty,
    line_total_inr: newTotal,
    cart_total_inr: cartTotal
  };

  if (refresh) {
    res.pending_order_updated = refresh;
  }

  return res;
}

export function viewCart(state: ShoppingState, catalog: Catalog): ToolResult {
  const lines = getCartLines(state.cart, catalog);
  const total = getCartTotal(state.cart, catalog);
  const remaining = getRemainingBudget(state.budget, total);

  return {
    status: 'success',
    lines,
    cart_total: total,
    budget: state.budget,
    remaining
  };
}

export function compareProducts(
  state: ShoppingState,
  catalog: Catalog,
  productIds: string[]
): ToolResult {
  if (!Array.isArray(productIds) || productIds.length < 2) {
    return {
      status: 'error',
      message: 'compare_products requires at least 2 product IDs.'
    };
  }

  const compared: any[] = [];
  const stateLastShown: any[] = [];

  for (let rank = 1; rank <= Math.min(productIds.length, 3); rank++) {
    const pid = productIds[rank - 1];
    const p = catalog.getById(pid);
    if (p) {
      const unitRate = catalog.deriveUnitRate(p);
      compared.push({
        id: p.id,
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

      stateLastShown.push({
        rank,
        product_id: p.id,
        name: p.name,
        price: p.price_inr
      });
    }
  }

  state.last_shown = stateLastShown;

  return {
    status: 'success',
    comparison: compared
  };
}

export interface BatchAddItemInput {
  product_id: string;
  quantity: number | string;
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
    return {
      status: 'error',
      message: 'batch_add_to_cart requires a non-empty array of items.'
    };
  }

  const itemResults: any[] = [];

  for (const item of items) {
    const pid = String(item?.product_id || '').trim();
    const prod = pid ? catalog.getById(pid) : undefined;
    if (!prod) {
      itemResults.push({
        status: 'error',
        error: 'unknown_product_id',
        product_id: pid,
        message: `Unknown product ID '${pid}'. Only verified product_ids from search results are allowed.`
      });
      continue;
    }

    const addRes = addToCart(state, catalog, prod.id, item.quantity, confirmOverBudget, false);
    if (addRes.status === 'success') {
      itemResults.push({
        status: 'success',
        product_id: prod.id,
        name: prod.name,
        added_quantity: addRes.added_quantity,
        total_line_quantity: addRes.total_line_quantity,
        price_inr: prod.price_inr,
        line_total_inr: addRes.line_total_inr
      });
    } else {
      itemResults.push({
        status: 'error',
        error: addRes.in_stock === false ? 'out_of_stock' : 'add_to_cart_failed',
        product_id: prod.id,
        name: prod.name,
        message: addRes.message,
        ...(addRes.in_stock === false ? { in_stock: false } : {}),
        ...(addRes.budget_violation ? { budget_violation: addRes.budget_violation } : {})
      });
    }
  }

  const successCount = itemResults.filter((r) => r.status === 'success').length;
  const total = getCartTotal(state.cart, catalog);

  return {
    status: successCount > 0 ? 'success' : 'error',
    items_processed: itemResults,
    cart: state.cart,
    cart_lines: getCartLines(state.cart, catalog),
    cart_total_inr: total,
    remaining_budget_inr: getRemainingBudget(state.budget, total),
    message: `Processed ${itemResults.length} items (${successCount} added).`
  };
}
