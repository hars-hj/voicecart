import { TranslationAdapter, TranslationOptions, TranslationResult } from './types';

export class MockTranslationAdapter implements TranslationAdapter {
  public readonly name: string = 'mock';
  public cannedTranslations: Map<string, string> = new Map();
  private customHandler?: (text: string, options?: TranslationOptions) => Promise<TranslationResult> | TranslationResult;

  constructor(canned?: Record<string, string>) {
    if (canned) {
      for (const [k, v] of Object.entries(canned)) {
        this.cannedTranslations.set(k.trim().toLowerCase(), v);
      }
    }
  }

  public setHandler(handler: (text: string, options?: TranslationOptions) => Promise<TranslationResult> | TranslationResult) {
    this.customHandler = handler;
  }

  public async translate(text: string, options?: TranslationOptions): Promise<TranslationResult> {
    const trimmed = (text || '').trim();
    if (!trimmed) {
      return {
        translated_text: '',
        source_language_code: options?.source_language_code || 'en-IN',
        target_language_code: options?.target_language_code || 'te-IN',
        duration_ms: 1
      };
    }

    if (this.customHandler) {
      return await this.customHandler(trimmed, options);
    }

    const key = trimmed.toLowerCase();
    const canned = this.cannedTranslations.get(key);
    if (canned) {
      return {
        translated_text: canned,
        source_language_code: options?.source_language_code || 'en-IN',
        target_language_code: options?.target_language_code || 'te-IN',
        duration_ms: 5
      };
    }

    // Default mock behavior:
    // If translating en-IN -> te-IN: prefix with mock Telugu indicator or known phrases
    const target = options?.target_language_code || 'te-IN';
    const source = options?.source_language_code || 'en-IN';

    let mockTranslated = trimmed;
    if (target.startsWith('te')) {
      mockTranslated = `[TE] ${trimmed}`;
    } else if (target.startsWith('en')) {
      mockTranslated = trimmed.replace(/^\[TE\]\s*/, '');
    }

    return {
      translated_text: mockTranslated,
      source_language_code: source,
      target_language_code: target,
      duration_ms: 5
    };
  }
}
