/**
 * Active Search Approach: Lexical-First Waterfall with Per-Word Damerau-Levenshtein (Approach 4).
 *
 * Pipeline (short-circuiting on the first non-empty tier):
 *   Stage 0       -> Deterministic query normalization + SQL WHERE pre-filters + taxonomy/dept guard
 *   Tier 1A-phrase -> Exact/phrase match on name, aliases, brand, subcategory (0 ms ONNX)
 *   Tier 1A-AND    -> Strict all-token match across name, aliases, brand, pack, subcategory, tags, JSONB attributes (0 ms ONNX)
 *   Tier 1B-DL     -> In-memory per-word optimal string alignment / Damerau-Levenshtein (exact <=4, 1 edit 5-7, 2 edits 8+; 0 ms ONNX, 0 extra SQL)
 *   Tier 2-vector  -> pgvector HNSW cosine fallback with iterative scan + dual cutoff (<= 0.26 AND <= best + 0.08)
 *   Stage 3       -> Capture topRelevanceMatch -> sort surviving rows -> slice(0, limit)
 *
 * Details & benchmark rationale: docs/Search Optimization/Approach_4_Waterfall_With_Damerau_Levenshtein_Final_Choice.md
 */
import { DbConnection } from '../db/client';
import { EmbeddingAdapter } from '../adapters/embedding/types';
import { CatalogProduct, ShoppingState, ToolResult } from '../types';
import { normalizeText } from '../util/text';
import {
  Catalog,
  SearchOptions,
  SearchResult,
  sortSearchMatches,
  stripPackSuffix
} from './catalog';
import {
  buildConfirmedCartState,
  buildToolRejection,
  buildToolSuccess
} from './toolResponse';
import {
  extractShoppingIntent,
  getProductTaxonomy,
  isCategoryCompatible,
  validateRecommendation
} from './taxonomy';
import { checkOrderGuard, computeCartHash } from './guards';
const STAPLE_CATS = ['grains', 'pulses', 'flours', 'staples', 'spices', 'cooking_oils', 'sweeteners'];

const FILLER_STOP_WORDS = new Set<string>([
  'need',
  'want',
  'buy',
  'get',
  'give',
  'me',
  'some',
  'good',
  'quality',
  'please',
  'something',
  'to',
  'for',
  'in',
  'the',
  'my',
  'a',
  'an',
  'of',
  'with',
  'from',
  'at',
  'is',
  'are',
  'do',
  'you',
  'have',
  'show',
  'find'
]);

export type WaterfallTier =
  | 'tier1a_phrase'
  | 'tier1a_and'
  | 'tier1b_fuzzy'
  | 'tier2_vector'
  | 'empty';

export interface ProductListQuery {
  q?: string;
  category?: string;
  diet?: string;
  inStockOnly?: boolean;
  maxPrice?: number;
  page?: number;
  pageSize?: number;
}

export interface WaterfallQueryTrace {
  query: string;
  cleanQuery: string;
  contentTokens: string[];
  tier: WaterfallTier;
  embedMs: number;
  sqlMs: number;
  returnedCount: number;
  rawVectorTop?: Array<{ id: string; distance: number }>;
  bestDistance?: number | null;
  effectiveCeiling?: number | null;
}

export interface WaterfallStats {
  totalQueries: number;
  tierCounts: Record<WaterfallTier, number>;
  totalEmbedMs: number;
  totalSqlMs: number;
  iterativeScanEnabled: boolean | null;
  lastTrace: WaterfallQueryTrace | null;
  traces: WaterfallQueryTrace[];
}

export interface NormalizedSearchQuery {
  raw: string;
  cleanQuery: string;
  contentTokens: string[];
}

export interface WaterfallDLConfig {
  /** Minimum token & candidate word length allowed to use fuzzy edit distance (> 0). */
  fuzzyMinWordLen: number;
  /** Maximum length (inclusive) for 1-edit allowance; longer words use fuzzyMaxEditLong. */
  fuzzyOneEditMaxLen: number;
  /** Maximum edit allowance for words >= fuzzyOneEditMaxLen + 1 (set to 1 to cap at 1 edit). */
  fuzzyMaxEditLong: number;
  /** When true, fuzzy matches (dist > 0) must share the same first character. */
  fuzzyRequireSameFirstChar: boolean;
  /** When true, also include subcategory tokens in fuzzy word candidates. */
  fuzzyIncludeSubcategory: boolean;
  /** Absolute cosine-distance ceiling for Tier 2 vector fallback. */
  cosineMaxDistance: number;
  /** Relative elbow delta from best Tier 2 vector candidate. */
  cosineElbowDelta: number;
  /** Maximum vector rows retrieved before distance cutoffs. */
  vectorCandidateLimit: number;
}

function parseEnvNumber(name: string, fallback: number, min = 0): number {
  const raw = process.env[name];
  if (!raw) return fallback;
  const n = Number(raw);
  return Number.isFinite(n) && n >= min ? n : fallback;
}

function parseEnvBool(name: string, fallback: boolean): boolean {
  const raw = process.env[name];
  if (!raw) return fallback;
  const v = raw.trim().toLowerCase();
  if (v === 'true' || v === '1' || v === 'yes') return true;
  if (v === 'false' || v === '0' || v === 'no') return false;
  return fallback;
}

export const DEFAULT_WATERFALL_DL_CONFIG: WaterfallDLConfig = {
  fuzzyMinWordLen: Math.round(parseEnvNumber('WFDL_FUZZY_MIN_WORD_LEN', 5, 1)),
  fuzzyOneEditMaxLen: Math.round(parseEnvNumber('WFDL_FUZZY_ONE_EDIT_MAX_LEN', 7, 1)),
  fuzzyMaxEditLong: Math.round(parseEnvNumber('WFDL_FUZZY_MAX_EDIT_LONG', 2, 0)),
  fuzzyRequireSameFirstChar: parseEnvBool('WFDL_FUZZY_SAME_FIRST_CHAR', false),
  fuzzyIncludeSubcategory: parseEnvBool('WFDL_FUZZY_INCLUDE_SUBCAT', false),
  cosineMaxDistance: parseEnvNumber('WFDL_COSINE_MAX_DISTANCE', 0.26, 0.001),
  cosineElbowDelta: parseEnvNumber('WFDL_COSINE_ELBOW_DELTA', 0.08, 0),
  vectorCandidateLimit: Math.round(parseEnvNumber('WFDL_VECTOR_CANDIDATE_LIMIT', 12, 1))
};

/**
 * Optimal String Alignment (restricted Damerau-Levenshtein) distance.
 * Counts insertions, deletions, substitutions, and adjacent transpositions as cost 1.
 */
export function damerauLevenshtein(a: string, b: string): number {
  if (a === b) return 0;
  const m = a.length;
  const n = b.length;
  if (m === 0) return n;
  if (n === 0) return m;

  const dp: number[][] = Array.from({ length: m + 1 }, () => new Array<number>(n + 1).fill(0));
  for (let i = 0; i <= m; i++) dp[i][0] = i;
  for (let j = 0; j <= n; j++) dp[0][j] = j;

  for (let i = 1; i <= m; i++) {
    for (let j = 1; j <= n; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      let val = Math.min(dp[i - 1][j] + 1, dp[i][j - 1] + 1, dp[i - 1][j - 1] + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
        val = Math.min(val, dp[i - 2][j - 2] + cost);
      }
      dp[i][j] = val;
    }
  }
  return dp[m][n];
}

function allowedEditDistance(tokenLen: number, cfg: WaterfallDLConfig): number {
  if (tokenLen < cfg.fuzzyMinWordLen) return 0;
  if (tokenLen <= cfg.fuzzyOneEditMaxLen) return 1;
  return cfg.fuzzyMaxEditLong;
}

function canonicalizeUnitsAndSpellings(text: string): string {
  return text
    .replace(/\b(?:millilitres|millilitre|milliliters|milliliter)\b/g, 'ml')
    .replace(/\b(?:litres|litre|liters|liter)\b/g, 'l')
    .replace(/\b(?:kilograms|kilogram|kilos|kilo)\b/g, 'kg')
    .replace(/\b(?:grams|gram)\b/g, 'g')
    .replace(/\b(?:chilis|chilies)\b/g, 'chillies')
    .replace(/\bchili\b/g, 'chilli')
    .replace(/\bpowerbanks?\b/g, 'power bank')
    .replace(/\bsmartwatches?\b/g, 'smart watch')
    .replace(/(\d+)\s*(kg|g|l|ml|w|mah)\b/g, '$1$2');
}

function normalizeTextForMatch(raw: string): string {
  if (!raw) return '';
  const base = normalizeText(raw)
    .replace(/[-_/,]+/g, ' ')
    .replace(/[^\p{L}\p{N}\s.]+/gu, ' ')
    .replace(/\.(?!\d)/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return canonicalizeUnitsAndSpellings(base).replace(/\s+/g, ' ').trim();
}

/**
 * Stage 0 deterministic query normalizer.
 * Handles unit aliases, spelling variants, compound splits, and conversational filler stripping.
 */
export function normalizeSearchQuery(rawQuery: string): NormalizedSearchQuery {
  const cleanQuery = normalizeTextForMatch(rawQuery);
  const rawTokens = cleanQuery.split(/\s+/).filter(Boolean);
  const stripped = rawTokens.filter((t) => !FILLER_STOP_WORDS.has(t));
  const contentTokens = stripped.length > 0 ? stripped : rawTokens;
  return { raw: rawQuery, cleanQuery, contentTokens };
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function containsWholePhrase(haystack: string, needle: string): boolean {
  if (!haystack || !needle) return false;
  const esc = escapeRegExp(needle);
  return new RegExp(`(?:^|\\s)${esc}(?:$|\\s)`, 'i').test(haystack);
}

function flattenAttributesText(attributes?: Record<string, string | number>): string {
  if (!attributes || typeof attributes !== 'object') return '';
  return Object.values(attributes)
    .map((v) => String(v ?? '').trim())
    .filter(Boolean)
    .join(' ');
}

function rowToCatalogProduct(row: any): CatalogProduct {
  const prod: CatalogProduct = {
    id: String(row.id),
    name: String(row.name),
    brand: String(row.brand),
    category: String(row.category),
    subcategory: String(row.subcategory),
    pack: String(row.pack),
    price_inr: Number(row.price_inr ?? row.priceInr ?? 0),
    in_stock: Boolean(row.in_stock ?? row.inStock),
    rating: Number(row.rating ?? 4.2),
    diet: (row.diet || 'na') as any,
    fractional: Boolean(row.fractional),
    aliases: Array.isArray(row.aliases) ? row.aliases : [],
    tags: Array.isArray(row.tags) ? row.tags : [],
    attributes: {
      ...(row.attributes && typeof row.attributes === 'object' ? row.attributes : {}),
      ...(row.stock_qty !== undefined ? { stock_qty: Number(row.stock_qty) } : {})
    },
    taxonomy: row.taxonomy || undefined
  };
  if (!prod.taxonomy) {
    prod.taxonomy = getProductTaxonomy(prod);
  }
  return prod;
}

function toVectorLiteral(vec: number[]): string {
  return `[${vec.map((n) => (Number.isFinite(n) ? n.toFixed(6) : '0')).join(',')}]`;
}

function isPgVectorIterativeScanSupported(extVersion: string): boolean {
  const m = String(extVersion || '').trim().match(/^(\d+)\.(\d+)/);
  if (!m) return false;
  const major = Number(m[1]);
  const minor = Number(m[2]);
  return major > 0 || (major === 0 && minor >= 8);
}

function splitWords(text: string): string[] {
  return text
    .split(/[^\p{L}\p{N}]+/u)
    .map((w) => w.trim().toLowerCase())
    .filter(Boolean);
}

interface ProductFields {
  product: CatalogProduct;
  nameNorm: string;
  baseNameNorm: string;
  aliasesNorm: string[];
  brandNorm: string;
  subcatNorm: string;
  packNorm: string;
  tagsNorm: string[];
  attrsNorm: string;
  fuzzyPrimaryWords: string[]; // name + aliases words (higher weight)
  fuzzyBrandWords: string[]; // brand words (medium weight)
  fuzzySubcatWords: string[]; // optional subcategory words
}

function extractProductFields(product: CatalogProduct): ProductFields {
  const nameNorm = normalizeTextForMatch(product.name);
  const baseNameNorm = normalizeTextForMatch(stripPackSuffix(product.name));
  const aliasesNorm = (product.aliases || []).map(normalizeTextForMatch).filter(Boolean);
  const brandNorm = normalizeTextForMatch(product.brand);
  const subcatNorm = normalizeTextForMatch(product.subcategory || '');
  const packNorm = normalizeTextForMatch(product.pack || '');
  const tagsNorm = (product.tags || []).map(normalizeTextForMatch).filter(Boolean);
  const attrsNorm = normalizeTextForMatch(flattenAttributesText(product.attributes));

  const primarySet = new Set<string>([
    ...splitWords(nameNorm),
    ...aliasesNorm.flatMap(splitWords)
  ]);
  const brandSet = new Set<string>(splitWords(brandNorm));
  const subcatSet = new Set<string>(splitWords(subcatNorm));

  return {
    product,
    nameNorm,
    baseNameNorm,
    aliasesNorm,
    brandNorm,
    subcatNorm,
    packNorm,
    tagsNorm,
    attrsNorm,
    fuzzyPrimaryWords: Array.from(primarySet),
    fuzzyBrandWords: Array.from(brandSet),
    fuzzySubcatWords: Array.from(subcatSet)
  };
}

function tokenFieldScore(pf: ProductFields, token: string): number {
  let score = 0;
  if (containsWholePhrase(pf.nameNorm, token)) score += 5;
  if (pf.aliasesNorm.some((a) => containsWholePhrase(a, token))) score += 5;
  if (containsWholePhrase(pf.brandNorm, token)) score += 3;
  if (containsWholePhrase(pf.subcatNorm, token)) score += 3;
  if (containsWholePhrase(pf.packNorm, token)) score += 3;
  if (pf.tagsNorm.some((tg) => containsWholePhrase(tg, token))) score += 1.5;
  if (containsWholePhrase(pf.attrsNorm, token)) score += 1.5;
  return score;
}

function matchesAllTokensStrict(pf: ProductFields, tokens: string[]): number {
  if (tokens.length === 0) return 0;
  let totalScore = 0;
  for (const tok of tokens) {
    const s = tokenFieldScore(pf, tok);
    if (s <= 0) return 0;
    totalScore += s;
  }
  return totalScore;
}

function scorePhraseMatch(
  pf: ProductFields,
  phrases: string[]
): { exact: boolean; phrase: boolean; score: number } {
  let exact = false;
  let phrase = false;
  let score = 0;

  for (const p of phrases) {
    if (!p) continue;
    if (pf.nameNorm === p || pf.baseNameNorm === p) {
      exact = true;
      score = Math.max(score, 1000);
    } else if (pf.aliasesNorm.includes(p)) {
      exact = true;
      score = Math.max(score, 900);
    } else if (pf.brandNorm === p) {
      exact = true;
      score = Math.max(score, 850);
    } else if (pf.subcatNorm === p) {
      exact = true;
      score = Math.max(score, 800);
    } else if (containsWholePhrase(pf.nameNorm, p)) {
      phrase = true;
      score = Math.max(score, 500);
    } else if (pf.aliasesNorm.some((a) => containsWholePhrase(a, p))) {
      phrase = true;
      score = Math.max(score, 450);
    } else if (containsWholePhrase(pf.brandNorm, p)) {
      phrase = true;
      score = Math.max(score, 350);
    } else if (containsWholePhrase(pf.subcatNorm, p)) {
      phrase = true;
      score = Math.max(score, 320);
    }
  }

  return { exact, phrase, score };
}

function bestWordMatchScore(
  token: string,
  words: string[],
  maxEdit: number,
  cfg: WaterfallDLConfig,
  weight: number
): { score: number; dist: number } | null {
  let bestScore = -1;
  let bestDist = Infinity;

  for (const w of words) {
    if (token === w) {
      return { score: weight, dist: 0 };
    }
    if (maxEdit <= 0) continue;
    if (w.length < cfg.fuzzyMinWordLen) continue;
    if (Math.abs(token.length - w.length) > maxEdit) continue;
    if (cfg.fuzzyRequireSameFirstChar && token[0] !== w[0]) continue;

    const dist = damerauLevenshtein(token, w);
    if (dist > 0 && dist <= maxEdit) {
      const sim = 1 - dist / Math.max(token.length, w.length);
      const s = weight * sim;
      if (s > bestScore || (s === bestScore && dist < bestDist)) {
        bestScore = s;
        bestDist = dist;
      }
    }
  }

  return bestScore >= 0 ? { score: bestScore, dist: bestDist } : null;
}

/**
 * Matches every content token against individual words (never stitched across words).
 * Returns 0 if any content token fails to match.
 */
function scorePerWordDamerau(
  pf: ProductFields,
  contentTokens: string[],
  cfg: WaterfallDLConfig
): number {
  if (contentTokens.length === 0) return 0;

  let totalScore = 0;
  let usedAnyFuzzyEdit = false;

  for (const rawTok of contentTokens) {
    const tok = rawTok.toLowerCase();
    const maxEdit = allowedEditDistance(tok.length, cfg);

    const primaryHit = bestWordMatchScore(tok, pf.fuzzyPrimaryWords, maxEdit, cfg, 1.0);
    const brandHit = bestWordMatchScore(tok, pf.fuzzyBrandWords, maxEdit, cfg, 0.85);
    const subcatHit = cfg.fuzzyIncludeSubcategory
      ? bestWordMatchScore(tok, pf.fuzzySubcatWords, maxEdit, cfg, 0.7)
      : null;

    let best: { score: number; dist: number } | null = null;
    for (const h of [primaryHit, brandHit, subcatHit]) {
      if (!h) continue;
      if (!best || h.score > best.score) best = h;
    }

    if (!best) return 0;
    if (best.dist > 0) usedAnyFuzzyEdit = true;
    totalScore += best.score;
  }

  // Only emit as Tier 1B if it actually matched (exact all-token already ran in Tier 1A)
  if (!usedAnyFuzzyEdit && totalScore <= 0) return 0;
  return totalScore / contentTokens.length;
}

/**
 * Approach 4: Lexical-First Waterfall with Per-Word Damerau-Levenshtein in Tier 1B.
 *
 * Tiers (short-circuiting on first non-empty tier):
 *   Tier 1A-phrase -> Exact/phrase match on name, aliases, brand, subcategory (0 ms ONNX)
 *   Tier 1A-AND    -> Strict all-token match across name/aliases/brand/pack/subcategory/tags/attributes (0 ms ONNX)
 *   Tier 1B-DL     -> Per-word optimal string alignment (Damerau-Levenshtein) with length-scaled edit cap (0 ms ONNX, 0 extra SQL)
 *   Tier 2-vector  -> pgvector cosine search with MAX_DIST & ELBOW_DELTA cutoffs
 */
export class PostgresCatalog extends Catalog {
  private readonly conn: DbConnection;
  private readonly embeddingAdapter: EmbeddingAdapter | null;
  public readonly waterfallConfig: WaterfallDLConfig;

  private iterativeScanChecked = false;
  private iterativeScanSupported = false;
  private recordTraces = false;

  public stats: WaterfallStats = this.createEmptyStats();

  constructor(
    conn: DbConnection,
    embeddingAdapter: EmbeddingAdapter | null = null,
    configOverrides: Partial<WaterfallDLConfig> = {},
    options: { recordTraces?: boolean } = {}
  ) {
    super('__nonexistent_skip_json_load__');
    this.conn = conn;
    this.embeddingAdapter = embeddingAdapter;
    this.waterfallConfig = {
      ...DEFAULT_WATERFALL_DL_CONFIG,
      ...configOverrides
    };
    this.recordTraces = Boolean(options.recordTraces);
  }

  private createEmptyStats(): WaterfallStats {
    return {
      totalQueries: 0,
      tierCounts: {
        tier1a_phrase: 0,
        tier1a_and: 0,
        tier1b_fuzzy: 0,
        tier2_vector: 0,
        empty: 0
      },
      totalEmbedMs: 0,
      totalSqlMs: 0,
      iterativeScanEnabled: this.iterativeScanChecked ? this.iterativeScanSupported : null,
      lastTrace: null,
      traces: []
    };
  }

  public resetStats(): void {
    this.stats = this.createEmptyStats();
  }

  public setRecordTraces(enabled: boolean): void {
    this.recordTraces = enabled;
  }

  public async loadFromDb(): Promise<number> {
    const rows = await this.conn.sql`
      SELECT id, name, brand, category, subcategory, pack, price_inr, stock_qty,
             in_stock, rating, diet, fractional, aliases, tags, attributes, taxonomy
      FROM products
      ORDER BY id ASC
    `;
    const products = rows.map(rowToCatalogProduct);
    this.setProducts(products);
    await this.checkIterativeScanSupport();
    return products.length;
  }

  private async checkIterativeScanSupport(): Promise<boolean> {
    if (this.iterativeScanChecked) return this.iterativeScanSupported;
    this.iterativeScanChecked = true;
    try {
      const rows = await this.conn.sql<{ extversion: string }[]>`
        SELECT extversion FROM pg_extension WHERE extname = 'vector' LIMIT 1
      `;
      this.iterativeScanSupported =
        rows.length > 0 && isPgVectorIterativeScanSupported(rows[0].extversion);
    } catch {
      this.iterativeScanSupported = false;
    }
    this.stats.iterativeScanEnabled = this.iterativeScanSupported;
    return this.iterativeScanSupported;
  }

  private async getOrComputeQueryEmbedding(
    rawQuery: string
  ): Promise<{ vec: number[] | null; ms: number }> {
    const t0 = performance.now();
    if (!this.embeddingAdapter) return { vec: null, ms: 0 };
    const norm = normalizeText(rawQuery);
    if (!norm) return { vec: null, ms: 0 };

    try {
      const cached = await this.conn.sql<{ embedding: string | number[] }[]>`
        SELECT embedding::text AS embedding
        FROM query_embedding_cache
        WHERE normalized_query = ${norm}
        LIMIT 1
      `;
      if (cached.length > 0 && cached[0].embedding) {
        const raw = cached[0].embedding;
        const parsed = Array.isArray(raw)
          ? raw.map(Number)
          : String(raw)
              .trim()
              .replace(/^\[|\]$/g, '')
              .split(',')
              .map((s) => Number(s.trim()))
              .filter((n) => Number.isFinite(n));
        if (parsed.length === this.embeddingAdapter.dimensions) {
          return { vec: parsed, ms: performance.now() - t0 };
        }
      }
    } catch {
      // Cache lookup failure should not fail search
    }

    try {
      const vec = await this.embeddingAdapter.embedQuery(rawQuery);
      if (!vec || vec.length !== this.embeddingAdapter.dimensions) {
        return { vec: null, ms: performance.now() - t0 };
      }
      const vecLiteral = toVectorLiteral(vec);
      await this.conn.sql`
        INSERT INTO query_embedding_cache (normalized_query, embedding, updated_at)
        VALUES (${norm}, ${vecLiteral}::vector, now())
        ON CONFLICT (normalized_query) DO UPDATE
        SET embedding = EXCLUDED.embedding, updated_at = now()
      `.catch(() => {});
      return { vec, ms: performance.now() - t0 };
    } catch (err: any) {
      console.warn(`[PostgresCatalog] Embedding fallback: ${err?.message || err}`);
      return { vec: null, ms: performance.now() - t0 };
    }
  }

  private recordTrace(trace: WaterfallQueryTrace): void {
    this.stats.totalQueries++;
    this.stats.tierCounts[trace.tier]++;
    this.stats.totalEmbedMs += trace.embedMs;
    this.stats.totalSqlMs += trace.sqlMs;
    this.stats.lastTrace = trace;
    if (this.recordTraces) {
      this.stats.traces.push(trace);
    }
  }

  private buildSqlFilters(options: SearchOptions) {
    const inStockOnly = options.in_stock_only === true;
    const hasPriceFilter =
      options.filter_by_price === true &&
      options.max_price !== undefined &&
      options.max_price > 0;
    const maxPriceVal = hasPriceFilter ? Number(options.max_price) : 0;
    const effectiveDiet =
      options.diet === 'veg' || options.diet === 'non_veg' ? options.diet : undefined;
    const hasCategoryFilter =
      options.category !== undefined && String(options.category).trim() !== '';
    const catTarget = hasCategoryFilter ? String(options.category).toLowerCase().trim() : '';
    const isGroceriesUmbrella = catTarget === 'groceries' || catTarget === 'grocery';
    const isStaplesUmbrella = catTarget === 'staples';
    const hasBrandFilter =
      options.brand_preference !== undefined && String(options.brand_preference).trim() !== '';
    const brandTarget = hasBrandFilter ? String(options.brand_preference).toLowerCase().trim() : '';

    return {
      inStockOnly,
      hasPriceFilter,
      maxPriceVal,
      effectiveDiet,
      hasCategoryFilter,
      catTarget,
      isGroceriesUmbrella,
      isStaplesUmbrella,
      hasBrandFilter,
      brandTarget
    };
  }

  private async fetchPreFilteredRows(
    filters: ReturnType<PostgresCatalog['buildSqlFilters']>
  ): Promise<CatalogProduct[]> {
    const rows = await this.conn.sql`
      SELECT id, name, brand, category, subcategory, pack, price_inr, stock_qty,
             in_stock, rating, diet, fractional, aliases, tags, attributes, taxonomy
      FROM products
      WHERE (${!filters.inStockOnly} OR in_stock = true)
        AND (${!filters.hasPriceFilter} OR price_inr <= ${filters.maxPriceVal})
        AND (${filters.effectiveDiet !== 'veg'} OR diet <> 'non_veg')
        AND (${filters.effectiveDiet !== 'non_veg'} OR diet = 'non_veg')
        AND (${!filters.hasBrandFilter} OR lower(brand) = ${filters.brandTarget})
        AND (${!filters.hasCategoryFilter} OR (
          lower(category) = ${filters.catTarget}
          OR lower(coalesce(taxonomy->>'category', '')) = ${filters.catTarget}
          OR (${filters.isGroceriesUmbrella} AND (lower(category) = 'groceries' OR coalesce(taxonomy->>'category', '') NOT IN ('personal_care', 'household', 'electronics', 'gifts')))
          OR (${filters.isStaplesUmbrella} AND (lower(category) = ANY(${STAPLE_CATS}) OR lower(coalesce(taxonomy->>'category', '')) = ANY(${STAPLE_CATS})))
        ))
      ORDER BY id ASC
    `;
    return rows.map(rowToCatalogProduct);
  }

  public override async searchAsync(query: string, options: SearchOptions = {}): Promise<SearchResult> {
    const rawQ = (query || '').trim();
    const limit = options.limit ?? 5;
    if (!rawQ) {
      return this.search(query, options);
    }

    const { cleanQuery, contentTokens } = normalizeSearchQuery(rawQ);
    const filters = this.buildSqlFilters(options);
    const intent = extractShoppingIntent(rawQ, {
      department: options.department,
      category: options.category,
      product_type: options.product_type,
      intended_use: options.intended_use,
      diet: filters.effectiveDiet as any,
      max_price: options.max_price,
      brand_preference: options.brand_preference
    });

    let sqlMs = 0;
    let embedMs = 0;

    // ------------------------------------------------------------------
    // Stage 0: Pre-filter in SQL (WHERE before ranking / LIMIT)
    // ------------------------------------------------------------------
    const tSql0 = performance.now();
    const eligibleProducts = await this.fetchPreFilteredRows(filters);
    sqlMs += performance.now() - tSql0;

    const explicitCategoryContradictsIntent =
      options.category !== undefined &&
      !options.department &&
      !options.intended_use &&
      !options.product_type &&
      intent.department !== undefined &&
      !isCategoryCompatible(options.category, intent.department, intent.department);

    const passesTaxonomyAndDept = (p: CatalogProduct): boolean => {
      if (
        options.category !== undefined &&
        !isCategoryCompatible(options.category, p.category, p.taxonomy?.category)
      ) {
        return false;
      }
      if (!explicitCategoryContradictsIntent && !validateRecommendation(p, intent).allowed) {
        return false;
      }
      return true;
    };

    const eligibleFields = eligibleProducts
      .filter(passesTaxonomyAndDept)
      .map(extractProductFields);

    const phrases = Array.from(
      new Set([cleanQuery, contentTokens.join(' ')].filter(Boolean))
    );

    let resolvedTier: WaterfallTier = 'empty';
    let rankedCandidates: Array<{ product: CatalogProduct; score: number }> = [];
    let rawVectorTop: Array<{ id: string; distance: number }> | undefined;
    let bestDistance: number | null = null;
    let effectiveCeiling: number | null = null;

    // ------------------------------------------------------------------
    // Tier 1A — Sub-tier 1: Exact / Phrase Match (0 ms ONNX)
    // ------------------------------------------------------------------
    if (phrases.length > 0 && eligibleFields.length > 0) {
      const exactHits: Array<{ pf: ProductFields; score: number }> = [];
      const phraseHits: Array<{ pf: ProductFields; score: number }> = [];

      for (const pf of eligibleFields) {
        const res = scorePhraseMatch(pf, phrases);
        if (res.exact) {
          exactHits.push({ pf, score: res.score });
        } else if (res.phrase) {
          phraseHits.push({ pf, score: res.score });
        }
      }

      if (exactHits.length > 0) {
        const exactSubcats = new Set(exactHits.map((h) => h.pf.product.subcategory));
        const sameSubcatPhrases = phraseHits.filter((h) =>
          exactSubcats.has(h.pf.product.subcategory)
        );
        rankedCandidates = [...exactHits, ...sameSubcatPhrases]
          .map((h) => ({ product: h.pf.product, score: h.score }))
          .sort((a, b) => {
            if (b.score !== a.score) return b.score - a.score;
            if ((b.product.rating || 0) !== (a.product.rating || 0)) {
              return (b.product.rating || 0) - (a.product.rating || 0);
            }
            return a.product.id.localeCompare(b.product.id);
          });
        resolvedTier = 'tier1a_phrase';
      } else if (phraseHits.length > 0) {
        rankedCandidates = phraseHits
          .map((h) => ({ product: h.pf.product, score: h.score }))
          .sort((a, b) => {
            if (b.score !== a.score) return b.score - a.score;
            if ((b.product.rating || 0) !== (a.product.rating || 0)) {
              return (b.product.rating || 0) - (a.product.rating || 0);
            }
            return a.product.id.localeCompare(b.product.id);
          });
        resolvedTier = 'tier1a_phrase';
      }
    }

    // ------------------------------------------------------------------
    // Tier 1A — Sub-tier 2: Strict All-Token Lexical Match (AND, 0 ms ONNX)
    // ------------------------------------------------------------------
    if (rankedCandidates.length === 0 && contentTokens.length > 0 && eligibleFields.length > 0) {
      const andHits: Array<{ product: CatalogProduct; score: number }> = [];
      for (const pf of eligibleFields) {
        const s = matchesAllTokensStrict(pf, contentTokens);
        if (s > 0) {
          andHits.push({ product: pf.product, score: s });
        }
      }
      if (andHits.length > 0) {
        andHits.sort((a, b) => {
          if (b.score !== a.score) return b.score - a.score;
          if ((b.product.rating || 0) !== (a.product.rating || 0)) {
            return (b.product.rating || 0) - (a.product.rating || 0);
          }
          return a.product.id.localeCompare(b.product.id);
        });
        rankedCandidates = andHits;
        resolvedTier = 'tier1a_and';
      }
    }

    // ------------------------------------------------------------------
    // Tier 1B — Per-Word Damerau-Levenshtein Fuzzy Match (0 ms ONNX, 0 extra SQL)
    // ------------------------------------------------------------------
    if (
      rankedCandidates.length === 0 &&
      contentTokens.length > 0 &&
      eligibleFields.length > 0
    ) {
      const dlHits: Array<{ product: CatalogProduct; score: number }> = [];
      for (const pf of eligibleFields) {
        const score = scorePerWordDamerau(pf, contentTokens, this.waterfallConfig);
        if (score > 0) {
          dlHits.push({ product: pf.product, score });
        }
      }
      if (dlHits.length > 0) {
        dlHits.sort((a, b) => {
          if (b.score !== a.score) return b.score - a.score;
          if ((b.product.rating || 0) !== (a.product.rating || 0)) {
            return (b.product.rating || 0) - (a.product.rating || 0);
          }
          return a.product.id.localeCompare(b.product.id);
        });
        rankedCandidates = dlHits;
        resolvedTier = 'tier1b_fuzzy';
      }
    }

    // ------------------------------------------------------------------
    // Tier 2 — Thresholded Semantic Vector Fallback (pgvector + ONNX)
    // ------------------------------------------------------------------
    if (rankedCandidates.length === 0 && this.embeddingAdapter && eligibleProducts.length > 0) {
      const embRes = await this.getOrComputeQueryEmbedding(cleanQuery || rawQ);
      embedMs += embRes.ms;

      if (embRes.vec) {
        const tVec0 = performance.now();
        try {
          const vecLiteral = toVectorLiteral(embRes.vec);
          const iterativeScan = await this.checkIterativeScanSupport();
          const vecLimit = this.waterfallConfig.vectorCandidateLimit;

          const runVecQuery = async (tx: any) => {
            if (iterativeScan) {
              await tx`SET LOCAL hnsw.iterative_scan = 'relaxed_order'`;
            }
            return tx`
              SELECT id, name, brand, category, subcategory, pack, price_inr, stock_qty,
                     in_stock, rating, diet, fractional, aliases, tags, attributes, taxonomy,
                     (embedding <=> ${vecLiteral}::vector) AS vec_distance
              FROM products
              WHERE embedding IS NOT NULL
                AND (${!filters.inStockOnly} OR in_stock = true)
                AND (${!filters.hasPriceFilter} OR price_inr <= ${filters.maxPriceVal})
                AND (${filters.effectiveDiet !== 'veg'} OR diet <> 'non_veg')
                AND (${filters.effectiveDiet !== 'non_veg'} OR diet = 'non_veg')
                AND (${!filters.hasBrandFilter} OR lower(brand) = ${filters.brandTarget})
                AND (${!filters.hasCategoryFilter} OR (
                  lower(category) = ${filters.catTarget}
                  OR lower(coalesce(taxonomy->>'category', '')) = ${filters.catTarget}
                  OR (${filters.isGroceriesUmbrella} AND (lower(category) = 'groceries' OR coalesce(taxonomy->>'category', '') NOT IN ('personal_care', 'household', 'electronics', 'gifts')))
                  OR (${filters.isStaplesUmbrella} AND (lower(category) = ANY(${STAPLE_CATS}) OR lower(coalesce(taxonomy->>'category', '')) = ANY(${STAPLE_CATS})))
                ))
              ORDER BY embedding <=> ${vecLiteral}::vector ASC
              LIMIT ${vecLimit}
            `;
          };

          const rawVecRows =
            typeof this.conn.sql.begin === 'function'
              ? await this.conn.sql.begin(runVecQuery)
              : await runVecQuery(this.conn.sql);

          const eligibleVec = rawVecRows
            .map((row: any) => ({
              product: rowToCatalogProduct(row),
              distance: Number(row.vec_distance)
            }))
            .filter((v: any) => Number.isFinite(v.distance) && passesTaxonomyAndDept(v.product));

          rawVectorTop = eligibleVec.slice(0, 3).map((v: any) => ({
            id: v.product.id,
            distance: v.distance
          }));

          if (eligibleVec.length > 0) {
            bestDistance = eligibleVec[0].distance;
            effectiveCeiling = Math.min(
              this.waterfallConfig.cosineMaxDistance,
              bestDistance! + this.waterfallConfig.cosineElbowDelta
            );

            const surviving = eligibleVec
              .filter(
                (v: any) =>
                  v.distance <= this.waterfallConfig.cosineMaxDistance &&
                  v.distance <= effectiveCeiling!
              )
              .map((v: any) => ({
                product: v.product,
                score: 1 - v.distance
              }));

            if (surviving.length > 0) {
              rankedCandidates = surviving;
              resolvedTier = 'tier2_vector';
            }
          }
        } catch (err: any) {
          console.warn(`[PostgresCatalog] Tier 2 vector skipped: ${err?.message || err}`);
        } finally {
          sqlMs += performance.now() - tVec0;
        }
      }
    }

    // ------------------------------------------------------------------
    // Stage 3: Sort strictly after cutoff, then slice limit
    // ------------------------------------------------------------------
    const topRelevanceMatch = rankedCandidates[0]?.product ?? null;
    const isExplicitSort = Boolean(options.sort_by && options.sort_by !== 'relevance');
    const orderedProducts = isExplicitSort
      ? sortSearchMatches(
          rankedCandidates.map((r) => r.product),
          options.sort_by,
          this
        )
      : rankedCandidates.map((r) => r.product);
    const matches = orderedProducts.slice(0, limit);

    this.recordTrace({
      query: rawQ,
      cleanQuery,
      contentTokens,
      tier: matches.length > 0 ? resolvedTier : 'empty',
      embedMs,
      sqlMs,
      returnedCount: matches.length,
      ...(rawVectorTop ? { rawVectorTop, bestDistance, effectiveCeiling } : {})
    });

    if (matches.length === 0 && rawQ) {
      const ignoredFilters: string[] = [];
      if (options.category !== undefined) ignoredFilters.push('category');
      if (options.department !== undefined) ignoredFilters.push('department');
      if (options.product_type !== undefined) ignoredFilters.push('product_type');
      if (options.intended_use !== undefined) ignoredFilters.push('intended_use');
      if (options.brand_preference !== undefined) ignoredFilters.push('brand');

      if (ignoredFilters.length > 0) {
        const fallbackRes = await this.searchAsync(rawQ, {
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

    if (topRelevanceMatch && !topRelevanceMatch.in_stock) {
      result.requested_item_unavailable = {
        id: topRelevanceMatch.id,
        name: topRelevanceMatch.name
      };
      result.suggested_alternatives = this.getAll()
        .filter(
          (p) =>
            p.id !== topRelevanceMatch.id &&
            p.in_stock &&
            p.subcategory === topRelevanceMatch.subcategory
        )
        .sort(
          (a, b) =>
            Math.abs(a.price_inr - topRelevanceMatch.price_inr) -
            Math.abs(b.price_inr - topRelevanceMatch.price_inr)
        )
        .slice(0, 3);
    }

    return result;
  }

  public async listProducts(query: ProductListQuery = {}): Promise<{
    items: CatalogProduct[];
    total: number;
    page: number;
    pageSize: number;
  }> {
    const page = Math.max(1, query.page ?? 1);
    const pageSize = Math.min(100, Math.max(1, query.pageSize ?? 24));
    const offset = (page - 1) * pageSize;

    const qTrim = (query.q || '').trim();
    const catTrim = (query.category || '').trim();
    const dietTrim = (query.diet || '').trim();
    const inStockOnly = Boolean(query.inStockOnly);
    const maxPrice = query.maxPrice;

    const rows = await this.conn.sql`
      SELECT id, name, brand, category, subcategory, pack, price_inr, stock_qty,
             in_stock, rating, diet, fractional, aliases, tags, attributes, taxonomy,
             count(*) OVER() AS total_count
      FROM products
      WHERE (${qTrim === ''} OR name ILIKE ${`%${qTrim}%`} OR brand ILIKE ${`%${qTrim}%`} OR category ILIKE ${`%${qTrim}%`})
        AND (${catTrim === ''} OR category = ${catTrim})
        AND (${dietTrim === ''} OR diet = ${dietTrim})
        AND (${!inStockOnly} OR in_stock = true)
        AND (${maxPrice === undefined} OR price_inr <= ${maxPrice ?? 0})
      ORDER BY rating DESC, id ASC
      LIMIT ${pageSize} OFFSET ${offset}
    `;

    const total = rows.length > 0 ? Number((rows[0] as any).total_count) : 0;
    return {
      items: rows.map(rowToCatalogProduct),
      total,
      page,
      pageSize
    };
  }

  public async placeOrderTransaction(params: {
    sessionId: string;
    userId?: string | null;
    state: ShoppingState;
    idempotencyKey: string;
    confirmationId?: string;
  }): Promise<{ toolResult: ToolResult; orderId?: string }> {
    const { sessionId, userId, state, idempotencyKey, confirmationId } = params;
    const guard = checkOrderGuard(state, confirmationId, this);
    if (!guard.allowed) {
      return {
        toolResult: buildToolRejection({
          error_code: guard.error_code || 'CONFIRMATION_REQUIRED',
          message: guard.message || 'Order guard check failed.',
          details: { guard_violation: guard.guard_violation },
          suggested_next_action: guard.suggested_next_action || 'REQUEST_CONFIRMATION',
          confirmed_cart_state: guard.confirmed_cart_state || buildConfirmedCartState(state, this)
        })
      };
    }

    const cartEntries = Object.entries(state.cart).filter(([, qty]) => qty > 0);
    const productIds = cartEntries.map(([pid]) => pid);
    const computedHash = computeCartHash(state.cart);
    const orderId = `ORD-${Date.now()}-${computedHash.slice(0, 6).toUpperCase()}`;

    return await this.conn.sql.begin(async (tx) => {
      const existing = await tx`
        SELECT id, total_inr FROM orders WHERE idempotency_key = ${idempotencyKey} LIMIT 1
      `;
      if (existing.length > 0) {
        return {
          orderId: String(existing[0].id),
          toolResult: buildToolSuccess(
            {
              message: 'Order already placed.',
              order_total_inr: Number(existing[0].total_inr),
              order_event: { id: String(existing[0].id), total: Number(existing[0].total_inr) }
            },
            buildConfirmedCartState(state, this)
          )
        };
      }

      const lockedRows = await tx<any[]>`
        SELECT id, name, price_inr, stock_qty, in_stock, fractional
        FROM products
        WHERE id = ANY(${productIds})
        FOR UPDATE
      `;
      const rowMap = new Map<string, any>(lockedRows.map((r: any) => [String(r.id), r]));

      let totalInr = 0;
      const lines: Array<{ product_id: string; name: string; qty: number; unit_price: number; line_total: number }> = [];
      for (const [pid, qty] of cartEntries) {
        const row = rowMap.get(pid);
        const needed = row?.fractional ? Math.max(1, Math.ceil(qty)) : Math.round(qty);
        if (!row || !row.in_stock || Number(row.stock_qty) < needed) {
          return {
            toolResult: buildToolRejection({
              error_code: 'OUT_OF_STOCK',
              message: `Insufficient stock for ${row?.name || pid}.`,
              details: { product_id: pid },
              suggested_next_action: 'SEARCH_SUBSTITUTES',
              confirmed_cart_state: buildConfirmedCartState(state, this)
            })
          };
        }
        const unitPrice = Number(row.price_inr);
        const lineTotal = Math.round(unitPrice * qty * 100) / 100;
        totalInr = Math.round((totalInr + lineTotal) * 100) / 100;
        lines.push({ product_id: pid, name: String(row.name), qty, unit_price: unitPrice, line_total: lineTotal });
      }

      for (const [pid, qty] of cartEntries) {
        const row = rowMap.get(pid);
        const needed = row?.fractional ? Math.max(1, Math.ceil(qty)) : Math.round(qty);
        await tx`
          UPDATE products
          SET stock_qty = stock_qty - ${needed},
              in_stock = (stock_qty - ${needed}) > 0,
              updated_at = now()
          WHERE id = ${pid}
        `;
      }

      await tx`
        INSERT INTO orders (id, session_id, user_id, total_inr, status, idempotency_key)
        VALUES (${orderId}, ${sessionId}::uuid, ${userId ?? null}, ${totalInr}, 'placed', ${idempotencyKey})
      `;
      for (const line of lines) {
        await tx`
          INSERT INTO order_items (order_id, product_id, product_name, quantity, unit_price_inr, line_total_inr)
          VALUES (${orderId}, ${line.product_id}, ${line.name}, ${line.qty}, ${line.unit_price}, ${line.line_total})
        `;
      }

      state.order_placed = true;
      state.order_total = totalInr;
      state.pending_order = null;
      state.confirmation_turn_index = null;
      state.cart = {};
      state.cart_unit_prices = {};

      return {
        orderId,
        toolResult: buildToolSuccess(
          {
            message: 'Order placed successfully!',
            order_total_inr: totalInr,
            order_event: { id: orderId, items: lines, total: totalInr }
          },
          buildConfirmedCartState(state, this)
        )
      };
    });
  }
}
