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
import { computeScriptLetterRatios } from '../util/telugu';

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
    turn_id?: string;
    state: ShoppingState;
    cart_lines: CartLine[];
    cart_total: number;
    order_event?: any;
    assistant_text?: string;
    total_sentences?: number;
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

  console.log(`\n========================================`);
  console.log(`[Pipeline] ▶ Turn ${turnId} started`);
  console.log(`[Pipeline] Audio: ${payload.audioBuffer ? `${payload.audioBuffer.length} bytes` : 'none'} | Input text: "${payload.text || ''}"`);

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
      console.log(`[Pipeline:STT] Transcribing audio with adapter: ${sttAdapter.name}...`);
      try {
        const sttRes = await sttAdapter.transcribe(payload.audioBuffer);
        userText = (sttRes.text || '').trim();
        sttLanguageCode = sttRes.language_code;
        sttDurationMs = sttRes.duration_ms;
        console.log(`[Pipeline:STT] ✓ Transcribed: "${userText}" (lang: ${sttLanguageCode || 'auto'}, duration: ${sttDurationMs}ms)`);
      } catch (sttErr: any) {
        console.error(`[Pipeline:STT] ✗ Error: ${sttErr?.message}`);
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
        console.warn(`[Pipeline:STT] ⚠ Empty or unintelligible speech detected (letters count: ${letters.length}).`);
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
    console.log(`[Pipeline:Lang] User language classified as: '${userLang}' for text: "${userText}"`);

    // Emit transcript event
    callbacks.onTranscript?.({
      turn_id: turnId,
      text: userText,
      user_language: userLang,
      stt_language_code: sttLanguageCode
    });

    if (!userText) {
      console.warn(`[Pipeline] ⚠ No user text available for turn.`);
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
      mode: userLang === 'en' ? 'en' : 'codemix',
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
          let content = (m.text || '').slice(0, 2000);
          if (userLang === 'en') {
            content = content.replace(/[\u0C00-\u0C7F]+/g, '').trim();
          }
          historyMessages.push({
            role: m.role,
            content
          });
        }
      }
    }

    let currentUserText = userText;
    if (userLang === 'en') {
      currentUserText = currentUserText.replace(/[\u0C00-\u0C7F]+/g, '').trim();
    }

    historyMessages.push({
      role: 'user',
      content: currentUserText
    });

    // 6. Run LLM tool loop
    const adapter = options.adapterOverride || options.llmAdapterOverride || createLLMAdapter(payload.settings?.llm_profile);
    console.log(`[Pipeline:LLM] Running LLM tool loop with profile: '${adapter.name}'...`);

    let productsEmittedThisTurn = false;

    const loopResult = await runToolLoop(
      systemPrompt,
      historyMessages,
      state,
      adapter,
      {
        catalog,
        userLanguage: userLang,
        userText,
        callbacks: {
          onTool: (t) => {
           console.log(`[Pipeline:Tool] Executed '${t.name}' -> ${t.ok ? 'success' : 'failed'}`);
            callbacks.onTool?.(t);
          },
          onProducts: (prodEvent) => {
            productsEmittedThisTurn = true;
            callbacks.onProducts?.(prodEvent);
          },
          onStatus: callbacks.onStatus
        }
      }
    );

    console.log(`[Pipeline:LLM] ✓ LLM finished in ${loopResult.durationsMs.reduce((a, b) => a + b, 0)}ms. Tools executed: ${loopResult.toolCallsExecuted.length}. Reply: "${loopResult.replyText.slice(0, 120)}..."`);

    // Intent-gated auto-discovery fallback for product inquiries (if no tool was executed)
    const isNonDiscoveryIntent = (text: string): boolean => {
      const lower = text.toLowerCase().trim();
      // Cart & summary queries
      if (/(^|\b)(cart|total|bill|how much|in my cart|in the cart|view cart|show cart|what('s| is) in my cart|బిల్లు|మొత్తం|కార్ట్)(\b|$)/i.test(lower)) return true;
      // Checkout & confirmations
      if (/(^|\b)(yes|no|confirm|cancel|stop|order|checkout|place order|done|avunu|vaddu|sare)(\b|$)/i.test(lower)) return true;
      // Budget & preferences
      if (/(^|\b)(budget|limit|preference|vegetarian|non-veg|brand)(\b|$)/i.test(lower)) return true;
      // Small talk & greetings
      if (/(^|\b)(hello|hi|hey|good morning|good evening|thanks|thank you|bye|goodbye|namaste|okay|ok|sari)(\b|$)/i.test(lower)) return true;
      return false;
    };

    if (loopResult.toolCallsExecuted.length === 0 && userText) {
      if (!isNonDiscoveryIntent(userText)) {
        const autoSearch = catalog.search(userText, { limit: 5 });
        if (autoSearch.matches_count > 0 && autoSearch.products.length > 0) {
          state.last_shown = autoSearch.products.map((p, idx) => ({
            rank: idx + 1,
            product_id: p.id,
            name: p.name,
            name_te: p.name_te,
            price: p.price_inr
          }));
          callbacks.onProducts?.({
            kind: 'search',
            items: autoSearch.products
          });
          productsEmittedThisTurn = true;
          console.log(`[Pipeline:AutoDiscovery] Auto-surfaced ${autoSearch.products.length} products for query: "${userText}"`);
        }
      }
    }

    // If no discovery or recommendation tool surfaced products on this turn,
    // emit a clear event so stale or irrelevant product cards are hidden in the UI
    if (!productsEmittedThisTurn) {
      callbacks.onProducts?.({
        kind: 'clear',
        items: []
      });
    }

    // 7. Check for order event
    let orderEvent: any = undefined;
    for (const tc of loopResult.toolCallsExecuted) {
      if (tc.name === 'place_order' && tc.result.status === 'success' && tc.result.order_event) {
        orderEvent = tc.result.order_event;
        console.log(`[Pipeline:Order] 🎉 Order placed! ID: ${orderEvent.order_id}, Total: ₹${orderEvent.total}`);
        break;
      }
    }

    // 8. Text cleanup & sentence splitting for TTS
    const textLang = userLang === 'te' ? 'te' : 'en';
    const normalizedReply = normalizeForTTS(loopResult.replyText, textLang);
    const sentences = splitSentences(normalizedReply);
    console.log(`[Pipeline:TTS] Split text into ${sentences.length} sentences for synthesis (${textLang}):`);
    sentences.forEach((s, i) => console.log(`   [${i + 1}] "${s}"`));

    // 9. Emit complete state event BEFORE any sentence events (Section 4 & 6.2)
    const cartLines = getCartLines(state.cart, catalog);
    const cartTotal = getCartTotal(state.cart, catalog);
    console.log(`[Pipeline:State] Emitting state (Cart items: ${Object.keys(state.cart).length}, total: ₹${cartTotal}, budget: ₹${state.budget})`);

    callbacks.onState?.({
      turn_id: turnId,
      state,
      cart_lines: cartLines,
      cart_total: cartTotal,
      order_event: orderEvent,
      assistant_text: loopResult.replyText,
      total_sentences: sentences.length
    });

    let ttsFirstMs = 0;

    if (payload.no_audio_reply) {
      // Offline / tests mode without TTS
      for (let i = 0; i < sentences.length; i++) {
        const sText = sentences[i];
        const sLang: 'te' | 'en' = userLang === 'en' ? 'en' : classifySentenceLanguage(sText);
        const langCode: 'te-IN' | 'en-IN' = userLang === 'en' ? 'en-IN' : (sLang === 'te' ? 'te-IN' : 'en-IN');
        const speaker = userLang === 'en'
          ? (payload.settings?.tts_speaker_en || 'meera')
          : (sLang === 'te' ? (payload.settings?.tts_speaker_te || 'ananya') : (payload.settings?.tts_speaker_en || 'meera'));

        if (process.env.DEBUG_LLM_INPUT === '1') {
          const { teluguRatio } = computeScriptLetterRatios(sText);
          console.log(JSON.stringify({
            debug_type: 'tts_sentence',
            sentence_index: i,
            text: sText,
            telugu_script_ratio: teluguRatio,
            language_code: langCode,
            speaker: speaker
          }));
        }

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
        const sLang: 'te' | 'en' = userLang === 'en' ? 'en' : classifySentenceLanguage(sentenceText);
        const normalizedSentence = normalizeForTTS(sentenceText, sLang);
        const langCode: 'te-IN' | 'en-IN' = userLang === 'en' ? 'en-IN' : (sLang === 'te' ? 'te-IN' : 'en-IN');
        const speaker = userLang === 'en'
          ? (payload.settings?.tts_speaker_en || 'meera')
          : (sLang === 'te' ? (payload.settings?.tts_speaker_te || 'ananya') : (payload.settings?.tts_speaker_en || 'meera'));
        const pace = payload.settings?.tts_pace;
        const t0 = Date.now();

        if (process.env.DEBUG_LLM_INPUT === '1') {
          const { teluguRatio } = computeScriptLetterRatios(sentenceText);
          console.log(JSON.stringify({
            debug_type: 'tts_sentence',
            sentence_index: idx,
            text: sentenceText,
            telugu_script_ratio: teluguRatio,
            language_code: langCode,
            speaker: speaker
          }));
        }

        let audioB64 = '';
        try {
          const ttsRes = await ttsAdapter.synthesize(normalizedSentence, langCode, speaker, pace);
          audioB64 = ttsRes.audio_b64;
          console.log(`[Pipeline:TTS] ✓ Sentence ${idx + 1}/${sentences.length} synthesized in ${Date.now() - t0}ms (${sLang})`);
        } catch (errFirst: any) {
          console.warn(`[Pipeline:TTS] ⚠ Sentence ${idx + 1} initial synthesis failed: ${errFirst?.message}. Retrying...`);
          // Retry once on failure (Section 14.3)
          try {
            const ttsRes = await ttsAdapter.synthesize(normalizedSentence, langCode, speaker, pace);
            audioB64 = ttsRes.audio_b64;
            console.log(`[Pipeline:TTS] ✓ Sentence ${idx + 1} retry succeeded in ${Date.now() - t0}ms`);
          } catch (errRetry: any) {
            console.error(`[Pipeline:TTS] ✗ Sentence ${idx + 1} persistent failure: ${errRetry?.message}. Falling back to empty audio.`);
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
    console.log(`[Pipeline] 🏁 Turn ${turnId} complete in ${totalMs}ms (STT: ${sttDurationMs}ms, First TTS: ${ttsFirstMs}ms)`);
    console.log(`========================================\n`);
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
