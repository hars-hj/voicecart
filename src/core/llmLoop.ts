import { ShoppingState, ToolResult } from '../types';
import { Catalog, defaultCatalog } from '../tools/catalog';
import { TOOL_DEFINITIONS, executeToolAsync, OrderHistoryProvider } from '../tools/registry';
import { selectToolsForTurn } from '../tools/toolSelector';
import { validateToolArgs, NormalizedAlias, SanitizedSentinel } from '../tools/schemas';
import { buildConfirmedCartState, buildToolRejection } from '../tools/toolResponse';
import { LLMAdapter, ChatMessage, LLMStreamEvent } from '../adapters/llm/types';
import { isAbortError, throwIfAborted } from '../util/abort';

export const READ_ONLY_TOOLS = new Set<string>([
  'search_products',
  'batch_search_products',
  'get_product_details',
  'recommend_complementary',
  'compare_products',
  'view_cart',
  'get_order_history'
]);

export const MUTATING_TOOLS = new Set<string>([
  'add_to_cart',
  'batch_add_to_cart',
  'update_quantity',
  'remove_from_cart',
  'replace_cart_item',
  'clear_cart',
  'set_budget',
  'clear_budget',
  'save_preference',
  'remove_preference',
  'save_instruction',
  'clear_instructions',
  'request_order_confirmation',
  'place_order'
]);

export interface ToolLoopCallbacks {
  onTool?: (event: { name: string; args_summary: string; ok: boolean; ms: number }) => void;
  onProducts?: (event: { kind: 'search' | 'compare' | 'complementary' | 'clear'; items: any[] }) => void;
  onStatus?: (event: { phase: string }) => void;
}

export interface ToolCallExecutionRecord {
  name: string;
  args: Record<string, any>;
  result: ToolResult;
  durationMs: number;
  normalizedAliases?: NormalizedAlias[];
  sanitizedSentinels?: SanitizedSentinel[];
}

export interface ToolLoopResult {
  replyText: string;
  toolCallsExecuted: ToolCallExecutionRecord[];
  modelCallsCount: number;
  inputTokens: number;
  cachedInputTokens: number;
  outputTokens: number;
  durationsMs: number[];
  ttftMsList: number[];
  aliasWarningsCount: number;
  sentinelWarningsCount: number;
  interruptedInPhaseB?: boolean;
}

const TOOL_SYNTAX_LEAK_PATTERNS = [
  /default_api/i,
  /<tool_call>/i,
  /<\/tool_call>/i,
  /function_call/i,
  /["']name["']\s*:\s*["'][a-z_]+["'],\s*["']arguments["']\s*:/i
];

export function hasToolSyntaxLeak(text: string): boolean {
  if (!text) return false;
  return TOOL_SYNTAX_LEAK_PATTERNS.some((pattern) => pattern.test(text));
}

export function isDynamicToolBindingEnabled(): boolean {
  const raw = (process.env.DYNAMIC_TOOL_BINDING || '').trim().toLowerCase();
  return raw === 'true' || raw === '1';
}

export async function runToolLoop(
  systemPrompt: string,
  historyMessages: ChatMessage[],
  state: ShoppingState,
  adapter: LLMAdapter,
  options: {
    catalog?: Catalog;
    maxCalls?: number;
    callbacks?: ToolLoopCallbacks;
    userText?: string;
    sessionId?: string;
    userId?: string | null;
    turnId?: string;
    sessionStore?: OrderHistoryProvider | null;
    signal?: AbortSignal;
    dynamicToolBinding?: boolean;
    onMutatingToolStart?: () => void;
    onTextDelta?: (delta: string) => void;
    onTextStreamReset?: () => void;
  } = {}
): Promise<ToolLoopResult> {
  const catalog = options.catalog || defaultCatalog;
  const maxCalls = options.maxCalls ?? 6;
  const callbacks = options.callbacks || {};

  const loopMessages: ChatMessage[] = [...historyMessages];
  const executedToolCalls: ToolCallExecutionRecord[] = [];

  let modelCallsCount = 0;
  let totalInputTokens = 0;
  let totalCachedInputTokens = 0;
  let totalOutputTokens = 0;
  let aliasWarningsCount = 0;
  let sentinelWarningsCount = 0;
  const durationsMs: number[] = [];
  const ttftMsList: number[] = [];

  let retryAttempted = false;
  let hasMutated = false;

  const buildInterruptedResult = (): ToolLoopResult => ({
    replyText: '',
    toolCallsExecuted: executedToolCalls,
    modelCallsCount,
    inputTokens: totalInputTokens,
    cachedInputTokens: totalCachedInputTokens,
    outputTokens: totalOutputTokens,
    durationsMs,
    ttftMsList,
    aliasWarningsCount,
    sentinelWarningsCount,
    interruptedInPhaseB: true
  });

  while (modelCallsCount < maxCalls) {
    if (options.signal?.aborted) {
      if (hasMutated) {
        return buildInterruptedResult();
      }
      throwIfAborted(options.signal, 'Turn aborted before LLM call');
    }
    modelCallsCount++;
    callbacks.onStatus?.({ phase: 'thinking' });

    const callStart = Date.now();
    let ttftMs: number | null = null;
    const textChunks: string[] = [];
    const turnToolCalls: Array<{ id: string; name: string; args: Record<string, any> }> = [];

    const useDynamicTools = options.dynamicToolBinding ?? isDynamicToolBindingEnabled();
    const activeTools = useDynamicTools ? selectToolsForTurn(state) : TOOL_DEFINITIONS;

    try {
      const stream = adapter.generateStream(systemPrompt, loopMessages, activeTools, {
        signal: options.signal
      });

      for await (const ev of stream) {
        if (options.signal?.aborted) {
          if (hasMutated) {
            return buildInterruptedResult();
          }
          throwIfAborted(options.signal, 'Turn aborted during LLM stream');
        }
        if (ttftMs === null && (ev.type === 'text_delta' || ev.type === 'tool_call')) {
          ttftMs = Date.now() - callStart;
        }
        if (ev.type === 'text_delta' && ev.text) {
          textChunks.push(ev.text);
          if (!hasToolSyntaxLeak(textChunks.join(''))) {
            options.onTextDelta?.(ev.text);
          } else {
            options.onTextStreamReset?.();
          }
        } else if (ev.type === 'tool_call' && ev.tool_name) {
          turnToolCalls.push({
            id: ev.tool_call_id || `call_${turnToolCalls.length}`,
            name: ev.tool_name,
            args: ev.tool_args || {}
          });
        } else if (ev.type === 'usage') {
          totalInputTokens += ev.input_tokens || 0;
          totalCachedInputTokens += ev.cached_input_tokens || 0;
          totalOutputTokens += ev.output_tokens || 0;
        }
      }
    } catch (streamErr: any) {
      if (hasMutated && (options.signal?.aborted || isAbortError(streamErr))) {
        return buildInterruptedResult();
      }
      throw streamErr;
    }

    const callDuration = Date.now() - callStart;
    durationsMs.push(callDuration);
    ttftMsList.push(ttftMs ?? callDuration);

    const generatedText = textChunks.join('');
    console.log(`[LLMLoop] Iteration ${modelCallsCount} completed in ${callDuration}ms (tools: ${activeTools.length}). Output: "${generatedText.slice(0, 100)}${generatedText.length > 100 ? '...' : ''}" | Tool calls: ${turnToolCalls.length}`);

    if (process.env.DEBUG_LLM_INPUT === '1') {
      let currentStateBlock: any = null;
      const parseStateFromText = (text?: string): any => {
        if (!text) return null;
        const m = text.match(/CURRENT_STATE:\s*(\{[^\r\n]*\})/);
        if (!m) return null;
        try {
          return JSON.parse(m[1]);
        } catch (_) {
          return m[1];
        }
      };

      currentStateBlock = parseStateFromText(systemPrompt);
      if (!currentStateBlock) {
        for (let i = loopMessages.length - 1; i >= 0; i--) {
          const msg = loopMessages[i];
          if (typeof msg.content === 'string') {
            currentStateBlock = parseStateFromText(msg.content);
            if (currentStateBlock) break;
          }
        }
      }

      const toolResultsSent = loopMessages
        .filter((m) => m.role === 'tool')
        .map((m) => {
          let toolName = 'unknown_tool';
          for (const prevMsg of loopMessages) {
            if (prevMsg.tool_calls) {
              const found = prevMsg.tool_calls.find((tc) => tc.id === m.tool_call_id);
              if (found && found.function?.name) {
                toolName = found.function.name;
                break;
              }
            }
          }
          let parsedResult = null;
          try {
            parsedResult = m.content ? JSON.parse(m.content) : null;
          } catch (_) {
            parsedResult = m.content;
          }
          return {
            tool_name: toolName,
            tool_call_id: m.tool_call_id,
            result: parsedResult
          };
        });

      console.log(JSON.stringify({
        debug_type: 'llm_model_call',
        iteration: modelCallsCount,
        current_state: currentStateBlock,
        tool_results_sent: toolResultsSent,
        raw_reply: generatedText
      }));
    }

    // If model made tool calls, discard any pre-tool text stream, execute tools, and continue loop
    if (turnToolCalls.length > 0) {
      if (textChunks.length > 0) {
        options.onTextStreamReset?.();
      }
      loopMessages.push({
        role: 'assistant',
        content: generatedText || undefined,
        tool_calls: turnToolCalls.map((tc) => ({
          id: tc.id,
          type: 'function',
          function: {
            name: tc.name,
            arguments: JSON.stringify(tc.args)
          }
        }))
      });

      for (const tc of turnToolCalls) {
        if (options.signal?.aborted) {
          if (hasMutated) {
            return buildInterruptedResult();
          }
          throwIfAborted(options.signal, 'Turn aborted before tool execution');
        }
        const t0 = Date.now();
        const validation = validateToolArgs(tc.name, tc.args);
        let res: ToolResult;
        const normalizedAliases = validation.ok ? validation.normalizedAliases : undefined;
        if (normalizedAliases && normalizedAliases.length > 0) {
          aliasWarningsCount += normalizedAliases.length;
        }
        const sanitizedSentinels = validation.ok ? validation.sanitizedSentinels : undefined;
        if (sanitizedSentinels && sanitizedSentinels.length > 0) {
          sentinelWarningsCount += sanitizedSentinels.length;
        }

        if (!validation.ok) {
          console.warn(`[LLMLoop] [WARN] Invalid args for '${tc.name}': ${validation.message}`);
          res = buildToolRejection({
            error_code: 'INVALID_PARAMETER',
            message: validation.message,
            details: {
              tool: tc.name,
              ...(validation.issues ? { issues: validation.issues } : {})
            },
            suggested_next_action: 'ASK_CLARIFICATION',
            confirmed_cart_state: buildConfirmedCartState(state, catalog)
          });
        } else {
          if (MUTATING_TOOLS.has(tc.name)) {
            hasMutated = true;
            options.onMutatingToolStart?.();
          }
          const execArgs =
            tc.name === 'place_order'
              ? {
                  ...validation.args,
                  confirmation_id: state.pending_order?.confirmation_id ?? ''
                }
              : validation.args;
          console.log(`[LLMLoop] Executing tool '${tc.name}' with args:`, JSON.stringify(execArgs));
          // Mutating tools execute atomically to completion without aborting mid-flight
          res = await executeToolAsync(state, tc.name, execArgs, catalog, {
            userText: options.userText,
            sessionId: options.sessionId,
            userId: options.userId,
            turnId: options.turnId,
            sessionStore: options.sessionStore
          });
        }
        const tElapsed = Date.now() - t0;
        console.log(`[LLMLoop] Tool '${tc.name}' result status: '${res.status}' (${tElapsed}ms):`, res.message || (res.status === 'OK' ? 'OK' : 'Rejected'));

        executedToolCalls.push({
          name: tc.name,
          args: tc.args,
          result: res,
          durationMs: tElapsed,
          ...(normalizedAliases && normalizedAliases.length > 0 ? { normalizedAliases } : {}),
          ...(sanitizedSentinels && sanitizedSentinels.length > 0 ? { sanitizedSentinels } : {})
        });

        callbacks.onTool?.({
          name: tc.name,
          args_summary: JSON.stringify(tc.args),
          ok: res.status === 'OK',
          ms: tElapsed
        });

        // Emit products event if search or compare
        const searchProducts = res.data?.products ?? res.products;
        const comparisonItems = res.data?.comparison ?? res.comparison;
        const recommendationItems = res.data?.recommendations ?? res.recommendations;
        if (tc.name === 'search_products' && searchProducts) {
          callbacks.onProducts?.({
            kind: 'search',
            items: searchProducts
          });
        } else if (tc.name === 'compare_products' && comparisonItems) {
          callbacks.onProducts?.({
            kind: 'compare',
            items: comparisonItems
          });
        } else if (tc.name === 'recommend_complementary' && recommendationItems) {
          callbacks.onProducts?.({
            kind: 'complementary',
            items: recommendationItems
          });
        }

        loopMessages.push({
          role: 'tool',
          tool_call_id: tc.id,
          content: JSON.stringify(res)
        });
      }

      if (options.signal?.aborted && hasMutated) {
        return buildInterruptedResult();
      }

      continue;
    }

    // No tool calls: check if aborted after a mutation before returning final reply
    if (options.signal?.aborted && hasMutated) {
      return buildInterruptedResult();
    }

    // No tool calls: this is the final spoken reply
    const rawReply = generatedText.trim();

    // Check for malformed output or tool-syntax leaks (Section 10.6)
    if (!rawReply || hasToolSyntaxLeak(rawReply)) {
      options.onTextStreamReset?.();
      if (!retryAttempted) {
        retryAttempted = true;
        loopMessages.push({
          role: 'user',
          content: 'Do not output tool call syntax, functions, or JSON. Give a direct spoken answer.'
        });
        continue;
      } else {
        throw new Error('Malformed model output: reply was empty or contained tool syntax leaks.');
      }
    }

    return {
      replyText: rawReply,
      toolCallsExecuted: executedToolCalls,
      modelCallsCount,
      inputTokens: totalInputTokens,
      cachedInputTokens: totalCachedInputTokens,
      outputTokens: totalOutputTokens,
      durationsMs,
      ttftMsList,
      aliasWarningsCount,
      sentinelWarningsCount
    };
  }

  throw new Error(`Tool loop overflow: exceeded limit of ${maxCalls} calls per turn.`);
}
