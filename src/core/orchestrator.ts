import { ShoppingState, CartLine } from '../types';
import { Catalog, defaultCatalog } from '../tools/catalog';
import { recomputeState } from './state';
import { buildStaticSystemPrompt, formatUserTurnWithState } from './prompt';
import { OrderHistoryProvider } from '../tools/registry';
import { runToolLoop, ToolLoopCallbacks, ToolCallExecutionRecord } from './llmLoop';
import { LLMAdapter, ChatMessage } from '../adapters/llm/types';
import { createLLMAdapter, ResilientLLMAdapter } from '../adapters/llm';
import { STTAdapter } from '../adapters/stt/types';
import { createSTTAdapter } from '../adapters/stt';
import { TTSAdapter } from '../adapters/tts/types';
import { createTTSAdapter } from '../adapters/tts';
import { config } from '../config';
import { getCartLines, getCartTotal } from '../tools/guards';
import { normalizeForTTS } from '../speech/normalize';
import { splitSentences } from '../speech/sentences';
import { StreamingTTSChunker, TTSChunk } from '../voice/ttsChunker';
import { SarvamTTSWsClient } from '../voice/sarvamTtsWs';
import { isAbortError, throwIfAborted } from '../util/abort';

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
    tts_speaker_en?: string;
    tts_pace?: number;
    [key: string]: any;
  };
}

export interface TurnCallbacks extends ToolLoopCallbacks {
  onTranscript?: (event: {
    turn_id: string;
    text: string;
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

export interface ProcessTurnResult {
  state: ShoppingState;
  replyText: string;
  userText?: string;
  interruptedInPhaseB?: boolean;
  executedToolCalls?: ToolCallExecutionRecord[];
}

export function formatPhaseBInterruptedMarker(toolCalls: ToolCallExecutionRecord[]): string {
  if (!toolCalls || toolCalls.length === 0) {
    return '[Interrupted before speaking]';
  }
  const summaries = toolCalls.map((tc) => {
    const r = tc.result;
    return `${tc.name}: ${JSON.stringify({
      status: r.status,
      ...(r.error_code ? { error_code: r.error_code } : {}),
      ...(r.message ? { message: r.message } : {}),
      ...(r.data ? { data: r.data } : {}),
      ...(r.confirmed_cart_state ? { confirmed_cart_state: r.confirmed_cart_state } : {})
    })}`;
  });
  return `[Tool trace before interruption: ${summaries.join(' | ')}]\n[Interrupted before speaking]`;
}

export async function processTurn(
  payload: TurnRequestPayload,
  callbacks: TurnCallbacks,
  options: {
    catalog?: Catalog;
    signal?: AbortSignal;
    sessionId?: string;
    userId?: string | null;
    sessionStore?: OrderHistoryProvider | null;
    overrideState?: ShoppingState;
    overrideMessages?: Array<{ role: 'user' | 'assistant'; text: string }>;
    onPersistTurn?: (data: {
      state: ShoppingState;
      userText: string;
      assistantText: string;
      turnId: string;
    }) => Promise<void>;
    onMutatingToolStart?: () => void;
    onSpeechStart?: () => void;
    skipSTT?: boolean;
    preTranscribedText?: string;
    adapterOverride?: LLMAdapter;
    llmAdapterOverride?: LLMAdapter;
    sttAdapterOverride?: STTAdapter;
    ttsAdapterOverride?: TTSAdapter;
    ttsWsClientOverride?: SarvamTTSWsClient;
  } = {}
): Promise<ProcessTurnResult> {
  const turnStart = Date.now();
  const turnId = payload.turn_id || `turn_${Date.now()}`;
  const catalog = options.catalog || defaultCatalog;

  console.log(`\n========================================`);
  console.log(`[Pipeline] ▶ Turn ${turnId} started`);
  console.log(`[Pipeline] Audio: ${payload.audioBuffer ? `${payload.audioBuffer.length} bytes` : 'none'} | Input text: "${payload.text || ''}"`);

  try {
    throwIfAborted(options.signal, 'Turn aborted before start');

    // 1. Load server-owned state if provided, else sanitize & recompute client state
    const state = options.overrideState
      ? recomputeState(options.overrideState, catalog)
      : recomputeState(payload.state, catalog);
    state.turn_index += 1;

    let userText = (options.preTranscribedText ?? payload.text ?? '').trim();
    let sttDurationMs = 0;

    // 2. STT Transcription if audioBuffer is provided (unless already transcribed by coordinator)
    if (!options.skipSTT && payload.audioBuffer && payload.audioBuffer.length > 0) {
      const sttAdapter = options.sttAdapterOverride || createSTTAdapter(payload.settings?.stt_provider);
      console.log(`[Pipeline:STT] Transcribing audio with adapter: ${sttAdapter.name}...`);
      try {
        const sttRes = await sttAdapter.transcribe(payload.audioBuffer, { signal: options.signal });
        userText = (sttRes.text || '').trim();
        sttDurationMs = sttRes.duration_ms;
        console.log(`[Pipeline:STT] Transcribed: "${userText}" (duration: ${sttDurationMs}ms)`);
      } catch (sttErr: any) {
        if (options.signal?.aborted || isAbortError(sttErr)) {
          throw sttErr;
        }
        console.error(`[Pipeline:STT] [ERROR] Error: ${sttErr?.message}`);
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
        console.warn(`[Pipeline:STT] [WARN] Empty or unintelligible speech detected (letters count: ${letters.length}).`);
        callbacks.onError?.({
          code: 'empty_transcript',
          recoverable: true,
          spoken_key: 'didnt_catch',
          message: 'Empty or unintelligible speech.'
        });
        return { state, replyText: '' };
      }
    }

    // Emit transcript event
    callbacks.onTranscript?.({
      turn_id: turnId,
      text: userText
    });

    if (!userText) {
      console.warn(`[Pipeline] [WARN] No user text available for turn.`);
      callbacks.onError?.({
        code: 'empty_input',
        recoverable: true,
        spoken_key: 'didnt_catch',
        message: 'Empty user input.'
      });
      return { state, replyText: '' };
    }

    // 3. Keep system prompt static for provider prefix caching; attach CURRENT_STATE to current turn
    const systemPrompt = buildStaticSystemPrompt();
    const currentUserTurnContent = formatUserTurnWithState(userText, state, catalog, {
      profile: payload.profile,
      interrupted: payload.interrupted
    });

    // 4. Build message history window (max last 20 messages; server-owned if overrideMessages passed)
    const sourceMessages = options.overrideMessages ?? payload.messages;
    const historyMessages: ChatMessage[] = [];
    if (Array.isArray(sourceMessages)) {
      const last20 = sourceMessages.slice(-20);
      for (const m of last20) {
        if (m.role === 'user' || m.role === 'assistant') {
          const content = (m.text || '').slice(0, 2000).trim();
          if (content) {
            historyMessages.push({
              role: m.role,
              content
            });
          }
        }
      }
    }

    historyMessages.push({
      role: 'user',
      content: currentUserTurnContent
    });

    // 5. Run LLM tool loop
    const rawAdapter = options.adapterOverride || options.llmAdapterOverride || createLLMAdapter(payload.settings?.llm_profile || config.llm.profile);
    const adapter = rawAdapter.name === 'mock' ? rawAdapter : new ResilientLLMAdapter(rawAdapter);
    console.log(`[Pipeline:LLM] Running LLM tool loop with profile: '${adapter.name}'...`);

    let productsEmittedThisTurn = false;
    let hasMutatedInTurn = false;

    const effectiveTtsProvider = payload.settings?.tts_provider || config.tts.provider || 'sarvam';
    const useSarvamWs =
      Boolean(options.ttsWsClientOverride) ||
      (!payload.no_audio_reply &&
        !options.ttsAdapterOverride &&
        effectiveTtsProvider === 'sarvam' &&
        Boolean(config.sarvamApiKey));

    const ttsChunker = useSarvamWs ? new StreamingTTSChunker() : null;
    let wsClient: SarvamTTSWsClient | null = useSarvamWs
      ? options.ttsWsClientOverride ||
        new SarvamTTSWsClient({
          speaker: payload.settings?.tts_speaker_en
        })
      : null;
    let wsFailed = false;
    const wsSentenceJobs: Array<{
      index: number;
      displayText: string;
      ttsText: string;
      promise: Promise<
        | { ok: true; audio_b64: string; mime: string; ms_tts: number }
        | { ok: false; error: any }
      >;
    }> = [];

    const enqueueWsChunk = (chunk: TTSChunk) => {
      if (!wsClient || wsFailed) return;
      const idx = wsSentenceJobs.length;
      const promise = wsClient
        .synthesizeSentence(chunk.ttsText, options.signal)
        .then((res) => ({ ok: true as const, ...res }))
        .catch((err) => {
          wsFailed = true;
          if (!isAbortError(err)) {
            console.warn(`[Pipeline:TTS-WS] Falling back to REST TTS: ${err?.message || err}`);
          }
          return { ok: false as const, error: err };
        });
      wsSentenceJobs.push({
        index: idx,
        displayText: chunk.displayText,
        ttsText: chunk.ttsText,
        promise
      });
    };

    let loopResult;
    try {
      loopResult = await runToolLoop(
        systemPrompt,
        historyMessages,
        state,
        adapter,
        {
          catalog,
          userText,
          sessionId: options.sessionId,
          userId: options.userId,
          turnId,
          sessionStore: options.sessionStore,
          signal: options.signal,
          onMutatingToolStart: () => {
            hasMutatedInTurn = true;
            options.onMutatingToolStart?.();
          },
          onTextDelta: (delta) => {
            if (!useSarvamWs || !ttsChunker || wsFailed) return;
            for (const chunk of ttsChunker.push(delta)) {
              enqueueWsChunk(chunk);
            }
          },
          onTextStreamReset: () => {
            if (!useSarvamWs || !ttsChunker) return;
            ttsChunker.reset();
            wsSentenceJobs.length = 0;
            if (wsClient && !options.ttsWsClientOverride) {
              wsClient.close();
              wsClient = new SarvamTTSWsClient({
                speaker: payload.settings?.tts_speaker_en
              });
            }
          },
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
    } catch (loopErr) {
      wsClient?.close();
      throw loopErr;
    }

    console.log(`[Pipeline:LLM] LLM finished in ${loopResult.durationsMs.reduce((a, b) => a + b, 0)}ms. Tools executed: ${loopResult.toolCallsExecuted.length}. Reply: "${loopResult.replyText.slice(0, 120)}..."`);

    // Intent-gated auto-discovery fallback for product inquiries (if no tool was executed)
    const isNonDiscoveryIntent = (text: string): boolean => {
      const lower = text.toLowerCase().trim();
      // Cart & summary queries
      if (/(^|\b)(cart|total|bill|how much|in my cart|in the cart|view cart|show cart|what('s| is) in my cart)(\b|$)/i.test(lower)) return true;
      // Checkout & confirmations
      if (/(^|\b)(yes|no|confirm|cancel|stop|order|checkout|place order|done)(\b|$)/i.test(lower)) return true;
      // Budget & preferences
      if (/(^|\b)(budget|limit|preference|vegetarian|non-veg|brand)(\b|$)/i.test(lower)) return true;
      // Small talk & greetings
      if (/(^|\b)(hello|hi|hey|good morning|good evening|thanks|thank you|bye|goodbye|namaste|okay|ok)(\b|$)/i.test(lower)) return true;
      return false;
    };

    if (loopResult.toolCallsExecuted.length === 0 && userText) {
      if (!isNonDiscoveryIntent(userText)) {
        const autoSearch = await catalog.searchAsync(userText, { limit: 5 });
        if (autoSearch.matches_count > 0 && autoSearch.products.length > 0) {
          state.last_search = autoSearch.products.map((p, idx) => ({
            rank: idx + 1,
            product_id: p.id,
            name: p.name,
            price: p.price_inr,
            pack: p.pack,
            unit_rate: catalog.deriveUnitRate(p)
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
      const ordEvent = tc.result.data?.order_event ?? tc.result.order_event;
      if (tc.name === 'place_order' && tc.result.status === 'OK' && ordEvent) {
        orderEvent = ordEvent;
        console.log(`[Pipeline:Order] Order placed! ID: ${orderEvent.order_id}, Total: INR ${orderEvent.total}`);
        break;
      }
    }

    // Phase B atomic commit & speech suppression if aborted after a mutating tool ran
    if (loopResult.interruptedInPhaseB || (options.signal?.aborted && hasMutatedInTurn)) {
      wsClient?.close();
      const phaseBMarker = formatPhaseBInterruptedMarker(loopResult.toolCallsExecuted);
      if (options.onPersistTurn) {
        await options.onPersistTurn({
          state,
          userText,
          assistantText: phaseBMarker,
          turnId
        });
      }
      const cartLines = getCartLines(state.cart, catalog);
      const cartTotal = getCartTotal(state.cart, catalog);
      callbacks.onState?.({
        turn_id: turnId,
        state,
        cart_lines: cartLines,
        cart_total: cartTotal,
        order_event: orderEvent,
        assistant_text: '[Interrupted before speaking]',
        total_sentences: 0
      });
      console.log(`[Pipeline] ⏹ Turn ${turnId} committed Phase B mutations & suppressed speech`);
      return {
        state,
        replyText: '',
        userText,
        interruptedInPhaseB: true,
        executedToolCalls: loopResult.toolCallsExecuted
      };
    }

    // 8. Sentence splitting for TTS (or flush remaining chunks for streaming Sarvam WS)
    const displayReplyText = loopResult.replyText;
    if (useSarvamWs && ttsChunker && !wsFailed) {
      for (const chunk of ttsChunker.flushRemaining()) {
        enqueueWsChunk(chunk);
      }
    }

    const useStreamingWsResult = useSarvamWs && wsSentenceJobs.length > 0;
    const normalizedReply = normalizeForTTS(displayReplyText);
    const sentences = splitSentences(normalizedReply);
    const totalSentencesCount = useStreamingWsResult ? wsSentenceJobs.length : sentences.length;

    if (!useStreamingWsResult) {
      console.log(`[Pipeline:TTS] Split text into ${sentences.length} sentences for synthesis (en):`);
      sentences.forEach((s, i) => console.log(`   [${i + 1}] "${s}"`));
    } else {
      console.log(`[Pipeline:TTS-WS] Streaming ${wsSentenceJobs.length} chunks via Sarvam WebSocket`);
    }

    if (options.signal?.aborted) {
      wsClient?.close();
      throwIfAborted(options.signal, 'Turn aborted before TTS');
    }

    // 9. Persist server-owned state & emit complete state event BEFORE any sentence events
    if (options.onPersistTurn) {
      await options.onPersistTurn({
        state,
        userText,
        assistantText: displayReplyText,
        turnId
      });
    }

    const cartLines = getCartLines(state.cart, catalog);
    const cartTotal = getCartTotal(state.cart, catalog);
    console.log(`[Pipeline:State] Emitting state (Cart items: ${Object.keys(state.cart).length}, total: ₹${cartTotal}, budget: ₹${state.budget})`);

    callbacks.onState?.({
      turn_id: turnId,
      state,
      cart_lines: cartLines,
      cart_total: cartTotal,
      order_event: orderEvent,
      assistant_text: displayReplyText,
      total_sentences: totalSentencesCount
    });

    let ttsFirstMs = 0;

    if (totalSentencesCount > 0) {
      options.onSpeechStart?.();
    }

    try {
      if (payload.no_audio_reply) {
        // Offline / tests mode without TTS
        for (let i = 0; i < sentences.length; i++) {
          throwIfAborted(options.signal, 'Turn aborted during no-audio emission');
          const sText = sentences[i];
          const speaker = payload.settings?.tts_speaker_en || 'meera';

          if (process.env.DEBUG_LLM_INPUT === '1') {
            console.log(JSON.stringify({
              debug_type: 'tts_sentence',
              sentence_index: i,
              text: sText,
              language_code: 'en-IN',
              speaker: speaker
            }));
          }

          callbacks.onSentence?.({
            index: i,
            text: sText,
            language: 'en',
            mime: 'audio/wav',
            audio_b64: '',
            ms_tts: 0
          });
        }
      } else if (useStreamingWsResult) {
        const ttsAdapter = options.ttsAdapterOverride || createTTSAdapter(payload.settings?.tts_provider);
        const speaker = payload.settings?.tts_speaker_en || 'meera';
        const pace = payload.settings?.tts_pace;

        for (let i = 0; i < wsSentenceJobs.length; i++) {
          const job = wsSentenceJobs[i];
          const res = await job.promise;
          throwIfAborted(options.signal, 'Turn aborted during Sarvam WS TTS emission');

          if (res.ok) {
            if (i === 0) ttsFirstMs = res.ms_tts;
            callbacks.onSentence?.({
              index: job.index,
              text: job.displayText,
              normalized_text: job.ttsText,
              language: 'en',
              mime: res.mime,
              audio_b64: res.audio_b64,
              ms_tts: res.ms_tts
            });
          } else {
            // Automatic REST TTS fallback
            const t0 = Date.now();
            let fallbackAudio = '';
            try {
              const restRes = await ttsAdapter.synthesize(job.ttsText, 'en-IN', speaker, pace, {
                signal: options.signal
              });
              fallbackAudio = restRes.audio_b64;
            } catch (restErr: any) {
              if (options.signal?.aborted || isAbortError(restErr)) {
                throw restErr;
              }
              console.error(`[Pipeline:TTS] [ERROR] REST fallback failed for chunk ${i}: ${restErr?.message}`);
            }
            const ms = Date.now() - t0;
            if (i === 0) ttsFirstMs = ms;
            callbacks.onSentence?.({
              index: job.index,
              text: job.displayText,
              normalized_text: job.ttsText,
              language: 'en',
              mime: 'audio/wav',
              audio_b64: fallbackAudio,
              ms_tts: ms
            });
          }
        }
      } else {
        // Concurrent TTS synthesis with in-order emission (Section 14.3)
        const ttsAdapter = options.ttsAdapterOverride || createTTSAdapter(payload.settings?.tts_provider);

        const synthPromises = sentences.map(async (sentenceText, idx) => {
          if (options.signal?.aborted) {
            return { aborted: true as const };
          }

          const normalizedSentence = normalizeForTTS(sentenceText);
          const speaker = payload.settings?.tts_speaker_en || 'meera';
          const pace = payload.settings?.tts_pace;
          const t0 = Date.now();

          if (process.env.DEBUG_LLM_INPUT === '1') {
            console.log(JSON.stringify({
              debug_type: 'tts_sentence',
              sentence_index: idx,
              text: sentenceText,
              language_code: 'en-IN',
              speaker: speaker
            }));
          }

          let audioB64 = '';
          try {
            const ttsRes = await ttsAdapter.synthesize(normalizedSentence, 'en-IN', speaker, pace, {
              signal: options.signal
            });
            audioB64 = ttsRes.audio_b64;
            console.log(`[Pipeline:TTS] Sentence ${idx + 1}/${sentences.length} synthesized in ${Date.now() - t0}ms (en)`);
          } catch (errFirst: any) {
            if (options.signal?.aborted || isAbortError(errFirst)) {
              return { aborted: true as const };
            }
            console.warn(`[Pipeline:TTS] [WARN] Sentence ${idx + 1} initial synthesis failed: ${errFirst?.message}. Retrying...`);
            // Retry once on failure (Section 14.3)
            try {
              const ttsRes = await ttsAdapter.synthesize(normalizedSentence, 'en-IN', speaker, pace, {
                signal: options.signal
              });
              audioB64 = ttsRes.audio_b64;
              console.log(`[Pipeline:TTS] Sentence ${idx + 1} retry succeeded in ${Date.now() - t0}ms`);
            } catch (errRetry: any) {
              if (options.signal?.aborted || isAbortError(errRetry)) {
                return { aborted: true as const };
              }
              console.error(`[Pipeline:TTS] [ERROR] Sentence ${idx + 1} persistent failure: ${errRetry?.message}. Falling back to empty audio.`);
              // Fall back to empty audio so text still displays
              audioB64 = '';
            }
          }

          return {
            aborted: false as const,
            event: {
              index: idx,
              text: sentenceText,
              normalized_text: normalizedSentence,
              language: 'en' as const,
              mime: 'audio/wav',
              audio_b64: audioB64,
              ms_tts: Date.now() - t0
            }
          };
        });

        // Await in sequential order to emit sentence events in strict index order
        for (let i = 0; i < synthPromises.length; i++) {
          const result = await synthPromises[i];
          throwIfAborted(options.signal, 'Turn aborted during TTS emission');
          if (result.aborted) {
            throwIfAborted(options.signal, 'Turn aborted during TTS synthesis');
            continue;
          }
          const sentenceEvent = result.event;
          if (i === 0) {
            ttsFirstMs = sentenceEvent.ms_tts;
          }
          callbacks.onSentence?.(sentenceEvent);
        }
      }
    } finally {
      wsClient?.close();
    }

    throwIfAborted(options.signal, 'Turn aborted before done');

    // 10. Emit done event
    const totalMs = Date.now() - turnStart;
    console.log(`[Pipeline] Turn ${turnId} complete in ${totalMs}ms (STT: ${sttDurationMs}ms, First TTS: ${ttsFirstMs}ms)`);
    console.log(`========================================\n`);
    callbacks.onDone?.({
      turn_id: turnId,
      assistant_text: displayReplyText,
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

    return {
      state,
      replyText: displayReplyText,
      userText,
      executedToolCalls: loopResult.toolCallsExecuted
    };
  } catch (err: any) {
    if (options.signal?.aborted || (isAbortError(err) && options.signal?.aborted)) {
      console.log(`[Pipeline] ⏹ Turn ${turnId} aborted by caller`);
      return { state: recomputeState(payload.state, catalog), replyText: '' };
    }
    callbacks.onError?.({
      code: 'server_error',
      recoverable: true,
      spoken_key: 'error',
      message: err?.message || 'An unexpected error occurred during turn processing.'
    });
    return { state: recomputeState(payload.state, catalog), replyText: '' };
  }
}
