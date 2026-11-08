import { TTSAdapter, TTSResult } from './types';

export class SarvamTTSAdapter implements TTSAdapter {
  public readonly name: string = 'sarvam';
  private readonly apiKey: string;
  private readonly baseUrl: string;
  private readonly model: string;
  private readonly speakerTe: string;
  private readonly speakerEn: string;
  private readonly defaultPace: number;
  private readonly timeoutMs: number;

  constructor(options: {
    apiKey?: string;
    baseUrl?: string;
    model?: string;
    speakerTe?: string;
    speakerEn?: string;
    pace?: number;
    timeoutS?: number;
  } = {}) {
    this.apiKey = (options.apiKey || process.env.SARVAM_API_KEY || '').trim();
    this.baseUrl = options.baseUrl || 'https://api.sarvam.ai/text-to-speech';
    this.model = options.model || 'bulbul:v4-flash';
    this.speakerTe = options.speakerTe || process.env.TTS_SPEAKER_TE || 'ananya';
    this.speakerEn = options.speakerEn || process.env.TTS_SPEAKER_EN || 'meera';
    this.defaultPace = options.pace ?? 1.0;
    this.timeoutMs = (options.timeoutS ?? 8) * 1000;
  }

  private async callApi(
    text: string,
    languageCode: 'te-IN' | 'en-IN',
    speaker?: string,
    pace?: number
  ): Promise<string> {
    let chosenSpeaker = speaker || (languageCode === 'te-IN' ? this.speakerTe : this.speakerEn);
    // Compatibility mapping for bulbul:v4-flash speaker identifiers
    if (this.model.includes('v4-flash') || this.model.includes('v4')) {
      if (chosenSpeaker === 'ananya') {
        chosenSpeaker = languageCode === 'te-IN' ? 'kavitha_te_conversation' : 'ishita_en_customer';
      } else if (chosenSpeaker === 'meera') {
        chosenSpeaker = languageCode === 'te-IN' ? 'pooja_te_conversation' : 'simran_en_conversation';
      }
    }
    const chosenPace = pace ?? this.defaultPace;

    const payload = {
      text,
      language_code: languageCode,
      speaker: chosenSpeaker,
      model: this.model,
      pace: chosenPace,
      speech_sample_rate: 22050
    };

    console.log(`[SarvamTTS] 📤 Synthesizing "${text.slice(0, 60)}..." (lang: ${languageCode}, speaker: ${chosenSpeaker}, model: ${this.model})...`);

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), this.timeoutMs);

    try {
      const response = await fetch(this.baseUrl, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'api-subscription-key': this.apiKey
        },
        body: JSON.stringify(payload),
        signal: controller.signal
      });

      if (!response.ok) {
        const errText = await response.text();
        console.error(`[SarvamTTS] ❌ HTTP ${response.status}: ${errText}`);
        throw new Error(`Sarvam TTS returned HTTP ${response.status}: ${errText}`);
      }

      const data: any = await response.json();
      if (!data.audios || !Array.isArray(data.audios) || data.audios.length === 0) {
        console.error('[SarvamTTS] ❌ Response without audios array:', data);
        throw new Error('Sarvam TTS returned response without audio.');
      }

      console.log(`[SarvamTTS] 📥 Synthesized audio (${data.audios[0].length} chars base64)`);
      return data.audios[0];
    } catch (err: any) {
      console.error(`[SarvamTTS] ❌ Error: ${err.message}`);
      throw err;
    } finally {
      clearTimeout(timeout);
    }
  }

  public async synthesize(
    text: string,
    languageCode: 'te-IN' | 'en-IN',
    speaker?: string,
    pace?: number
  ): Promise<TTSResult> {
    if (!this.apiKey) {
      throw new Error('SARVAM_API_KEY is not configured for TTS.');
    }

    const t0 = Date.now();

    // Single retry with 400ms backoff on failure (Section 14.3 & 16)
    try {
      const b64 = await this.callApi(text, languageCode, speaker, pace);
      return {
        audio_b64: b64,
        mime: 'audio/wav',
        duration_ms: Date.now() - t0
      };
    } catch (errFirst: any) {
      await new Promise((resolve) => setTimeout(resolve, 400));
      const b64 = await this.callApi(text, languageCode, speaker, pace);
      return {
        audio_b64: b64,
        mime: 'audio/wav',
        duration_ms: Date.now() - t0
      };
    }
  }
}
