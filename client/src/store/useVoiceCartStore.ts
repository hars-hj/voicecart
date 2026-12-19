// client/src/store/useVoiceCartStore.ts
// Reactive view state for VoiceCart. WebSocket, AudioContext, VAD, and playback live outside React.

import { create } from 'zustand';
import {
  createInitialShoppingState,
  type AgentPhase,
  type CartLine,
  type CatalogProduct,
  type ChatMessage,
  type DrawerId,
  type EventLogEntry,
  type OrderSummary,
  type PublicUser,
  type ShoppingState,
  type StorageMode,
  type ToastNotice,
  type ToastTone,
  type TurnMetrics,
  type VoiceInputMode,
  type WsStatus
} from '../types/protocol';
import { voiceController } from '../services/voiceController';

const MAX_EVENT_LOG_ENTRIES = 50;
const LOCAL_ORDERS_KEY = 'vsa.client.v1.orders';

function loadLocalOrders(): OrderSummary[] {
  try {
    if (typeof localStorage === 'undefined') return [];
    const raw = localStorage.getItem(LOCAL_ORDERS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as OrderSummary[]) : [];
  } catch {
    return [];
  }
}

function saveLocalOrders(orders: OrderSummary[]): void {
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(LOCAL_ORDERS_KEY, JSON.stringify(orders));
    }
  } catch {
    // Ignore storage failures.
  }
}

let eventSeq = 0;
let toastTimer: ReturnType<typeof setTimeout> | null = null;

function formatClock(date = new Date()): string {
  return date.toLocaleTimeString('en-IN', {
    hour12: false,
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit'
  });
}

export interface VoiceCartStoreState {
  // Connection & session
  sessionId: string | null;
  wsStatus: WsStatus;
  storageMode: StorageMode;
  user: PublicUser | null;
  serverOnline: boolean;

  // Voice runtime
  isStarted: boolean;
  inputMode: VoiceInputMode;
  isMuted: boolean;
  isHoldPressed: boolean;
  agentPhase: AgentPhase;
  partialTranscript: string;
  captureMode: 'worklet' | 'script-processor' | 'none';
  lastError: string | null;
  autoplayBlocked: boolean;

  // Backend-owned shopping state (replaced atomically on session_sync / state)
  shoppingState: ShoppingState;
  cartLines: CartLine[];
  cartTotal: number;
  messages: ChatMessage[];
  orders: OrderSummary[];

  // Display-only product metadata cache (enriched from GET /api/products & /ws products events)
  catalogById: Record<string, CatalogProduct>;

  // Debug telemetry & lightweight UI overlays
  lastMetrics: TurnMetrics | null;
  eventLog: EventLogEntry[];
  activeDrawer: DrawerId;
  busyActionKeys: Record<string, boolean>;
  localOrders: OrderSummary[];
  toastNotice: ToastNotice | null;

  // Internal state updaters (called by voiceController)
  setServerOnline: (online: boolean) => void;
  setWsStatus: (status: WsStatus) => void;
  setStorageMode: (mode: StorageMode) => void;
  setSessionId: (id: string | null) => void;
  setIsStarted: (started: boolean) => void;
  setInputModeState: (mode: VoiceInputMode) => void;
  setIsMutedState: (muted: boolean) => void;
  setIsHoldPressed: (pressed: boolean) => void;
  setAgentPhase: (phase: AgentPhase) => void;
  setPartialTranscript: (text: string) => void;
  setCaptureMode: (mode: 'worklet' | 'script-processor' | 'none') => void;
  setLastError: (error: string | null) => void;
  setAutoplayBlocked: (blocked: boolean) => void;
  applySessionSnapshot: (snapshot: {
    storageMode: StorageMode;
    sessionId: string | null;
    user: PublicUser | null;
    shoppingState: ShoppingState;
    cartLines: CartLine[];
    cartTotal: number;
    messages: ChatMessage[];
  }) => void;
  applyServerState: (payload: {
    shoppingState: ShoppingState;
    cartLines: CartLine[];
    cartTotal: number;
  }) => void;
  setMessages: (messages: ChatMessage[]) => void;
  setOrders: (orders: OrderSummary[]) => void;
  mergeCatalogProducts: (products: CatalogProduct[]) => void;
  setLastMetrics: (metrics: TurnMetrics | null) => void;
  pushEventLog: (
    direction: EventLogEntry['direction'],
    type: string,
    summary: string,
    turnId?: string
  ) => void;
  clearEventLog: () => void;
  openDrawer: (drawer: Exclude<DrawerId, null>) => void;
  closeDrawer: () => void;
  setActionBusy: (key: string, busy: boolean) => void;
  addLocalOrder: (order: OrderSummary) => void;
  clearLocalOrders: () => void;
  showToast: (
    message: string,
    options?: {
      tone?: ToastTone;
      action?: ToastNotice['action'];
      durationMs?: number;
    }
  ) => void;
  clearToast: () => void;

  // Public UI actions delegating directly to voiceController
  startSession: () => Promise<void>;
  setInputMode: (mode: VoiceInputMode) => void;
  toggleMute: () => void;
  startHoldToTalk: () => void;
  stopHoldToTalk: () => void;
  sendText: (text: string) => Promise<void>;
  resetSession: () => Promise<void>;
  clearAllData: () => Promise<void>;
  refreshOrders: () => Promise<void>;
  dismissError: () => void;
  resumeAudioAfterBlock: () => void;
}

export const useVoiceCartStore = create<VoiceCartStoreState>((set) => ({
  sessionId: null,
  wsStatus: 'disconnected',
  storageMode: 'stateless',
  user: null,
  serverOnline: false,

  isStarted: false,
  inputMode: 'live',
  isMuted: false,
  isHoldPressed: false,
  agentPhase: 'idle',
  partialTranscript: '',
  captureMode: 'none',
  lastError: null,
  autoplayBlocked: false,

  shoppingState: createInitialShoppingState(),
  cartLines: [],
  cartTotal: 0,
  messages: [],
  orders: [],
  catalogById: {},

  lastMetrics: null,
  eventLog: [],
  activeDrawer: null,
  busyActionKeys: {},
  localOrders: loadLocalOrders(),
  toastNotice: null,

  setServerOnline: (serverOnline) => set({ serverOnline }),
  setWsStatus: (wsStatus) => set({ wsStatus }),
  setStorageMode: (storageMode) => set({ storageMode }),
  setSessionId: (sessionId) => set({ sessionId }),
  setIsStarted: (isStarted) => set({ isStarted }),
  setInputModeState: (inputMode) => set({ inputMode }),
  setIsMutedState: (isMuted) => set({ isMuted }),
  setIsHoldPressed: (isHoldPressed) => set({ isHoldPressed }),
  setAgentPhase: (agentPhase) => set({ agentPhase }),
  setPartialTranscript: (partialTranscript) => set({ partialTranscript }),
  setCaptureMode: (captureMode) => set({ captureMode }),
  setLastError: (lastError) => set({ lastError }),
  setAutoplayBlocked: (autoplayBlocked) => set({ autoplayBlocked }),

  applySessionSnapshot: (snapshot) =>
    set({
      storageMode: snapshot.storageMode,
      sessionId: snapshot.sessionId,
      user: snapshot.user,
      shoppingState: {
        ...snapshot.shoppingState,
        cart_lines: snapshot.cartLines
      },
      cartLines: snapshot.cartLines,
      cartTotal: snapshot.cartTotal,
      messages: snapshot.messages
    }),

  applyServerState: ({ shoppingState, cartLines, cartTotal }) =>
    set({
      shoppingState: {
        ...shoppingState,
        cart_lines: cartLines
      },
      cartLines,
      cartTotal
    }),

  setMessages: (messages) => set({ messages }),
  setOrders: (orders) => set({ orders }),
  mergeCatalogProducts: (products) =>
    set((state) => {
      if (!Array.isArray(products) || products.length === 0) return state;
      const next: Record<string, CatalogProduct> = { ...state.catalogById };
      let changed = false;
      for (let i = 0; i < products.length; i += 1) {
        const raw = products[i];
        if (!raw || typeof raw !== 'object') continue;
        const pid = raw.id || raw.product_id;
        if (!pid) continue;
        const existing = next[pid];
        next[pid] = {
          ...(existing || {}),
          ...raw,
          id: pid
        };
        changed = true;
      }
      return changed ? { catalogById: next } : state;
    }),
  setLastMetrics: (lastMetrics) => set({ lastMetrics }),

  pushEventLog: (direction, type, summary, turnId) =>
    set((state) => {
      eventSeq += 1;
      const entry: EventLogEntry = {
        id: eventSeq,
        ts: formatClock(),
        direction,
        type,
        turnId: turnId ? turnId.slice(0, 8) : undefined,
        summary
      };
      const next = [entry, ...state.eventLog];
      if (next.length > MAX_EVENT_LOG_ENTRIES) {
        next.length = MAX_EVENT_LOG_ENTRIES;
      }
      return { eventLog: next };
    }),

  clearEventLog: () => set({ eventLog: [] }),
  openDrawer: (drawer) => set({ activeDrawer: drawer }),
  closeDrawer: () => set({ activeDrawer: null }),
  setActionBusy: (key, busy) =>
    set((state) => {
      if (busy) {
        if (state.busyActionKeys[key]) return state;
        return { busyActionKeys: { ...state.busyActionKeys, [key]: true } };
      }
      if (!state.busyActionKeys[key]) return state;
      const next = { ...state.busyActionKeys };
      delete next[key];
      return { busyActionKeys: next };
    }),
  addLocalOrder: (order) =>
    set((state) => {
      if (state.localOrders.some((o) => o.id === order.id)) return state;
      const next = [order, ...state.localOrders].slice(0, 25);
      saveLocalOrders(next);
      return { localOrders: next };
    }),
  clearLocalOrders: () => {
    try {
      if (typeof localStorage !== 'undefined') {
        localStorage.removeItem(LOCAL_ORDERS_KEY);
      }
    } catch {
      // Ignore storage failures.
    }
    set({ localOrders: [] });
  },
  showToast: (message, options) => {
    if (toastTimer) {
      clearTimeout(toastTimer);
      toastTimer = null;
    }
    const notice: ToastNotice = {
      message,
      tone: options?.tone ?? 'default',
      ...(options?.action ? { action: options.action } : {})
    };
    set({ toastNotice: notice });
    // Keep actionable confirmation/override toasts open until clicked or dismissed.
    if (options?.action && options.durationMs === undefined) {
      return;
    }
    const durationMs = options?.durationMs ?? 3600;
    toastTimer = setTimeout(() => {
      toastTimer = null;
      set({ toastNotice: null });
    }, durationMs);
  },
  clearToast: () => {
    if (toastTimer) {
      clearTimeout(toastTimer);
      toastTimer = null;
    }
    set({ toastNotice: null });
  },

  startSession: () => voiceController.startSession(),
  setInputMode: (mode) => voiceController.setInputMode(mode),
  toggleMute: () => voiceController.toggleMute(),
  startHoldToTalk: () => voiceController.startHoldToTalk(),
  stopHoldToTalk: () => voiceController.stopHoldToTalk(),
  sendText: (text) => voiceController.sendText(text),
  resetSession: () => voiceController.resetSession(),
  clearAllData: () => voiceController.clearAllData(),
  refreshOrders: () => voiceController.refreshOrders(),
  dismissError: () => set({ lastError: null }),
  resumeAudioAfterBlock: () => voiceController.resumeAudioAfterBlock()
}));
