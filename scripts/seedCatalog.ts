import fs from 'fs';
import path from 'path';
import { createDbConnection } from '../src/db/client';
import { createEmbeddingAdapter, MockEmbeddingAdapter } from '../src/adapters/embedding';
import { getProductTaxonomy } from '../src/tools/taxonomy';
import { CatalogProduct } from '../src/types';

function buildEmbeddingText(p: CatalogProduct): string {
  return [
    p.name,
    p.brand,
    p.category,
    p.subcategory,
    p.pack,
    ...(p.aliases || []),
    ...(p.tags || [])
  ]
    .filter(Boolean)
    .join(' ');
}

function toVectorLiteral(vec: number[]): string {
  return `[${vec.map((n) => (Number.isFinite(n) ? n.toFixed(6) : '0')).join(',')}]`;
}

async function main() {
  const args = process.argv.slice(2);
  const useMock = args.includes('--mock-embeddings');

  // Load .env if present
  const dotenvPath = path.resolve(process.cwd(), '.env');
  if (fs.existsSync(dotenvPath)) {
    for (const line of fs.readFileSync(dotenvPath, 'utf-8').split('\n')) {
      const trimmed = line.trim();
      if (trimmed && !trimmed.startsWith('#') && trimmed.includes('=')) {
        const idx = trimmed.indexOf('=');
        const k = trimmed.slice(0, idx).trim();
        const v = trimmed.slice(idx + 1).trim().replace(/^["']|["']$/g, '');
        if (!process.env[k]) process.env[k] = v;
      }
    }
  }

  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) {
    console.error('DATABASE_URL is required to run seedCatalog.');
    process.exit(1);
  }

  const catalogPath = path.resolve(process.cwd(), 'data/catalog.json');
  const allProducts: CatalogProduct[] = JSON.parse(fs.readFileSync(catalogPath, 'utf-8')).map(
    (p: CatalogProduct) => ({
      ...p,
      taxonomy: p.taxonomy || getProductTaxonomy(p)
    })
  );

  console.log(`[Seed] Loaded ${allProducts.length} initial products from data/catalog.json.`);

  const embedder = useMock ? new MockEmbeddingAdapter(256) : createEmbeddingAdapter();
  const conn = createDbConnection(databaseUrl);

  try {
    const vectors: number[][] = [];
    if (embedder) {
      console.log(`[Seed] Generating 256-d embeddings via '${embedder.name}'...`);
      const batchSize = 32;
      for (let i = 0; i < allProducts.length; i += batchSize) {
        const chunk = allProducts.slice(i, i + batchSize);
        const docs = chunk.map(buildEmbeddingText);
        const chunkVecs = await embedder.embedDocuments(docs);
        vectors.push(...chunkVecs);
        console.log(`[Seed] Embedded ${Math.min(i + batchSize, allProducts.length)}/${allProducts.length}`);
      }
    }

    console.log(`[Seed] Upserting ${allProducts.length} products into PostgreSQL...`);
    for (let i = 0; i < allProducts.length; i++) {
      const p = allProducts[i];
      const stockQty =
        typeof p.attributes?.stock_qty === 'number'
          ? p.attributes.stock_qty
          : p.in_stock
            ? 50
            : 0;
      const vecLiteral = vectors[i] ? toVectorLiteral(vectors[i]) : null;

      await conn.sql`
        INSERT INTO products (
          id, name, brand, category, subcategory, pack, price_inr,
          stock_qty, in_stock, rating, diet, fractional,
          aliases, tags, attributes, taxonomy, embedding, updated_at
        )
        VALUES (
          ${p.id},
          ${p.name},
          ${p.brand},
          ${p.category},
          ${p.subcategory},
          ${p.pack},
          ${p.price_inr},
          ${stockQty},
          ${p.in_stock},
          ${p.rating},
          ${p.diet},
          ${p.fractional},
          ${p.aliases || []},
          ${p.tags || []},
          ${JSON.stringify(p.attributes || {})}::jsonb,
          ${p.taxonomy ? JSON.stringify(p.taxonomy) : null}::jsonb,
          ${vecLiteral}::vector,
          now()
        )
        ON CONFLICT (id) DO UPDATE SET
          name = EXCLUDED.name,
          brand = EXCLUDED.brand,
          category = EXCLUDED.category,
          subcategory = EXCLUDED.subcategory,
          pack = EXCLUDED.pack,
          price_inr = EXCLUDED.price_inr,
          stock_qty = EXCLUDED.stock_qty,
          in_stock = EXCLUDED.in_stock,
          rating = EXCLUDED.rating,
          diet = EXCLUDED.diet,
          fractional = EXCLUDED.fractional,
          aliases = EXCLUDED.aliases,
          tags = EXCLUDED.tags,
          attributes = EXCLUDED.attributes,
          taxonomy = EXCLUDED.taxonomy,
          embedding = COALESCE(EXCLUDED.embedding, products.embedding),
          updated_at = now()
      `;
    }

    console.log(`[Seed] ✓ Successfully seeded ${allProducts.length} products.`);
  } finally {
    await conn.close();
  }
}

if (require.main === module) {
  main().catch((err) => {
    console.error('[Seed] Failed:', err);
    process.exit(1);
  });
}
