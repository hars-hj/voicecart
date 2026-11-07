import { describe, it, expect } from 'vitest';
import { MockTTSAdapter, createDummyWavBuffer } from '../../src/adapters/tts/mock';
import { SarvamTTSAdapter } from '../../src/adapters/tts/sarvam';

describe('TTS Adapter unit tests', () => {
  it('synthesizes dummy audio using MockTTSAdapter', async () => {
    const mock = new MockTTSAdapter();
    const res = await mock.synthesize('నమస్కారం!', 'te-IN');

    expect(res.mime).toBe('audio/wav');
    expect(res.audio_b64).toBeTruthy();
    const decoded = Buffer.from(res.audio_b64, 'base64');
    expect(decoded.subarray(0, 4).toString()).toBe('RIFF');
    expect(decoded.subarray(8, 12).toString()).toBe('WAVE');
  });

  it('handles simulated retry on failure', async () => {
    const mock = new MockTTSAdapter();
    mock.setFailCount(1);

    // Initial call fails
    await expect(mock.synthesize('Test', 'en-IN')).rejects.toThrow(/Simulated TTS/);

    // Subsequent call succeeds
    const res = await mock.synthesize('Test', 'en-IN');
    expect(res.audio_b64).toBeTruthy();
  });

  it('rejects initialization without API key for SarvamTTSAdapter', async () => {
    const adapter = new SarvamTTSAdapter({ apiKey: '' });
    await expect(adapter.synthesize('Hello', 'en-IN')).rejects.toThrow(
      /SARVAM_API_KEY is not configured/
    );
  });
});
