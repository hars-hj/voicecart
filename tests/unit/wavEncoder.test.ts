import { describe, it, expect } from 'vitest';
// @ts-ignore -- untyped browser JS module
import { encodeWav, resampleAudio, computeRMS } from '../../static/js/audio.js';

describe('Audio Capture & WAV Encoder (static/js/audio.js)', () => {
  it('encodes Float32 samples into a valid 16-bit mono PCM WAV buffer', () => {
    // 1600 samples at 16000 Hz = 0.1 second of audio
    const numSamples = 1600;
    const samples = new Float32Array(numSamples);
    for (let i = 0; i < numSamples; i++) {
      samples[i] = Math.sin((2 * Math.PI * 440 * i) / 16000); // 440 Hz tone
    }

    const buffer = encodeWav(samples, 16000);
    expect(buffer).toBeInstanceOf(ArrayBuffer);
    expect(buffer.byteLength).toBe(44 + numSamples * 2);

    const view = new DataView(buffer);
    const readString = (offset: number, len: number) => {
      let str = '';
      for (let i = 0; i < len; i++) str += String.fromCharCode(view.getUint8(offset + i));
      return str;
    };

    // Header validation
    expect(readString(0, 4)).toBe('RIFF');
    expect(view.getUint32(4, true)).toBe(36 + numSamples * 2);
    expect(readString(8, 4)).toBe('WAVE');
    expect(readString(12, 4)).toBe('fmt ');
    expect(view.getUint32(16, true)).toBe(16); // fmt chunk size
    expect(view.getUint16(20, true)).toBe(1);  // PCM format
    expect(view.getUint16(22, true)).toBe(1);  // 1 channel (mono)
    expect(view.getUint32(24, true)).toBe(16000); // sample rate
    expect(view.getUint32(28, true)).toBe(32000); // byte rate (16000 * 2)
    expect(view.getUint16(32, true)).toBe(2);  // block align
    expect(view.getUint16(34, true)).toBe(16); // 16 bits per sample
    expect(readString(36, 4)).toBe('data');
    expect(view.getUint32(40, true)).toBe(numSamples * 2); // data chunk size
  });

  it('clamps samples beyond [-1.0, 1.0] without integer overflow', () => {
    const samples = new Float32Array([1.5, -1.8, 0.0]);
    const buffer = encodeWav(samples, 16000);
    const view = new DataView(buffer);

    const s0 = view.getInt16(44, true);
    const s1 = view.getInt16(46, true);
    const s2 = view.getInt16(48, true);

    expect(s0).toBe(32767);  // Max positive 16-bit
    expect(s1).toBe(-32768); // Max negative 16-bit
    expect(s2).toBe(0);
  });

  it('resamples audio linearly from 48000 Hz to 16000 Hz', () => {
    const inRate = 48000;
    const outRate = 16000;
    const inSamples = new Float32Array(4800); // 100 ms at 48k

    for (let i = 0; i < inSamples.length; i++) {
      inSamples[i] = 0.5;
    }

    const resampled = resampleAudio(inSamples, inRate, outRate);
    expect(resampled.length).toBe(1600); // 100 ms at 16k
    expect(resampled[0]).toBeCloseTo(0.5, 4);
    expect(resampled[800]).toBeCloseTo(0.5, 4);
  });

  it('computes RMS energy accurately', () => {
    const silence = new Float32Array([0, 0, 0, 0]);
    expect(computeRMS(silence)).toBe(0);

    const dc = new Float32Array([0.5, 0.5, 0.5, 0.5]);
    expect(computeRMS(dc)).toBeCloseTo(0.5, 4);
  });
});
