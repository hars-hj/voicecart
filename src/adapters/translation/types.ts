export interface TranslationResult {
  translated_text: string;
  source_language_code?: string;
  target_language_code?: string;
  duration_ms: number;
}

export interface TranslationOptions {
  source_language_code?: string;
  target_language_code?: string;
  model?: string;
  mode?: string;
  speaker_gender?: 'Male' | 'Female';
}

export interface TranslationAdapter {
  readonly name: string;
  translate(text: string, options?: TranslationOptions): Promise<TranslationResult>;
}
