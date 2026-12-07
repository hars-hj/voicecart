export type LLMStreamEventType =
  | 'text_delta'
  | 'tool_call'
  | 'usage'
  | 'done'
  | 'error';

export interface LLMStreamEvent {
  type: LLMStreamEventType;
  text?: string;
  tool_call_id?: string;
  tool_name?: string;
  tool_args?: Record<string, any>;
  input_tokens?: number;
  cached_input_tokens?: number;
  output_tokens?: number;
  error?: any;
}

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content?: string;
  tool_calls?: Array<{
    id: string;
    type: 'function';
    function: {
      name: string;
      arguments: string | Record<string, any>;
    };
  }>;
  tool_call_id?: string;
}

export interface LLMAdapterOptions {
  signal?: AbortSignal;
}

export interface LLMAdapter {
  readonly name: string;
  readonly modelId: string;
  generateStream(
    systemPrompt: string,
    messages: ChatMessage[],
    tools: any[],
    options?: LLMAdapterOptions
  ): AsyncIterable<LLMStreamEvent>;
}
