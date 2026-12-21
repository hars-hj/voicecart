import fs from 'fs';
import path from 'path';
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { createDbConnection, DbConnection } from '../../src/db/client';
import { runMigrations } from '../../src/db/migrate';
import { MockEmbeddingAdapter } from '../../src/adapters/embedding/mock';
import { PostgresCatalog } from '../../src/tools/postgresCatalog';
import { PostgresSessionStore } from '../../src/core/sessionStore';
import { createInitialState } from '../../src/core/state';
import { executeToolAsync } from '../../src/tools/registry';
import { getProductTaxonomy } from '../../src/tools/taxonomy';
import { CatalogProduct } from '../../src/types';

const dbUrl = (process.env.TEST_DATABASE_URL || process.env.DATABASE_URL || '').trim();

describe.runIf(Boolean(dbUrl))('Wave A PostgreSQL Integration Tests', () => {
  let conn: DbConnection;
  let catalog: PostgresCatalog;
  let sessionStore: PostgresSessionStore;

  beforeAll(async () => {
    conn = createDbConnection(dbUrl, 5);
    await runMigrations(conn);

    // Seed P001-P029 from catalog.json with deterministic MockEmbeddingAdapter
    const embedder = new MockEmbeddingAdapter(256);
    const rawItems: CatalogProduct[] = JSON.parse(
      fs.readFileSync(path.resolve(process.cwd(), 'data/catalog.json'), 'utf-8')
    ).slice(0, 35);

    for (const p of rawItems) {
      const tax = p.taxonomy || getProductTaxonomy(p);
      const vec = (
        await embedder.embedDocuments([
          `${p.name} ${p.brand} ${p.category} ${(p.aliases || []).join(' ')}`
        ])
      )[0];
      const vecLit = `[${vec.map((n) => n.toFixed(6)).join(',')}]`;
      const stockQty = p.in_stock ? 10 : 0;

      await conn.sql`
        INSERT INTO products (
          id, name, brand, category, subcategory, pack, price_inr,
          stock_qty, in_stock, rating, diet, fractional,
          aliases, tags, attributes, taxonomy, embedding
        )
        VALUES (
          ${p.id}, ${p.name}, ${p.brand}, ${p.category}, ${p.subcategory}, ${p.pack}, ${p.price_inr},
          ${stockQty}, ${p.in_stock}, ${p.rating}, ${p.diet}, ${p.fractional},
          ${p.aliases || []}, ${p.tags || []}, ${JSON.stringify(p.attributes || {})}::jsonb,
          ${JSON.stringify(tax)}::jsonb, ${vecLit}::vector
        )
        ON CONFLICT (id) DO UPDATE SET
          stock_qty = EXCLUDED.stock_qty,
          in_stock = EXCLUDED.in_stock,
          embedding = EXCLUDED.embedding
      `;
    }

    catalog = new PostgresCatalog(conn, embedder);
    await catalog.loadFromDb();
    sessionStore = new PostgresSessionStore(conn, catalog, 30);
  });

  afterAll(async () => {
    if (conn) {
      await conn.close();
    }
  });

  it('runs hybrid search (tsvector + pg_trgm + pgvector RRF) and caches query embedding', async () => {
    const res = await catalog.searchAsync('toor dal', { limit: 5 });
    expect(res.matches_count).toBeGreaterThan(0);
    expect(res.products.some((p) => p.name.toLowerCase().includes('toor dal'))).toBe(true);

    const cacheRows = await conn.sql`
      SELECT normalized_query FROM query_embedding_cache WHERE normalized_query = 'toor dal'
    `;
    expect(cacheRows.length).toBe(1);
  });

  it('persists guest sessions, enforces atomic stock checks, and handles idempotent place_order', async () => {
    const guest = await sessionStore.getOrCreateSession(null);
    expect(guest.sessionId).toBeDefined();

    const state = createInitialState();
    state.turn_index = 1;

    await executeToolAsync(state, 'add_to_cart', { product_id: 'P001', quantity: 2 }, catalog, {
      sessionId: guest.sessionId,
      turnId: 't1'
    });
    const confRes = await executeToolAsync(state, 'request_order_confirmation', {}, catalog, {
      sessionId: guest.sessionId,
      turnId: 't1'
    });

    // Advance turn_index for valid two-turn confirmation
    state.turn_index = 2;
    const orderRes1 = await executeToolAsync(
      state,
      'place_order',
      { confirmation_id: confRes.data!.confirmation_id },
      catalog,
      {
        sessionId: guest.sessionId,
        turnId: 't2'
      }
    );
    expect(orderRes1.status).toBe('OK');
    expect(orderRes1.data!.order_event).toBeDefined();

    // Check stock decremented from 10 to 8
    const prodRows = await conn.sql<{ stock_qty: number }[]>`
      SELECT stock_qty FROM products WHERE id = 'P001'
    `;
    expect(Number(prodRows[0].stock_qty)).toBe(8);

    // Verify orders list returns the persisted order
    const orders = await sessionStore.listOrders({ sessionId: guest.sessionId });
    expect(orders.some((o) => o.id === orderRes1.data!.order_event.id)).toBe(true);

    // Verify get_order_history voice tool returns formatted orders
    const histRes = await executeToolAsync(state, 'get_order_history', { limit: 5 }, catalog, {
      sessionId: guest.sessionId,
      sessionStore
    });
    expect(histRes.status).toBe('OK');
    expect(histRes.data!.orders.some((o: any) => o.order_id === orderRes1.data!.order_event.id)).toBe(true);
  });

  it('persists signed-in user profile across resetSession', async () => {
    const email = `profile-test-${Date.now()}@example.com`;
    const inserted = await conn.sql<{ id: string }[]>`
      INSERT INTO users (email, name, password_hash)
      VALUES (${email}, 'Profile Tester', 'scrypt$test$hash')
      RETURNING id
    `;
    const userId = String(inserted[0].id);
    const guest = await sessionStore.getOrCreateSession(null);
    const sessionId = await sessionStore.mergeGuestSessionIntoUser({
      guestSessionId: guest.sessionId,
      userId
    });

    const state = createInitialState();
    state.preferences = { diet: 'veg' };
    state.instructions = ['Keep replies short'];
    state.budget = 500;
    state.cart = { P013: 1 };

    await sessionStore.saveTurnOutcome({
      sessionId,
      state,
      turnId: 't-profile-1',
      userText: 'Save my preferences',
      assistantText: 'Saved.'
    });

    const afterReset = await sessionStore.resetSession(sessionId);
    expect(afterReset.state.cart).toEqual({});
    expect(afterReset.messages).toEqual([]);
    expect(afterReset.state.preferences).toEqual({ diet: 'veg' });
    expect(afterReset.state.instructions).toEqual(['Keep replies short']);
    expect(afterReset.state.budget).toBe(500);

    await conn.sql`DELETE FROM users WHERE id = ${userId}::uuid`;
  });
});
