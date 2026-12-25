import { LLMAdapter, LLMAdapterOptions, LLMStreamEvent, ChatMessage } from './types';
import { createLinkedAbortSignal, isAbortError, RequestAbortedError, throwIfAborted } from '../../util/abort';

export class GeminiLLMAdapter implements LLMAdapter {
  public readonly name: string = 'gemini';
  public readonly modelId: string;
  private readonly apiKey: string;
  private readonly temperature: number;
  private readonly timeoutMs: number;
  private readonly thinkingLevel?: string;

  constructor(options: {
    modelId?: string;
    apiKey?: string;
    temperature?: number;
    timeoutS?: number;
    thinkingLevel?: string;
  } = {}) {
    this.modelId = options.modelId || process.env.GEMINI_MODEL || 'gemini-2.5-flash';
    this.apiKey = (options.apiKey || process.env.GEMINI_API_KEY || '').trim();
    this.temperature = options.temperature ?? 0.3;
    this.timeoutMs = (options.timeoutS ?? 20) * 1000;
    this.thinkingLevel = options.thinkingLevel || process.env.GEMINI_THINKING_LEVEL || 'LOW';
  }

  private convertTools(tools: any[]): any[] {
    return [
      {
        function_declarations: tools.map((t) => ({
          name: t.name,
          description: t.description || '',
          parameters: t.parameters || {}
        }))
      }
    ];
  }

  private convertContents(messages: ChatMessage[]): any[] {
    const contents: any[] = [];
    for (const msg of messages) {
      if (msg.role === 'user') {
        contents.push({
          role: 'user',
          parts: [{ text: String(msg.content || '') }]
        });
      } else if (msg.role === 'assistant') {
        const parts: any[] = [];
        if (msg.content) {
          parts.push({ text: msg.content });
        }
        if (msg.tool_calls) {
          for (const tc of msg.tool_calls) {
            const args = typeof tc.function.arguments === 'string'
              ? JSON.parse(tc.function.arguments || '{}')
              : tc.function.arguments;
            parts.push({
              functionCall: {
                name: tc.function.name,
                args
              }
            });
          }
        }
        contents.push({ role: 'model', parts });
      } else if (msg.role === 'tool') {
        const responseData = typeof msg.content === 'string'
          ? JSON.parse(msg.content || '{}')
          : msg.content;
        contents.push({
          role: 'user',
          parts: [
            {
              functionResponse: {
                name: msg.tool_call_id || 'tool',
                response: { result: responseData }
              }
            }
          ]
        });
      }
    }
    return contents;
  }

  public async *generateStream(
    systemPrompt: string,
    messages: ChatMessage[],
    tools: any[],
    options?: LLMAdapterOptions
  ): AsyncIterable<LLMStreamEvent> {
    throwIfAborted(options?.signal);
    if (!this.apiKey) {
      throw new Error('GEMINI_API_KEY is not configured.');
    }

    const url = `https://generativelanguage.googleapis.com/v1beta/models/${this.modelId}:streamGenerateContent?alt=sse&key=${this.apiKey}`;

    const payload: any = {
      systemInstruction: {
        parts: [{ text: systemPrompt }]
      },
      contents: this.convertContents(messages),
      generationConfig: {
        temperature: this.temperature
      }
    };

    if (this.thinkingLevel && this.thinkingLevel.toUpperCase() !== 'OFF') {
      payload.generationConfig.thinkingConfig = {
        thinkingBudget: 0 // minimal thinking for low latency
      };
    }

    if (tools && tools.length > 0) {
      payload.tools = this.convertTools(tools);
    }

    const linked = createLinkedAbortSignal(options?.signal, this.timeoutMs);

    let response: Response;
    try {
      response = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
        signal: linked.signal
      });
    } catch (err: any) {
      linked.cleanup();
      if (isAbortError(err)) {
        if (options?.signal?.aborted) {
          throw new RequestAbortedError('Gemini LLM aborted by caller');
        }
        throw new Error(`Gemini LLM timed out after ${this.timeoutMs / 1000}s`);
      }
      throw err;
    }

    if (!response.ok) {
      linked.cleanup();
      const errText = await response.text();
      throw new Error(`Gemini API returned HTTP ${response.status}: ${errText}`);
    }

    if (!response.body) {
      linked.cleanup();
      throw new Error('Gemini API returned empty response body.');
    }

    const reader = response.body.getReader();
    const decoder = new TextDecoder('utf-8');
    let buffer = '';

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
          if (!trimmed || !trimmed.startsWith('data: ')) continue;
          const jsonStr = trimmed.slice(6).trim();

          try {
            const data = JSON.parse(jsonStr);
            const candidate = data.candidates?.[0];
            const parts = candidate?.content?.parts;

            if (parts && Array.isArray(parts)) {
              for (const part of parts) {
                if (part.text) {
                  yield { type: 'text_delta', text: part.text };
                }
                if (part.functionCall) {
                  yield {
                    type: 'tool_call',
                    tool_call_id: `gemini_call_${Date.now()}`,
                    tool_name: part.functionCall.name,
                    tool_args: part.functionCall.args || {}
                  };
                }
              }
            }

            if (data.usageMetadata) {
              yield {
                type: 'usage',
                input_tokens: data.usageMetadata.promptTokenCount,
                cached_input_tokens: data.usageMetadata.cachedContentTokenCount ?? 0,
                output_tokens: data.usageMetadata.candidatesTokenCount
              };
            }
          } catch (e) {
            // Ignore parse errors on individual SSE chunks
          }
        }
      }
    } catch (err: any) {
      if (isAbortError(err)) {
        if (options?.signal?.aborted) {
          throw new RequestAbortedError('Gemini LLM stream aborted by caller');
        }
        if (linked.didTimeout()) {
          throw new Error(`Gemini LLM timed out after ${this.timeoutMs / 1000}s`);
        }
      }
      throw err;
    } finally {
      linked.cleanup();
      if (options?.signal?.aborted) {
        await reader.cancel().catch(() => {});
      }
    }

    yield { type: 'done' };
  }
}
