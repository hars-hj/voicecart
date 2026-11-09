import { TranslationAdapter, TranslationOptions, TranslationResult } from './types';

export class SarvamTranslationAdapter implements TranslationAdapter {
  public readonly name: string = 'sarvam';
  private readonly apiKey: string;
  private readonly baseUrl: string;
  private readonly model: string;
  private readonly mode: string;
  private readonly speakerGender: 'Male' | 'Female';
  private readonly timeoutMs: number;

  constructor(options: {
    apiKey?: string;
    baseUrl?: string;
    model?: string;
    mode?: string;
    speakerGender?: 'Male' | 'Female';
    timeoutS?: number;
  } = {}) {
    this.apiKey = (options.apiKey || process.env.SARVAM_API_KEY || '').trim();
    this.baseUrl = options.baseUrl || 'https://api.sarvam.ai/translate';
    this.model = options.model || 'mayura:v1';
    this.mode = options.mode || 'modern-colloquial';
    this.speakerGender = options.speakerGender || 'Female';
    this.timeoutMs = (options.timeoutS ?? 10) * 1000;
  }

  public async translate(
    text: string,
    options?: TranslationOptions
  ): Promise<TranslationResult> {
    if (!this.apiKey) {
      throw new Error('SARVAM_API_KEY is not configured for Translation.');
    }

    const trimmed = (text || '').trim();
    if (!trimmed) {
      return {
        translated_text: '',
        source_language_code: options?.source_language_code || 'en-IN',
        target_language_code: options?.target_language_code || 'te-IN',
        duration_ms: 0
      };
    }

    const t0 = Date.now();
    const sourceLang = options?.source_language_code || 'en-IN';
    const targetLang = options?.target_language_code || 'te-IN';
    const model = options?.model || this.model;
    const mode = options?.mode || this.mode;
    const gender = options?.speaker_gender || this.speakerGender;

    console.log(`[SarvamTranslate] 📤 Translating "${trimmed.slice(0, 60)}..." (${sourceLang} -> ${targetLang}, model: ${model}, mode: ${mode})...`);

    const payload = {
      input: trimmed.slice(0, 1000), // Mayura API limit is 1000 characters
      source_language_code: sourceLang,
      target_language_code: targetLang,
      model,
      mode,
      speaker_gender: gender,
      output_script: 'spoken-form-in-native',
      numerals_format: 'international',
      enable_preprocessing: false
    };

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), this.timeoutMs);

    let response: Response;
    try {
      response = await fetch(this.baseUrl, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'api-subscription-key': this.apiKey
        },
        body: JSON.stringify(payload),
        signal: controller.signal
      });
    } catch (err: any) {
      clearTimeout(timeout);
      console.error(`[SarvamTranslate] ❌ Request error: ${err.message}`);
      if (err.name === 'AbortError') {
        throw new Error(`Sarvam Translation timed out after ${this.timeoutMs / 1000}s`);
      }
      throw err;
    }

    clearTimeout(timeout);

    if (!response.ok) {
      const errText = await response.text();
      console.error(`[SarvamTranslate] ❌ HTTP ${response.status}: ${errText}`);
      throw new Error(`Sarvam Translation returned HTTP ${response.status}: ${errText}`);
    }

    const data: any = await response.json();
    const translatedText = (data.translated_text || '').trim();
    const durationMs = Date.now() - t0;
    console.log(`[SarvamTranslate] 📥 Translated in ${durationMs}ms: "${translatedText.slice(0, 80)}..."`);

    return {
      translated_text: translatedText,
      source_language_code: data.source_language_code || sourceLang,
      target_language_code: targetLang,
      duration_ms: durationMs
    };
  }
}
