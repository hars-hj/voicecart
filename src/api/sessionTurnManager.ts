import { LLMAdapter } from '../adapters/llm';
import { createSTTAdapter, STTAdapter } from '../adapters/stt';
import { TTSAdapter } from '../adapters/tts';
import {
  formatPhaseBInterruptedMarker,
  processTurn,
  TurnRequestPayload
} from '../core/orchestrator';
import { PostgresSessionStore, SessionRecord } from '../core/sessionStore';
import { createInitialState, recomputeState } from '../core/state';
import { Catalog, defaultCatalog } from '../tools/catalog';
import { ShoppingState } from '../types';
import { RequestAbortedError } from '../util/abort';

export type BargeInPhase =
  | 'IDLE'
  | 'PHASE_A_THINKING'
  | 'PHASE_B_MUTATED_PRE_SPEECH'
  | 'PHASE_C_SPEAKING';

export type TurnEventEmitter = (eventName: string, turnId: string, data: any) => void;

export interface PendingTurn2 {
  payload: TurnRequestPayload;
  preTranscribedText: string;
  emit: TurnEventEmitter;
}

export interface CommittedSnapshot {
  state: ShoppingState;
  messages: Array<{ role: 'user' | 'assistant'; text: string }>;
}

export interface SessionTurnRuntime {
  phase: BargeInPhase;
  activeTurnId: string | null;
  activeAbortController: AbortController | null;
  activeUserText: string | null;
  hasMutatedInTurn: boolean;
  pendingTurn2: PendingTurn2 | null;
  lastCommittedSnapshot: CommittedSnapshot | null;
  execChain: Promise<void>;
}

export interface SessionTurnDeps {
  catalog?: Catalog;
  sessionStore?: PostgresSessionStore | null;
  sessionRecord?: SessionRecord | null;
  llmAdapterOverride?: LLMAdapter;
  sttAdapterOverride?: STTAdapter;
  ttsAdapterOverride?: TTSAdapter;
}

function createRuntime(): SessionTurnRuntime {
  return {
    phase: 'IDLE',
    activeTurnId: null,
    activeAbortController: null,
    activeUserText: null,
    hasMutatedInTurn: false,
    pendingTurn2: null,
    lastCommittedSnapshot: null,
    execChain: Promise.resolve()
  };
}

function cloneMessages(
  messages: Array<{ role: 'user' | 'assistant'; text: string }> | undefined
): Array<{ role: 'user' | 'assistant'; text: string }> {
  if (!Array.isArray(messages)) return [];
  return messages.map((m) => ({ role: m.role, text: m.text }));
}

function formatTruncatedAssistantText(payload: TurnRequestPayload): string {
  const heardText =
    typeof (payload as any).heard_text === 'string' ? (payload as any).heard_text.trim() : '';
  const heardSentences = payload.interrupted?.heard_sentences ?? 0;
  if (heardSentences > 0 && heardText) {
    return `${heardText} ... [interrupted]`;
  }
  return '[Interrupted before speaking]';
}

export class SessionTurnManager {
  private sessions = new Map<string, SessionTurnRuntime>();

  public getRuntime(sessionKey: string): SessionTurnRuntime {
    let rt = this.sessions.get(sessionKey);
    if (!rt) {
      rt = createRuntime();
      this.sessions.set(sessionKey, rt);
    }
    return rt;
  }

  public cleanupSession(sessionKey: string): void {
    const rt = this.sessions.get(sessionKey);
    if (!rt) return;
    if (rt.activeAbortController && !rt.activeAbortController.signal.aborted) {
      rt.activeAbortController.abort(new RequestAbortedError('Session closed'));
    }
    rt.pendingTurn2 = null;
    this.sessions.delete(sessionKey);
  }

  public handlePlaybackDone(sessionKey: string, turnId: string): void {
    const rt = this.sessions.get(sessionKey);
    if (!rt) return;
    if (rt.activeTurnId === turnId && rt.phase === 'PHASE_C_SPEAKING') {
      rt.phase = 'IDLE';
      rt.activeTurnId = null;
      rt.activeAbortController = null;
      rt.activeUserText = null;
      rt.hasMutatedInTurn = false;
    }
  }

  public handleTurnAbort(sessionKey: string, turnId: string): void {
    const rt = this.sessions.get(sessionKey);
    if (!rt) return;
    if (turnId && rt.activeTurnId && rt.activeTurnId !== turnId) {
      return;
    }
    if (rt.activeAbortController && !rt.activeAbortController.signal.aborted) {
      rt.activeAbortController.abort(new RequestAbortedError('Client aborted turn via WebSocket'));
    }
    if (rt.phase !== 'PHASE_B_MUTATED_PRE_SPEECH') {
      rt.phase = 'IDLE';
      rt.activeTurnId = null;
      rt.activeUserText = null;
      rt.hasMutatedInTurn = false;
    }
  }

  public async handleTurnStart(
    sessionKey: string,
    payload: TurnRequestPayload,
    deps: SessionTurnDeps,
    emit: TurnEventEmitter
  ): Promise<void> {
    const rt = this.getRuntime(sessionKey);
    const catalog = deps.catalog || defaultCatalog;

    // STT-First Rule when a turn is already active (outside Turn 1 lock, without aborting Turn 1 yet)
    let preTranscribedText: string | undefined;
    let skipSTT = false;

    if (rt.phase !== 'IDLE') {
      if (payload.audioBuffer && payload.audioBuffer.length > 0) {
        const sttAdapter = deps.sttAdapterOverride || createSTTAdapter(payload.settings?.stt_provider);
        try {
          const sttRes = await sttAdapter.transcribe(payload.audioBuffer);
          const transcribed = (sttRes.text || '').trim();
          const letters = transcribed.match(/\p{L}/gu) || [];
          if (letters.length < 2) {
            emit('error', payload.turn_id, {
              turn_id: payload.turn_id,
              code: 'empty_transcript',
              recoverable: true,
              spoken_key: 'didnt_catch',
              message: 'Empty or unintelligible speech.'
            });
            return;
          }
          preTranscribedText = transcribed;
          skipSTT = true;
        } catch (err: any) {
          emit('error', payload.turn_id, {
            turn_id: payload.turn_id,
            code: 'stt_error',
            recoverable: true,
            spoken_key: 'error',
            message: err?.message || 'Speech-to-text failure.'
          });
          return;
        }
      } else {
        const typed = (payload.text || '').trim();
        if (!typed) {
          emit('error', payload.turn_id, {
            turn_id: payload.turn_id,
            code: 'empty_input',
            recoverable: true,
            spoken_key: 'didnt_catch',
            message: 'Empty user input.'
          });
          return;
        }
        preTranscribedText = typed;
        skipSTT = true;
      }
    }

    // Deterministic 3-Phase Transition
    if (rt.phase === 'IDLE') {
      rt.phase = 'PHASE_A_THINKING';
      rt.activeTurnId = payload.turn_id;
      rt.activeUserText = (payload.text || '').trim() || null;
      rt.hasMutatedInTurn = false;
      this.enqueueExecution(sessionKey, rt, payload, deps, emit, {
        skipSTT,
        preTranscribedText
      });
      return;
    }

    if (rt.phase === 'PHASE_A_THINKING') {
      // Abort Turn 1 & Coalesce Turn 1 + Turn 2 into a single user message
      const turn1Text = (rt.activeUserText || '').trim();
      const turn2Text = (preTranscribedText || '').trim();
      const mergedText = turn1Text
        ? `${turn1Text}\n[User added before reply]: ${turn2Text}`
        : turn2Text;

      if (rt.activeAbortController && !rt.activeAbortController.signal.aborted) {
        rt.activeAbortController.abort(new RequestAbortedError('Barge-in Phase A coalesce'));
      }

      rt.activeTurnId = payload.turn_id;
      rt.activeUserText = mergedText;
      rt.hasMutatedInTurn = false;

      const mergedPayload: TurnRequestPayload = {
        ...payload,
        text: mergedText,
        audioBuffer: undefined
      };

      this.enqueueExecution(sessionKey, rt, mergedPayload, deps, emit, {
        skipSTT: true,
        preTranscribedText: mergedText
      });
      return;
    }

    if (rt.phase === 'PHASE_B_MUTATED_PRE_SPEECH') {
      // Commit Turn 1 atomically, suppress Turn 1 speech, buffer Turn 2
      const turn2Text = (preTranscribedText || '').trim();
      rt.pendingTurn2 = {
        payload: { ...payload, text: turn2Text, audioBuffer: undefined },
        preTranscribedText: turn2Text,
        emit
      };
      rt.activeTurnId = payload.turn_id;
      if (rt.activeAbortController && !rt.activeAbortController.signal.aborted) {
        rt.activeAbortController.abort(new RequestAbortedError('Barge-in Phase B commit & suppress'));
      }
      return;
    }

    if (rt.phase === 'PHASE_C_SPEAKING') {
      // Cut remaining TTS, truncate Turn 1 assistant history, run Turn 2
      const turn2Text = (preTranscribedText || '').trim();
      const truncatedAssistant = formatTruncatedAssistantText(payload);

      if (rt.activeAbortController && !rt.activeAbortController.signal.aborted) {
        rt.activeAbortController.abort(new RequestAbortedError('Barge-in Phase C cut audio'));
      }

      rt.phase = 'PHASE_A_THINKING';
      rt.activeTurnId = payload.turn_id;
      rt.activeUserText = turn2Text;
      rt.hasMutatedInTurn = false;

      const turn2Payload: TurnRequestPayload = {
        ...payload,
        text: turn2Text,
        audioBuffer: undefined
      };

      this.enqueueExecution(sessionKey, rt, turn2Payload, deps, emit, {
        skipSTT: true,
        preTranscribedText: turn2Text,
        truncateLastAssistantTo: truncatedAssistant,
        catalog
      });
    }
  }

  private enqueueExecution(
    sessionKey: string,
    rt: SessionTurnRuntime,
    payload: TurnRequestPayload,
    deps: SessionTurnDeps,
    emit: TurnEventEmitter,
    opts: {
      skipSTT?: boolean;
      preTranscribedText?: string;
      truncateLastAssistantTo?: string;
      fromPhaseB?: boolean;
      catalog?: Catalog;
    } = {}
  ): void {
    const runTask = async () => {
      const turnId = payload.turn_id;
      const catalog = opts.catalog || deps.catalog || defaultCatalog;
      const abortController = new AbortController();
      rt.activeAbortController = abortController;

      const safeEmit = (eventName: string, data: any) => {
        const isCurrentTurn = rt.activeTurnId === turnId;
        const isPhaseBCommittedState = eventName === 'state' && rt.hasMutatedInTurn;
        if (!isCurrentTurn && !isPhaseBCommittedState) {
          return;
        }
        emit(eventName, turnId, data);
      };

      const sessionStore = deps.sessionStore || null;
      const sessionRecord = deps.sessionRecord || null;

      try {
        if (sessionStore && sessionRecord) {
          await sessionStore.withSessionLock(sessionRecord.sessionId, async () => {
            if (opts.truncateLastAssistantTo) {
              await sessionStore.updateTruncatedAssistantMessage(
                sessionRecord.sessionId,
                opts.truncateLastAssistantTo
              );
            } else if (payload.interrupted && (payload as any).heard_text) {
              await sessionStore.updateTruncatedAssistantMessage(
                sessionRecord.sessionId,
                formatTruncatedAssistantText(payload)
              );
            }

            const freshSession = await sessionStore.loadSession(sessionRecord.sessionId);
            const result = await processTurn(
              payload,
              {
                onTranscript: (ev) => {
                  if (ev?.text) rt.activeUserText = ev.text;
                  safeEmit('transcript', ev);
                },
                onStatus: (ev) => safeEmit('status', ev),
                onTool: (ev) => safeEmit('tool', ev),
                onProducts: (ev) => safeEmit('products', ev),
                onState: (ev) => safeEmit('state', ev),
                onSentence: (ev) => safeEmit('sentence', ev),
                onDone: (ev) => safeEmit('done', ev),
                onError: (ev) => safeEmit('error', ev)
              },
              {
                catalog,
                sessionId: freshSession.sessionId,
                userId: freshSession.userId,
                overrideState: freshSession.state,
                overrideMessages: freshSession.messages,
                skipSTT: opts.skipSTT,
                preTranscribedText: opts.preTranscribedText,
                onMutatingToolStart: () => {
                  rt.hasMutatedInTurn = true;
                  rt.phase = 'PHASE_B_MUTATED_PRE_SPEECH';
                },
                onSpeechStart: () => {
                  if (rt.activeTurnId === turnId && !abortController.signal.aborted) {
                    rt.phase = 'PHASE_C_SPEAKING';
                  }
                },
                onPersistTurn: async ({ state, userText, assistantText, turnId: tid }) => {
                  await sessionStore.saveTurnOutcome({
                    sessionId: freshSession.sessionId,
                    state,
                    userText,
                    assistantText,
                    turnId: tid
                  });
                },
                signal: abortController.signal,
                adapterOverride: deps.llmAdapterOverride,
                sttAdapterOverride: deps.sttAdapterOverride,
                ttsAdapterOverride: deps.ttsAdapterOverride
              }
            );

            this.handlePostTurnTransition(sessionKey, rt, payload, result, deps, catalog);
          });
        } else {
          // Stateless mode: use lastCommittedSnapshot if available (critical for Phase B & Phase C chaining)
          if (opts.truncateLastAssistantTo && rt.lastCommittedSnapshot) {
            const msgs = rt.lastCommittedSnapshot.messages;
            for (let i = msgs.length - 1; i >= 0; i--) {
              if (msgs[i].role === 'assistant') {
                msgs[i].text = opts.truncateLastAssistantTo;
                break;
              }
            }
          }

          const useSnapshot = Boolean(
            rt.lastCommittedSnapshot && (opts.fromPhaseB || opts.truncateLastAssistantTo)
          );
          const effectiveState = useSnapshot
            ? recomputeState(rt.lastCommittedSnapshot!.state, catalog)
            : recomputeState(payload.state, catalog);
          const effectiveMessages = useSnapshot
            ? cloneMessages(rt.lastCommittedSnapshot!.messages)
            : cloneMessages(payload.messages);

          const result = await processTurn(
            payload,
            {
              onTranscript: (ev) => {
                if (ev?.text) rt.activeUserText = ev.text;
                safeEmit('transcript', ev);
              },
              onStatus: (ev) => safeEmit('status', ev),
              onTool: (ev) => safeEmit('tool', ev),
              onProducts: (ev) => safeEmit('products', ev),
              onState: (ev) => safeEmit('state', ev),
              onSentence: (ev) => safeEmit('sentence', ev),
              onDone: (ev) => safeEmit('done', ev),
              onError: (ev) => safeEmit('error', ev)
            },
            {
              catalog,
              overrideState: effectiveState,
              overrideMessages: effectiveMessages,
              skipSTT: opts.skipSTT,
              preTranscribedText: opts.preTranscribedText,
              onMutatingToolStart: () => {
                rt.hasMutatedInTurn = true;
                rt.phase = 'PHASE_B_MUTATED_PRE_SPEECH';
              },
              onSpeechStart: () => {
                if (rt.activeTurnId === turnId && !abortController.signal.aborted) {
                  rt.phase = 'PHASE_C_SPEAKING';
                }
              },
              onPersistTurn: async ({ state, userText, assistantText }) => {
                const nextMsgs = cloneMessages(effectiveMessages);
                if (userText && userText.trim()) {
                  nextMsgs.push({ role: 'user', text: userText.trim() });
                }
                if (assistantText && assistantText.trim()) {
                  nextMsgs.push({ role: 'assistant', text: assistantText.trim() });
                }
                rt.lastCommittedSnapshot = {
                  state: recomputeState(state, catalog),
                  messages: nextMsgs
                };
              },
              signal: abortController.signal,
              adapterOverride: deps.llmAdapterOverride,
              sttAdapterOverride: deps.sttAdapterOverride,
              ttsAdapterOverride: deps.ttsAdapterOverride
            }
          );

          // If Phase B interrupted before onPersistTurn ran (already handled inside processTurn, but ensure snapshot exists)
          if (result.interruptedInPhaseB && !rt.lastCommittedSnapshot) {
            const nextMsgs = cloneMessages(effectiveMessages);
            if (result.userText) {
              nextMsgs.push({ role: 'user', text: result.userText });
            }
            nextMsgs.push({
              role: 'assistant',
              text: formatPhaseBInterruptedMarker(result.executedToolCalls || [])
            });
            rt.lastCommittedSnapshot = {
              state: recomputeState(result.state, catalog),
              messages: nextMsgs
            };
          }

          this.handlePostTurnTransition(sessionKey, rt, payload, result, deps, catalog);
        }
      } catch (err: any) {
        if (!abortController.signal.aborted && rt.activeTurnId === turnId) {
          safeEmit('error', {
            turn_id: turnId,
            code: 'unhandled_error',
            recoverable: false,
            spoken_key: 'error',
            message: err?.message || 'Server error.'
          });
        }
        if (rt.activeTurnId === turnId) {
          rt.phase = 'IDLE';
          rt.activeTurnId = null;
          rt.activeAbortController = null;
          rt.activeUserText = null;
          rt.hasMutatedInTurn = false;
        }
      }
    };

    rt.execChain = rt.execChain.then(runTask, runTask);
  }

  private handlePostTurnTransition(
    sessionKey: string,
    rt: SessionTurnRuntime,
    payload: TurnRequestPayload,
    result: { interruptedInPhaseB?: boolean; replyText: string },
    deps: SessionTurnDeps,
    catalog: Catalog
  ): void {
    const turnId = payload.turn_id;

    // Dequeue pendingTurn2 if Phase B was interrupted by Turn 2
    if (rt.pendingTurn2) {
      const next = rt.pendingTurn2;
      rt.pendingTurn2 = null;
      rt.phase = 'PHASE_A_THINKING';
      rt.activeTurnId = next.payload.turn_id;
      rt.activeUserText = next.preTranscribedText;
      rt.hasMutatedInTurn = false;
      this.enqueueExecution(sessionKey, rt, next.payload, deps, next.emit, {
        skipSTT: true,
        preTranscribedText: next.preTranscribedText,
        fromPhaseB: true,
        catalog
      });
      return;
    }

    // If this turn was superseded by a newer turn, do not clobber the newer turn's phase
    if (rt.activeTurnId !== turnId) {
      return;
    }

    // If no audio reply or empty reply or Phase B abort, turn is completely done -> IDLE
    if (payload.no_audio_reply || !result.replyText || result.interruptedInPhaseB) {
      rt.phase = 'IDLE';
      rt.activeTurnId = null;
      rt.activeAbortController = null;
      rt.activeUserText = null;
      rt.hasMutatedInTurn = false;
    }
    // Otherwise stay in PHASE_C_SPEAKING until client sends playback_done or barges in
  }
}
