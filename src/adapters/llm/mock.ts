import { LLMAdapter, LLMAdapterOptions, LLMStreamEvent, ChatMessage } from './types';
import { throwIfAborted } from '../../util/abort';

export class MockLLMAdapter implements LLMAdapter {
  public readonly name: string = 'mock';
  public readonly modelId: string = 'mock-v1';

  private scriptedTurns: LLMStreamEvent[][] = [];
  private turnIndex: number = 0;
  private customHandler?: (
    systemPrompt: string,
    messages: ChatMessage[],
    tools: any[],
    options?: LLMAdapterOptions
  ) => LLMStreamEvent[] | AsyncIterable<LLMStreamEvent>;

  constructor(modelIdOrTurns: string | Array<{ text?: string; toolCalls?: Array<{ id?: string; name: string; args?: Record<string, any> }> }> = 'mock-v1') {
    if (Array.isArray(modelIdOrTurns)) {
      this.modelId = 'mock-v1';
      modelIdOrTurns.forEach((t) => this.scriptResponse(t.text, t.toolCalls));
    } else {
      this.modelId = modelIdOrTurns;
    }
  }

  public setScriptedTurns(turns: LLMStreamEvent[][]): void {
    this.scriptedTurns = [...turns];
    this.turnIndex = 0;
  }

  public scriptResponse(
    text?: string,
    toolCalls?: Array<{ id?: string; name: string; args?: Record<string, any> }>
  ): void {
    const events: LLMStreamEvent[] = [];
    if (toolCalls && toolCalls.length > 0) {
      toolCalls.forEach((tc, idx) => {
        events.push({
          type: 'tool_call',
          tool_call_id: tc.id || `mock_call_${idx}`,
          tool_name: tc.name,
          tool_args: tc.args || {}
        });
      });
    }
    if (text) {
      events.push({ type: 'text_delta', text });
    }
    events.push({ type: 'usage', input_tokens: 30, output_tokens: 15 });
    events.push({ type: 'done' });

    this.scriptedTurns.push(events);
  }

  public setHandler(
    handler: (
      systemPrompt: string,
      messages: ChatMessage[],
      tools: any[],
      options?: LLMAdapterOptions
    ) => LLMStreamEvent[] | AsyncIterable<LLMStreamEvent>
  ): void {
    this.customHandler = handler;
  }

  public clear(): void {
    this.scriptedTurns = [];
    this.turnIndex = 0;
    this.customHandler = undefined;
  }

  public async *generateStream(
    systemPrompt: string,
    messages: ChatMessage[],
    tools: any[],
    options?: LLMAdapterOptions
  ): AsyncIterable<LLMStreamEvent> {
    throwIfAborted(options?.signal);

    if (this.customHandler) {
      const result = this.customHandler(systemPrompt, messages, tools, options);
      for await (const ev of result) {
        throwIfAborted(options?.signal);
        yield ev;
      }
      return;
    }

    let events: LLMStreamEvent[];
    if (this.turnIndex < this.scriptedTurns.length) {
      events = this.scriptedTurns[this.turnIndex++];
    } else {
      // Default fallback
      events = [
        { type: 'text_delta', text: 'Sure, I have updated your cart.' },
        { type: 'usage', input_tokens: 25, output_tokens: 10 },
        { type: 'done' }
      ];
    }

    for (const ev of events) {
      throwIfAborted(options?.signal);
      yield ev;
    }
  }
}
