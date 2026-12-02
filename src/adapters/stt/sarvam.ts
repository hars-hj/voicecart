import { STTAdapter, STTAdapterOptions, STTResult } from './types';
import { createLinkedAbortSignal, isAbortError, RequestAbortedError, throwIfAborted } from '../../util/abort';

export class SarvamSTTAdapter implements STTAdapter {
  public readonly name: string = 'sarvam';
  private readonly apiKey: string;
  private readonly baseUrl: string;
  private readonly model: string;
  private readonly timeoutMs: number;

  constructor(options: {
    apiKey?: string;
    baseUrl?: string;
    model?: string;
    timeoutS?: number;
  } = {}) {
    this.apiKey = (options.apiKey || process.env.SARVAM_API_KEY || '').trim();
    this.baseUrl = options.baseUrl || 'https://api.sarvam.ai/speech-to-text';
    this.model = options.model || 'saaras:v4';
    this.timeoutMs = (options.timeoutS ?? 10) * 1000;
  }

  public async transcribe(
    wavBuffer: Buffer,
    options?: STTAdapterOptions
  ): Promise<STTResult> {
    throwIfAborted(options?.signal);
    if (!this.apiKey) {
      throw new Error('SARVAM_API_KEY is not configured for STT.');
    }

    const t0 = Date.now();
    console.log(`[SarvamSTT] 📤 Sending ${wavBuffer.length} bytes to ${this.baseUrl} (model: ${this.model}, mode: transcribe, language_code: en-IN)...`);

    const formData = new FormData();
    const blob = new Blob([new Uint8Array(wavBuffer)], { type: 'audio/wav' });
    formData.append('file', blob, 'audio.wav');
    formData.append('model', this.model);
    formData.append('mode', 'transcribe');
    formData.append('language_code', 'en-IN');

    const linked = createLinkedAbortSignal(options?.signal, this.timeoutMs);

    let response: Response;
    try {
      response = await fetch(this.baseUrl, {
        method: 'POST',
        headers: {
          'api-subscription-key': this.apiKey
        },
        body: formData,
        signal: linked.signal
      });
    } catch (err: any) {
      linked.cleanup();
      console.error(`[SarvamSTT] ❌ Request error: ${err.message}`);
      if (isAbortError(err)) {
        if (options?.signal?.aborted) {
          throw new RequestAbortedError('Sarvam STT aborted by caller');
        }
        throw new Error(`Sarvam STT timed out after ${this.timeoutMs / 1000}s`);
      }
      throw err;
    }

    linked.cleanup();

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
