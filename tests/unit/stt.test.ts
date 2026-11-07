import { describe, it, expect } from 'vitest';
import { MockSTTAdapter } from '../../src/adapters/stt/mock';
import { SarvamSTTAdapter } from '../../src/adapters/stt/sarvam';

describe('STT Adapter unit tests', () => {
  it('transcribes using MockSTTAdapter with canned transcripts', async () => {
    const mock = new MockSTTAdapter();
    mock.setScriptedTranscripts([
      'ఒక కిలో కందిపప్పు',
      { text: 'Add two packets of milk', language_code: 'en-IN' }
    ]);

    const res1 = await mock.transcribe(Buffer.from('dummy-wav'));
    expect(res1.text).toBe('ఒక కిలో కందిపప్పు');
    expect(res1.language_code).toBe('te-IN');

    const res2 = await mock.transcribe(Buffer.from('dummy-wav'));
    expect(res2.text).toBe('Add two packets of milk');
    expect(res2.language_code).toBe('en-IN');
  });

  it('rejects initialization without API key for SarvamSTTAdapter', async () => {
    const adapter = new SarvamSTTAdapter({ apiKey: '' });
    await expect(adapter.transcribe(Buffer.from('wav'))).rejects.toThrow(
      /SARVAM_API_KEY is not configured/
    );
  });
});
