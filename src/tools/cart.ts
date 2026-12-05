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

export interface AddItemInput {
  text: string;
  query: string;
  quantity: number;
  unit?: string;
}

export interface QuantityCorrectionWarning {
  type: 'quantity_corrected';
  model: { quantity: number; unit?: string };
  parsed: { quantity: number; unit?: string };
}

/**
 * Normalises text for substring matching:
 * NFC, lowercase, decimal comma conversion ("1,5" -> "1.5"),
 * punctuation stripped while preserving decimal points between digits, spaces collapsed.
 */
export function normalizeForMatch(str: string): string {
  if (!str) return '';
  return str
    .normalize('NFC')
    .toLowerCase()
    .replace(/(?<=\d)[,](?=\d)/g, '.') // Convert decimal comma "1,5" to "1.5"
    .replace(/[^\p{L}\p{N}\s.]/gu, ' ') // Strip punctuation except decimals
    .replace(/(?<!\d)\.|\.(?!\d)/g, ' ') // Strip standalone dots or sentence-ending periods
    .replace(/\s+/g, ' ')
    .trim();
}

export function canonicalizeUnit(u?: string | null): string | null {
  if (!u) return null;
  const s = u.toLowerCase().trim();
  if (['kg', 'kgs', 'kilo', 'kilos', 'kilogram', 'kilograms'].includes(s)) return 'kg';
  if (['g', 'gm', 'gms', 'gram', 'grams'].includes(s)) return 'g';
  if (['l', 'lt', 'ltr', 'litre', 'litres', 'liter', 'liters'].includes(s)) return 'l';
  if (['ml', 'mls', 'milliliter', 'milliliters', 'millilitre', 'millilitres'].includes(s)) return 'ml';
  if (['pack', 'packet', 'packs', 'packets', 'pkt', 'pkts', 'bag', 'bags', 'bottle', 'bottles', 'box', 'boxes', 'tin', 'tins', 'pouch', 'pouches'].includes(s)) return 'pack';
  if (['piece', 'pieces', 'pc', 'pcs'].includes(s)) return 'piece';
  return s;
}

/**
 * Parses a number and measurement unit from natural language item text.
 * Supports digits, decimals, English number words, and compound expressions.
 */
export function parseQuantityAndUnit(text: string): { quantity: number | null; unit: string | null } {
  if (!text) return { quantity: null, unit: null };

  const norm = text
    .normalize('NFC')
    .toLowerCase()
    .replace(/(?<=\d)[,](?=\d)/g, '.')
    .trim();

  // 1. Identify unit
  let parsedUnit: string | null = null;
  if (/\b(kg|kgs|kilo|kilos|kilogram|kilograms)\b/i.test(norm)) {
    parsedUnit = 'kg';
  } else if (/\b(g|gm|gms|gram|grams)\b/i.test(norm)) {
    parsedUnit = 'g';
  } else if (/\b(ml|mls|milliliter|milliliters|millilitre|millilitres)\b/i.test(norm)) {
    parsedUnit = 'ml';
  } else if (/\b(l|lt|ltr|ltrs|liter|liters|litre|litres)\b/i.test(norm)) {
    parsedUnit = 'l';
  } else if (/\b(packet|packets|pack|packs|pkt|pkts|bag|bags|bottle|bottles|tin|tins|pouch|pouches|box|boxes)\b/i.test(norm)) {
    parsedUnit = 'pack';
  } else if (/\b(piece|pieces|pc|pcs)\b/i.test(norm)) {
    parsedUnit = 'piece';
  }

  // 2. Identify compound number words first
  let parsedQty: number | null = null;

  if (/\b(one|1)\s+and\s+(a\s+)?half\b/i.test(norm)) {
    parsedQty = 1.5;
  } else if (/\b(two|2)\s+and\s+(a\s+)?half\b/i.test(norm)) {
    parsedQty = 2.5;
  } else if (/\b(three|3)\s+and\s+(a\s+)?half\b/i.test(norm)) {
    parsedQty = 3.5;
  } else if (/\b(half\s+a\s+dozen)\b/i.test(norm)) {
    parsedQty = 6;
  } else if (/\b(a\s+dozen|one\s+dozen|dozen)\b/i.test(norm)) {
    parsedQty = 12;
  } else if (/\b(half\s+a|half\s+an|a\s+half|half)\b/i.test(norm)) {
    parsedQty = 0.5;
  } else if (/\b(a\s+quarter|quarter)\b/i.test(norm)) {
    parsedQty = 0.25;
  } else if (/\b(three\s+quarters?)\b/i.test(norm)) {
    parsedQty = 0.75;
  }

  // 3. Digits / Decimals check if not already parsed
  if (parsedQty === null) {
    const digitMatch = norm.match(/\b(\d+(?:\.\d+)?)\b/);
    if (digitMatch) {
      const val = parseFloat(digitMatch[1]);
      if (!isNaN(val)) parsedQty = val;
    }
  }

  // 4. Single English number words
  if (parsedQty === null) {
    const WORD_NUMS: Record<string, number> = {
      zero: 0,
      one: 1,
      two: 2,
      three: 3,
      four: 4,
      five: 5,
      six: 6,
      seven: 7,
      eight: 8,
      nine: 9,
      ten: 10,
      eleven: 11,
      twelve: 12
    };

    for (const [word, num] of Object.entries(WORD_NUMS)) {
      const regex = new RegExp(`\\b${word}\\b`, 'i');
      if (regex.test(norm)) {
        parsedQty = num;
        break;
      }
    }
  }

  // 5. If "a" / "an" preceded a unit (e.g. "a kilo", "a packet", "a pack")
  if (parsedQty === null && parsedUnit !== null) {
    if (/\b(a|an)\s+(kilo|kg|packet|pack|bag|bottle|piece|litre|liter|gram)\b/i.test(norm)) {
      parsedQty = 1;
    }
  }

  return { quantity: parsedQty, unit: parsedUnit };
}

/**
 * Processes multiple items in a single turn with transcript verification and quantity correction.
 */
export function addItems(
  state: ShoppingState,
  catalog: Catalog,
  items: AddItemInput[],
  transcript: string
): ToolResult {
  if (!Array.isArray(items) || items.length === 0) {
    return {
      status: 'error',
      message: 'add_items requires a non-empty array of items.'
    };
  }

  const normTranscript = normalizeForMatch(transcript);
  const itemResults: any[] = [];
  const allWarnings: QuantityCorrectionWarning[] = [];

  for (const item of items) {
    // A. Transcript verification
    const normItemText = normalizeForMatch(item.text);
    if (!normItemText || !normTranscript.includes(normItemText)) {
      itemResults.push({
        status: 'error',
        error: 'text_not_in_transcript',
        text: item.text,
        message: `Text '${item.text}' is not a substring of the transcript.`
      });
      continue;
    }

    // B. Parse number and unit from item.text
    let effectiveQty = item.quantity;
    let effectiveUnit = item.unit;
    let itemWarning: QuantityCorrectionWarning | null = null;

    const parsed = parseQuantityAndUnit(item.text);

    const qtyDiffers = parsed.quantity !== null && Math.abs(parsed.quantity - item.quantity) > 1e-4;
    const canonParsedUnit = canonicalizeUnit(parsed.unit);
    const canonModelUnit = canonicalizeUnit(item.unit);
    const unitDiffers = canonParsedUnit !== null && canonModelUnit !== null && canonParsedUnit !== canonModelUnit;

    if (qtyDiffers || unitDiffers) {
      if (parsed.quantity !== null) {
        effectiveQty = parsed.quantity;
      }
      if (parsed.unit !== null) {
        effectiveUnit = parsed.unit;
      }
      itemWarning = {
        type: 'quantity_corrected',
        model: {
          quantity: item.quantity,
          ...(item.unit ? { unit: item.unit } : {})
        },
        parsed: {
          quantity: effectiveQty,
          ...(effectiveUnit ? { unit: effectiveUnit } : {})
        }
      };
      allWarnings.push(itemWarning);
      console.log(`[Tool:add_items] Warning quantity_corrected for item '${item.text}':`, itemWarning);
    }

    // C. Query verification: item.query must appear inside item.text (normalised)
    const normQuery = normalizeForMatch(item.query);
    if (!normQuery || !normItemText.includes(normQuery)) {
      itemResults.push({
        status: 'error',
        error: 'query_not_in_text',
        text: item.text,
        query: item.query,
        message: `Query '${item.query}' was not found in item text '${item.text}'.`
      });
      continue;
    }

    // Catalog search
    const searchRes = catalog.search(item.query, { in_stock_only: true, limit: 5 });
    if (!searchRes || searchRes.products.length === 0) {
      const allRes = catalog.search(item.query, { limit: 1 });
      if (allRes && allRes.products.length > 0 && !allRes.products[0].in_stock) {
        itemResults.push({
          status: 'error',
          error: 'out_of_stock',
          product_id: allRes.products[0].id,
          product_name: allRes.products[0].name,
          message: `Product '${allRes.products[0].name}' is out of stock.`
        });
      } else {
        itemResults.push({
          status: 'error',
          error: 'product_not_found',
          query: item.query,
          message: `No matching product found for query '${item.query}'.`
        });
      }
      continue;
    }

    const prod = searchRes.products[0];

    // Allow fractional for loose produce or weight/volume unit requests (e.g. 1.5 kg sugar)
    const isWeightOrVolumeUnit = effectiveUnit === 'kg' || effectiveUnit === 'g' || effectiveUnit === 'l' || effectiveUnit === 'ml';
    const allowFractional = prod.fractional || isWeightOrVolumeUnit;

    const addRes = addToCart(state, catalog, prod.id, effectiveQty, false, allowFractional);
    if (addRes.status === 'success') {
      itemResults.push({
        status: 'success',
        product_id: prod.id,
        product_name: prod.name,
        quantity: effectiveQty,
        unit: effectiveUnit,
        price_inr: prod.price_inr,
        line_total: Math.round(prod.price_inr * effectiveQty * 100) / 100,
        ...(itemWarning ? { warning: itemWarning } : {})
      });
    } else {
      itemResults.push({
        status: 'error',
        error: 'add_to_cart_failed',
        product_id: prod.id,
        product_name: prod.name,
        message: addRes.message
      });
    }
  }

  const successCount = itemResults.filter((r) => r.status === 'success').length;

  return {
    status: successCount > 0 ? 'success' : 'error',
    items_processed: itemResults,
    warnings: allWarnings,
    cart: state.cart,
    cart_lines: getCartLines(state.cart, catalog),
    total: getCartTotal(state.cart, catalog),
    message: `Processed ${itemResults.length} items (${successCount} added).`
  };
}
