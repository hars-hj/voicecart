// client/src/utils/productDisplay.ts
// Pure display helpers for product cards and cart rows.
// Never recalculates cart totals, pack math, or budget math.

import type {
  CatalogProduct,
  DietType,
  DisplayProduct,
  LastShownItem
} from '../types/protocol';

const CATEGORY_LABELS: Record<string, string> = {
  groceries: 'Groceries',
  personal_care: 'Personal care',
  household: 'Household',
  electronics: 'Electronics',
  gifts: 'Gifts'
};

export function formatInr(amount: number): string {
  return `₹${amount.toLocaleString('en-IN', {
    minimumFractionDigits: amount % 1 === 0 ? 0 : 2,
    maximumFractionDigits: 2
  })}`;
}

export function formatQuantity(qty: number): string {
  if (Number.isInteger(qty)) return String(qty);
  return String(Math.round(qty * 100) / 100);
}

/**
 * Hides empty or sentinel `"none"` brand strings (e.g., loose produce like onions/tomatoes/jaggery).
 */
export function getDisplayBrand(brand?: string | null): string | null {
  if (typeof brand !== 'string') return null;
  const trimmed = brand.trim();
  if (!trimmed || trimmed.toLowerCase() === 'none') return null;
  return trimmed;
}

export function formatCategoryLabel(category?: string): string {
  if (!category) return 'Item';
  return (
    CATEGORY_LABELS[category] ||
    category
      .replace(/_/g, ' ')
      .replace(/\b\w/g, (ch) => ch.toUpperCase())
  );
}

export function getProductImageUrl(
  productId?: string | null,
  explicitUrl?: string | null
): string | null {
  if (typeof explicitUrl === 'string' && explicitUrl.trim()) {
    return explicitUrl.trim();
  }
  const pid = typeof productId === 'string' ? productId.trim() : '';
  if (!pid) return null;
  return `/images/products/${pid}.webp`;
}

export function toDisplayProduct(
  product: CatalogProduct,
  rank?: number
): DisplayProduct {
  const pid = product.id || product.product_id || '';
  return {
    product_id: pid,
    rank,
    name: product.name,
    brand: getDisplayBrand(product.brand),
    pack: product.pack || '',
    price_inr: product.price_inr,
    in_stock: product.in_stock !== false,
    rating: typeof product.rating === 'number' ? product.rating : null,
    diet: (product.diet || 'na') as DietType,
    fractional: Boolean(product.fractional),
    category: product.category || 'groceries',
    subcategory: product.subcategory || '',
    image_url: getProductImageUrl(pid, product.image_url)
  };
}

/**
 * Enriches slim backend `last_search` / `last_recommendations` items with display metadata
 * from `catalogById` (brand, diet, rating, in_stock, category, optional image_url).
 */
export function enrichLastShown(
  items: LastShownItem[],
  catalogById: Record<string, CatalogProduct>
): DisplayProduct[] {
  const result: DisplayProduct[] = [];
  for (let i = 0; i < items.length; i += 1) {
    const item = items[i];
    if (!item || !item.product_id) continue;
    const meta = catalogById[item.product_id];
    const diet = item.diet ?? meta?.diet ?? 'na';
    const rawBrand = item.brand !== undefined ? item.brand : meta?.brand;
    const rawImage = item.image_url !== undefined ? item.image_url : meta?.image_url;
    result.push({
      product_id: item.product_id,
      rank: typeof item.rank === 'number' ? item.rank : i + 1,
      name: item.name || meta?.name || item.product_id,
      brand: getDisplayBrand(rawBrand),
      pack: item.pack || meta?.pack || '',
      price_inr: typeof item.price === 'number' ? item.price : (meta?.price_inr ?? 0),
      in_stock: item.in_stock !== undefined ? item.in_stock : (meta?.in_stock !== false),
      rating: typeof item.rating === 'number'
        ? item.rating
        : typeof meta?.rating === 'number'
          ? meta.rating
          : null,
      diet: diet as DietType,
      fractional: item.fractional !== undefined ? item.fractional : Boolean(meta?.fractional),
      category: item.category || meta?.category || 'groceries',
      subcategory: item.subcategory || meta?.subcategory || '',
      image_url: getProductImageUrl(item.product_id, rawImage)
    });
  }
  return result;
}
