import { ChatMessage, LLMAdapter, LLMAdapterOptions, LLMStreamEvent } from './types';
import { abortableDelay, isAbortError } from '../../util/abort';

export interface TransientRetryOptions {
  maxRetries?: number;
  baseDelayMs?: number;
}

function isTransientError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  if (isAbortError(err)) return false;
  const msg = String((err as any).message || '');
  return (
    /HTTP (429|500|502|503|504)\b/i.test(msg) ||
    /ECONNRESET|ETIMEDOUT|EAI_AGAIN|fetch failed/i.test(msg)
  );
}

/**
 * Wraps an LLMAdapter with same-provider bounded transient retries (429/5xx/network)
 * before any output has been yielded to the caller, honoring AbortSignal.
 */
export class ResilientLLMAdapter implements LLMAdapter {
  public readonly name: string;
  public readonly modelId: string;
  private readonly inner: LLMAdapter;
  private readonly maxRetries: number;
  private readonly baseDelayMs: number;

  constructor(inner: LLMAdapter, options: TransientRetryOptions = {}) {
    this.inner = inner;
    this.name = inner.name;
    this.modelId = inner.modelId;
    this.maxRetries = options.maxRetries ?? 1;
    this.baseDelayMs = options.baseDelayMs ?? 300;
  }

  public async *generateStream(
    systemPrompt: string,
    messages: ChatMessage[],
    tools: any[],
    options?: LLMAdapterOptions
  ): AsyncIterable<LLMStreamEvent> {
    let attempt = 0;

    while (true) {
      let emittedAny = false;
      try {
        for await (const ev of this.inner.generateStream(systemPrompt, messages, tools, options)) {
          emittedAny = true;
          yield ev;
        }
        return;
      } catch (err) {
        if (
          emittedAny ||
          attempt >= this.maxRetries ||
          options?.signal?.aborted ||
          !isTransientError(err)
        ) {
          throw err;
        }
        attempt++;
        const delayMs = this.baseDelayMs * attempt;
        console.warn(`[ResilientLLM] Transient error on ${this.name}; retrying (${attempt}/${this.maxRetries}) in ${delayMs}ms...`);
        await abortableDelay(delayMs, options?.signal);
      }
    }
  }
}
