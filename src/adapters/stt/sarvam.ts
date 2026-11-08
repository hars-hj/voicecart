import { STTAdapter, STTResult } from './types';

export class SarvamSTTAdapter implements STTAdapter {
  public readonly name: string = 'sarvam';
  private readonly apiKey: string;
  private readonly baseUrl: string;
  private readonly model: string;
  private readonly mode: string;
  private readonly timeoutMs: number;

  constructor(options: {
    apiKey?: string;
    baseUrl?: string;
    model?: string;
    mode?: string;
    timeoutS?: number;
  } = {}) {
    this.apiKey = (options.apiKey || process.env.SARVAM_API_KEY || '').trim();
    this.baseUrl = options.baseUrl || 'https://api.sarvam.ai/speech-to-text';
    this.model = options.model || 'saaras:v4';
    this.mode = options.mode || 'codemix';
    this.timeoutMs = (options.timeoutS ?? 10) * 1000;
  }

  public async transcribe(
    wavBuffer: Buffer,
    modeOverride?: string,
    _languageHint?: string
  ): Promise<STTResult> {
    if (!this.apiKey) {
      throw new Error('SARVAM_API_KEY is not configured for STT.');
    }

    const t0 = Date.now();
    const mode = modeOverride || this.mode;
    console.log(`[SarvamSTT] 📤 Sending ${wavBuffer.length} bytes to ${this.baseUrl} (model: ${this.model}, mode: ${mode})...`);

    const formData = new FormData();
    const blob = new Blob([new Uint8Array(wavBuffer)], { type: 'audio/wav' });
    formData.append('file', blob, 'audio.wav');
    formData.append('model', this.model);
    formData.append('mode', mode);

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), this.timeoutMs);

    let response: Response;
    try {
      response = await fetch(this.baseUrl, {
        method: 'POST',
        headers: {
          'api-subscription-key': this.apiKey
        },
        body: formData,
        signal: controller.signal
      });
    } catch (err: any) {
      clearTimeout(timeout);
      console.error(`[SarvamSTT] ❌ Request error: ${err.message}`);
      if (err.name === 'AbortError') {
        throw new Error(`Sarvam STT timed out after ${this.timeoutMs / 1000}s`);
      }
      throw err;
    }

    clearTimeout(timeout);

    if (!response.ok) {
      const errText = await response.text();
      console.error(`[SarvamSTT] ❌ HTTP ${response.status}: ${errText}`);
      throw new Error(`Sarvam STT returned HTTP ${response.status}: ${errText}`);
    }

    const data: any = await response.json();
    let transcript = (data.transcript || '').trim();
    console.log(`[SarvamSTT] 📥 Received response in ${Date.now() - t0}ms: transcript="${transcript}", lang=${data.language_code || 'none'}`);

    // Post-processing per Section 9: treat results with fewer than 2 letters as empty
    const letters = transcript.match(/\p{L}/gu) || [];
    if (letters.length < 2) {
      transcript = '';
    }

    return {
      text: transcript,
      language_code: data.language_code || undefined,
      duration_ms: Date.now() - t0
    };
  }
}
