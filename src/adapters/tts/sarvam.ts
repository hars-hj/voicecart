import { TTSAdapter, TTSResult } from './types';
import { config } from '../../config';

function parseWavHeader(buffer: Buffer): { sampleRate: number; durationSec: number } {
  if (buffer.length < 44 || buffer.toString('ascii', 0, 4) !== 'RIFF') {
    return { sampleRate: 0, durationSec: 0 };
  }

  let offset = 12;
  let sampleRate = 0;
  let byteRate = 0;
  let dataSize = 0;

  while (offset + 8 <= buffer.length) {
    const chunkId = buffer.toString('ascii', offset, offset + 4);
    const chunkSize = buffer.readUInt32LE(offset + 4);
    if (chunkId === 'fmt ' && offset + 16 <= buffer.length) {
      sampleRate = buffer.readUInt32LE(offset + 12);
      byteRate = buffer.readUInt32LE(offset + 16);
    } else if (chunkId === 'data') {
      dataSize = chunkSize;
      break;
    }
    offset += 8 + chunkSize;
  }

  if (sampleRate === 0 && buffer.length >= 28) {
    sampleRate = buffer.readUInt32LE(24);
    byteRate = buffer.readUInt32LE(28);
  }

  if (dataSize === 0) {
    dataSize = buffer.length - 44;
  }

  const durationSec = byteRate > 0 ? dataSize / byteRate : 0;
  return { sampleRate, durationSec };
}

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
    this.apiKey = (options.apiKey !== undefined ? options.apiKey : (process.env.SARVAM_API_KEY || config.sarvamApiKey || '')).trim();
    this.baseUrl = options.baseUrl || 'https://api.sarvam.ai/text-to-speech';
    this.model = options.model || config.tts.model;
    this.speakerTe = options.speakerTe || config.tts.speakerTe;
    this.speakerEn = options.speakerEn || config.tts.speakerEn;
    this.defaultPace = options.pace ?? config.tts.pace;
    this.timeoutMs = (options.timeoutS ?? config.tts.timeoutS ?? 8) * 1000;
  }

  private async callApi(
    text: string,
    languageCode: 'te-IN' | 'en-IN',
    speaker?: string,
    pace?: number
  ): Promise<string> {
    const callStart = Date.now();
    const chosenSpeaker = (speaker && speaker !== 'ananya' && speaker !== 'meera')
      ? speaker
      : (languageCode === 'te-IN' ? this.speakerTe : this.speakerEn);
    const chosenPace = pace ?? this.defaultPace;

    const payload = {
      text,
      target_language_code: languageCode,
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

      const b64 = data.audios[0];
      const audioBuffer = Buffer.from(b64, 'base64');
      const { sampleRate, durationSec } = parseWavHeader(audioBuffer);
      const wordCount = text.trim().split(/\s+/).filter(Boolean).length;
      const secPerWord = wordCount > 0 ? durationSec / wordCount : 0;
      const synthesisTimeMs = Date.now() - callStart;

      console.log(
        `[SarvamTTS] Synthesized sentence: model=${this.model} | speaker=${chosenSpeaker} | lang=${languageCode} | sampleRate=${sampleRate}Hz | duration=${durationSec.toFixed(2)}s | words=${wordCount} | secPerWord=${secPerWord.toFixed(2)}s | synthesisTime=${synthesisTimeMs}ms`
      );

      return b64;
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
