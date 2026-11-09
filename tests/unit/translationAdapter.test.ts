import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { MockTranslationAdapter } from '../../src/adapters/translation/mock';
import { SarvamTranslationAdapter } from '../../src/adapters/translation/sarvam';

describe('MockTranslationAdapter', () => {
  it('returns empty text for empty or whitespace-only input', async () => {
    const adapter = new MockTranslationAdapter();
    const res = await adapter.translate('   ');
    expect(res.translated_text).toBe('');
  });

  it('returns canned translation when matching key exists', async () => {
    const adapter = new MockTranslationAdapter({
      'hello world': 'నమస్కారం ప్రపంచం'
    });
    const res = await adapter.translate('Hello World', { target_language_code: 'te-IN' });
    expect(res.translated_text).toBe('నమస్కారం ప్రపంచం');
  });

  it('falls back to mock translation prefixing when no canned match exists', async () => {
    const adapter = new MockTranslationAdapter();
    const res = await adapter.translate('Added 1 kg potato to your cart', { target_language_code: 'te-IN' });
    expect(res.translated_text).toBe('[TE] Added 1 kg potato to your cart');
  });

  it('invokes custom handler when configured', async () => {
    const adapter = new MockTranslationAdapter();
    adapter.setHandler((text) => ({
      translated_text: `CUSTOM: ${text}`,
      source_language_code: 'en-IN',
      target_language_code: 'te-IN',
      duration_ms: 10
    }));

    const res = await adapter.translate('Sample text');
    expect(res.translated_text).toBe('CUSTOM: Sample text');
  });
});

describe('SarvamTranslationAdapter', () => {
  const originalFetch = global.fetch;

  beforeEach(() => {
    vi.restoreAllMocks();
  });

  afterEach(() => {
    global.fetch = originalFetch;
  });

  it('throws an error if SARVAM_API_KEY is missing', async () => {
    const adapter = new SarvamTranslationAdapter({ apiKey: '' });
    await expect(adapter.translate('Hello')).rejects.toThrow('SARVAM_API_KEY is not configured for Translation.');
  });

  it('calls Sarvam translate API with correct headers and payload format', async () => {
    let capturedUrl = '';
    let capturedOptions: any = {};

    global.fetch = vi.fn(async (url: any, opts: any) => {
      capturedUrl = String(url);
      capturedOptions = opts;
      return {
        ok: true,
        json: async () => ({
          request_id: 'req_123',
          translated_text: 'నేను మీ కార్ట్‌కి బంగాళాదుంపలను జోడించాను.',
          source_language_code: 'en-IN'
        })
      } as any;
    });

    const adapter = new SarvamTranslationAdapter({
      apiKey: 'test_sarvam_key',
      model: 'mayura:v1',
      mode: 'modern-colloquial',
      speakerGender: 'Female'
    });

    const res = await adapter.translate('I added potatoes to your cart.', {
      source_language_code: 'en-IN',
      target_language_code: 'te-IN'
    });

    expect(capturedUrl).toBe('https://api.sarvam.ai/translate');
    expect(capturedOptions.method).toBe('POST');
    expect(capturedOptions.headers['api-subscription-key']).toBe('test_sarvam_key');
    expect(capturedOptions.headers['Content-Type']).toBe('application/json');

    const body = JSON.parse(capturedOptions.body);
    expect(body.model).toBe('mayura:v1');
    expect(body.mode).toBe('modern-colloquial');
    expect(body.speaker_gender).toBe('Female');
    expect(body.source_language_code).toBe('en-IN');
    expect(body.target_language_code).toBe('te-IN');
    expect(body.numerals_format).toBe('international');
    expect(body.output_script).toBe('spoken-form-in-native');
    expect(body.input).toBe('I added potatoes to your cart.');

    expect(res.translated_text).toBe('నేను మీ కార్ట్‌కి బంగాళాదుంపలను జోడించాను.');
    expect(res.target_language_code).toBe('te-IN');
  });

  it('handles HTTP error responses gracefully', async () => {
    global.fetch = vi.fn(async () => {
      return {
        ok: false,
        status: 400,
        text: async () => 'Invalid language code'
      } as any;
    });

    const adapter = new SarvamTranslationAdapter({ apiKey: 'test_sarvam_key' });
    await expect(adapter.translate('Hello')).rejects.toThrow('Sarvam Translation returned HTTP 400: Invalid language code');
  });
});
