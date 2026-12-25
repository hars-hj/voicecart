import fs from 'node:fs';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { parse as parseYaml } from 'yaml';
import { config } from '../src/config';
import { createDbConnection, DbConnection } from '../src/db/client';
import { createEmbeddingAdapter } from '../src/adapters/embedding';
import { EmbeddingAdapter } from '../src/adapters/embedding/types';
import { Catalog, SearchOptions as CatalogSearchOptions } from '../src/tools/catalog';
import {
  PostgresCatalog,
  WaterfallDLConfig
} from '../src/tools/postgresCatalog';

// ============================================================================
// 1. Types
// ============================================================================

interface SearchOptions {
  sort_by?: 'relevance' | 'price_asc' | 'price_desc' | 'unit_price_asc';
  in_stock_only?: boolean;
  filter_by_price?: boolean;
  max_price?: number;
  diet?: 'any' | 'veg' | 'non_veg';
  category?: string;
  brand?: string;
  limit?: number;
}

interface SearchProduct {
  id: string;
  name: string;
  price_inr: number;
  pack: string;
  in_stock: boolean;
  category: string;
  subcategory: string;
}

interface SearchAssertions {
  min_results?: number;
  max_results?: number;
  top1_id?: string;
  top3_contains_any?: string[];
  must_contain_ids?: string[];
  must_not_contain_ids?: string[];
  every_result_subcategory_in?: string[];
  sort_order?: 'price_asc' | 'price_desc' | 'unit_price_asc';
}

interface EvalCase {
  id: string;
  split?: 'dev' | 'test';
  category: string;
  query: string;
  options?: SearchOptions;
  relevance_grades?: Record<string, number>;
  assertions: SearchAssertions;
}

interface CaseResult {
  id: string;
  category: string;
  query: string;
  passed: boolean;
  failures: string[];
  latencyMs: number;
  returned: Array<{ id: string; name: string; price_inr: number; subcategory: string }>;
  ndcg5: number | null;
  mrr: number | null;
  recall5: number | null;
  contaminatedItems: number;
  totalReturnedItems: number;
}

interface MethodSummary {
  method: string;
  passedCount: number;
  total: number;
  passRate: number;
  ndcg5: number;
  exactMrr: number;
  recall5: number;
  contaminationRate: number;
  totalContaminated: number;
  totalReturned: number;
  oodLeakRate: number;
  sortPassRate: number;
  p50Ms: number;
  p95Ms: number;
  byCategory: Record<string, { pass: number; total: number }>;
  results: CaseResult[];
}

export interface SharedEvalResources {
  getMemoryCatalog(): Catalog;
  getPostgresResources(): Promise<{
    dbConn: DbConnection;
    embeddingAdapter: EmbeddingAdapter | null;
    catalog: PostgresCatalog;
  }>;
  close(): Promise<void>;
}

export interface SearchBackend {
  name: string;
  warmup(): Promise<void>;
  search(query: string, options: SearchOptions): Promise<SearchProduct[]>;
  getStatsSummary?: () => string;
  getTraces?: () => any[];
}

export type SearchMethodFactory = (resources: SharedEvalResources) => Promise<SearchBackend>;

export function mapToCatalogOptions(options: SearchOptions): CatalogSearchOptions {
  return {
    sort_by: options.sort_by,
    in_stock_only: options.in_stock_only,
    filter_by_price: options.filter_by_price ?? (options.max_price !== undefined && options.max_price > 0),
    max_price: options.max_price,
    diet: options.diet === 'veg' || options.diet === 'non_veg' ? options.diet : undefined,
    category: options.category,
    brand_preference: options.brand,
    limit: options.limit ?? 5
  };
}

// ============================================================================
// 2. Shared Resources & Pluggable Search Methods Registry
// ============================================================================

function createSharedResources(): SharedEvalResources {
  let memoryCatalog: Catalog | null = null;
  let pgResources: {
    dbConn: DbConnection;
    embeddingAdapter: EmbeddingAdapter | null;
    catalog: PostgresCatalog;
  } | null = null;

  return {
    getMemoryCatalog() {
      if (!memoryCatalog) {
        const catalogPath = path.resolve(process.cwd(), 'data/catalog.json');
        memoryCatalog = new Catalog(catalogPath);
      }
      return memoryCatalog;
    },
    async getPostgresResources() {
      if (pgResources) return pgResources;
      const dbUrl = config.databaseUrl || process.env.DATABASE_URL || '';
      if (!dbUrl) {
        throw new Error('DATABASE_URL is required for Postgres search methods');
      }
      const dbConn = createDbConnection(dbUrl);
      const embeddingAdapter = createEmbeddingAdapter();
      const catalog = new PostgresCatalog(dbConn, embeddingAdapter);
      const count = await catalog.loadFromDb();
      console.log(`[SearchEval] Loaded ${count} products from PostgreSQL`);
      pgResources = { dbConn, embeddingAdapter, catalog };
      return pgResources;
    },
    async close() {
      if (pgResources) {
        await pgResources.dbConn.close();
        pgResources = null;
      }
    }
  };
}

function pgWaterfallDLMethod(
  name: string,
  configOverrides: Partial<WaterfallDLConfig> = {}
): SearchMethodFactory {
  return async (resources) => {
    const { dbConn, embeddingAdapter, catalog: base } = await resources.getPostgresResources();
    const catalog = new PostgresCatalog(dbConn, embeddingAdapter, configOverrides, {
      recordTraces: hasFlag('--debug-distances')
    });
    catalog.setProducts(base.getAll());
    await catalog.loadFromDb();
    return {
      name,
      async warmup() {
        await catalog.searchAsync('rice', { limit: 1 });
        catalog.resetStats();
      },
      async search(query, searchOpts) {
        const res = await catalog.searchAsync(query, mapToCatalogOptions(searchOpts));
        return res.products ?? [];
      },
      getStatsSummary() {
        const tc = catalog.stats.tierCounts;
        const noOnnx = tc.tier1a_phrase + tc.tier1a_and + tc.tier1b_fuzzy;
        return `Tiers: 1A-phrase=${tc.tier1a_phrase}, 1A-AND=${tc.tier1a_and}, 1B-DL=${tc.tier1b_fuzzy}, 2-vector=${tc.tier2_vector}, empty=${tc.empty} | 0ms-ONNX=${noOnnx}/${catalog.stats.totalQueries} | embedMs=${catalog.stats.totalEmbedMs.toFixed(1)} | sqlMs=${catalog.stats.totalSqlMs.toFixed(1)}`;
      },
      getTraces() {
        return catalog.stats.traces;
      }
    };
  };
}

/**
 * Register search methods here.
 * Run any subset with: npx tsx scripts/evalSearch.ts --methods "memory,postgres,<your_method>"
 */
const SEARCH_METHODS: Record<string, SearchMethodFactory> = {
  memory: async (resources) => {
    const catalog = resources.getMemoryCatalog();
    return {
      name: 'memory',
      async warmup() {
        catalog.search('rice', { limit: 1 });
      },
      async search(query, options) {
        const res = catalog.search(query, mapToCatalogOptions(options));
        return res.products ?? [];
      }
    };
  },

  // Default Postgres search: Lexical-First Waterfall + Per-Word Damerau-Levenshtein (Tier 1B)
  postgres: pgWaterfallDLMethod('postgres'),
  waterfall_dl: pgWaterfallDLMethod('waterfall_dl'),
  waterfall_dl_min4: pgWaterfallDLMethod('waterfall_dl_min4', { fuzzyMinWordLen: 4 }),
  waterfall_dl_min4_fc: pgWaterfallDLMethod('waterfall_dl_min4_fc', {
    fuzzyMinWordLen: 4,
    fuzzyRequireSameFirstChar: true
  }),
  waterfall_dl_fc: pgWaterfallDLMethod('waterfall_dl_fc', {
    fuzzyRequireSameFirstChar: true
  }),
  waterfall_dl_e1: pgWaterfallDLMethod('waterfall_dl_e1', { fuzzyMaxEditLong: 1 }),
  waterfall_dl_subcat: pgWaterfallDLMethod('waterfall_dl_subcat', {
    fuzzyIncludeSubcategory: true
  }),
  waterfall_dl_d024: pgWaterfallDLMethod('waterfall_dl_d024', { cosineMaxDistance: 0.24 }),
  waterfall_dl_d025: pgWaterfallDLMethod('waterfall_dl_d025', { cosineMaxDistance: 0.25 })
};

// ============================================================================
// 3. IR Metrics & Unit-Price Helper
// ============================================================================

function computeUnitPrice(product: SearchProduct): number | null {
  const m = product.pack.toLowerCase().match(/(\d+(?:\.\d+)?)\s*(kg|g|l|ml)\b/);
  if (!m) return null;
  const qty = Number(m[1]);
  const unit = m[2];
  if (!qty || qty <= 0) return null;
  const baseQty = unit === 'kg' || unit === 'l' ? qty * 1000 : qty;
  return product.price_inr / baseQty;
}

function computeNDCG5(returnedIds: string[], grades: Record<string, number>): number {
  const top5 = returnedIds.slice(0, 5);
  const dcg = top5.reduce((acc, id, idx) => {
    const rel = grades[id] ?? 0;
    return acc + (Math.pow(2, rel) - 1) / Math.log2(idx + 2);
  }, 0);

  const idealGrades = Object.values(grades)
    .sort((a, b) => b - a)
    .slice(0, 5);
  const idcg = idealGrades.reduce(
    (acc, rel, idx) => acc + (Math.pow(2, rel) - 1) / Math.log2(idx + 2),
    0
  );

  return idcg === 0 ? 1 : dcg / idcg;
}

function computeExactMRR(returnedIds: string[], grades: Record<string, number>): number {
  const maxGrade = Math.max(...Object.values(grades));
  const idx = returnedIds.findIndex((id) => (grades[id] ?? 0) === maxGrade);
  return idx === -1 ? 0 : 1 / (idx + 1);
}

function computeRecall5(returnedIds: string[], grades: Record<string, number>): number {
  const relevantIds = Object.entries(grades)
    .filter(([, g]) => g >= 2)
    .map(([id]) => id);
  if (relevantIds.length === 0) return 1;
  const top5 = new Set(returnedIds.slice(0, 5));
  const hits = relevantIds.filter((id) => top5.has(id)).length;
  return hits / Math.min(relevantIds.length, 5);
}

function percentile(values: number[], p: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
  return sorted[idx];
}

// ============================================================================
// 4. Case Evaluator
// ============================================================================

function evaluateCase(c: EvalCase, products: SearchProduct[], latencyMs: number): CaseResult {
  const failures: string[] = [];
  const ids = products.map((p) => p.id);
  const a = c.assertions;
  let contaminatedItems = 0;

  if (a.min_results !== undefined && products.length < a.min_results) {
    failures.push(`min_results: expected >= ${a.min_results}, got ${products.length}`);
  }
  if (a.max_results !== undefined && products.length > a.max_results) {
    failures.push(`max_results: expected <= ${a.max_results}, got ${products.length}`);
  }
  if (a.top1_id !== undefined && ids[0] !== a.top1_id) {
    failures.push(`top1_id: expected ${a.top1_id}, got ${ids[0] ?? 'NONE'}`);
  }
  if (a.top3_contains_any) {
    const top3 = new Set(ids.slice(0, 3));
    if (!a.top3_contains_any.some((id) => top3.has(id))) {
      failures.push(
        `top3_contains_any: expected one of [${a.top3_contains_any.join(', ')}] in top 3, got [${ids.slice(0, 3).join(', ')}]`
      );
    }
  }
  if (a.must_contain_ids) {
    const idSet = new Set(ids);
    const missing = a.must_contain_ids.filter((id) => !idSet.has(id));
    if (missing.length > 0) {
      failures.push(`must_contain_ids: missing [${missing.join(', ')}]`);
    }
  }

  const bannedSet = new Set(a.must_not_contain_ids ?? []);
  const allowedSubcats = a.every_result_subcategory_in
    ? new Set(a.every_result_subcategory_in)
    : null;

  for (const p of products) {
    const isBanned = bannedSet.has(p.id);
    const wrongSubcat = allowedSubcats !== null && !allowedSubcats.has(p.subcategory);
    if (isBanned || wrongSubcat) contaminatedItems++;
  }

  if (a.must_not_contain_ids) {
    const leaked = ids.filter((id) => bannedSet.has(id));
    if (leaked.length > 0) {
      failures.push(`must_not_contain_ids: leaked [${leaked.join(', ')}]`);
    }
  }
  if (allowedSubcats) {
    const bad = products.filter((p) => !allowedSubcats.has(p.subcategory));
    if (bad.length > 0) {
      failures.push(
        `every_result_subcategory_in: expected [${[...allowedSubcats].join(', ')}], got ${bad
          .map((p) => `${p.id}(${p.subcategory})`)
          .join(', ')}`
      );
    }
  }

  if (a.sort_order && products.length >= 2) {
    for (let i = 1; i < products.length; i++) {
      const prev = products[i - 1];
      const curr = products[i];
      if (a.sort_order === 'price_asc' && curr.price_inr < prev.price_inr) {
        failures.push(
          `sort_order price_asc broken: ${prev.id}(₹${prev.price_inr}) > ${curr.id}(₹${curr.price_inr})`
        );
        break;
      }
      if (a.sort_order === 'price_desc' && curr.price_inr > prev.price_inr) {
        failures.push(
          `sort_order price_desc broken: ${prev.id}(₹${prev.price_inr}) < ${curr.id}(₹${curr.price_inr})`
        );
        break;
      }
      if (a.sort_order === 'unit_price_asc') {
        const uPrev = computeUnitPrice(prev);
        const uCurr = computeUnitPrice(curr);
        if (uPrev !== null && uCurr !== null && uCurr + 1e-9 < uPrev) {
          failures.push(`sort_order unit_price_asc broken: ${prev.id} > ${curr.id}`);
          break;
        }
      }
    }
  }

  const hasGrades = c.relevance_grades && Object.keys(c.relevance_grades).length > 0;
  return {
    id: c.id,
    category: c.category,
    query: c.query,
    passed: failures.length === 0,
    failures,
    latencyMs,
    returned: products.map((p) => ({
      id: p.id,
      name: p.name,
      price_inr: p.price_inr,
      subcategory: p.subcategory
    })),
    ndcg5: hasGrades ? computeNDCG5(ids, c.relevance_grades!) : null,
    mrr: hasGrades ? computeExactMRR(ids, c.relevance_grades!) : null,
    recall5: hasGrades ? computeRecall5(ids, c.relevance_grades!) : null,
    contaminatedItems,
    totalReturnedItems: products.length
  };
}

// ============================================================================
// 5. Runner & Reporters
// ============================================================================

function parseArg(flag: string): string | undefined {
  const idx = process.argv.indexOf(flag);
  return idx !== -1 ? process.argv[idx + 1] : undefined;
}

function hasFlag(flag: string): boolean {
  return process.argv.includes(flag);
}

async function runMethod(
  methodName: string,
  resources: SharedEvalResources,
  cases: EvalCase[],
  quiet: boolean
): Promise<MethodSummary> {
  const factory = SEARCH_METHODS[methodName];
  if (!factory) {
    throw new Error(
      `Unknown search method '${methodName}'. Available methods: ${Object.keys(SEARCH_METHODS).join(', ')}`
    );
  }

  const backend = await factory(resources);
  await backend.warmup();

  const results: CaseResult[] = [];
  for (const c of cases) {
    const t0 = performance.now();
    const products = await backend.search(c.query, c.options ?? { limit: 5 });
    const latencyMs = performance.now() - t0;
    results.push(evaluateCase(c, products, latencyMs));
  }

  const byCategory: Record<string, { pass: number; total: number }> = {};
  for (const r of results) {
    const cur = byCategory[r.category] ?? { pass: 0, total: 0 };
    cur.total++;
    if (r.passed) cur.pass++;
    byCategory[r.category] = cur;
  }

  const passedCount = results.filter((r) => r.passed).length;
  const graded = results.filter((r) => r.ndcg5 !== null);
  const avg = (nums: number[]) => (nums.length ? nums.reduce((a, b) => a + b, 0) / nums.length : 0);

  const ndcg5 = avg(graded.map((r) => r.ndcg5!));
  const exactMrr = avg(graded.map((r) => r.mrr!));
  const recall5 = avg(graded.map((r) => r.recall5!));

  const checkedContam = results.filter((r) => r.totalReturnedItems > 0);
  const totalReturned = checkedContam.reduce((s, r) => s + r.totalReturnedItems, 0);
  const totalContaminated = checkedContam.reduce((s, r) => s + r.contaminatedItems, 0);
  const contaminationRate = totalReturned ? (totalContaminated / totalReturned) * 100 : 0;

  const oodCases = results.filter((r) => r.category === 'zero_match_leakage');
  const oodLeakRate = oodCases.length
    ? (oodCases.filter((r) => r.totalReturnedItems > 0).length / oodCases.length) * 100
    : 0;

  const sortCases = results.filter((r) => r.category === 'sort_pollution');
  const sortPassRate = sortCases.length
    ? (sortCases.filter((r) => r.passed).length / sortCases.length) * 100
    : 100;

  const latencies = results.map((r) => r.latencyMs);
  const p50Ms = percentile(latencies, 50);
  const p95Ms = percentile(latencies, 95);

  console.log(`\n=== Search Eval Summary [${methodName.toUpperCase()}] ===`);
  console.table(
    Object.entries(byCategory).map(([category, { pass, total }]) => ({
      Category: category,
      Passed: `${pass}/${total}`,
      Rate: `${((pass / total) * 100).toFixed(1)}%`
    }))
  );

  console.log(
    `Overall Pass Rate:       ${passedCount}/${results.length} (${((passedCount / results.length) * 100).toFixed(1)}%)`
  );
  console.log(`Graded NDCG@5:           ${ndcg5.toFixed(4)}`);
  console.log(`Exact MRR:               ${exactMrr.toFixed(4)}`);
  console.log(`Recall@5:                ${recall5.toFixed(4)}`);
  console.log(
    `Contamination Rate:      ${contaminationRate.toFixed(1)}% (${totalContaminated}/${totalReturned} items)`
  );
  console.log(`Zero-Match Leakage:      ${oodLeakRate.toFixed(1)}%`);
  console.log(`Sort Invariant Pass:     ${sortPassRate.toFixed(1)}%`);
  console.log(`Latency P50 / P95:       ${p50Ms.toFixed(1)} ms / ${p95Ms.toFixed(1)} ms`);
  if (backend.getStatsSummary) {
    console.log(`Waterfall Stats:         ${backend.getStatsSummary()}`);
  }
  if (hasFlag('--debug-distances') && backend.getTraces) {
    const vecTraces = backend.getTraces().filter((t: any) => t.rawVectorTop && t.rawVectorTop.length > 0);
    if (vecTraces.length > 0) {
      console.log(`\n--- Tier 2 Vector Distances (${vecTraces.length} queries) ---`);
      for (const t of vecTraces) {
        const topStr = t.rawVectorTop
          .map((x: any) => `${x.id}:${Number(x.distance).toFixed(4)}`)
          .join('  ');
        console.log(
          `  [${t.tier.padEnd(12)}] "${t.query}" -> ${topStr} (best=${Number(t.bestDistance).toFixed(4)}, ceil=${Number(t.effectiveCeiling).toFixed(4)})`
        );
      }
    }
  }

  if (!quiet) {
    const failed = results.filter((r) => !r.passed);
    if (failed.length > 0) {
      console.log(`\n--- Failures (${failed.length}) ---`);
      for (const f of failed) {
        console.log(`\n[${f.id}] (${f.category}) "${f.query}"`);
        for (const msg of f.failures) console.log(`  FAIL: ${msg}`);
        console.log(
          `  GOT:  ${
            f.returned.length
              ? f.returned.map((p) => `${p.id} ${p.name} (₹${p.price_inr}, ${p.subcategory})`).join(' | ')
              : '(empty)'
          }`
        );
      }
    }
  }

  return {
    method: methodName,
    passedCount,
    total: results.length,
    passRate: results.length ? (passedCount / results.length) * 100 : 0,
    ndcg5,
    exactMrr,
    recall5,
    contaminationRate,
    totalContaminated,
    totalReturned,
    oodLeakRate,
    sortPassRate,
    p50Ms,
    p95Ms,
    byCategory,
    results
  };
}

function printComparisonMatrix(summaries: MethodSummary[]) {
  if (summaries.length < 2) return;

  console.log('\n=== Cross-Method Comparison Matrix ===');
  console.table(
    summaries.map((s) => ({
      Method: s.method,
      Pass: `${s.passedCount}/${s.total} (${s.passRate.toFixed(1)}%)`,
      'NDCG@5': s.ndcg5.toFixed(4),
      MRR: s.exactMrr.toFixed(4),
      'Recall@5': s.recall5.toFixed(4),
      'Contam%': `${s.contaminationRate.toFixed(1)}%`,
      'OOD Leak%': `${s.oodLeakRate.toFixed(1)}%`,
      'Sort%': `${s.sortPassRate.toFixed(1)}%`,
      'P50 ms': s.p50Ms.toFixed(1),
      'P95 ms': s.p95Ms.toFixed(1)
    }))
  );

  const categories = Object.keys(summaries[0].byCategory);
  console.log('\n=== Category Pass Breakdown ===');
  console.table(
    categories.map((cat) => {
      const row: Record<string, string> = { Category: cat };
      for (const s of summaries) {
        const entry = s.byCategory[cat];
        row[s.method] = entry ? `${entry.pass}/${entry.total}` : '—';
      }
      return row;
    })
  );
}

function resolveMethods(): string[] {
  const methodsArg = parseArg('--methods');
  if (methodsArg) {
    return methodsArg
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
  }

  const mode = (parseArg('--mode') ?? 'postgres').toLowerCase();
  if (mode === 'both') return ['memory', 'postgres'];
  if (mode === 'all') return Object.keys(SEARCH_METHODS);
  return [mode];
}

async function main() {
  if (hasFlag('--list')) {
    console.log(`Available search methods: ${Object.keys(SEARCH_METHODS).join(', ')}`);
    return;
  }

  const methods = resolveMethods();
  const splitFilter = parseArg('--split')?.toLowerCase();
  const categoryFilter = parseArg('--category');
  const idsArg = parseArg('--ids');
  const idFilter = idsArg
    ? new Set(idsArg.split(',').map((s) => s.trim().toUpperCase()).filter(Boolean))
    : null;
  const fileArg = parseArg('--file') ?? 'tests/scenarios/data/search_eval.yaml';
  const jsonOut = parseArg('--json');
  const quiet = hasFlag('--quiet');

  const yamlPath = path.resolve(process.cwd(), fileArg);
  const parsed = parseYaml(fs.readFileSync(yamlPath, 'utf8')) as { cases: EvalCase[] };
  let cases = parsed.cases ?? [];
  if (splitFilter && splitFilter !== 'all') {
    cases = cases.filter((c) => c.split?.toLowerCase() === splitFilter);
  }
  if (categoryFilter) {
    cases = cases.filter((c) => c.category === categoryFilter);
  }
  if (idFilter) {
    cases = cases.filter((c) => idFilter.has(c.id.toUpperCase()));
  }

  const resources = createSharedResources();
  const summaries: MethodSummary[] = [];

  try {
    for (const method of methods) {
      summaries.push(await runMethod(method, resources, cases, quiet));
    }
    printComparisonMatrix(summaries);
  } finally {
    await resources.close();
  }

  if (jsonOut) {
    fs.mkdirSync(path.dirname(path.resolve(jsonOut)), { recursive: true });
    fs.writeFileSync(
      jsonOut,
      JSON.stringify(
        {
          generatedAt: new Date().toISOString(),
          file: fileArg,
          methods: summaries
        },
        null,
        2
      ),
      'utf8'
    );
    console.log(`\nSaved JSON report to ${jsonOut}`);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
