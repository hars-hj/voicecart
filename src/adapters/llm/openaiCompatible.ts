import { LLMAdapter, LLMAdapterOptions, LLMStreamEvent, ChatMessage } from './types';
import { createLinkedAbortSignal, isAbortError, RequestAbortedError, throwIfAborted } from '../../util/abort';

export interface OpenAICompatibleOptions {
  name?: string;
  apiKeyEnvName?: string;
  modelId?: string;
  apiKey?: string;
  baseUrl?: string;
  temperature?: number;
  timeoutS?: number;
  reasoningEffort?: string;
  maxTokens?: number;
}

export class OpenAICompatibleLLMAdapter implements LLMAdapter {
  public readonly name: string;
  public readonly modelId: string;
  private readonly apiKey: string;
  private readonly apiKeyEnvName: string;
  private readonly baseUrl: string;
  private readonly temperature: number;
  private readonly timeoutMs: number;
  private readonly reasoningEffort: string;
  private readonly maxTokens: number;

  constructor(options: OpenAICompatibleOptions = {}) {
    this.name = options.name || 'openai_compatible';
    this.baseUrl = (
      options.baseUrl ||
      process.env.OPENAI_COMPATIBLE_BASE_URL ||
      process.env.OPENAI_COMPAT_BASE_URL ||
      'https://api.openai.com/v1'
    ).replace(/\/+$/, '');

    this.modelId =
      options.modelId ||
      process.env.OPENAI_COMPATIBLE_MODEL ||
      process.env.OPENAI_COMPAT_MODEL ||
      'gpt-4o-mini';

    this.apiKeyEnvName = options.apiKeyEnvName || 'OPENAI_COMPATIBLE_API_KEY';

    this.apiKey = (
      options.apiKey ||
      process.env.OPENAI_COMPATIBLE_API_KEY ||
      process.env.OPENAI_COMPAT_API_KEY ||
      process.env.OPENAI_API_KEY ||
      ''
    ).trim();

    this.temperature = options.temperature ?? 0;
    this.timeoutMs = (options.timeoutS ?? 30) * 1000;
    this.reasoningEffort =
      options.reasoningEffort !== undefined
        ? options.reasoningEffort
        : process.env.OPENAI_COMPATIBLE_REASONING_EFFORT ||
          process.env.OPENAI_COMPATIBLE_THINKING_LEVEL ||
          process.env.OPENAI_COMPAT_REASONING_EFFORT ||
          'off';
    this.maxTokens = options.maxTokens ?? 1024;
  }

  private convertTools(tools: any[]): any[] {
    return tools.map((t) => ({
      type: 'function',
      function: {
        name: t.name,
        description: t.description || '',
        parameters: t.parameters || {}
      }
    }));
  }

  private convertMessages(systemPrompt: string, messages: ChatMessage[]): any[] {
    const formatted: any[] = [{ role: 'system', content: systemPrompt }];
    for (const msg of messages) {
      if (msg.role === 'user') {
        formatted.push({ role: 'user', content: String(msg.content || '') });
      } else if (msg.role === 'assistant') {
        const item: any = { role: 'assistant', content: msg.content || null };
        if (msg.tool_calls && msg.tool_calls.length > 0) {
          item.tool_calls = msg.tool_calls.map((tc, idx) => ({
            id: tc.id || `call_${idx}`,
            type: 'function',
            function: {
              name: tc.function.name,
              arguments:
                typeof tc.function.arguments === 'string'
                  ? tc.function.arguments
                  : JSON.stringify(tc.function.arguments)
            }
          }));
        }
        formatted.push(item);
      } else if (msg.role === 'tool') {
        formatted.push({
          role: 'tool',
          tool_call_id: msg.tool_call_id || 'call_0',
          content: typeof msg.content === 'string' ? msg.content : JSON.stringify(msg.content)
        });
      }
    }
    return formatted;
  }

  public async *generateStream(
    systemPrompt: string,
    messages: ChatMessage[],
    tools: any[],
    options?: LLMAdapterOptions
  ): AsyncIterable<LLMStreamEvent> {
    throwIfAborted(options?.signal);
    if (!this.apiKey) {
      throw new Error(`${this.apiKeyEnvName} is not configured.`);
    }

    const payload: any = {
      model: this.modelId,
      messages: this.convertMessages(systemPrompt, messages),
      temperature: this.temperature,
      max_tokens: this.maxTokens,
      stream: true,
      stream_options: { include_usage: true }
    };

    if (this.reasoningEffort && !['off', '0', 'false'].includes(this.reasoningEffort.toLowerCase())) {
      payload.reasoning_effort = this.reasoningEffort.toLowerCase();
    }

    if (tools && tools.length > 0) {
      payload.tools = this.convertTools(tools);
      payload.tool_choice = 'auto';
    }

    const endpointsToTry: string[] = [];
    const chatPath = this.baseUrl.endsWith('/chat/completions')
      ? this.baseUrl
      : `${this.baseUrl}/chat/completions`;
    endpointsToTry.push(chatPath);

    // If using default ScaleMax /v1, also prepare /token/v1 fallback for token-budget keys
    if (this.baseUrl.includes('scalemax.pro') && !this.baseUrl.includes('/token/v1')) {
      endpointsToTry.push('https://api.scalemax.pro/token/v1/chat/completions');
    }

    let lastError: any = null;

    for (let attempt = 0; attempt < endpointsToTry.length; attempt++) {
      throwIfAborted(options?.signal);
      const endpoint = endpointsToTry[attempt];
      console.log(
        `[OpenAICompatibleLLM:${this.name}] Calling ${endpoint} (model: ${this.modelId}, reasoning_effort: ${payload.reasoning_effort || 'none'}, messages: ${payload.messages.length}, tools: ${payload.tools?.length || 0})...`
      );

      const linked = createLinkedAbortSignal(options?.signal, this.timeoutMs);

      let response: Response;
      try {
        response = await fetch(endpoint, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Authorization': `Bearer ${this.apiKey}`
          },
          body: JSON.stringify(payload),
          signal: linked.signal
        });
      } catch (err: any) {
        linked.cleanup();
        if (isAbortError(err)) {
          if (options?.signal?.aborted) {
            throw new RequestAbortedError(`${this.name} LLM aborted by caller`);
          }
          throw new Error(`${this.name} LLM timed out after ${this.timeoutMs / 1000}s`);
        }
        throw err;
      }

      // If token key was used on /v1 and returned 401, retry on /token/v1
      if (response.status === 401 && attempt === 0 && endpointsToTry.length > 1) {
        linked.cleanup();
        console.log(`[OpenAICompatibleLLM:${this.name}] 401 on primary endpoint, retrying with token budget endpoint...`);
        continue;
      }

      if (!response.ok) {
        linked.cleanup();
        const errText = await response.text();
        if (
          (response.status === 400 || response.status === 422) &&
          payload.reasoning_effort !== undefined &&
          (/reasoning_effort/i.test(errText) ||
            (!payload.stream_options && /unknown|unrecognized|unsupported|extra_forbidden/i.test(errText)))
        ) {
          console.warn(`[OpenAICompatibleLLM:${this.name}] Endpoint rejected reasoning_effort='${payload.reasoning_effort}'; retrying without reasoning_effort.`);
          delete payload.reasoning_effort;
          attempt--;
          continue;
        }
        if (
          (response.status === 400 || response.status === 422) &&
          payload.stream_options &&
          /stream_options|include_usage|unknown|unrecognized|extra_forbidden/i.test(errText)
        ) {
          console.warn(`[OpenAICompatibleLLM:${this.name}] Endpoint rejected stream_options; retrying without stream_options.`);
          delete payload.stream_options;
          attempt--;
          continue;
        }
        lastError = new Error(`${this.name} API returned HTTP ${response.status}: ${errText}`);
        if (attempt < endpointsToTry.length - 1) {
          continue;
        }
        throw lastError;
      }

      if (!response.body) {
        linked.cleanup();
        throw new Error(`${this.name} API returned empty response body.`);
      }

      const reader = response.body.getReader();
      const decoder = new TextDecoder('utf-8');
      let buffer = '';

      const toolCallAccumulator: Record<number, { id: string; name: string; arguments: string }> = {};

      try {
        while (true) {
          throwIfAborted(options?.signal);
          const { done, value } = await reader.read();
          if (done) break;
          throwIfAborted(options?.signal);

          buffer += decoder.decode(value, { stream: true });
          const lines = buffer.split('\n');
          buffer = lines.pop() || '';

          for (const line of lines) {
            const trimmed = line.trim();
            if (!trimmed || trimmed.startsWith(':')) continue;

            if (trimmed.startsWith('data: ')) {
              const dataStr = trimmed.slice(6).trim();
              if (dataStr === '[DONE]') {
                break;
              }

              try {
                const parsed = JSON.parse(dataStr);
                const choice = parsed.choices?.[0];
                const delta = choice?.delta;

                if (delta?.content) {
                  yield { type: 'text_delta', text: delta.content };
                }

                if (delta?.tool_calls && Array.isArray(delta.tool_calls)) {
                  for (const tc of delta.tool_calls) {
                    const idx = tc.index ?? 0;
                    if (!toolCallAccumulator[idx]) {
                      toolCallAccumulator[idx] = {
                        id: tc.id || `call_${idx}`,
                        name: tc.function?.name || '',
                        arguments: tc.function?.arguments || ''
                      };
                    } else {
                      if (tc.id) toolCallAccumulator[idx].id = tc.id;
                      if (tc.function?.name) toolCallAccumulator[idx].name += tc.function.name;
                      if (tc.function?.arguments) toolCallAccumulator[idx].arguments += tc.function.arguments;
                    }
                  }
                }

                if (parsed.usage) {
                  yield {
                    type: 'usage',
                    input_tokens: parsed.usage.prompt_tokens,
                    cached_input_tokens:
                      parsed.usage.prompt_tokens_details?.cached_tokens ??
                      parsed.usage.cache_read_input_tokens ??
                      0,
                    output_tokens: parsed.usage.completion_tokens
                  };
                }
              } catch (jsonErr) {
                // Ignore unparseable individual chunks
              }
            }
          }
        }
      } catch (err: any) {
        if (isAbortError(err)) {
          if (options?.signal?.aborted) {
            throw new RequestAbortedError(`${this.name} LLM stream aborted by caller`);
          }
          if (linked.didTimeout()) {
            throw new Error(`${this.name} LLM timed out after ${this.timeoutMs / 1000}s`);
          }
        }
        throw err;
      } finally {
        linked.cleanup();
        if (options?.signal?.aborted) {
          await reader.cancel().catch(() => {});
        }
      }

      // Emit accumulated tool calls
      for (const item of Object.values(toolCallAccumulator)) {
        let parsedArgs: Record<string, any> = {};
        try {
          parsedArgs = JSON.parse(item.arguments || '{}');
        } catch (e: any) {
          parsedArgs = {
            __parse_error: e?.message || 'Invalid JSON',
            __raw_arguments: item.arguments || ''
          };
        }
        yield {
          type: 'tool_call',
          tool_call_id: item.id,
          tool_name: item.name,
          tool_args: parsedArgs
        };
      }

      yield { type: 'done' };
      return;
    }

    if (lastError) {
      throw lastError;
    }
  }
}
