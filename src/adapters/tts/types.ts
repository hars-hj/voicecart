export interface TTSResult {
  audio_b64: string;
  mime: string;
  duration_ms: number;
}

export interface TTSAdapter {
  readonly name: string;
  synthesize(
    text: string,
    languageCode: 'te-IN' | 'en-IN',
    speaker?: string,
    pace?: number
  ): Promise<TTSResult>;
}
