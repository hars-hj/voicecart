import {
  pgTable,
  uuid,
  text,
  integer,
  doublePrecision,
  boolean,
  jsonb,
  timestamp,
  serial,
  primaryKey,
  customType,
  index
} from 'drizzle-orm/pg-core';

export const pgVector256 = customType<{ data: number[]; driverData: string }>({
  dataType() {
    return 'vector(256)';
  },
  toDriver(value: number[]): string {
    return `[${value.join(',')}]`;
  },
  fromDriver(value: unknown): number[] {
    if (Array.isArray(value)) return value.map(Number);
    if (typeof value === 'string') {
      const trimmed = value.trim().replace(/^\[|\]$/g, '');
      if (!trimmed) return [];
      return trimmed.split(',').map((s) => Number(s.trim()));
    }
    return [];
  }
});

export const pgTsvector = customType<{ data: string; driverData: string }>({
  dataType() {
    return 'tsvector';
  }
});

export const users = pgTable('users', {
  id: uuid('id').defaultRandom().primaryKey(),
  email: text('email').notNull().unique(),
  name: text('name').notNull(),
  passwordHash: text('password_hash').notNull(),
  preferences: jsonb('preferences').$type<Record<string, any>>().notNull().default({}),
  instructions: jsonb('instructions').$type<string[]>().notNull().default([]),
  defaultBudget: integer('default_budget'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow()
});

export const sessions = pgTable(
  'sessions',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    userId: uuid('user_id').references(() => users.id, { onDelete: 'set null' }),
    tokenHash: text('token_hash').notNull().unique(),
    budget: integer('budget'),
    preferences: jsonb('preferences').$type<Record<string, any>>().notNull().default({}),
    instructions: jsonb('instructions').$type<string[]>().notNull().default([]),
    lastShown: jsonb('last_shown')
      .$type<Array<{ rank: number; product_id: string; name?: string; price?: number }>>()
      .notNull()
      .default([]),
    pendingOrder: jsonb('pending_order')
      .$type<{
        cart_hash: string;
        cart_total: number;
        confirmation_turn: number;
        refreshed_by_cart_change?: boolean;
        items_count?: number;
      } | null>(),
    orderPlaced: boolean('order_placed').notNull().default(false),
    orderTotal: doublePrecision('order_total'),
    turnIndex: integer('turn_index').notNull().default(0),
    confirmationTurnIndex: integer('confirmation_turn_index'),
    guardHits: integer('guard_hits').notNull().default(0),
    lastCartAction: jsonb('last_cart_action').$type<Record<string, any> | null>(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull()
  },
  (table) => ({
    userIdx: index('idx_sessions_user_id').on(table.userId),
    expiresIdx: index('idx_sessions_expires_at').on(table.expiresAt)
  })
);

export const products = pgTable('products', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  brand: text('brand').notNull(),
  category: text('category').notNull(),
  subcategory: text('subcategory').notNull(),
  pack: text('pack').notNull(),
  priceInr: doublePrecision('price_inr').notNull(),
  stockQty: integer('stock_qty').notNull().default(50),
  inStock: boolean('in_stock').notNull().default(true),
  rating: doublePrecision('rating').notNull().default(4.2),
  diet: text('diet').notNull().default('na'),
  fractional: boolean('fractional').notNull().default(false),
  aliases: text('aliases').array().notNull().default([]),
  tags: text('tags').array().notNull().default([]),
  attributes: jsonb('attributes').$type<Record<string, string | number>>().notNull().default({}),
  taxonomy: jsonb('taxonomy').$type<Record<string, any>>(),
  searchTsv: pgTsvector('search_tsv'),
  embedding: pgVector256('embedding'),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow()
});

export const cartItems = pgTable(
  'cart_items',
  {
    sessionId: uuid('session_id')
      .notNull()
      .references(() => sessions.id, { onDelete: 'cascade' }),
    productId: text('product_id')
      .notNull()
      .references(() => products.id, { onDelete: 'cascade' }),
    quantity: doublePrecision('quantity').notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow()
  },
  (table) => ({
    pk: primaryKey({ columns: [table.sessionId, table.productId] })
  })
);

export const messages = pgTable(
  'messages',
  {
    id: serial('id').primaryKey(),
    sessionId: uuid('session_id')
      .notNull()
      .references(() => sessions.id, { onDelete: 'cascade' }),
    role: text('role').notNull(),
    content: text('content').notNull(),
    turnId: text('turn_id').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow()
  },
  (table) => ({
    sessionCreatedIdx: index('idx_messages_session_created').on(table.sessionId, table.createdAt)
  })
);

export const orders = pgTable(
  'orders',
  {
    id: text('id').primaryKey(),
    sessionId: uuid('session_id')
      .notNull()
      .references(() => sessions.id, { onDelete: 'cascade' }),
    userId: uuid('user_id').references(() => users.id, { onDelete: 'set null' }),
    idempotencyKey: text('idempotency_key').notNull().unique(),
    cartHash: text('cart_hash').notNull(),
    totalInr: doublePrecision('total_inr').notNull(),
    status: text('status').notNull().default('placed'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow()
  },
  (table) => ({
    sessionIdx: index('idx_orders_session_id').on(table.sessionId),
    userIdx: index('idx_orders_user_id').on(table.userId)
  })
);

export const orderItems = pgTable(
  'order_items',
  {
    id: serial('id').primaryKey(),
    orderId: text('order_id')
      .notNull()
      .references(() => orders.id, { onDelete: 'cascade' }),
    productId: text('product_id')
      .notNull()
      .references(() => products.id),
    productName: text('product_name').notNull(),
    quantity: doublePrecision('quantity').notNull(),
    unitPriceInr: doublePrecision('unit_price_inr').notNull(),
    lineTotalInr: doublePrecision('line_total_inr').notNull()
  },
  (table) => ({
    orderIdx: index('idx_order_items_order_id').on(table.orderId)
  })
);

export const queryEmbeddingCache = pgTable('query_embedding_cache', {
  normalizedQuery: text('normalized_query').primaryKey(),
  embedding: pgVector256('embedding').notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow()
});

export const rateLimits = pgTable('rate_limits', {
  key: text('key').primaryKey(),
  windowStart: timestamp('window_start', { withTimezone: true }).notNull(),
  count: integer('count').notNull().default(1)
});
