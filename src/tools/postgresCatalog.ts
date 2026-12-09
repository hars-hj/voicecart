import { DbConnection } from '../db/client';
import { EmbeddingAdapter } from '../adapters/embedding/types';
import { CatalogProduct, CartLine, ShoppingState, ToolResult } from '../types';
import { normalizeText } from '../util/text';
import { Catalog, SearchOptions, SearchResult, sortSearchMatches } from './catalog';
import {
  buildConfirmedCartState,
  buildToolRejection,
  buildToolSuccess
} from './toolResponse';
import { extractShoppingIntent, getProductTaxonomy, isCategoryCompatible, validateRecommendation } from './taxonomy';
import { checkOrderGuard, computeCartHash } from './guards';

export interface ProductListQuery {
  q?: string;
  category?: string;
  department?: string;
  diet?: string;
  inStockOnly?: boolean;
  maxPrice?: number;
  page?: number;
  pageSize?: number;
}

export interface OrderTransactionResult {
  toolResult: ToolResult;
  orderId?: string;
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

/**
 * Postgres-backed catalog implementing Hybrid Search (tsvector + pg_trgm + pgvector HNSW via RRF),
 * query embedding caching, and ACID stock-decrementing order transactions.
 */
export class PostgresCatalog extends Catalog {
  private readonly conn: DbConnection;
  private readonly embeddingAdapter: EmbeddingAdapter | null;

  constructor(conn: DbConnection, embeddingAdapter: EmbeddingAdapter | null = null) {
    super('__nonexistent_skip_json_load__');
    this.conn = conn;
    this.embeddingAdapter = embeddingAdapter;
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
    return products.length;
  }

  private async getOrComputeQueryEmbedding(rawQuery: string): Promise<number[] | null> {
    if (!this.embeddingAdapter) return null;
    const norm = normalizeText(rawQuery);
    if (!norm) return null;

    try {
      const cached = await this.conn.sql<{ embedding: string | number[] }[]>`
        SELECT embedding::text AS embedding
        FROM query_embedding_cache
        WHERE normalized_query = ${norm}
        LIMIT 1
      `;
      if (cached.length > 0 && cached[0].embedding) {
        const raw = cached[0].embedding;
        if (Array.isArray(raw)) return raw.map(Number);
        const parsed = String(raw)
          .trim()
          .replace(/^\[|\]$/g, '')
          .split(',')
          .map((s) => Number(s.trim()))
          .filter((n) => Number.isFinite(n));
        if (parsed.length === this.embeddingAdapter.dimensions) {
          return parsed;
        }
      }
    } catch {
      // Cache lookup failure should not fail search
    }

    try {
      const vec = await this.embeddingAdapter.embedQuery(rawQuery);
      if (!vec || vec.length !== this.embeddingAdapter.dimensions) {
        return null;
      }
      const vecLiteral = toVectorLiteral(vec);
      await this.conn.sql`
        INSERT INTO query_embedding_cache (normalized_query, embedding, updated_at)
        VALUES (${norm}, ${vecLiteral}::vector, now())
        ON CONFLICT (normalized_query) DO UPDATE
        SET embedding = EXCLUDED.embedding, updated_at = now()
      `.catch(() => {});
      return vec;
    } catch (err: any) {
      console.warn(`[PostgresCatalog] Embedding fallback to lexical search: ${err?.message || err}`);
      return null;
    }
  }

  public override async searchAsync(query: string, options: SearchOptions = {}): Promise<SearchResult> {
    const rawQ = (query || '').trim();
    const limit = options.limit ?? 5;
    if (!rawQ) {
      return this.search(query, options);
    }

    const effectiveDiet =
      options.diet === 'veg' || options.diet === 'non_veg' ? options.diet : undefined;

    // Run deterministic in-memory exact/taxonomy scoring alongside SQL hybrid RRF candidates
    const lexicalFallback = this.search(query, { ...options, diet: effectiveDiet, limit: Math.max(limit * 3, 15) });
    const intent = extractShoppingIntent(rawQ, {
      department: options.department,
      category: options.category,
      product_type: options.product_type,
      intended_use: options.intended_use,
      diet: effectiveDiet as any,
      max_price: options.max_price,
      brand_preference: options.brand_preference
    });

    const normQ = normalizeText(rawQ);
    const rrfScores = new Map<string, { score: number; product: CatalogProduct; isExact: boolean }>();

    // Seed exact/high-confidence lexical matches from taxonomy-aware matcher
    lexicalFallback.products.forEach((p, idx) => {
      const nameNorm = normalizeText(p.name);
      const isExact =
        nameNorm === normQ ||
        (p.aliases || []).some((a) => normalizeText(a) === normQ);
      const boost = isExact ? 5.0 : 0.0;
      rrfScores.set(p.id, {
        score: boost + 1.0 / (60 + idx + 1),
        product: p,
        isExact
      });
    });

    // SQL lexical + pg_trgm rank
    try {
      const lexRows = await this.conn.sql`
        SELECT id, name, brand, category, subcategory, pack, price_inr, stock_qty,
               in_stock, rating, diet, fractional, aliases, tags, attributes, taxonomy,
               (
                 coalesce(ts_rank_cd(search_tsv, websearch_to_tsquery('english', ${rawQ})), 0) * 2.0 +
                 similarity(name, ${rawQ})
               ) AS lex_score
        FROM products
        WHERE (
          search_tsv @@ websearch_to_tsquery('english', ${rawQ})
          OR similarity(name, ${rawQ}) >= 0.18
          OR name ILIKE ${`%${rawQ}%`}
        )
        ORDER BY lex_score DESC, rating DESC
        LIMIT 30
      `;

      lexRows.forEach((row: any, idx: number) => {
        const prod = rowToCatalogProduct(row);
        const existing = rrfScores.get(prod.id);
        const contrib = 1.0 / (60 + idx + 1);
        if (existing) {
          existing.score += contrib;
        } else {
          rrfScores.set(prod.id, { score: contrib, product: prod, isExact: false });
        }
      });
    } catch (err: any) {
      console.warn(`[PostgresCatalog] SQL lexical search fallback: ${err?.message || err}`);
    }

    // Vector HNSW cosine search via EmbeddingGemma 2 (256d)
    const queryVec = await this.getOrComputeQueryEmbedding(rawQ);
    if (queryVec) {
      try {
        const vecLiteral = toVectorLiteral(queryVec);
        const vecRows = await this.conn.sql`
          SELECT id, name, brand, category, subcategory, pack, price_inr, stock_qty,
                 in_stock, rating, diet, fractional, aliases, tags, attributes, taxonomy
          FROM products
          WHERE embedding IS NOT NULL
          ORDER BY embedding <=> ${vecLiteral}::vector ASC
          LIMIT 30
        `;

        vecRows.forEach((row: any, idx: number) => {
          const prod = rowToCatalogProduct(row);
          const existing = rrfScores.get(prod.id);
          const contrib = 1.0 / (60 + idx + 1);
          if (existing) {
            existing.score += contrib;
          } else {
            rrfScores.set(prod.id, { score: contrib, product: prod, isExact: false });
          }
        });
      } catch (err: any) {
        console.warn(`[PostgresCatalog] Vector search skipped: ${err?.message || err}`);
      }
    }

    const filteredOutOfStock: string[] = [];
    const ranked: Array<{ score: number; product: CatalogProduct }> = [];

    for (const entry of rrfScores.values()) {
      const p = entry.product;
      const taxCheck = validateRecommendation(p, intent);
      if (!taxCheck.allowed) continue;

      if (
        options.filter_by_price === true &&
        options.max_price !== undefined &&
        options.max_price > 0 &&
        p.price_inr > options.max_price
      ) {
        continue;
      }
      if (effectiveDiet !== undefined && p.diet !== effectiveDiet) continue;
      if (
        options.category !== undefined &&
        !isCategoryCompatible(options.category, p.category, p.taxonomy?.category)
      ) {
        continue;
      }

      if (options.in_stock_only && !p.in_stock && !entry.isExact) {
        filteredOutOfStock.push(p.name);
        continue;
      }

      let finalScore = entry.score;
      if (
        options.brand_preference &&
        p.brand.toLowerCase() === options.brand_preference.toLowerCase()
      ) {
        finalScore += 2.0;
      }

      ranked.push({ score: finalScore, product: p });
    }

    ranked.sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score;
      if (b.product.rating !== a.product.rating) return b.product.rating - a.product.rating;
      return a.product.id.localeCompare(b.product.id);
    });

    const orderedProducts =
      options.sort_by && options.sort_by !== 'relevance'
        ? sortSearchMatches(
            ranked.map((r) => r.product),
            options.sort_by,
            this
          )
        : ranked.map((r) => r.product);

    const matches = orderedProducts.slice(0, limit);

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

    if (filteredOutOfStock.length > 0) {
      result.filtered_out_of_stock = filteredOutOfStock;
    }

    if (matches.length > 0 && !matches[0].in_stock) {
      const topOos = matches[0];
      result.requested_item_unavailable = {
        id: topOos.id,
        name: topOos.name
      };
      result.suggested_alternatives = this.getAll()
        .filter((p) => p.id !== topOos.id && p.in_stock && p.subcategory === topOos.subcategory)
        .sort((a, b) => Math.abs(a.price_inr - topOos.price_inr) - Math.abs(b.price_inr - topOos.price_inr))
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

  /**
   * Executes an ACID stock-checked, idempotent order placement inside a Postgres transaction.
   */
  public async placeOrderTransaction(params: {
    sessionId: string;
    userId?: string | null;
    state: ShoppingState;
    idempotencyKey: string;
    confirmationId?: string;
  }): Promise<OrderTransactionResult> {
    const { sessionId, userId = null, state, idempotencyKey, confirmationId } = params;

    const check = checkOrderGuard(state, confirmationId, this);
    if (!check.allowed) {
      return {
        toolResult: buildToolRejection({
          error_code: check.error_code || 'CONFIRMATION_REQUIRED',
          message: check.message || 'Order guard check failed.',
          details: { guard_violation: check.guard_violation },
          suggested_next_action: check.suggested_next_action || 'REQUEST_CONFIRMATION',
          confirmed_cart_state: check.confirmed_cart_state || buildConfirmedCartState(state, this)
        })
      };
    }

    const activeIds = Object.keys(state.cart)
      .filter((k) => state.cart[k] > 0)
      .sort();

    if (activeIds.length === 0) {
      return {
        toolResult: buildToolRejection({
          error_code: 'EMPTY_CART',
          message: 'Cannot place an order with an empty cart.',
          details: { guard_violation: 'empty_cart' },
          suggested_next_action: 'ASK_CLARIFICATION',
          confirmed_cart_state: buildConfirmedCartState(state, this)
        })
      };
    }

    return await this.conn.sql.begin(async (tx) => {
      // 1. Idempotency check
      const existing = await tx<{ id: string; total_inr: number }[]>`
        SELECT id, total_inr FROM orders WHERE idempotency_key = ${idempotencyKey} LIMIT 1
      `;
      if (existing.length > 0) {
        const existingItems = await tx`
          SELECT product_id, product_name, quantity, unit_price_inr, line_total_inr
          FROM order_items
          WHERE order_id = ${existing[0].id}
        `;
        const mappedItems: CartLine[] = existingItems.map((it: any) => ({
          product_id: String(it.product_id),
          name: String(it.product_name),
          qty: Number(it.quantity),
          unit_price: Number(it.unit_price_inr),
          line_total: Number(it.line_total_inr)
        }));
        return {
          orderId: existing[0].id,
          toolResult: buildToolSuccess(
            {
              message: 'Order already placed.',
              order_total_inr: Number(existing[0].total_inr),
              order_event: {
                id: existing[0].id,
                items: mappedItems,
                total: Number(existing[0].total_inr)
              }
            },
            buildConfirmedCartState(state, this)
          )
        };
      }

      // 2. Lock product rows in sorted product_id order to prevent deadlocks
      const lockedProducts = await tx<any[]>`
        SELECT id, name, price_inr, stock_qty, in_stock, fractional
        FROM products
        WHERE id = ANY(${activeIds})
        ORDER BY id ASC
        FOR UPDATE
      `;

      const byId = new Map(lockedProducts.map((p: any) => [String(p.id), p]));
      const orderedItems: CartLine[] = [];
      let authoritativeTotal = 0;

      for (const pid of activeIds) {
        const qty = state.cart[pid];
        const prod = byId.get(pid);
        if (!prod) {
          return {
            toolResult: buildToolRejection({
              error_code: 'PRODUCT_NOT_FOUND',
              message: `Product '${pid}' is no longer available.`,
              details: { product_id: pid },
              suggested_next_action: 'SEARCH_SUBSTITUTES',
              confirmed_cart_state: buildConfirmedCartState(state, this)
            })
          };
        }

        const deductUnits = prod.fractional ? Math.max(1, Math.ceil(qty)) : Math.round(qty);
        if (!prod.in_stock || Number(prod.stock_qty) < deductUnits) {
          return {
            toolResult: buildToolRejection({
              error_code: 'OUT_OF_STOCK',
              message: `Insufficient stock for '${prod.name}'. Available: ${prod.stock_qty}, requested: ${qty}.`,
              details: {
                product_id: pid,
                name: prod.name,
                requested_quantity: qty,
                available_stock: Number(prod.stock_qty)
              },
              suggested_next_action: 'SEARCH_SUBSTITUTES',
              confirmed_cart_state: buildConfirmedCartState(state, this)
            })
          };
        }

        const unitPrice = Number(prod.price_inr);
        const lineTotal = Math.round(unitPrice * qty * 100) / 100;
        authoritativeTotal = Math.round((authoritativeTotal + lineTotal) * 100) / 100;

        orderedItems.push({
          product_id: pid,
          name: String(prod.name),
          qty,
          unit_price: unitPrice,
          line_total: lineTotal
        });
      }

      // 3. Decrement stock atomically
      for (const pid of activeIds) {
        const prod = byId.get(pid)!;
        const qty = state.cart[pid];
        const deductUnits = prod.fractional ? Math.max(1, Math.ceil(qty)) : Math.round(qty);
        const newStock = Math.max(0, Number(prod.stock_qty) - deductUnits);
        const stillInStock = newStock > 0;

        await tx`
          UPDATE products
          SET stock_qty = ${newStock}, in_stock = ${stillInStock}, updated_at = now()
          WHERE id = ${pid}
        `;

        // Sync in-memory snapshot copy
        const cachedProd = this.getById(pid);
        if (cachedProd) {
          cachedProd.in_stock = stillInStock;
          cachedProd.attributes = { ...cachedProd.attributes, stock_qty: newStock };
        }
      }

      const orderId = `ORD-${Date.now()}-${Math.random().toString(36).slice(2, 6).toUpperCase()}`;
      const cartHash = computeCartHash(state.cart);

      await tx`
        INSERT INTO orders (id, session_id, user_id, idempotency_key, cart_hash, total_inr, status)
        VALUES (${orderId}, ${sessionId}::uuid, ${userId ? `${userId}` : null}::uuid, ${idempotencyKey}, ${cartHash}, ${authoritativeTotal}, 'placed')
      `;

      for (const line of orderedItems) {
        await tx`
          INSERT INTO order_items (order_id, product_id, product_name, quantity, unit_price_inr, line_total_inr)
          VALUES (${orderId}, ${line.product_id}, ${line.name}, ${line.qty}, ${line.unit_price}, ${line.line_total})
        `;
      }

      await tx`DELETE FROM cart_items WHERE session_id = ${sessionId}::uuid`;

      state.order_placed = true;
      state.order_total = authoritativeTotal;
      state.pending_order = null;
      state.confirmation_turn_index = null;
      state.cart = {};
      state.cart_unit_prices = {};

      return {
        orderId,
        toolResult: buildToolSuccess(
          {
            message: 'Order placed successfully!',
            order_total_inr: authoritativeTotal,
            order_event: {
              id: orderId,
              items: orderedItems,
              total: authoritativeTotal
            }
          },
          buildConfirmedCartState(state, this)
        )
      };
    });
  }
}
