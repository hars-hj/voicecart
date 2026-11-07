export interface STTResult {
  text: string;
  language_code?: string;
  duration_ms: number;
}

export interface STTAdapter {
  readonly name: string;
  transcribe(
    wavBuffer: Buffer,
    mode?: string,
    languageHint?: string
  ): Promise<STTResult>;
}
