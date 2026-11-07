import { ShoppingState, CartLine } from '../types';
import { Catalog, defaultCatalog } from '../tools/catalog';
import { recomputeState } from './state';
import { classifyUserLanguage, classifySentenceLanguage } from './language';
import { buildTurnSystemPrompt } from './prompt';
import { runToolLoop, ToolLoopCallbacks, ToolLoopResult } from './llmLoop';
import { LLMAdapter, ChatMessage } from '../adapters/llm/types';
import { createLLMAdapter } from '../adapters/llm';
import { getCartLines, getCartTotal } from '../tools/guards';

export interface TurnRequestPayload {
  session_id?: string;
  turn_id: string;
  text?: string;
  no_audio_reply?: boolean;
  state?: Partial<ShoppingState>;
  messages?: Array<{ role: 'user' | 'assistant'; text: string }>;
  profile?: any;
  interrupted?: { heard_sentences: number; total_sentences: number };
  settings?: {
    llm_profile?: string;
    [key: string]: any;
  };
}

export interface TurnCallbacks extends ToolLoopCallbacks {
  onTranscript?: (event: {
    turn_id: string;
    text: string;
    user_language: 'te' | 'en' | 'mixed';
    stt_language_code?: string;
  }) => void;
  onState?: (event: {
    state: ShoppingState;
    cart_lines: CartLine[];
    cart_total: number;
    order_event?: any;
  }) => void;
  onSentence?: (event: {
    index: number;
    text: string;
    language: 'te' | 'en';
    mime: string;
    audio_b64: string;
    ms_tts: number;
  }) => void;
  onDone?: (event: {
    turn_id: string;
    assistant_text: string;
    metrics: {
      stt_ms: number;
      llm_calls: Array<{ ms: number; tool_calls: number }>;
      tts_first_ms: number;
      total_ms: number;
    };
    warnings: string[];
  }) => void;
  onError?: (event: {
    code: string;
    recoverable: boolean;
    spoken_key?: string;
    message?: string;
  }) => void;
}

/**
 * Splits text into spoken sentences (Section 14.2):
 * - Splits on '.', '?', '!'
 * - Preserves decimals (e.g. 2.5 kg)
 * - Merges fragments shorter than 3 words with neighbor
 */
export function splitSentences(text: string): string[] {
  if (!text) return [];

  // Protect decimals like 2.5, 3.2 by replacing dot with placeholder
  const protectedText = text.replace(/(\d+)\.(\d+)/g, '$1\u200B$2');

  // Split on sentence boundaries: . ? ! ।
  const rawParts = protectedText.split(/([.?!।]+(?:\s+|$))/).filter(Boolean);

  const sentences: string[] = [];
  let current = '';

  for (let i = 0; i < rawParts.length; i++) {
    const part = rawParts[i];
    current += part;
    if (/[.?!।]+/.test(part) || i === rawParts.length - 1) {
      const restored = current.replace(/\u200B/g, '.').trim();
      if (restored) {
        sentences.push(restored);
      }
      current = '';
    }
  }

  if (sentences.length === 0 && text.trim()) {
    sentences.push(text.trim());
  }

  // Merge short fragments (< 3 words) with the preceding sentence
  const merged: string[] = [];
  for (const s of sentences) {
    const words = s.split(/\s+/).filter(Boolean);
    if (words.length < 3 && merged.length > 0) {
      merged[merged.length - 1] += ' ' + s;
    } else {
      merged.push(s);
    }
  }

  return merged.length > 0 ? merged : [text.trim()];
}

export async function processTurn(
  payload: TurnRequestPayload,
  callbacks: TurnCallbacks,
  options: {
    catalog?: Catalog;
    adapterOverride?: LLMAdapter;
  } = {}
): Promise<{ state: ShoppingState; replyText: string }> {
  const turnStart = Date.now();
  const turnId = payload.turn_id || `turn_${Date.now()}`;
  const catalog = options.catalog || defaultCatalog;

  try {
    // 1. Sanitize & recompute client state
    const state = recomputeState(payload.state, catalog);
    state.turn_index += 1;

    // 2. Classify language of user message
    const userText = payload.text ? payload.text.trim() : '';
    const userLang = classifyUserLanguage(userText);
    state.last_user_language = userLang;

    // Emit transcript
    callbacks.onTranscript?.({
      turn_id: turnId,
      text: userText,
      user_language: userLang
    });

    if (!userText) {
      callbacks.onError?.({
        code: 'empty_input',
        recoverable: true,
        spoken_key: 'didnt_catch',
        message: 'Empty user input.'
      });
      return { state, replyText: '' };
    }

    // 3. Build turn system prompt with compact CURRENT_STATE block
    const systemPrompt = buildTurnSystemPrompt(state, catalog, {
      userLanguage: userLang,
      profile: payload.profile,
      interrupted: payload.interrupted
    });

    // 4. Build message history window (max last 20 messages)
    const historyMessages: ChatMessage[] = [];
    if (Array.isArray(payload.messages)) {
      const last20 = payload.messages.slice(-20);
      for (const m of last20) {
        if (m.role === 'user' || m.role === 'assistant') {
          historyMessages.push({
            role: m.role,
            content: (m.text || '').slice(0, 2000)
          });
        }
      }
    }

    // Add current user turn
    historyMessages.push({
      role: 'user',
      content: userText
    });

    // 5. Run LLM tool loop
    const adapter = options.adapterOverride || createLLMAdapter(payload.settings?.llm_profile);

    const loopResult = await runToolLoop(
      systemPrompt,
      historyMessages,
      state,
      adapter,
      {
        catalog,
        callbacks: {
          onTool: callbacks.onTool,
          onProducts: callbacks.onProducts,
          onStatus: callbacks.onStatus
        }
      }
    );

    // 6. Check for order event (if order was successfully placed in this turn)
    let orderEvent: any = undefined;
    for (const tc of loopResult.toolCallsExecuted) {
      if (tc.name === 'place_order' && tc.result.status === 'success' && tc.result.order_event) {
        orderEvent = tc.result.order_event;
        break;
      }
    }

    // 7. Emit complete state event BEFORE any sentence events (Section 4 & 6.2)
    const cartLines = getCartLines(state.cart, catalog);
    const cartTotal = getCartTotal(state.cart, catalog);

    callbacks.onState?.({
      state,
      cart_lines: cartLines,
      cart_total: cartTotal,
      order_event: orderEvent
    });

    // 8. Split assistant reply into sentences and emit sentence events
    const sentences = splitSentences(loopResult.replyText);
    for (let i = 0; i < sentences.length; i++) {
      const sText = sentences[i];
      const sLang = classifySentenceLanguage(sText);
      callbacks.onSentence?.({
        index: i,
        text: sText,
        language: sLang,
        mime: 'audio/wav',
        audio_b64: '', // Text turns / pre-M3: audio_b64 empty
        ms_tts: 0
      });
    }

    // 9. Emit done event with metrics
    const totalMs = Date.now() - turnStart;
    callbacks.onDone?.({
      turn_id: turnId,
      assistant_text: loopResult.replyText,
      metrics: {
        stt_ms: 0,
        llm_calls: loopResult.durationsMs.map((ms) => ({
          ms,
          tool_calls: loopResult.toolCallsExecuted.length
        })),
        tts_first_ms: 0,
        total_ms: totalMs
      },
      warnings: []
    });

    return { state, replyText: loopResult.replyText };
  } catch (err: any) {
    callbacks.onError?.({
      code: 'server_error',
      recoverable: true,
      spoken_key: 'error',
      message: err?.message || 'An unexpected error occurred during turn processing.'
    });
    return { state: payload.state as ShoppingState, replyText: '' };
  }
}
