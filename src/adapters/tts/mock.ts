import { TTSAdapter, TTSAdapterOptions, TTSResult } from './types';
import { throwIfAborted } from '../../util/abort';

// Minimal 44-byte valid RIFF WAV header with silence
export function createDummyWavBuffer(): Buffer {
  const buf = Buffer.alloc(44);
  buf.write('RIFF', 0); // ChunkID
  buf.writeUInt32LE(36, 4); // ChunkSize (36 + data size 0)
  buf.write('WAVE', 8); // Format
  buf.write('fmt ', 12); // Subchunk1ID
  buf.writeUInt32LE(16, 16); // Subchunk1Size (16 for PCM)
  buf.writeUInt16LE(1, 20); // AudioFormat (1 for PCM)
  buf.writeUInt16LE(1, 22); // NumChannels (1 mono)
  buf.writeUInt32LE(16000, 24); // SampleRate (16000)
  buf.writeUInt32LE(32000, 28); // ByteRate (16000 * 1 * 2)
  buf.writeUInt16LE(2, 32); // BlockAlign (1 * 2)
  buf.writeUInt16LE(16, 34); // BitsPerSample (16)
  buf.write('data', 36); // Subchunk2ID
  buf.writeUInt32LE(0, 40); // Subchunk2Size
  return buf;
}

export class MockTTSAdapter implements TTSAdapter {
  public readonly name: string = 'mock';
  private shouldFailCount: number = 0;
  private customHandler?: (text: string, lang: string, options?: TTSAdapterOptions) => Promise<string> | string;

  public setFailCount(count: number): void {
    this.shouldFailCount = count;
  }

  public setCustomHandler(handler: (text: string, lang: string, options?: TTSAdapterOptions) => Promise<string> | string): void {
    this.customHandler = handler;
  }

  public async synthesize(
    text: string,
    languageCode: 'en-IN' = 'en-IN',
    _speaker?: string,
    _pace = 1.0,
    options?: TTSAdapterOptions
  ): Promise<TTSResult> {
    throwIfAborted(options?.signal);
    const t0 = Date.now();

    if (this.shouldFailCount > 0) {
      this.shouldFailCount--;
      throw new Error('Simulated TTS synthesis failure.');
    }

    if (this.customHandler) {
      const b64 = await this.customHandler(text, languageCode, options);
      throwIfAborted(options?.signal);
      return {
        audio_b64: b64,
        mime: 'audio/wav',
        duration_ms: Date.now() - t0
      };
    }

    const dummyWav = createDummyWavBuffer();
    return {
      audio_b64: dummyWav.toString('base64'),
      mime: 'audio/wav',
      duration_ms: Date.now() - t0
    };
  }
}
