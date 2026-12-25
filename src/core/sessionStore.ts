import { DbConnection } from '../db/client';
import { Catalog } from '../tools/catalog';
import { ShoppingState } from '../types';
import { createInitialState, recomputeState } from './state';
import { generateSessionToken, hashSessionToken } from './auth';

export interface PublicUser {
  id: string;
  email: string;
  name: string;
  preferences?: Record<string, any>;
  instructions?: string[];
  default_budget?: number | null;
}

interface UserProfileFields {
  preferences: Record<string, any>;
  instructions: string[];
  budget: number | null;
}

function normalizeBudget(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null;
  const num = Number(value);
  if (!Number.isFinite(num) || num <= 0) return null;
  return Math.round(num);
}

function normalizeInstructions(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of value) {
    const trimmed = String(item ?? '').trim();
    if (!trimmed) continue;
    const key = trimmed.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(trimmed);
  }
  return out;
}

function normalizePreferences(value: unknown): Record<string, any> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  return { ...(value as Record<string, any>) };
}

function mergeProfiles(...profiles: UserProfileFields[]): UserProfileFields {
  let preferences: Record<string, any> = {};
  const instructionsSeen = new Set<string>();
  const instructions: string[] = [];
  let budget: number | null = null;

  for (const profile of profiles) {
    const prefs = normalizePreferences(profile.preferences);
    if (Object.keys(prefs).length > 0) {
      preferences = { ...preferences, ...prefs };
    }
    for (const inst of normalizeInstructions(profile.instructions)) {
      const key = inst.toLowerCase();
      if (!instructionsSeen.has(key)) {
        instructionsSeen.add(key);
        instructions.push(inst);
      }
    }
    const nextBudget = normalizeBudget(profile.budget);
    if (nextBudget !== null) {
      budget = nextBudget;
    }
  }

  return { preferences, instructions, budget };
}

export interface SessionRecord {
  sessionId: string;
  userId: string | null;
  user: PublicUser | null;
  state: ShoppingState;
  messages: Array<{ role: 'user' | 'assistant'; text: string; turn_id?: string }>;
  newRawToken?: string;
}

export interface OrderSummary {
  id: string;
  total_inr: number;
  status: string;
  created_at: string;
  items: Array<{
    product_id: string;
    product_name: string;
    quantity: number;
    unit_price_inr: number;
    line_total_inr: number;
  }>;
}

function hashKeyToInt32(key: string): number {
  let h = 2166136261;
  for (let i = 0; i < key.length; i++) {
    h ^= key.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h | 0;
}

export class PostgresSessionStore {
  private readonly conn: DbConnection;
  private readonly catalog: Catalog;
  private readonly ttlDays: number;

  constructor(conn: DbConnection, catalog: Catalog, ttlDays = 30) {
    this.conn = conn;
    this.catalog = catalog;
    this.ttlDays = ttlDays;
  }

  public async getOrCreateSession(rawToken?: string | null): Promise<SessionRecord> {
    if (rawToken) {
      const tokenHash = hashSessionToken(rawToken);
      const found = await this.conn.sql<any[]>`
        SELECT id, user_id, expires_at
        FROM sessions
        WHERE token_hash = ${tokenHash} AND expires_at > now()
        LIMIT 1
      `;
      if (found.length > 0) {
        return this.loadSession(String(found[0].id));
      }
    }

    const newRawToken = generateSessionToken();
    const tokenHash = hashSessionToken(newRawToken);
    const expiresAt = new Date(Date.now() + this.ttlDays * 86400 * 1000).toISOString();

    const inserted = await this.conn.sql<{ id: string }[]>`
      INSERT INTO sessions (token_hash, expires_at)
      VALUES (${tokenHash}, ${expiresAt}::timestamptz)
      RETURNING id
    `;
    const sessionId = String(inserted[0].id);
    const record = await this.loadSession(sessionId);
    record.newRawToken = newRawToken;
    return record;
  }

  public async rotateSessionToken(sessionId: string): Promise<string> {
    const newRawToken = generateSessionToken();
    const tokenHash = hashSessionToken(newRawToken);
    const expiresAt = new Date(Date.now() + this.ttlDays * 86400 * 1000).toISOString();

    await this.conn.sql`
      UPDATE sessions
      SET token_hash = ${tokenHash}, expires_at = ${expiresAt}::timestamptz, updated_at = now()
      WHERE id = ${sessionId}::uuid
    `;
    return newRawToken;
  }

  public async loadSession(sessionId: string, historyLimit = 20): Promise<SessionRecord> {
    const sessRows = await this.conn.sql<any[]>`
      SELECT id, user_id, budget, preferences, instructions, last_shown,
             pending_order, order_placed, order_total, turn_index,
             confirmation_turn_index, guard_hits, last_cart_action
      FROM sessions
      WHERE id = ${sessionId}::uuid
      LIMIT 1
    `;

    if (sessRows.length === 0) {
      throw new Error(`Session not found: ${sessionId}`);
    }

    const row = sessRows[0];
    const cartRows = await this.conn.sql<any[]>`
      SELECT product_id, quantity FROM cart_items WHERE session_id = ${sessionId}::uuid
    `;
    const cart: Record<string, number> = {};
    for (const c of cartRows) {
      cart[String(c.product_id)] = Number(c.quantity);
    }

    const rawShown = row.last_shown;
    const lastSearch = Array.isArray(rawShown)
      ? rawShown
      : Array.isArray(rawShown?.last_search)
        ? rawShown.last_search
        : [];
    const lastRecommendations = !Array.isArray(rawShown) && Array.isArray(rawShown?.last_recommendations)
      ? rawShown.last_recommendations
      : [];
    const lastOrderProductIds =
      !Array.isArray(rawShown) && Array.isArray(rawShown?.last_order_product_ids)
        ? rawShown.last_order_product_ids
        : [];

    const state = recomputeState(
      {
        cart,
        budget: row.budget !== null ? Number(row.budget) : null,
        preferences: row.preferences || {},
        instructions: Array.isArray(row.instructions) ? row.instructions : [],
        last_search: lastSearch,
        last_recommendations: lastRecommendations,
        last_order_product_ids: lastOrderProductIds,
        pending_order: row.pending_order || null,
        order_placed: Boolean(row.order_placed),
        order_total: row.order_total !== null ? Number(row.order_total) : null,
        turn_index: Number(row.turn_index || 0),
        confirmation_turn_index:
          row.confirmation_turn_index !== null ? Number(row.confirmation_turn_index) : null,
        guard_hits: Number(row.guard_hits || 0),
        last_cart_action: row.last_cart_action || undefined
      },
      this.catalog
    );

    const msgRows = await this.conn.sql<any[]>`
      SELECT role, content, turn_id
      FROM messages
      WHERE session_id = ${sessionId}::uuid
      ORDER BY id DESC
      LIMIT ${historyLimit}
    `;
    const messages = msgRows.reverse().map((m: any) => ({
      role: (m.role === 'assistant' ? 'assistant' : 'user') as 'user' | 'assistant',
      text: String(m.content || ''),
      turn_id: String(m.turn_id || '')
    }));

    let user: PublicUser | null = null;
    if (row.user_id) {
      const uRows = await this.conn.sql<any[]>`
        SELECT id, email, name, preferences, instructions, default_budget
        FROM users
        WHERE id = ${row.user_id}::uuid
        LIMIT 1
      `;
      if (uRows.length > 0) {
        const uPrefs = normalizePreferences(uRows[0].preferences);
        const uInstructions = normalizeInstructions(uRows[0].instructions);
        const uBudget = normalizeBudget(uRows[0].default_budget);
        user = {
          id: String(uRows[0].id),
          email: String(uRows[0].email),
          name: String(uRows[0].name),
          preferences: uPrefs,
          instructions: uInstructions,
          default_budget: uBudget
        };

        // Hydrate empty session profile fields from the user's saved profile.
        if (Object.keys(state.preferences).length === 0 && Object.keys(uPrefs).length > 0) {
          state.preferences = { ...uPrefs };
        }
        if (state.instructions.length === 0 && uInstructions.length > 0) {
          state.instructions = [...uInstructions];
        }
        if (state.budget === null && uBudget !== null) {
          state.budget = uBudget;
        }
      }
    }

    return {
      sessionId,
      userId: row.user_id ? String(row.user_id) : null,
      user,
      state,
      messages
    };
  }

  /**
   * Serializes state mutations for the same session using a dedicated connection advisory lock
   * without holding an open database transaction across external LLM/TTS network calls.
   */
  public async withSessionLock<T>(sessionId: string, fn: () => Promise<T>): Promise<T> {
    const lockKey = hashKeyToInt32(sessionId);
    const reserved = await this.conn.sql.reserve();
    try {
      await reserved`SELECT pg_advisory_lock(${lockKey})`;
      return await fn();
    } finally {
      await reserved`SELECT pg_advisory_unlock(${lockKey})`.catch(() => {});
      reserved.release();
    }
  }

  public async saveTurnOutcome(params: {
    sessionId: string;
    state: ShoppingState;
    turnId: string;
    userText?: string;
    assistantText?: string;
  }): Promise<void> {
    const { sessionId, state, turnId, userText, assistantText } = params;

    await this.conn.sql.begin(async (tx) => {
      const normalizedBudget = normalizeBudget(state.budget);
      const cleanPreferences = normalizePreferences(state.preferences);
      const cleanInstructions = normalizeInstructions(state.instructions);

      const updatedRows = await tx<{ user_id: string | null }[]>`
        UPDATE sessions
        SET budget = ${normalizedBudget},
            preferences = ${JSON.stringify(cleanPreferences)}::jsonb,
            instructions = ${JSON.stringify(cleanInstructions)}::jsonb,
            last_shown = ${JSON.stringify({
              last_search: state.last_search || [],
              last_recommendations: state.last_recommendations || [],
              last_order_product_ids: state.last_order_product_ids || []
            })}::jsonb,
            pending_order = ${state.pending_order ? JSON.stringify(state.pending_order) : null}::jsonb,
            order_placed = ${Boolean(state.order_placed)},
            order_total = ${state.order_total},
            turn_index = ${state.turn_index},
            confirmation_turn_index = ${state.confirmation_turn_index ?? null},
            guard_hits = ${state.guard_hits || 0},
            last_cart_action = ${state.last_cart_action ? JSON.stringify(state.last_cart_action) : null}::jsonb,
            updated_at = now()
        WHERE id = ${sessionId}::uuid
        RETURNING user_id
      `;

      // Sync profile changes back to users strictly for signed-in sessions.
      const ownerUserId = updatedRows[0]?.user_id ? String(updatedRows[0].user_id) : null;
      if (ownerUserId) {
        await tx`
          UPDATE users
          SET preferences = ${JSON.stringify(cleanPreferences)}::jsonb,
              instructions = ${JSON.stringify(cleanInstructions)}::jsonb,
              default_budget = ${normalizedBudget},
              updated_at = now()
          WHERE id = ${ownerUserId}::uuid
        `;
      }

      // Sync cart_items with state.cart
      await tx`DELETE FROM cart_items WHERE session_id = ${sessionId}::uuid`;
      const entries = Object.entries(state.cart || {}).filter(([, qty]) => qty > 0);
      for (const [productId, qty] of entries) {
        await tx`
          INSERT INTO cart_items (session_id, product_id, quantity, updated_at)
          VALUES (${sessionId}::uuid, ${productId}, ${qty}, now())
          ON CONFLICT (session_id, product_id) DO UPDATE
          SET quantity = EXCLUDED.quantity, updated_at = now()
        `;
      }

      if (userText && userText.trim()) {
        await tx`
          INSERT INTO messages (session_id, role, content, turn_id)
          VALUES (${sessionId}::uuid, 'user', ${userText.trim()}, ${turnId})
        `;
      }
      if (assistantText && assistantText.trim()) {
        await tx`
          INSERT INTO messages (session_id, role, content, turn_id)
          VALUES (${sessionId}::uuid, 'assistant', ${assistantText.trim()}, ${turnId})
        `;
      }
    });
  }

  public async updateTruncatedAssistantMessage(
    sessionId: string,
    heardText: string
  ): Promise<void> {
    const trimmed = (heardText || '').trim();
    if (!trimmed) return;

    await this.conn.sql`
      UPDATE messages
      SET content = ${trimmed}
      WHERE id = (
        SELECT id FROM messages
        WHERE session_id = ${sessionId}::uuid AND role = 'assistant'
        ORDER BY id DESC
        LIMIT 1
      )
    `;
  }

  public async resetSession(sessionId: string): Promise<SessionRecord> {
    const fresh = createInitialState();
    await this.conn.sql.begin(async (tx) => {
      const sessRows = await tx<{ user_id: string | null }[]>`
        SELECT user_id FROM sessions WHERE id = ${sessionId}::uuid LIMIT 1
      `;
      const ownerUserId = sessRows[0]?.user_id ? String(sessRows[0].user_id) : null;

      let preservedPrefs: Record<string, any> = {};
      let preservedInstructions: string[] = [];
      let preservedBudget: number | null = null;

      if (ownerUserId) {
        const uRows = await tx<any[]>`
          SELECT preferences, instructions, default_budget
          FROM users
          WHERE id = ${ownerUserId}::uuid
          LIMIT 1
        `;
        if (uRows.length > 0) {
          preservedPrefs = normalizePreferences(uRows[0].preferences);
          preservedInstructions = normalizeInstructions(uRows[0].instructions);
          preservedBudget = normalizeBudget(uRows[0].default_budget);
        }
      }

      await tx`DELETE FROM cart_items WHERE session_id = ${sessionId}::uuid`;
      await tx`DELETE FROM messages WHERE session_id = ${sessionId}::uuid`;
      await tx`
        UPDATE sessions
        SET budget = ${preservedBudget},
            preferences = ${JSON.stringify(preservedPrefs)}::jsonb,
            instructions = ${JSON.stringify(preservedInstructions)}::jsonb,
            last_shown = '[]'::jsonb,
            pending_order = null,
            order_placed = false,
            order_total = null,
            turn_index = ${fresh.turn_index},
            confirmation_turn_index = null,
            guard_hits = 0,
            last_cart_action = null,
            updated_at = now()
        WHERE id = ${sessionId}::uuid
      `;
    });
    return this.loadSession(sessionId);
  }

  /**
   * Attaches or merges a guest session's cart, messages, profile, and orders into an authenticated user.
   */
  public async mergeGuestSessionIntoUser(params: {
    guestSessionId: string;
    userId: string;
  }): Promise<string> {
    const { guestSessionId, userId } = params;

    return await this.conn.sql.begin(async (tx) => {
      const guestRows = await tx<any[]>`
        SELECT preferences, instructions, budget
        FROM sessions
        WHERE id = ${guestSessionId}::uuid
        LIMIT 1
      `;
      const guestProfile: UserProfileFields = {
        preferences: normalizePreferences(guestRows[0]?.preferences),
        instructions: normalizeInstructions(guestRows[0]?.instructions),
        budget: normalizeBudget(guestRows[0]?.budget)
      };

      const userRows = await tx<any[]>`
        SELECT preferences, instructions, default_budget
        FROM users
        WHERE id = ${userId}::uuid
        LIMIT 1
      `;
      const storedUserProfile: UserProfileFields = {
        preferences: normalizePreferences(userRows[0]?.preferences),
        instructions: normalizeInstructions(userRows[0]?.instructions),
        budget: normalizeBudget(userRows[0]?.default_budget)
      };

      const existingUserSessions = await tx<any[]>`
        SELECT id, preferences, instructions, budget
        FROM sessions
        WHERE user_id = ${userId}::uuid AND id <> ${guestSessionId}::uuid AND expires_at > now()
        ORDER BY updated_at DESC
        LIMIT 1
      `;

      // Attach guest orders to user regardless
      await tx`
        UPDATE orders
        SET user_id = ${userId}::uuid
        WHERE session_id = ${guestSessionId}::uuid AND user_id IS NULL
      `;

      if (existingUserSessions.length === 0) {
        const merged = mergeProfiles(storedUserProfile, guestProfile);
        await tx`
          UPDATE users
          SET preferences = ${JSON.stringify(merged.preferences)}::jsonb,
              instructions = ${JSON.stringify(merged.instructions)}::jsonb,
              default_budget = ${merged.budget},
              updated_at = now()
          WHERE id = ${userId}::uuid
        `;
        await tx`
          UPDATE sessions
          SET user_id = ${userId}::uuid,
              preferences = ${JSON.stringify(merged.preferences)}::jsonb,
              instructions = ${JSON.stringify(merged.instructions)}::jsonb,
              budget = ${merged.budget},
              updated_at = now()
          WHERE id = ${guestSessionId}::uuid
        `;
        return guestSessionId;
      }

      const targetRow = existingUserSessions[0];
      const targetSessionId = String(targetRow.id);
      const targetProfile: UserProfileFields = {
        preferences: normalizePreferences(targetRow.preferences),
        instructions: normalizeInstructions(targetRow.instructions),
        budget: normalizeBudget(targetRow.budget)
      };
      const merged = mergeProfiles(storedUserProfile, targetProfile, guestProfile);

      await tx`
        UPDATE users
        SET preferences = ${JSON.stringify(merged.preferences)}::jsonb,
            instructions = ${JSON.stringify(merged.instructions)}::jsonb,
            default_budget = ${merged.budget},
            updated_at = now()
        WHERE id = ${userId}::uuid
      `;
      await tx`
        UPDATE sessions
        SET preferences = ${JSON.stringify(merged.preferences)}::jsonb,
            instructions = ${JSON.stringify(merged.instructions)}::jsonb,
            budget = ${merged.budget},
            updated_at = now()
        WHERE id = ${targetSessionId}::uuid
      `;

      // Merge guest cart items into target user session
      const guestCart = await tx<{ product_id: string; quantity: number }[]>`
        SELECT product_id, quantity FROM cart_items WHERE session_id = ${guestSessionId}::uuid
      `;
      for (const item of guestCart) {
        await tx`
          INSERT INTO cart_items (session_id, product_id, quantity, updated_at)
          VALUES (${targetSessionId}::uuid, ${item.product_id}, ${item.quantity}, now())
          ON CONFLICT (session_id, product_id) DO UPDATE
          SET quantity = cart_items.quantity + EXCLUDED.quantity, updated_at = now()
        `;
      }

      // Copy recent guest messages into target session
      await tx`
        INSERT INTO messages (session_id, role, content, turn_id, created_at)
        SELECT ${targetSessionId}::uuid, role, content, turn_id, created_at
        FROM messages
        WHERE session_id = ${guestSessionId}::uuid
        ORDER BY id ASC
      `;

      // Move guest orders pointer & clean up guest session
      await tx`
        UPDATE orders SET session_id = ${targetSessionId}::uuid
        WHERE session_id = ${guestSessionId}::uuid
      `;
      await tx`DELETE FROM sessions WHERE id = ${guestSessionId}::uuid`;

      return targetSessionId;
    });
  }

  public async listOrders(params: {
    sessionId: string;
    userId?: string | null;
    limit?: number;
  }): Promise<OrderSummary[]> {
    const { sessionId, userId } = params;
    const rawLimit = params.limit ?? 25;
    const safeLimit = Number.isFinite(rawLimit)
      ? Math.max(1, Math.min(25, Math.floor(rawLimit)))
      : 25;

    const orderRows = userId
      ? await this.conn.sql<any[]>`
          SELECT id, total_inr, status, created_at
          FROM orders
          WHERE user_id = ${userId}::uuid
          ORDER BY created_at DESC
          LIMIT ${safeLimit}
        `
      : await this.conn.sql<any[]>`
          SELECT id, total_inr, status, created_at
          FROM orders
          WHERE session_id = ${sessionId}::uuid
          ORDER BY created_at DESC
          LIMIT ${safeLimit}
        `;

    if (orderRows.length === 0) return [];
    const orderIds = orderRows.map((o: any) => String(o.id));
    const itemRows = await this.conn.sql<any[]>`
      SELECT order_id, product_id, product_name, quantity, unit_price_inr, line_total_inr
      FROM order_items
      WHERE order_id = ANY(${orderIds})
      ORDER BY id ASC
    `;

    const itemsByOrder = new Map<string, OrderSummary['items']>();
    for (const it of itemRows) {
      const oid = String(it.order_id);
      if (!itemsByOrder.has(oid)) itemsByOrder.set(oid, []);
      itemsByOrder.get(oid)!.push({
        product_id: String(it.product_id),
        product_name: String(it.product_name),
        quantity: Number(it.quantity),
        unit_price_inr: Number(it.unit_price_inr),
        line_total_inr: Number(it.line_total_inr)
      });
    }

    return orderRows.map((o: any) => ({
      id: String(o.id),
      total_inr: Number(o.total_inr),
      status: String(o.status),
      created_at: new Date(o.created_at).toISOString(),
      items: itemsByOrder.get(String(o.id)) || []
    }));
  }
}
