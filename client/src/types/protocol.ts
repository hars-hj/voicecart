// client/src/types/protocol.ts
// Shared TypeScript protocol and domain interfaces matching src/api/ws.ts and src/types.ts.

export type AgentPhase =
  | 'idle'
  | 'calibrating'
  | 'listening'
  | 'thinking'
  | 'speaking'
  | 'interrupted';

export type VoiceInputMode = 'live' | 'hold';

export type WsStatus = 'connecting' | 'connected' | 'disconnected';

export type StorageMode = 'postgres' | 'stateless';

export type DrawerId = 'orders' | 'preferences' | 'debug' | null;

export type ToastTone = 'default' | 'success' | 'warning' | 'error';

export interface ToastNotice {
  message: string;
  tone?: ToastTone;
  action?: {
    label: string;
    onClick: () => void;
  };
}

export type UiActionName =
  | 'add_to_cart'
  | 'batch_add_to_cart'
  | 'update_quantity'
  | 'remove_from_cart'
  | 'clear_cart'
  | 'set_budget'
  | 'clear_budget'
  | 'save_preference'
  | 'remove_preference'
  | 'save_instruction'
  | 'clear_instructions'
  | 'request_order_confirmation'
  | 'place_order';

export interface BatchAddItemArg {
  product_id: string;
  quantity: number;
  unit?: 'pack' | 'piece' | 'kg' | 'g' | 'l' | 'ml';
}

export type UiActionArgs =
  | {
      action: 'add_to_cart';
      product_id: string;
      quantity?: number;
      unit?: 'pack' | 'piece' | 'kg' | 'g' | 'l' | 'ml';
      confirm_over_budget?: boolean;
    }
  | {
      action: 'batch_add_to_cart';
      items: BatchAddItemArg[];
      confirm_over_budget?: boolean;
    }
  | {
      action: 'update_quantity';
      product_id: string;
      quantity: number;
      unit?: 'pack' | 'piece' | 'kg' | 'g' | 'l' | 'ml';
    }
  | {
      action: 'remove_from_cart';
      product_id: string;
    }
  | {
      action: 'clear_cart';
      confirm?: boolean;
    }
  | {
      action: 'set_budget';
      amount_inr: number;
    }
  | {
      action: 'clear_budget';
    }
  | {
      action: 'save_preference';
      key: 'diet' | 'brand_preference' | 'avoided_ingredients' | 'default_pack_size';
      value: string | string[];
    }
  | {
      action: 'remove_preference';
      key: 'diet' | 'brand_preference' | 'avoided_ingredients' | 'default_pack_size';
    }
  | {
      action: 'save_instruction';
      text: string;
    }
  | {
      action: 'clear_instructions';
    }
  | {
      action: 'request_order_confirmation';
    }
  | {
      action: 'place_order';
      confirmation_id: string;
    };

export interface UiActionResultData {
  ok: boolean;
  action_id?: string;
  action: UiActionName | string;
  summary?: string;
  context_note?: string;
  data?: Record<string, unknown>;
  order_event?: {
    id?: string;
    order_id?: string;
    items?: CartLine[];
    total?: number;
  };
  state?: ShoppingState;
  cart_lines?: CartLine[];
  cart_total?: number;
  error_code?: string;
  message?: string;
  details?: Record<string, unknown>;
  suggested_next_action?: string;
}

export type DietType = 'veg' | 'non_veg' | 'na';

export interface CatalogProduct {
  id: string;
  product_id?: string;
  name: string;
  brand?: string | null;
  category?: string;
  subcategory?: string;
  pack?: string;
  price_inr: number;
  in_stock: boolean;
  rating?: number;
  diet?: DietType;
  fractional?: boolean;
  image_url?: string | null;
  aliases?: string[];
  tags?: string[];
  attributes?: Record<string, string | number>;
}

export interface DisplayProduct {
  product_id: string;
  rank?: number;
  name: string;
  brand: string | null;
  pack: string;
  price_inr: number;
  in_stock: boolean;
  rating: number | null;
  diet: DietType;
  fractional: boolean;
  category: string;
  subcategory: string;
  image_url: string | null;
}

export interface ProductPriceChange {
  product_id?: string;
  name?: string;
  old_unit_price?: number;
  new_unit_price?: number;
}

export interface UnitRate {
  rate_per_unit: number;
  unit: string;
  pack_size: string;
}

export interface CartLine {
  product_id: string;
  name: string;
  qty: number;
  unit_price: number;
  line_total: number;
}

export interface PendingOrder {
  confirmation_id: string;
  cart_hash: string;
  cart_total: number;
  confirmation_turn: number;
  refreshed_by_cart_change?: boolean;
  items_count?: number;
  price_changes?: ProductPriceChange[];
}

export interface LastShownItem {
  rank: number;
  product_id: string;
  name?: string;
  price?: number;
  pack?: string;
  unit_rate?: UnitRate | null;
  brand?: string | null;
  rating?: number;
  diet?: DietType;
  in_stock?: boolean;
  category?: string;
  subcategory?: string;
  fractional?: boolean;
  image_url?: string | null;
}

export interface CartActionPointer {
  action: 'add' | 'update' | 'replace' | 'remove';
  product_id: string;
  previous_product_id?: string;
  quantity?: number;
  timestamp?: number;
}

export interface ShoppingState {
  cart: Record<string, number>;
  cart_unit_prices?: Record<string, number>;
  cart_lines?: CartLine[];
  budget: number | null;
  last_search: LastShownItem[];
  last_recommendations: LastShownItem[];
  last_shown?: LastShownItem[];
  preferences: Record<string, unknown>;
  instructions: string[];
  pending_order: PendingOrder | null;
  pending_over_budget_turn?: number | null;
  pending_clear_cart_turn?: number | null;
  order_placed: boolean;
  order_total: number | null;
  turn_index: number;
  confirmation_turn_index?: number | null;
  guard_hits: number;
  last_cart_action?: CartActionPointer;
}

export interface PublicUser {
  id: string;
  email: string;
  name: string;
  preferences?: Record<string, unknown>;
  instructions?: string[];
  default_budget?: number | null;
}

export interface ChatMessage {
  role: 'user' | 'assistant';
  text: string;
  turn_id?: string;
  turnId?: string;
  ts?: string;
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
    unit_price_inr?: number;
  }>;
}

export interface InterruptionStats {
  heard_sentences: number;
  total_sentences: number;
  heard_text: string;
}

export interface VadConfig {
  speechThreshold: number;
  positiveSpeechThreshold: number;
  bargeinThreshold: number;
  bargeinMinMs: number;
  endSilenceMs: number;
  negativeSpeechThreshold: number;
  prerollMs: number;
  duckVolume: number;
  minUtteranceMs: number;
  minSpeechMs: number;
  minSpeechFrames: number;
  redemptionFrames: number;
  preSpeechPadFrames: number;
  maxUtteranceS: number;
}

export interface VoiceSettings {
  tts_pace: number;
  tts_speaker_en: string;
  speechThreshold: number;
  bargeinThreshold: number;
  bargeinMinMs: number;
  endSilenceMs: number;
  negativeSpeechThreshold: number;
  prerollMs: number;
  duckVolume: number;
  [key: string]: unknown;
}

export interface FixedPhrasesManifest {
  greeting?: string | { en?: string };
  didnt_catch?: string | { en?: string };
  error?: string | { en?: string };
  slow?: string | { en?: string };
  [key: string]: string | { en?: string } | undefined;
}

export interface AppConfig {
  slowTimerMs?: number;
  vad?: Partial<VadConfig>;
  voiceDefaults?: {
    speakerEn?: string;
    enSpeaker?: string;
    pace?: number;
  };
  fixedPhrases?: FixedPhrasesManifest;
}

export interface TurnMetrics {
  stt_ms: number;
  llm_calls: Array<{ ms: number; tool_calls: number }>;
  tts_first_ms: number;
  total_ms: number;
}

export interface SessionSyncData {
  mode: StorageMode;
  session_id: string | null;
  user: PublicUser | null;
  state: ShoppingState;
  cart_lines: CartLine[];
  cart_total: number;
  messages: ChatMessage[];
}

export interface StateEventData {
  turn_id?: string;
  state: ShoppingState;
  cart_lines: CartLine[];
  cart_total: number;
  order_event?: Record<string, unknown>;
  assistant_text?: string;
  total_sentences?: number;
}

export interface SentenceEventData {
  turn_id?: string;
  index: number;
  text: string;
  normalized_text?: string;
  language: 'te' | 'en';
  mime: string;
  audio_b64: string;
  ms_tts: number;
}

export interface ReplyEventData {
  turn_id?: string;
  text?: string;
  assistant_text?: string;
}

export interface DoneEventData {
  turn_id?: string;
  assistant_text?: string;
  metrics?: TurnMetrics;
  warnings?: string[];
}

export interface ErrorEventData {
  turn_id?: string;
  code: string;
  recoverable: boolean;
  spoken_key?: string;
  message?: string;
}

export interface ToolEventData {
  turn_id?: string;
  name: string;
  args_summary: string;
  ok: boolean;
  ms: number;
}

export interface ProductsEventData {
  turn_id?: string;
  kind: 'search' | 'compare' | 'complementary' | 'clear';
  items: unknown[];
}

export interface StatusEventData {
  turn_id?: string;
  phase: string;
}

export interface TranscriptEventData {
  turn_id?: string;
  text: string;
  coalesced?: boolean;
  replaces_turn_id?: string;
}

// Server -> Client /ws frames.
// Note: Current backend emits assistant text on `state`/`done` and audio on `sentence`;
// `reply` is included in the union for forward compatibility with the migration contract.
export type ServerEvent =
  | { type: 'pong' }
  | { type: 'session_sync'; data: SessionSyncData }
  | { type: 'stt_partial'; turn_id?: string; data: TranscriptEventData }
  | { type: 'transcript'; turn_id?: string; data: TranscriptEventData }
  | { type: 'status'; turn_id?: string; data: StatusEventData }
  | { type: 'tool'; turn_id?: string; data: ToolEventData }
  | { type: 'products'; turn_id?: string; data: ProductsEventData }
  | { type: 'state'; turn_id?: string; data: StateEventData }
  | { type: 'sentence'; turn_id?: string; data: SentenceEventData }
  | { type: 'reply'; turn_id?: string; data: ReplyEventData }
  | { type: 'done'; turn_id?: string; data: DoneEventData }
  | { type: 'ui_action_result'; turn_id?: string; data: UiActionResultData }
  | { type: 'error'; turn_id?: string; data: ErrorEventData };

export type ServerEventName = ServerEvent['type'];

// Client -> Server /ws frames.
export type ClientEvent =
  | { type: 'ping' }
  | {
      type: 'audio_start';
      session_id?: string | null;
      turn_id: string;
      no_audio_reply?: boolean;
      state?: Partial<ShoppingState>;
      messages?: ChatMessage[];
      profile?: Record<string, unknown>;
      interrupted?: InterruptionStats;
      heard_text?: string;
      settings?: Partial<VoiceSettings>;
    }
  | { type: 'audio_chunk'; audio_b64: string }
  | { type: 'audio_cancel'; turn_id?: string }
  | {
      type: 'audio_end';
      turn_id: string;
      state?: Partial<ShoppingState>;
      messages?: ChatMessage[];
      profile?: Record<string, unknown>;
      interrupted?: InterruptionStats;
      heard_text?: string;
      settings?: Partial<VoiceSettings>;
    }
  | {
      type: 'turn_start';
      session_id?: string | null;
      turn_id: string;
      text?: string;
      audio_b64?: string;
      no_audio_reply?: boolean;
      state?: Partial<ShoppingState>;
      messages?: ChatMessage[];
      profile?: Record<string, unknown>;
      interrupted?: InterruptionStats;
      heard_text?: string;
      settings?: Partial<VoiceSettings>;
    }
  | { type: 'turn_abort'; turn_id: string }
  | { type: 'playback_done'; turn_id: string }
  | ({
      type: 'ui_action';
      action_id: string;
      session_id?: string | null;
      state?: Partial<ShoppingState>;
      messages?: ChatMessage[];
    } & UiActionArgs);

export interface TurnController {
  abort: () => boolean;
  isStateReceived: () => boolean;
}

export type TurnEventCallback = (
  eventName: ServerEventName | string,
  data: unknown,
  turnId: string
) => void;

export interface EventLogEntry {
  id: number;
  ts: string;
  direction: 'in' | 'out' | 'sys';
  type: string;
  turnId?: string;
  summary: string;
}

export interface LocalProfile {
  liked_brands: string[];
  disliked_brands: string[];
  past_orders: Array<{
    id: string;
    ts: string;
    items: Array<{ product_id: string; qty: number }>;
    total: number;
  }>;
  name?: string;
  diet?: string;
}

export function createInitialShoppingState(): ShoppingState {
  return {
    cart: {},
    cart_unit_prices: {},
    cart_lines: [],
    budget: null,
    preferences: {},
    instructions: [],
    last_search: [],
    last_recommendations: [],
    pending_order: null,
    pending_over_budget_turn: null,
    pending_clear_cart_turn: null,
    order_placed: false,
    order_total: null,
    turn_index: 0,
    confirmation_turn_index: null,
    guard_hits: 0
  };
}
