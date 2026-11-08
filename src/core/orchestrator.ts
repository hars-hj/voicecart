import { ShoppingState, CartLine } from '../types';
import { Catalog, defaultCatalog } from '../tools/catalog';
import { recomputeState } from './state';
import { classifyUserLanguage, classifySentenceLanguage } from './language';
import { buildTurnSystemPrompt } from './prompt';
import { runToolLoop, ToolLoopCallbacks } from './llmLoop';
import { LLMAdapter, ChatMessage } from '../adapters/llm/types';
import { createLLMAdapter } from '../adapters/llm';
import { STTAdapter } from '../adapters/stt/types';
import { createSTTAdapter } from '../adapters/stt';
import { TTSAdapter } from '../adapters/tts/types';
import { createTTSAdapter } from '../adapters/tts';
import { getCartLines, getCartTotal } from '../tools/guards';
import { normalizeForTTS } from '../speech/normalize';
import { splitSentences } from '../speech/sentences';

export interface TurnRequestPayload {
  session_id?: string;
  turn_id: string;
  text?: string;
  audioBuffer?: Buffer;
  no_audio_reply?: boolean;
  state?: Partial<ShoppingState>;
  messages?: Array<{ role: 'user' | 'assistant'; text: string }>;
  profile?: any;
  interrupted?: { heard_sentences: number; total_sentences: number };
  settings?: {
    llm_profile?: string;
    stt_provider?: string;
    tts_provider?: string;
    tts_speaker_te?: string;
    tts_speaker_en?: string;
    tts_pace?: number;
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
    normalized_text?: string;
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

export async function processTurn(
  payload: TurnRequestPayload,
  callbacks: TurnCallbacks,
  options: {
    catalog?: Catalog;
    adapterOverride?: LLMAdapter;
    llmAdapterOverride?: LLMAdapter;
    sttAdapterOverride?: STTAdapter;
    ttsAdapterOverride?: TTSAdapter;
  } = {}
): Promise<{ state: ShoppingState; replyText: string }> {
  const turnStart = Date.now();
  const turnId = payload.turn_id || `turn_${Date.now()}`;
  const catalog = options.catalog || defaultCatalog;

  try {
    // 1. Sanitize & recompute client state
    const state = recomputeState(payload.state, catalog);
    state.turn_index += 1;

    let userText = (payload.text || '').trim();
    let sttLanguageCode: string | undefined = undefined;
    let sttDurationMs = 0;

    // 2. STT Transcription if audioBuffer is provided
    if (payload.audioBuffer && payload.audioBuffer.length > 0) {
      const sttAdapter = options.sttAdapterOverride || createSTTAdapter(payload.settings?.stt_provider);
      try {
        const sttRes = await sttAdapter.transcribe(payload.audioBuffer);
        userText = (sttRes.text || '').trim();
        sttLanguageCode = sttRes.language_code;
        sttDurationMs = sttRes.duration_ms;
      } catch (sttErr: any) {
        callbacks.onError?.({
          code: 'stt_error',
          recoverable: true,
          spoken_key: 'error',
          message: sttErr?.message || 'Speech-to-text failure.'
        });
        return { state, replyText: '' };
      }

      // Check for empty or garbage transcript (< 2 letters per Section 9)
      const letters = userText.match(/\p{L}/gu) || [];
      if (letters.length < 2) {
        callbacks.onError?.({
          code: 'empty_transcript',
          recoverable: true,
          spoken_key: 'didnt_catch',
          message: 'Empty or unintelligible speech.'
        });
        return { state, replyText: '' };
      }
    }

    // 3. Classify language of user message
    const userLang = classifyUserLanguage(userText, sttLanguageCode);
    state.last_user_language = userLang;

    // Emit transcript event
    callbacks.onTranscript?.({
      turn_id: turnId,
      text: userText,
      user_language: userLang,
      stt_language_code: sttLanguageCode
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

    // 4. Build turn system prompt with compact CURRENT_STATE block
    const systemPrompt = buildTurnSystemPrompt(state, catalog, {
      userLanguage: userLang,
      profile: payload.profile,
      interrupted: payload.interrupted
    });

    // 5. Build message history window (max last 20 messages)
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

    historyMessages.push({
      role: 'user',
      content: userText
    });

    // 6. Run LLM tool loop
    const adapter = options.adapterOverride || options.llmAdapterOverride || createLLMAdapter(payload.settings?.llm_profile);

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

    // 7. Check for order event
    let orderEvent: any = undefined;
    for (const tc of loopResult.toolCallsExecuted) {
      if (tc.name === 'place_order' && tc.result.status === 'success' && tc.result.order_event) {
        orderEvent = tc.result.order_event;
        break;
      }
    }

    // 8. Emit complete state event BEFORE any sentence events (Section 4 & 6.2)
    const cartLines = getCartLines(state.cart, catalog);
    const cartTotal = getCartTotal(state.cart, catalog);

    callbacks.onState?.({
      state,
      cart_lines: cartLines,
      cart_total: cartTotal,
      order_event: orderEvent
    });

    // 9. Text cleanup & sentence splitting for TTS
    const textLang = userLang === 'te' ? 'te' : 'en';
    const normalizedReply = normalizeForTTS(loopResult.replyText, textLang);
    const sentences = splitSentences(normalizedReply);

    let ttsFirstMs = 0;

    if (payload.no_audio_reply) {
      // Offline / tests mode without TTS
      for (let i = 0; i < sentences.length; i++) {
        const sText = sentences[i];
        const sLang = classifySentenceLanguage(sText);
        callbacks.onSentence?.({
          index: i,
          text: sText,
          language: sLang,
          mime: 'audio/wav',
          audio_b64: '',
          ms_tts: 0
        });
      }
    } else {
      // Concurrent TTS synthesis with in-order emission (Section 14.3)
      const ttsAdapter = options.ttsAdapterOverride || createTTSAdapter(payload.settings?.tts_provider);

      const synthPromises = sentences.map(async (sentenceText, idx) => {
        const sLang = classifySentenceLanguage(sentenceText);
        const normalizedSentence = normalizeForTTS(sentenceText, sLang);
        const langCode: 'te-IN' | 'en-IN' = sLang === 'te' ? 'te-IN' : 'en-IN';
        const speaker = sLang === 'te' ? payload.settings?.tts_speaker_te : payload.settings?.tts_speaker_en;
        const pace = payload.settings?.tts_pace;
        const t0 = Date.now();

        let audioB64 = '';
        try {
          const ttsRes = await ttsAdapter.synthesize(normalizedSentence, langCode, speaker, pace);
          audioB64 = ttsRes.audio_b64;
        } catch (errFirst) {
          // Retry once on failure (Section 14.3)
          try {
            const ttsRes = await ttsAdapter.synthesize(normalizedSentence, langCode, speaker, pace);
            audioB64 = ttsRes.audio_b64;
          } catch (errRetry) {
            // Fall back to empty audio so text still displays
            audioB64 = '';
          }
        }

        return {
          index: idx,
          text: sentenceText,
          normalized_text: normalizedSentence,
          language: sLang,
          mime: 'audio/wav',
          audio_b64: audioB64,
          ms_tts: Date.now() - t0
        };
      });

      // Await in sequential order to emit sentence events in strict index order
      for (let i = 0; i < synthPromises.length; i++) {
        const sentenceEvent = await synthPromises[i];
        if (i === 0) {
          ttsFirstMs = sentenceEvent.ms_tts;
        }
        callbacks.onSentence?.(sentenceEvent);
      }
    }

    // 10. Emit done event
    const totalMs = Date.now() - turnStart;
    callbacks.onDone?.({
      turn_id: turnId,
      assistant_text: loopResult.replyText,
      metrics: {
        stt_ms: sttDurationMs,
        llm_calls: loopResult.durationsMs.map((ms) => ({
          ms,
          tool_calls: loopResult.toolCallsExecuted.length
        })),
        tts_first_ms: ttsFirstMs,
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
    return { state: recomputeState(payload.state, catalog), replyText: '' };
  }
}
