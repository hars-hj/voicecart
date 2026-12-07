import { LLMAdapter, LLMAdapterOptions, LLMStreamEvent, ChatMessage } from './types';
import { createLinkedAbortSignal, isAbortError, RequestAbortedError, throwIfAborted } from '../../util/abort';

export class SarvamLLMAdapter implements LLMAdapter {
  public readonly name: string = 'sarvam';
  public readonly modelId: string;
  private readonly apiKey: string;
  private readonly baseUrl: string;
  private readonly temperature: number;
  private readonly timeoutMs: number;

  constructor(options: {
    modelId?: string;
    apiKey?: string;
    baseUrl?: string;
    temperature?: number;
    timeoutS?: number;
  } = {}) {
    this.modelId = options.modelId || process.env.SARVAM_CONV_MODEL_OVERRIDE || 'sarvam-105b-conversations';
    this.apiKey = (options.apiKey || process.env.SARVAM_API_KEY || '').trim();
    this.baseUrl = options.baseUrl || process.env.SARVAM_BASE_URL || 'https://api.sarvam.ai/v1/chat/completions';
    this.temperature = options.temperature ?? 0.3;
    this.timeoutMs = (options.timeoutS ?? 20) * 1000;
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
              arguments: typeof tc.function.arguments === 'string'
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
      throw new Error('SARVAM_API_KEY is not configured.');
    }

    const payload: any = {
      model: this.modelId,
      messages: this.convertMessages(systemPrompt, messages),
      temperature: this.temperature,
      stream: true
    };

    if (tools && tools.length > 0) {
      payload.tools = this.convertTools(tools);
      payload.tool_choice = 'auto';
    }

    console.log(`[SarvamLLM] 📤 Calling ${this.baseUrl} (model: ${this.modelId}, messages: ${payload.messages.length}, tools: ${payload.tools?.length || 0})...`);

    const linked = createLinkedAbortSignal(options?.signal, this.timeoutMs);

    let response: Response;
    try {
      response = await fetch(this.baseUrl, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'api-subscription-key': this.apiKey
        },
        body: JSON.stringify(payload),
        signal: linked.signal
      });
    } catch (err: any) {
      linked.cleanup();
      console.error(`[SarvamLLM] ❌ Request error: ${err.message}`);
      if (isAbortError(err)) {
        if (options?.signal?.aborted) {
          throw new RequestAbortedError('Sarvam LLM aborted by caller');
        }
        throw new Error(`Sarvam LLM timed out after ${this.timeoutMs / 1000}s`);
      }
      throw err;
    }

    if (!response.ok) {
      linked.cleanup();
      const errText = await response.text();
      console.error(`[SarvamLLM] ❌ HTTP ${response.status}: ${errText}`);
      throw new Error(`Sarvam API returned HTTP ${response.status}: ${errText}`);
    }

    if (!response.body) {
      linked.cleanup();
      throw new Error('Sarvam API returned empty response body.');
    }

    // Parse SSE stream
    const reader = response.body.getReader();
    const decoder = new TextDecoder('utf-8');
    let buffer = '';

    // Accumulated tool calls indexed by index
    const toolCallAccumulator: Record<
      number,
      { id: string; name: string; arguments: string }
    > = {};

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
              // Ignore unparseable chunks
            }
          }
        }
      }
    } catch (err: any) {
      if (isAbortError(err)) {
        if (options?.signal?.aborted) {
          throw new RequestAbortedError('Sarvam LLM stream aborted by caller');
        }
        if (linked.didTimeout()) {
          throw new Error(`Sarvam LLM timed out after ${this.timeoutMs / 1000}s`);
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
  }
}
