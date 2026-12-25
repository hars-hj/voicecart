export interface TTSResult {
  audio_b64: string;
  mime: string;
  duration_ms: number;
}

export interface TTSAdapterOptions {
  signal?: AbortSignal;
}

export interface TTSAdapter {
  readonly name: string;
  synthesize(
    text: string,
    languageCode?: 'en-IN',
    speaker?: string,
    pace?: number,
    options?: TTSAdapterOptions
  ): Promise<TTSResult>;
}
