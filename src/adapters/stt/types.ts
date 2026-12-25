export interface STTResult {
  text: string;
  language_code?: string;
  duration_ms: number;
}

export interface STTAdapterOptions {
  signal?: AbortSignal;
}

export interface STTAdapter {
  readonly name: string;
  transcribe(
    wavBuffer: Buffer,
    options?: STTAdapterOptions
  ): Promise<STTResult>;
}
