import { ShoppingState, ToolResult } from '../types';
import { Catalog, defaultCatalog } from '../tools/catalog';
import { TOOL_DEFINITIONS, executeTool } from '../tools/registry';
import { LLMAdapter, ChatMessage, LLMStreamEvent } from '../adapters/llm/types';
import { computeScriptLetterRatios } from '../util/telugu';

export interface ToolLoopCallbacks {
  onTool?: (event: { name: string; args_summary: string; ok: boolean; ms: number }) => void;
  onProducts?: (event: { kind: 'search' | 'compare' | 'complementary' | 'clear'; items: any[] }) => void;
  onStatus?: (event: { phase: string }) => void;
}

export interface ToolLoopResult {
  replyText: string;
  toolCallsExecuted: Array<{ name: string; args: Record<string, any>; result: ToolResult }>;
  modelCallsCount: number;
  inputTokens: number;
  outputTokens: number;
  durationsMs: number[];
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

/**
 * Strips name_te, aliases, and aliases_te from tool results sent to the model for English conversations.
 */
export function sanitizeToolResultForEnglish(data: any): any {
  if (data === null || data === undefined) return data;
  if (Array.isArray(data)) {
    return data.map((item) => sanitizeToolResultForEnglish(item));
  }
  if (typeof data === 'object') {
    const sanitized: Record<string, any> = {};
    for (const [key, val] of Object.entries(data)) {
      if (key === 'name_te' || key === 'aliases' || key === 'aliases_te') {
        continue;
      }
      sanitized[key] = sanitizeToolResultForEnglish(val);
    }
    return sanitized;
  }
  return data;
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
    mode?: 'codemix' | 'en';
    userLanguage?: 'te' | 'en' | 'mixed';
    userText?: string;
  } = {}
): Promise<ToolLoopResult> {
  const catalog = options.catalog || defaultCatalog;
  const maxCalls = options.maxCalls ?? 6;
  const callbacks = options.callbacks || {};

  const loopMessages: ChatMessage[] = [...historyMessages];
  const executedToolCalls: Array<{ name: string; args: Record<string, any>; result: ToolResult }> = [];

  let modelCallsCount = 0;
  let totalInputTokens = 0;
  let totalOutputTokens = 0;
  const durationsMs: number[] = [];

  let retryAttempted = false;

  while (modelCallsCount < maxCalls) {
    modelCallsCount++;
    callbacks.onStatus?.({ phase: 'thinking' });

    const callStart = Date.now();
    const textChunks: string[] = [];
    const turnToolCalls: Array<{ id: string; name: string; args: Record<string, any> }> = [];

    const stream = adapter.generateStream(systemPrompt, loopMessages, TOOL_DEFINITIONS);

    for await (const ev of stream) {
      if (ev.type === 'text_delta' && ev.text) {
        textChunks.push(ev.text);
      } else if (ev.type === 'tool_call' && ev.tool_name) {
        turnToolCalls.push({
          id: ev.tool_call_id || `call_${turnToolCalls.length}`,
          name: ev.tool_name,
          args: ev.tool_args || {}
        });
      } else if (ev.type === 'usage') {
        totalInputTokens += ev.input_tokens || 0;
        totalOutputTokens += ev.output_tokens || 0;
      }
    }

    const callDuration = Date.now() - callStart;
    durationsMs.push(callDuration);

    const generatedText = textChunks.join('');
    console.log(`[LLMLoop] Iteration ${modelCallsCount} completed in ${callDuration}ms. Output: "${generatedText.slice(0, 100)}${generatedText.length > 100 ? '...' : ''}" | Tool calls: ${turnToolCalls.length}`);

    if (process.env.DEBUG_LLM_INPUT === '1') {
      let currentStateBlock: any = null;
      const stateMatch = systemPrompt.match(/CURRENT_STATE:\s*({[\s\S]*})/);
      if (stateMatch) {
        try {
          currentStateBlock = JSON.parse(stateMatch[1]);
        } catch (_) {
          currentStateBlock = stateMatch[1];
        }
      }
      const userLanguage = options.userLanguage || currentStateBlock?.user_language || state.last_user_language || 'en';

      const systemPromptLanguageLines = systemPrompt
        .split('\n')
        .filter((line) => /language|telugu|english|user_language/i.test(line));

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

      const { teluguRatio, romanRatio } = computeScriptLetterRatios(generatedText);

      console.log(JSON.stringify({
        debug_type: 'llm_model_call',
        iteration: modelCallsCount,
        user_language: userLanguage,
        current_state: currentStateBlock,
        system_prompt_language_lines: systemPromptLanguageLines,
        tool_results_sent: toolResultsSent,
        raw_reply: generatedText,
        telugu_letter_ratio: teluguRatio,
        roman_letter_ratio: romanRatio
      }));
    }

    // If model made tool calls, execute them and continue loop
    if (turnToolCalls.length > 0) {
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
        const t0 = Date.now();
        console.log(`[LLMLoop] ⚙ Executing tool '${tc.name}' with args:`, JSON.stringify(tc.args));
        const res = executeTool(state, tc.name, tc.args, catalog, { userText: options.userText });
        const tElapsed = Date.now() - t0;
        console.log(`[LLMLoop] ✓ Tool '${tc.name}' result status: '${res.status}' (${tElapsed}ms):`, res.message || (res.status === 'success' ? 'OK' : 'Error'));

        executedToolCalls.push({
          name: tc.name,
          args: tc.args,
          result: res
        });

        callbacks.onTool?.({
          name: tc.name,
          args_summary: JSON.stringify(tc.args),
          ok: res.status === 'success',
          ms: tElapsed
        });

        // Emit products event if search or compare
        if (tc.name === 'search_products' && res.products) {
          callbacks.onProducts?.({
            kind: 'search',
            items: res.products
          });
        } else if (tc.name === 'compare_products' && res.comparison) {
          callbacks.onProducts?.({
            kind: 'compare',
            items: res.comparison
          });
        } else if (tc.name === 'recommend_complementary' && res.recommendations) {
          callbacks.onProducts?.({
            kind: 'complementary',
            items: res.recommendations
          });
        }

        const isEn = options.mode === 'en' || (options.userLanguage || state.last_user_language) === 'en';
        const modelToolResult = isEn ? sanitizeToolResultForEnglish(res) : res;

        loopMessages.push({
          role: 'tool',
          tool_call_id: tc.id,
          content: JSON.stringify(modelToolResult)
        });
      }

      continue;
    }

    // No tool calls: this is the final spoken reply
    const rawReply = generatedText.trim();

    // Check for malformed output or tool-syntax leaks (Section 10.6)
    if (!rawReply || hasToolSyntaxLeak(rawReply)) {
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
      outputTokens: totalOutputTokens,
      durationsMs
    };
  }

  throw new Error(`Tool loop overflow: exceeded limit of ${maxCalls} calls per turn.`);
}
