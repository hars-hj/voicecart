// client/src/services/sseFallback.ts
// REST + POST /api/turn SSE fallback helpers.

import type {
  AppConfig,
  CatalogProduct,
  ChatMessage,
  InterruptionStats,
  OrderSummary,
  PublicUser,
  SessionSyncData,
  ShoppingState,
  TurnController,
  TurnEventCallback,
  VoiceSettings
} from '../types/protocol';

export interface ParsedSSEEvent {
  event: string;
  data: unknown;
}

export interface SendTurnSSEOptions {
  sessionId?: string | null;
  turnId: string;
  audioBlob?: Blob | null;
  text?: string | null;
  state?: Partial<ShoppingState>;
  messages?: ChatMessage[];
  profile?: Record<string, unknown>;
  interrupted?: InterruptionStats | null;
  settings?: Partial<VoiceSettings>;
  noAudioReply?: boolean;
  signal?: AbortSignal;
}

export const FALLBACK_CONFIG: AppConfig = {
  slowTimerMs: 25000,
  vad: {
    endSilenceMs: 1100,
    negativeSpeechThreshold: 0.3,
    prerollMs: 400,
    bargeinMinMs: 350,
    duckVolume: 0.2
  },
  voiceDefaults: {
    speakerEn: 'ishita',
    pace: 1.0
  },
  fixedPhrases: {
    greeting: '/audio/greeting_en.wav',
    didnt_catch: '/audio/didnt_catch_en.wav',
    error: '/audio/error_en.wav',
    slow: '/audio/slow_en.wav'
  }
};

export async function checkHealth(): Promise<boolean> {
  try {
    const res = await fetch('/health', { credentials: 'include' });
    if (!res.ok) return false;
    const data = (await res.json()) as { ok?: boolean };
    return Boolean(data?.ok);
  } catch {
    return false;
  }
}

export async function fetchConfig(): Promise<AppConfig> {
  try {
    const res = await fetch('/api/config', { credentials: 'include' });
    if (!res.ok) {
      throw new Error(`Failed to fetch config: HTTP ${res.status}`);
    }
    return (await res.json()) as AppConfig;
  } catch {
    return FALLBACK_CONFIG;
  }
}

export async function fetchSession(): Promise<SessionSyncData> {
  const res = await fetch('/api/session', { credentials: 'include' });
  if (!res.ok) {
    throw new Error(`Session fetch failed: HTTP ${res.status}`);
  }
  return (await res.json()) as SessionSyncData;
}

export async function fetchOrders(): Promise<OrderSummary[]> {
  const res = await fetch('/api/orders', { credentials: 'include' });
  if (!res.ok) {
    throw new Error(`Orders fetch failed: HTTP ${res.status}`);
  }
  const data = (await res.json()) as { orders?: OrderSummary[] };
  return Array.isArray(data.orders) ? data.orders : [];
}

export interface AuthApiResult {
  ok: boolean;
  user?: PublicUser;
  session_id?: string;
  error?: string;
}

export async function loginAccount(email: string, password: string): Promise<AuthApiResult> {
  const res = await fetch('/api/auth/login', {
    method: 'POST',
    credentials: 'include',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password })
  });
  const body = (await res.json().catch(() => ({}))) as {
    user?: PublicUser;
    session_id?: string;
    error?: string;
  };
  if (!res.ok) {
    return { ok: false, error: body.error || `Sign in failed (HTTP ${res.status}).` };
  }
  return { ok: true, user: body.user, session_id: body.session_id };
}

export async function registerAccount(
  name: string,
  email: string,
  password: string
): Promise<AuthApiResult> {
  const res = await fetch('/api/auth/register', {
    method: 'POST',
    credentials: 'include',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name, email, password })
  });
  const body = (await res.json().catch(() => ({}))) as {
    user?: PublicUser;
    session_id?: string;
    error?: string;
  };
  if (!res.ok) {
    return { ok: false, error: body.error || `Account creation failed (HTTP ${res.status}).` };
  }
  return { ok: true, user: body.user, session_id: body.session_id };
}

export async function logoutAccount(): Promise<{ ok: boolean; error?: string }> {
  const res = await fetch('/api/auth/logout', {
    method: 'POST',
    credentials: 'include'
  });
  if (!res.ok) {
    const body = (await res.json().catch(() => ({}))) as { error?: string };
    return { ok: false, error: body.error || `Sign out failed (HTTP ${res.status}).` };
  }
  return { ok: true };
}

interface ProductsPageResponse {
  items?: CatalogProduct[];
  total?: number;
  page?: number;
  pageSize?: number;
}

/**
 * Loads display metadata for all catalog items (used strictly for brand, rating,
 * diet, in_stock, category, and optional image_url enrichment—never price/cart math).
 */
export async function fetchAllCatalogProducts(): Promise<CatalogProduct[]> {
  try {
    const firstRes = await fetch('/api/products?page=1&page_size=100', {
      credentials: 'include'
    });
    if (!firstRes.ok) {
      return [];
    }
    const firstPage = (await firstRes.json()) as ProductsPageResponse;
    const collected: CatalogProduct[] = Array.isArray(firstPage.items)
      ? [...firstPage.items]
      : [];
    const total = typeof firstPage.total === 'number' ? firstPage.total : collected.length;
    const pageSize = typeof firstPage.pageSize === 'number' && firstPage.pageSize > 0
      ? firstPage.pageSize
      : 100;

    if (total > collected.length) {
      const totalPages = Math.min(10, Math.ceil(total / pageSize));
      const remainingPromises: Promise<CatalogProduct[]>[] = [];
      for (let page = 2; page <= totalPages; page += 1) {
        remainingPromises.push(
          fetch(`/api/products?page=${page}&page_size=${pageSize}`, {
            credentials: 'include'
          })
            .then((res) => (res.ok ? (res.json() as Promise<ProductsPageResponse>) : null))
            .then((json) => (json && Array.isArray(json.items) ? json.items : []))
            .catch(() => [])
        );
      }
      const pages = await Promise.all(remainingPromises);
      for (const items of pages) {
        collected.push(...items);
      }
    }

    return collected;
  } catch {
    return [];
  }
}

export async function resetServerSession(): Promise<{
  ok: boolean;
  session_id?: string | null;
  state: ShoppingState;
  cart_lines: SessionSyncData['cart_lines'];
  cart_total: number;
  messages: ChatMessage[];
}> {
  const res = await fetch('/api/session/reset', {
    method: 'POST',
    credentials: 'include'
  });
  if (!res.ok) {
    throw new Error(`Session reset failed: HTTP ${res.status}`);
  }
  return (await res.json()) as {
    ok: boolean;
    session_id?: string | null;
    state: ShoppingState;
    cart_lines: SessionSyncData['cart_lines'];
    cart_total: number;
    messages: ChatMessage[];
  };
}

export function parseSSEBuffer(buffer: string): {
  events: ParsedSSEEvent[];
  remaining: string;
} {
  const events: ParsedSSEEvent[] = [];
  const parts = buffer.split('\n\n');
  const remaining = parts.pop() || '';

  for (const part of parts) {
    const trimmed = part.trim();
    if (!trimmed) continue;

    let eventName = 'message';
    let dataStr = '';

    for (const rawLine of part.split('\n')) {
      const line = rawLine.trim();
      if (!line || line.startsWith(':')) continue;
      if (line.startsWith('event:')) {
        eventName = line.slice(6).trim();
      } else if (line.startsWith('data:')) {
        const value = line.slice(5).trim();
        dataStr = dataStr ? `${dataStr}\n${value}` : value;
      }
    }

    if (dataStr) {
      try {
        events.push({ event: eventName, data: JSON.parse(dataStr) });
      } catch {
        events.push({ event: eventName, data: dataStr });
      }
    }
  }

  return { events, remaining };
}

export async function sendTurnSSE(
  options: SendTurnSSEOptions,
  onEvent: TurnEventCallback
): Promise<TurnController> {
  const {
    sessionId,
    turnId,
    audioBlob,
    text,
    state,
    messages = [],
    profile,
    interrupted,
    settings,
    noAudioReply = false,
    signal
  } = options;

  const abortController = new AbortController();
  let stateReceived = false;

  if (signal) {
    signal.addEventListener('abort', () => abortController.abort(), { once: true });
  }

  const payload: Record<string, unknown> = {
    session_id: sessionId,
    turn_id: turnId,
    ...(text ? { text } : {}),
    no_audio_reply: Boolean(noAudioReply),
    state: state || {},
    messages: messages.slice(-20),
    ...(profile ? { profile } : {}),
    ...(interrupted
      ? {
          interrupted,
          ...(interrupted.heard_text ? { heard_text: interrupted.heard_text } : {})
        }
      : {}),
    ...(settings ? { settings } : {})
  };

  const formData = new FormData();
  formData.append('payload', JSON.stringify(payload));
  if (audioBlob) {
    formData.append('audio', audioBlob, 'turn.wav');
  }

  const emitParsedEvents = (events: ParsedSSEEvent[]) => {
    for (const { event, data } of events) {
      if (event === 'state') {
        stateReceived = true;
      }
      const enriched =
        typeof data === 'object' && data !== null
          ? { ...(data as Record<string, unknown>), turn_id: (data as { turn_id?: string }).turn_id || turnId }
          : data;
      onEvent(event, enriched, turnId);
    }
  };

  try {
    const response = await fetch('/api/turn', {
      method: 'POST',
      credentials: 'include',
      body: formData,
      signal: abortController.signal,
      headers: {
        Accept: 'text/event-stream'
      }
    });

    if (!response.ok) {
      const errBody = await response.text().catch(() => '');
      throw new Error(`Turn request failed: HTTP ${response.status} ${response.statusText} ${errBody}`);
    }

    if (!response.body) {
      throw new Error('Response body is null, cannot stream SSE.');
    }

    const reader = response.body.getReader();
    const decoder = new TextDecoder('utf-8');
    let buffer = '';

    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const parsed = parseSSEBuffer(buffer);
      buffer = parsed.remaining;
      emitParsedEvents(parsed.events);
    }

    if (buffer.trim()) {
      const flushed = parseSSEBuffer(`${buffer}\n\n`);
      emitParsedEvents(flushed.events);
    }
  } catch (err) {
    const errName = err instanceof Error ? err.name : '';
    if (errName !== 'AbortError') {
      onEvent(
        'error',
        {
          turn_id: turnId,
          code: 'network_error',
          message: err instanceof Error ? err.message : 'Network error',
          recoverable: true,
          spoken_key: 'error'
        },
        turnId
      );
      throw err;
    }
  }

  return {
    abort: () => {
      // Never abort a turn's stream before its `state` event has arrived.
      if (!stateReceived) {
        return false;
      }
      abortController.abort();
      return true;
    },
    isStateReceived: () => stateReceived
  };
}
