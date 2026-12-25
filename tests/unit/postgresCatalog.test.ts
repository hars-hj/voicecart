import fs from 'fs';
import path from 'path';
import { describe, it, expect } from 'vitest';
import {
  damerauLevenshtein,
  PostgresCatalog
} from '../../src/tools/postgresCatalog';
import { CatalogProduct } from '../../src/types';
import { EmbeddingAdapter } from '../../src/adapters/embedding/types';

function loadRealCatalog(): CatalogProduct[] {
  return JSON.parse(
    fs.readFileSync(path.resolve(process.cwd(), 'data/catalog.json'), 'utf-8')
  );
}

function createMockDb(options: {
  products: CatalogProduct[];
  vecRows?: Array<CatalogProduct & { vec_distance: number }>;
  pgvectorVersion?: string;
}) {
  const execSql = async (strings: TemplateStringsArray, ..._values: any[]) => {
    const text = strings.join(' ');
    if (text.includes('pg_extension')) {
      return [{ extversion: options.pgvectorVersion ?? '0.8.7' }];
    }
    if (text.includes('SET LOCAL hnsw.iterative_scan')) {
      return [];
    }
    if (text.includes('query_embedding_cache')) {
      return [];
    }
    if (text.includes('embedding <=>')) {
      return (options.vecRows ?? []).map((p) => ({ ...p, stock_qty: p.in_stock ? 10 : 0 }));
    }
    if (text.includes('FROM products')) {
      const inStockOnly = _values[0] === false;
      return options.products
        .filter((p) => !inStockOnly || p.in_stock)
        .map((p) => ({ ...p, stock_qty: p.in_stock ? 10 : 0 }));
    }
    return [];
  };

  const sql: any = Object.assign(execSql, {
    begin: async (fn: (tx: any) => Promise<any>) => fn(execSql)
  });
  return { sql } as any;
}

function createSpyEmbedder(): EmbeddingAdapter & { calls: number } {
  const embedder = {
    name: 'spy-embed',
    dimensions: 4,
    calls: 0,
    async embedQuery() {
      embedder.calls++;
      return [0.1, 0.2, 0.3, 0.4];
    },
    async embedDocuments() {
      return [];
    }
  };
  return embedder;
}

describe('PostgresCatalog (Waterfall + Damerau-Levenshtein)', () => {
  it('computes optimal string alignment (Damerau-Levenshtein) with adjacent transposition cost 1', () => {
    expect(damerauLevenshtein('toamto', 'tomato')).toBe(1);
    expect(damerauLevenshtein('onians', 'onions')).toBe(1);
    expect(damerauLevenshtein('dtergent', 'detergent')).toBe(1);
    expect(damerauLevenshtein('powdr', 'powder')).toBe(1);
    expect(damerauLevenshtein('bataata', 'batata')).toBe(1);
    expect(damerauLevenshtein('paneer', 'pantry')).toBe(3);
  });

  it('resolves single, multi-word, transposition, and alias typos in Tier 1B with zero embedding calls', async () => {
    const products = loadRealCatalog();
    const embedder = createSpyEmbedder();
    const catalog = new PostgresCatalog(createMockDb({ products }), embedder);
    catalog.setProducts(products);

    expect((await catalog.searchAsync('onians', { limit: 5 })).products.map((p) => p.id)).toEqual(['P025']);
    expect((await catalog.searchAsync('toamto', { limit: 5 })).products.map((p) => p.id)).toEqual(['P026']);
    expect((await catalog.searchAsync('tomatos', { limit: 5 })).products.map((p) => p.id)).toEqual(['P026']);
    expect((await catalog.searchAsync('bataata', { limit: 5 })).products.map((p) => p.id)).toEqual(['P059']);
    expect((await catalog.searchAsync('dtergent powdr', { limit: 5 })).products[0].id).toBe('P073');
    expect((await catalog.searchAsync('sunflwer oil', { limit: 5 })).products.map((p) => p.id)).toContain('P009');
    expect((await catalog.searchAsync('blutooth speker', { limit: 5 })).products.map((p) => p.id)).toContain('P099');

    expect(embedder.calls).toBe(0);
    expect(catalog.stats.tierCounts.tier1b_fuzzy).toBe(7);
  });

  it('blocks short 1-edit OOD traps (malt/silk) and multi-word/prefix false positives (paneer)', async () => {
    const products = loadRealCatalog();
    const embedder = createSpyEmbedder();
    const catalog = new PostgresCatalog(
      createMockDb({ products, vecRows: [] }),
      embedder
    );
    catalog.setProducts(products);

    expect((await catalog.searchAsync('malt', { limit: 5 })).products).toEqual([]);
    expect((await catalog.searchAsync('silk', { limit: 5 })).products).toEqual([]);
    expect((await catalog.searchAsync('paneer', { limit: 5 })).products).toEqual([]);

    expect(catalog.stats.tierCounts.tier1b_fuzzy).toBe(0);
    expect(catalog.stats.tierCounts.empty).toBe(3);
  });

  it('supports fuzzyRequireSameFirstChar even if fuzzyMinWordLen is lowered to 4', async () => {
    const products = loadRealCatalog();
    const embedder = createSpyEmbedder();
    const catalog = new PostgresCatalog(
      createMockDb({ products, vecRows: [] }),
      embedder,
      { fuzzyMinWordLen: 4, fuzzyRequireSameFirstChar: true }
    );
    catalog.setProducts(products);

    expect((await catalog.searchAsync('malt', { limit: 5 })).products).toEqual([]);
    expect((await catalog.searchAsync('silk', { limit: 5 })).products).toEqual([]);
    expect((await catalog.searchAsync('onians', { limit: 5 })).products.map((p) => p.id)).toEqual(['P025']);
  });

  it('falls back to Tier 2 vector with both COSINE_MAX_DISTANCE and COSINE_ELBOW_DELTA', async () => {
    const products = loadRealCatalog();
    const byId = (id: string) => products.find((p) => p.id === id)!;
    const embedder = createSpyEmbedder();

    const catalog = new PostgresCatalog(
      createMockDb({
        products,
        vecRows: [
          { ...byId('P071'), vec_distance: 0.16 },
          { ...byId('P072'), vec_distance: 0.22 },
          { ...byId('P070'), vec_distance: 0.25 }
        ]
      }),
      embedder,
      { cosineMaxDistance: 0.26, cosineElbowDelta: 0.08 }
    );
    catalog.setProducts(products);

    const sem = await catalog.searchAsync('something to clean my teeth', { limit: 5 });
    expect(sem.products.map((p) => p.id)).toEqual(['P071', 'P072']);
    expect(embedder.calls).toBe(1);
    expect(catalog.stats.tierCounts.tier2_vector).toBe(1);
  });

  it('trusts explicit caller category when inferred intent contradicts it (soap + household)', async () => {
    const products = loadRealCatalog();
    const embedder = createSpyEmbedder();
    const catalog = new PostgresCatalog(createMockDb({ products }), embedder);
    catalog.setProducts(products);

    const res = await catalog.searchAsync('soap', { category: 'household', limit: 5 });
    expect(res.products.map((p) => p.id)).toEqual(['P076']);
    expect(res.filter_fallback).toBeUndefined();
    expect(embedder.calls).toBe(0);
  });

  it('keeps dal + price_asc free of Sandalwood Soap, Dalda, and cheap vector noise', async () => {
    const products = loadRealCatalog();
    const embedder = createSpyEmbedder();
    const catalog = new PostgresCatalog(createMockDb({ products }), embedder);
    catalog.setProducts(products);

    const res = await catalog.searchAsync('dal', { sort_by: 'price_asc', limit: 5 });
    expect(res.products.every((p) => p.subcategory === 'dal')).toBe(true);
    expect(res.products.map((p) => p.id)).toEqual(['P035', 'P008', 'P034', 'P006', 'P033']);
    expect(embedder.calls).toBe(0);
  });
});
