import fs from 'fs';
import path from 'path';
import { CatalogProduct, SortByMode, UnitRate } from '../types';
import {
  normalizeText,
  computeNgramSimilarity
} from '../util/text';
import {
  getProductTaxonomy,
  extractShoppingIntent,
  validateRecommendation,
  COMPLEMENTARY_PAIRS,
  isCategoryCompatible
} from './taxonomy';

export interface ParsedPackMetric {
  magnitude: number;
  unit: 'ml' | 'l' | 'g' | 'kg' | 'piece' | 'unknown';
  normalized_base: number; // in ml for volume, in g for mass, in pieces for count
  dimension: 'volume' | 'mass' | 'count' | 'unknown';
}

export function parsePackMetric(packString: string): ParsedPackMetric | null {
  const pack = (packString || '').toLowerCase().trim();
  if (!pack) return null;

  // Match ml (millilitres) before L
  const mMl = pack.match(/(\d+(?:\.\d+)?)\s*ml\b/);
  if (mMl) {
    const mag = parseFloat(mMl[1]);
    if (mag > 0) {
      return {
        magnitude: mag,
        unit: 'ml',
        normalized_base: mag,
        dimension: 'volume'
      };
    }
  }

  // Match L (litres)
  const mL = pack.match(/(\d+(?:\.\d+)?)\s*l\b/);
  if (mL) {
    const mag = parseFloat(mL[1]);
    if (mag > 0) {
      return {
        magnitude: mag,
        unit: 'l',
        normalized_base: mag * 1000, // in ml
        dimension: 'volume'
      };
    }
  }

  // Match kg
  const mKg = pack.match(/(\d+(?:\.\d+)?)\s*kg\b/);
  if (mKg) {
    const mag = parseFloat(mKg[1]);
    if (mag > 0) {
      return {
        magnitude: mag,
        unit: 'kg',
        normalized_base: mag * 1000, // in g
        dimension: 'mass'
      };
    }
  }

  // Match g (grams)
  const mG = pack.match(/(\d+(?:\.\d+)?)\s*g\b/);
  if (mG) {
    const mag = parseFloat(mG[1]);
    if (mag > 0) {
      return {
        magnitude: mag,
        unit: 'g',
        normalized_base: mag,
        dimension: 'mass'
      };
    }
  }

  // Loose per kg
  if (pack.includes('per kg') || pack.includes('loose')) {
    return {
      magnitude: 1,
      unit: 'kg',
      normalized_base: 1000,
      dimension: 'mass'
    };
  }

  // Piece / egg
  if (pack.includes('piece') || pack.includes('per piece')) {
    const mPiece = pack.match(/(\d+)\s*piece/);
    const mag = mPiece ? parseInt(mPiece[1], 10) : 1;
    return {
      magnitude: mag,
      unit: 'piece',
      normalized_base: mag,
      dimension: 'count'
    };
  }

  return null;
}

export const GENERIC_ALIASES = new Set([
  'dal',
  'oil',
  'rice', 'chawal',
  'milk',
  'packet', 'tin', 'pouch', 'loose', 'bag',
  'soap', 'cable', 'charger'
]);

export function stripPackSuffix(name: string): string {
  return normalizeText(name)
    .replace(
      /\s+\d+(?:\.\d+)?\s*(?:kg|g|l|ml|piece|pack|bag|bottle|bar|tin|pouch|box|pcs|wipes|pulls|pairs?)\b.*$/i,
      ''
    )
    .trim();
}

export function isExactProductQueryMatch(product: CatalogProduct, normalizedQuery: string): boolean {
  if (!normalizedQuery) return false;
  const nameNorm = normalizeText(product.name);
  const nameBase = stripPackSuffix(product.name);
  if (nameNorm === normalizedQuery || nameBase === normalizedQuery) return true;
  return (product.aliases || []).some((a) => normalizeText(a) === normalizedQuery);
}

/**
 * Detects known catalog brands explicitly named in a query and extracts remaining non-brand tokens.
 * Uses word boundaries so short brand names never collide inside unrelated words.
 */
export function detectQueryBrands(
  normalizedQuery: string,
  products: CatalogProduct[]
): { brands: Set<string>; nonBrandTokens: string[] } {
  const brands = new Set<string>();
  const brandTokenSet = new Set<string>();
  const seenBrands = new Set<string>();

  for (const p of products) {
    const bNorm = normalizeText(p.brand);
    if (!bNorm || bNorm.length < 2 || seenBrands.has(bNorm)) continue;
    seenBrands.add(bNorm);
    const esc = bNorm.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    if (new RegExp(`(^|\\s|[.,/\\-_])${esc}($|\\s|[.,/\\-_])`, 'i').test(normalizedQuery)) {
      brands.add(bNorm);
      for (const bt of bNorm.split(/\s+/).filter(Boolean)) {
        brandTokenSet.add(bt);
      }
    }
  }

  const nonBrandTokens = normalizedQuery
    .split(/\s+/)
    .filter((t) => t && !SEARCH_STOP_WORDS.has(t) && !brandTokenSet.has(t));

  return { brands, nonBrandTokens };
}

export function productMatchesAnyToken(product: CatalogProduct, tokens: string[]): boolean {
  if (tokens.length === 0) return true;
  const nameNorm = normalizeText(product.name);
  const aliases = (product.aliases || []).map(normalizeText);
  const tags = (product.tags || []).map(normalizeText);
  const subcat = normalizeText(product.subcategory || '');
  return tokens.some(
    (t) =>
      matchesToken(nameNorm, t) ||
      aliases.some((a) => matchesToken(a, t)) ||
      tags.some((tg) => tg === t || matchesToken(tg, t)) ||
      subcat === t ||
      matchesToken(subcat, t)
  );
}

/**
 * Common conversational and transactional stop words that carry no product discovery intent.
 */
export const SEARCH_STOP_WORDS = new Set([
  'what', 'is', 'my', 'the', 'a', 'an', 'in', 'of', 'to', 'for', 'and', 'or',
  'cart', 'total', 'bill', 'price', 'items', 'item', 'show', 'view', 'give',
  'want', 'need', 'please', 'tell', 'me', 'how', 'much', 'many', 'do', 'you',
  'have', 'all', 'now', 'there', 'any', 'can', 'i', 'get', 'we', 'are', 'this',
  'that', 'some', 'more'
]);

/**
 * Matches a query token against a target string.
 * For tokens <= 4 chars, enforces word boundaries to avoid false substring collisions
 * (e.g. 'is' matching inside 'dishwash' or 'view' matching inside 'ClearView').
 */
function matchesToken(target: string, token: string): boolean {
  if (!target || !token) return false;
  const tgt = target.toLowerCase();
  const tok = token.toLowerCase();
  if (tgt === tok) return true;
  if (tok.length <= 4) {
    const escaped = tok.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return new RegExp(`(^|\\s|[.,/\\-_])${escaped}($|\\s|[.,/\\-_])`, 'i').test(tgt);
  }
  return tgt.includes(tok);
}

export interface SearchOptions {
  filter_by_price?: boolean;
  max_price?: number;
  in_stock_only?: boolean;
  diet?: string;
  category?: string;
  department?: 'grocery' | 'personal_care' | 'household' | 'electronics' | 'gifts';
  product_type?: string;
  intended_use?: string;
  brand_preference?: string;
  sort_by?: SortByMode;
  limit?: number;
  /** Minimum n-gram similarity for fuzzy fallback in Section 7 (default 0.55). */
  min_ngram_similarity?: number;
  /**
   * When sort_by !== 'relevance' and top lexical score >= 250, drop weak partial matches
   * scoring below this floor (default 80; pass 0 to disable).
   */
  explicit_sort_min_score?: number;
}

export function sortSearchMatches(
  products: CatalogProduct[],
  sortBy: SortByMode | undefined,
  catalog: Catalog
): CatalogProduct[] {
  if (!sortBy || sortBy === 'relevance') {
    return products;
  }

  const copy = [...products];
  if (sortBy === 'price_asc') {
    copy.sort((a, b) => {
      if (a.price_inr !== b.price_inr) return a.price_inr - b.price_inr;
      if ((b.rating || 0) !== (a.rating || 0)) return (b.rating || 0) - (a.rating || 0);
      return a.id.localeCompare(b.id);
    });
    return copy;
  }

  if (sortBy === 'price_desc') {
    copy.sort((a, b) => {
      if (b.price_inr !== a.price_inr) return b.price_inr - a.price_inr;
      if ((b.rating || 0) !== (a.rating || 0)) return (b.rating || 0) - (a.rating || 0);
      return a.id.localeCompare(b.id);
    });
    return copy;
  }

  if (sortBy === 'unit_price_asc') {
    copy.sort((a, b) => {
      const rateA = catalog.deriveUnitRate(a)?.rate_per_unit ?? a.price_inr;
      const rateB = catalog.deriveUnitRate(b)?.rate_per_unit ?? b.price_inr;
      if (rateA !== rateB) return rateA - rateB;
      if (a.price_inr !== b.price_inr) return a.price_inr - b.price_inr;
      return a.id.localeCompare(b.id);
    });
    return copy;
  }

  return copy;
}

export interface SearchResult {
  products: CatalogProduct[];
  matches_count: number;
  requested_item_unavailable?: { id: string; name: string };
  suggested_alternatives?: CatalogProduct[];
  filtered_out_of_stock?: string[];
  filter_fallback?: {
    ignored_filters: string[];
    reason: string;
  };
}

export class Catalog {
  private products: CatalogProduct[] = [];
  private byId: Map<string, CatalogProduct> = new Map();

  constructor(customPath?: string) {
    const catalogPath = customPath || path.resolve(process.cwd(), 'data/catalog.json');
    if (fs.existsSync(catalogPath)) {
      const data = JSON.parse(fs.readFileSync(catalogPath, 'utf-8'));
      this.setProducts(data);
    }
  }

  public setProducts(products: CatalogProduct[]): void {
    this.products = products;
    this.byId.clear();
    for (const p of products) {
      if (!p.taxonomy) {
        p.taxonomy = getProductTaxonomy(p);
      }
      this.byId.set(p.id, p);
    }
  }

  public getAll(): CatalogProduct[] {
    return this.products;
  }

  public getById(id: string): CatalogProduct | undefined {
    if (!id) return undefined;
    return this.byId.get(String(id).trim());
  }

  public deriveUnitRate(product: CatalogProduct): UnitRate | null {
    const pack = (product.pack || '').toLowerCase();
    const price = product.price_inr || 0.0;

    // Match kg
    const mKg = pack.match(/(\d+(?:\.\d+)?)\s*kg/);
    if (mKg) {
      const qtyKg = parseFloat(mKg[1]);
      if (qtyKg > 0) {
        return {
          rate_per_unit: Math.round((price / qtyKg) * 100) / 100,
          unit: 'kg',
          pack_size: `${qtyKg} kg`
        };
      }
    }

    // Match g (grams)
    const mG = pack.match(/(\d+(?:\.\d+)?)\s*g\b/);
    if (mG) {
      const qtyG = parseFloat(mG[1]);
      if (qtyG > 0) {
        return {
          rate_per_unit: Math.round(((price / qtyG) * 1000) * 100) / 100,
          unit: 'kg',
          pack_size: `${qtyG} g`
        };
      }
    }

    // Match L (litres)
    const mL = pack.match(/(\d+(?:\.\d+)?)\s*l\b/);
    if (mL) {
      const qtyL = parseFloat(mL[1]);
      if (qtyL > 0) {
        return {
          rate_per_unit: Math.round((price / qtyL) * 100) / 100,
          unit: 'litre',
          pack_size: `${qtyL} L`
        };
      }
    }

    // Match ml (millilitres)
    const mMl = pack.match(/(\d+(?:\.\d+)?)\s*ml\b/);
    if (mMl) {
      const qtyMl = parseFloat(mMl[1]);
      if (qtyMl > 0) {
        return {
          rate_per_unit: Math.round(((price / qtyMl) * 1000) * 100) / 100,
          unit: 'litre',
          pack_size: `${qtyMl} ml`
        };
      }
    }

    // Loose per kg
    if (pack.includes('per kg') || pack.includes('loose')) {
      return {
        rate_per_unit: price,
        unit: 'kg',
        pack_size: '1 kg'
      };
    }

    // Single piece / egg / bar / pack
    if (pack.includes('1 piece') || pack.includes('piece')) {
      return {
        rate_per_unit: price,
        unit: 'piece',
        pack_size: '1 piece'
      };
    }

    return null;
  }

  public search(query: string, options: SearchOptions = {}): SearchResult {
    const rawQ = query || '';
    const q = normalizeText(rawQ);
    const qNoSpace = q.replace(/\s+/g, '');
    const limit = options.limit ?? 5;

    const effectiveDiet =
      options.diet === 'veg' || options.diet === 'non_veg' ? options.diet : undefined;

    // Stage 1 & 2: Extract shopping intent & target taxonomy
    const intent = extractShoppingIntent(rawQ, {
      department: options.department,
      category: options.category,
      product_type: options.product_type,
      intended_use: options.intended_use,
      diet: effectiveDiet as any,
      max_price: options.max_price,
      brand_preference: options.brand_preference
    });

    const queryVariants: string[] = [q];
    if (qNoSpace && qNoSpace !== q) {
      queryVariants.push(qNoSpace);
    }

    const rawTokens = q.split(/\s+/).filter(Boolean);
    // If query consists entirely of conversational or transactional stop words, return no product matches
    if (rawTokens.length > 0 && rawTokens.every((t) => SEARCH_STOP_WORDS.has(t))) {
      return {
        products: [],
        matches_count: 0
      };
    }

    const meaningfulTokens = rawTokens.filter((t) => !SEARCH_STOP_WORDS.has(t));
    const tokens = meaningfulTokens.length > 0 ? meaningfulTokens : rawTokens;
    const { brands: detectedBrands, nonBrandTokens } = options.brand_preference
      ? { brands: new Set<string>(), nonBrandTokens: tokens }
      : detectQueryBrands(q, this.products);

    const scored: Array<{
      score: number;
      rating: number;
      id: string;
      product: CatalogProduct;
      isExactMatch: boolean;
    }> = [];

    const filteredOutOfStockNames: string[] = [];

    for (const p of this.products) {
      // Stage 3: Hard Taxonomy Filtering (Reject cross-category pollution)
      const val = validateRecommendation(p, intent);
      if (!val.allowed) {
        continue;
      }

      // Stage 4: Basic static filters
      if (
        options.filter_by_price === true &&
        options.max_price !== undefined &&
        options.max_price > 0 &&
        p.price_inr > options.max_price
      ) {
        continue;
      }
      if (
        effectiveDiet !== undefined &&
        (effectiveDiet === 'veg' ? p.diet === 'non_veg' : p.diet !== effectiveDiet)
      ) {
        continue;
      }
      if (options.category !== undefined && !isCategoryCompatible(options.category, p.category, p.taxonomy?.category)) {
        continue;
      }

      const nameEn = normalizeText(p.name);
      const brand = normalizeText(p.brand);
      const aliasesEn = (p.aliases || []).map(normalizeText);
      const allAliases = [...aliasesEn];
      const tags = (p.tags || []).map(normalizeText);
      const subcat = normalizeText(p.subcategory || '');

      const nameEnNoSpace = nameEn.replace(/\s+/g, '');

      // Strip trailing pack/weight suffix from product name (e.g. 'Chana Dal 500 g' -> 'chana dal')
      const nameBaseEn = nameEn
        .replace(/\s+\d+(?:\.\d+)?\s*(?:kg|g|l|ml|piece|pack|bag|bottle|bar|tin|pouch|box|pcs|wipes|pulls|pairs?)\b.*$/i, '')
        .trim();
      const nameBaseEnNoSpace = nameBaseEn.replace(/\s+/g, '');

      let score = 0.0;
      let isExactMatch = false;

      if (q) {
        // 1. Exact match on product name (full or base without pack)
        if (q === nameEn || q === nameBaseEn) {
          score += 1000.0;
          isExactMatch = true;
        } else if (
          queryVariants.some(
            (v) =>
              v === nameEn ||
              v === nameEnNoSpace ||
              v === nameBaseEn ||
              v === nameBaseEnNoSpace
          )
        ) {
          score += 900.0;
          isExactMatch = true;
        }

        // 2. Exact match on aliases
        for (const a of allAliases) {
          const aNoSpace = a.replace(/\s+/g, '');
          const isGeneric = GENERIC_ALIASES.has(a) || GENERIC_ALIASES.has(aNoSpace);
          const aliasExactWeight = isGeneric ? 300.0 : 600.0;
          const aliasVariantWeight = isGeneric ? 250.0 : 500.0;

          if (q === a || qNoSpace === aNoSpace) {
            score += aliasExactWeight;
            if (!isGeneric) isExactMatch = true;
          } else if (queryVariants.some((v) => v === a || v === aNoSpace)) {
            score += aliasVariantWeight;
            if (!isGeneric) isExactMatch = true;
          }
        }

        // 3. Match in brand
        if (q === brand || queryVariants.some((v) => v === brand)) {
          score += 350.0;
        } else if (brand && brand.includes(q)) {
          score += 150.0;
        }

        // 4. Substring / word-boundary matches (prevents short words like 'dal' matching 'sandalwood')
        if (q.length >= 3) {
          if (matchesToken(nameEn, q)) {
            score += 250.0;
          }
          for (const a of allAliases) {
            if (a.length >= 3 && (matchesToken(a, q) || matchesToken(q, a))) {
              const isGen = GENERIC_ALIASES.has(a);
              score += isGen ? 80.0 : 200.0;
            }
          }
        }

        // 5. Tokens matching
        for (const t of tokens) {
          if (t.length < 2) continue;
          if (matchesToken(nameEn, t)) {
            score += 40.0;
          }
          if (allAliases.some((a) => a === t)) {
            score += 30.0;
          } else if (allAliases.some((a) => matchesToken(a, t))) {
            score += 15.0;
          }
          if (t === brand || matchesToken(brand, t)) {
            score += 25.0;
          }
          if (tags.some((tg) => tg === t || matchesToken(tg, t))) {
            score += 60.0;
          }
          if (subcat === t || matchesToken(subcat, t)) {
            score += 80.0;
          }
        }

        // 6. Direct tag and subcategory matches (for vague requests like "breakfast", "spicy snack")
        for (const tg of tags) {
          if (q === tg || queryVariants.some((v) => v === tg)) {
            score += 180.0;
          }
        }
        if (q === subcat || queryVariants.some((v) => v === subcat)) {
          score += 180.0;
        }

        // 7. Fuzzy character n-gram match (character 2-gram and 3-gram)
        const allTargets = [
          nameEn,
          ...allAliases.filter((a) => !GENERIC_ALIASES.has(a))
        ];
        let bestSim = 0.0;
        for (const tgt of allTargets) {
          if (!tgt) continue;
          let sim = computeNgramSimilarity(q, tgt);
          for (const v of queryVariants) {
            const vSim = computeNgramSimilarity(v, tgt);
            if (vSim > sim) sim = vSim;
          }
          if (sim > bestSim) bestSim = sim;
        }

        // Threshold (default 0.55)
        const minNgram = options.min_ngram_similarity ?? 0.55;
        if (bestSim >= minNgram) {
          score += Math.round(bestSim * 100.0 * 10) / 10;
        }

        if (score <= 0.0) {
          continue;
        }
      } else {
        score = 1.0;
      }

      // Check in_stock_only visibility rule (Section 11.2):
      // Always include exact name or alias matches that are out of stock.
      // Non-exact matches that are out of stock get filtered out when in_stock_only is true.
      if (options.in_stock_only && !p.in_stock && !isExactMatch) {
        filteredOutOfStockNames.push(p.name);
        continue;
      }

      // Brand preference boost
      if (options.brand_preference && p.brand && p.brand.toLowerCase() === options.brand_preference.toLowerCase()) {
        score += 300.0;
      }

      scored.push({
        score,
        rating: p.rating || 0.0,
        id: p.id,
        product: p,
        isExactMatch
      });
    }

    // Sort: score desc, rating desc, id asc
    scored.sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score;
      if (b.rating !== a.rating) return b.rating - a.rating;
      return a.id.localeCompare(b.id);
    });

    // Domain invariant 1: When the query names a catalog brand, scope to that brand
    // and drop brand-only hits that don't match any remaining non-brand query token.
    let scopedScored = scored;
    if (detectedBrands.size > 0) {
      const brandScoped = scopedScored.filter(
        (s) =>
          detectedBrands.has(normalizeText(s.product.brand)) &&
          productMatchesAnyToken(s.product, nonBrandTokens)
      );
      if (brandScoped.length > 0) {
        scopedScored = brandScoped;
      }
    }

    // Domain invariant 2: For multi-word queries with an exact name/alias match,
    // keep results in the exact match's subcategory to prevent modifier/head-noun bleed.
    if (tokens.length >= 2) {
      const exactHits = scopedScored.filter((s) => s.isExactMatch);
      if (exactHits.length > 0) {
        const exactSubcats = new Set(exactHits.map((s) => s.product.subcategory));
        scopedScored = scopedScored.filter((s) => exactSubcats.has(s.product.subcategory));
      }
    }

    const isExplicitSort = Boolean(options.sort_by && options.sort_by !== 'relevance');
    const explicitMinScore = options.explicit_sort_min_score ?? 80;
    const candidateScored =
      isExplicitSort && explicitMinScore > 0 && scopedScored.length > 0 && scopedScored[0].score >= 250
        ? scopedScored.filter((s) => s.score >= explicitMinScore)
        : scopedScored;

    const sortedProducts = isExplicitSort
      ? sortSearchMatches(
          candidateScored.map((s) => s.product),
          options.sort_by,
          this
        )
      : candidateScored.map((s) => s.product);

    const matches = sortedProducts.slice(0, limit);

    if (matches.length === 0 && q) {
      const ignoredFilters: string[] = [];
      if (options.category !== undefined) ignoredFilters.push('category');
      if (options.department !== undefined) ignoredFilters.push('department');
      if (options.product_type !== undefined) ignoredFilters.push('product_type');
      if (options.intended_use !== undefined) ignoredFilters.push('intended_use');
      if (options.brand_preference !== undefined) ignoredFilters.push('brand');

      if (ignoredFilters.length > 0) {
        const fallbackRes = this.search(rawQ, {
          filter_by_price: options.filter_by_price,
          max_price: options.max_price,
          in_stock_only: options.in_stock_only,
          diet: options.diet,
          sort_by: options.sort_by,
          limit: options.limit
        });
        if (fallbackRes.products.length > 0) {
          return {
            ...fallbackRes,
            filter_fallback: {
              ignored_filters: ignoredFilters,
              reason: 'No matches with strict filter; returned unfiltered query matches'
            }
          };
        }
      }
    }

    const result: SearchResult = {
      products: matches,
      matches_count: matches.length
    };

    if (filteredOutOfStockNames.length > 0) {
      result.filtered_out_of_stock = filteredOutOfStockNames;
    }

    // Section 11.2 out-of-stock guidance:
    // If the top match is out of stock, add requested_item_unavailable and suggested_alternatives
    if (matches.length > 0 && !matches[0].in_stock) {
      const topOos = matches[0];
      result.requested_item_unavailable = {
        id: topOos.id,
        name: topOos.name
      };

      // Suggested alternatives: up to 3 in-stock items of same subcategory, nearest price first
      const alternatives = this.products
        .filter(
          (p) =>
            p.id !== topOos.id &&
            p.in_stock &&
            p.subcategory === topOos.subcategory
        )
        .sort((a, b) => {
          const diffA = Math.abs(a.price_inr - topOos.price_inr);
          const diffB = Math.abs(b.price_inr - topOos.price_inr);
          return diffA - diffB;
        })
        .slice(0, 3);

      result.suggested_alternatives = alternatives;
    }

    return result;
  }

  public async searchAsync(query: string, options: SearchOptions = {}): Promise<SearchResult> {
    return this.search(query, options);
  }

  public getComplementary(productId: string, limit: number = 3): CatalogProduct[] {
    const p = this.getById(productId);
    if (!p) return [];
    const tax = p.taxonomy || getProductTaxonomy(p);
    const candidateTypes = COMPLEMENTARY_PAIRS[tax.product_type] || COMPLEMENTARY_PAIRS[tax.category] || [];
    if (candidateTypes.length === 0) return [];

    const matches: CatalogProduct[] = [];
    for (const prod of this.products) {
      if (prod.id === p.id) continue;
      const prodTax = prod.taxonomy || getProductTaxonomy(prod);
      if (
        candidateTypes.includes(prodTax.product_type) ||
        candidateTypes.includes(prodTax.subcategory) ||
        candidateTypes.includes(prodTax.category)
      ) {
        if (prod.in_stock) {
          matches.push(prod);
        }
      }
    }

    // Sort matches so that earlier items in candidateTypes are prioritized
    matches.sort((a, b) => {
      const taxA = a.taxonomy || getProductTaxonomy(a);
      const taxB = b.taxonomy || getProductTaxonomy(b);
      const getPriority = (t: any) => {
        const p1 = candidateTypes.indexOf(t.product_type);
        if (p1 !== -1) return p1;
        const p2 = candidateTypes.indexOf(t.subcategory);
        if (p2 !== -1) return p2;
        const p3 = candidateTypes.indexOf(t.category);
        if (p3 !== -1) return p3;
        return 999;
      };
      return getPriority(taxA) - getPriority(taxB);
    });

    return matches.slice(0, limit);
  }
}

// Singleton catalog instance
export const defaultCatalog = new Catalog();
