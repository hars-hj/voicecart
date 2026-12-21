import { describe, it, expect } from 'vitest';
import { PostgresSessionStore } from '../../src/core/sessionStore';
import { createInitialState } from '../../src/core/state';
import { defaultCatalog } from '../../src/tools/catalog';

interface MockUserRow {
  id: string;
  email: string;
  name: string;
  preferences: Record<string, any>;
  instructions: string[];
  default_budget: number | null;
}

interface MockSessionRow {
  id: string;
  user_id: string | null;
  budget: number | null;
  preferences: Record<string, any>;
  instructions: string[];
  last_shown: any;
  pending_order: any;
  order_placed: boolean;
  order_total: number | null;
  turn_index: number;
  confirmation_turn_index: number | null;
  guard_hits: number;
  last_cart_action: any;
}

function createFakeDb(seed: { users: MockUserRow[]; sessions: MockSessionRow[] }) {
  const users = new Map(seed.users.map((u) => [u.id, structuredClone(u)]));
  const sessions = new Map(seed.sessions.map((s) => [s.id, structuredClone(s)]));
  const cartItems = new Map<string, Map<string, number>>();
  const messages = new Map<string, Array<{ role: string; content: string; turn_id: string }>>();
  let userUpdatesCount = 0;

  const normalize = (strings: TemplateStringsArray) =>
    strings.join('?').replace(/\s+/g, ' ').trim().toLowerCase();

  const sql: any = async (strings: TemplateStringsArray, ...values: any[]) => {
    const q = normalize(strings);

    if (q.includes('from sessions') && q.includes('where id =') && q.includes('select user_id')) {
      const s = sessions.get(String(values[0]));
      return s ? [{ user_id: s.user_id }] : [];
    }

    if (q.includes('from sessions') && q.includes('where id =') && q.includes('select preferences')) {
      const s = sessions.get(String(values[0]));
      return s
        ? [{ preferences: s.preferences, instructions: s.instructions, budget: s.budget }]
        : [];
    }

    if (q.includes('from sessions') && q.includes('where id =')) {
      const s = sessions.get(String(values[0]));
      return s ? [structuredClone(s)] : [];
    }

    if (q.includes('from sessions') && q.includes('where user_id =')) {
      const userId = String(values[0]);
      const excludeId = String(values[1]);
      for (const s of sessions.values()) {
        if (s.user_id === userId && s.id !== excludeId) {
          return [{ id: s.id, preferences: s.preferences, instructions: s.instructions, budget: s.budget }];
        }
      }
      return [];
    }

    if (q.includes('from users') && q.includes('where id =')) {
      const u = users.get(String(values[0]));
      return u ? [structuredClone(u)] : [];
    }

    if (q.startsWith('select') && q.includes('from cart_items where session_id =')) {
      const map = cartItems.get(String(values[0]));
      if (!map) return [];
      return Array.from(map.entries()).map(([product_id, quantity]) => ({ product_id, quantity }));
    }

    if (q.startsWith('select') && q.includes('from messages where session_id =')) {
      const list = messages.get(String(values[0])) || [];
      return [...list].reverse();
    }

    if (q.startsWith('update sessions set budget =') && q.includes('returning user_id')) {
      const sessionId = String(values[11]);
      const s = sessions.get(sessionId);
      if (!s) return [];
      s.budget = values[0];
      s.preferences = JSON.parse(values[1]);
      s.instructions = JSON.parse(values[2]);
      s.last_shown = JSON.parse(values[3]);
      s.pending_order = values[4] ? JSON.parse(values[4]) : null;
      s.order_placed = Boolean(values[5]);
      s.order_total = values[6];
      s.turn_index = Number(values[7]);
      s.confirmation_turn_index = values[8];
      s.guard_hits = Number(values[9]);
      s.last_cart_action = values[10] ? JSON.parse(values[10]) : null;
      return [{ user_id: s.user_id }];
    }

    if (q.startsWith('update sessions set budget =')) {
      const sessionId = String(values[4]);
      const s = sessions.get(sessionId);
      if (s) {
        s.budget = values[0];
        s.preferences = JSON.parse(values[1]);
        s.instructions = JSON.parse(values[2]);
        s.last_shown = [];
        s.pending_order = null;
        s.order_placed = false;
        s.order_total = null;
        s.turn_index = Number(values[3]);
        s.confirmation_turn_index = null;
        s.guard_hits = 0;
        s.last_cart_action = null;
      }
      return [];
    }

    if (q.startsWith('update sessions set user_id =')) {
      const sessionId = String(values[4]);
      const s = sessions.get(sessionId);
      if (s) {
        s.user_id = String(values[0]);
        s.preferences = JSON.parse(values[1]);
        s.instructions = JSON.parse(values[2]);
        s.budget = values[3];
      }
      return [];
    }

    if (q.startsWith('update sessions set preferences =')) {
      const sessionId = String(values[3]);
      const s = sessions.get(sessionId);
      if (s) {
        s.preferences = JSON.parse(values[0]);
        s.instructions = JSON.parse(values[1]);
        s.budget = values[2];
      }
      return [];
    }

    if (q.startsWith('update users set preferences =')) {
      userUpdatesCount += 1;
      const userId = String(values[3]);
      const u = users.get(userId);
      if (u) {
        u.preferences = JSON.parse(values[0]);
        u.instructions = JSON.parse(values[1]);
        u.default_budget = values[2];
      }
      return [];
    }

    if (q.startsWith('delete from cart_items')) {
      cartItems.delete(String(values[0]));
      return [];
    }

    if (q.startsWith('delete from messages')) {
      messages.delete(String(values[0]));
      return [];
    }

    if (q.startsWith('insert into cart_items')) {
      const sid = String(values[0]);
      if (!cartItems.has(sid)) cartItems.set(sid, new Map());
      cartItems.get(sid)!.set(String(values[1]), Number(values[2]));
      return [];
    }

    if (q.startsWith('insert into messages')) {
      if (q.includes('select')) {
        return [];
      }
      const sid = String(values[0]);
      if (!messages.has(sid)) messages.set(sid, []);
      messages.get(sid)!.push({
        role: String(values[1]),
        content: String(values[2]),
        turn_id: String(values[3])
      });
      return [];
    }

    if (q.startsWith('delete from sessions')) {
      sessions.delete(String(values[0]));
      return [];
    }

    if (q.startsWith('update orders')) {
      return [];
    }

    throw new Error(`Unexpected SQL in fake DB: ${q}`);
  };

  sql.begin = async (fn: (tx: any) => Promise<any>) => fn(sql);

  return {
    conn: { sql, db: {} as any, close: async () => {} },
    users,
    sessions,
    cartItems,
    messages,
    getUserUpdatesCount: () => userUpdatesCount
  };
}

describe('PostgresSessionStore cross-session user profile persistence', () => {
  it('hydrates profile on loadSession, syncs mutations only for signed-in users, and preserves profile on resetSession', async () => {
    const db = createFakeDb({
      users: [
        {
          id: 'u-1',
          email: 'ananya@example.com',
          name: 'Ananya',
          preferences: { diet: 'veg' },
          instructions: ['Keep answers concise'],
          default_budget: 500
        }
      ],
      sessions: [
        {
          id: 's-user',
          user_id: 'u-1',
          budget: null,
          preferences: {},
          instructions: [],
          last_shown: [],
          pending_order: null,
          order_placed: false,
          order_total: null,
          turn_index: 0,
          confirmation_turn_index: null,
          guard_hits: 0,
          last_cart_action: null
        },
        {
          id: 's-guest',
          user_id: null,
          budget: null,
          preferences: {},
          instructions: [],
          last_shown: [],
          pending_order: null,
          order_placed: false,
          order_total: null,
          turn_index: 0,
          confirmation_turn_index: null,
          guard_hits: 0,
          last_cart_action: null
        }
      ]
    });

    const store = new PostgresSessionStore(db.conn, defaultCatalog, 30);

    // 1. Hydrates saved user profile on loadSession
    const loadedUser = await store.loadSession('s-user');
    expect(loadedUser.state.preferences).toEqual({ diet: 'veg' });
    expect(loadedUser.state.instructions).toEqual(['Keep answers concise']);
    expect(loadedUser.state.budget).toBe(500);

    // 2. saveTurnOutcome for signed-in user syncs profile changes back to users
    const updatedState = createInitialState();
    updatedState.cart = { P013: 2 };
    updatedState.budget = 750;
    updatedState.preferences = { diet: 'veg', brand_preference: ['Amul'] };
    updatedState.instructions = ['Keep answers concise', 'Call me Ananya'];
    updatedState.turn_index = 2;

    await store.saveTurnOutcome({
      sessionId: 's-user',
      state: updatedState,
      turnId: 't-1',
      userText: 'Set my budget to 750',
      assistantText: 'Budget updated.'
    });

    expect(db.getUserUpdatesCount()).toBe(1);
    expect(db.users.get('u-1')).toMatchObject({
      preferences: { diet: 'veg', brand_preference: ['Amul'] },
      instructions: ['Keep answers concise', 'Call me Ananya'],
      default_budget: 750
    });

    // 3. saveTurnOutcome for guest session NEVER touches users
    const guestState = createInitialState();
    guestState.budget = 999;
    guestState.preferences = { diet: 'non_veg' };
    guestState.instructions = ['Guest only'];
    await store.saveTurnOutcome({
      sessionId: 's-guest',
      state: guestState,
      turnId: 't-g1'
    });
    expect(db.getUserUpdatesCount()).toBe(1);
    expect(db.users.get('u-1')?.default_budget).toBe(750);

    // 4. resetSession on signed-in user clears cart/messages but preserves profile
    const resetUser = await store.resetSession('s-user');
    expect(resetUser.state.cart).toEqual({});
    expect(resetUser.messages).toEqual([]);
    expect(resetUser.state.turn_index).toBe(0);
    expect(resetUser.state.preferences).toEqual({ diet: 'veg', brand_preference: ['Amul'] });
    expect(resetUser.state.instructions).toEqual(['Keep answers concise', 'Call me Ananya']);
    expect(resetUser.state.budget).toBe(750);

    // 5. resetSession on guest wipes everything
    const resetGuest = await store.resetSession('s-guest');
    expect(resetGuest.state.preferences).toEqual({});
    expect(resetGuest.state.instructions).toEqual([]);
    expect(resetGuest.state.budget).toBeNull();
  });

  it('merges guest preferences, instructions, and budget into user profile on login', async () => {
    const db = createFakeDb({
      users: [
        {
          id: 'u-1',
          email: 'ananya@example.com',
          name: 'Ananya',
          preferences: { diet: 'veg', default_pack_size: '1 kg' },
          instructions: ['Keep answers concise'],
          default_budget: 400
        }
      ],
      sessions: [
        {
          id: 's-guest',
          user_id: null,
          budget: 600,
          preferences: { default_pack_size: '5 kg', brand_preference: ['Heritage'] },
          instructions: ['keep answers concise', 'Prefer evening delivery'],
          last_shown: [],
          pending_order: null,
          order_placed: false,
          order_total: null,
          turn_index: 1,
          confirmation_turn_index: null,
          guard_hits: 0,
          last_cart_action: null
        }
      ]
    });

    const store = new PostgresSessionStore(db.conn, defaultCatalog, 30);
    const mergedId = await store.mergeGuestSessionIntoUser({
      guestSessionId: 's-guest',
      userId: 'u-1'
    });

    expect(mergedId).toBe('s-guest');
    expect(db.users.get('u-1')).toMatchObject({
      preferences: {
        diet: 'veg',
        default_pack_size: '5 kg',
        brand_preference: ['Heritage']
      },
      instructions: ['Keep answers concise', 'Prefer evening delivery'],
      default_budget: 600
    });
  });
});
