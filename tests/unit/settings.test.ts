import { describe, it, expect, beforeEach } from 'vitest';
import { getSettings, saveSettings } from '../../static/js/store.js';

describe('Settings Controller & Storage (static/js/settings.js & store.js)', () => {
  const storageMap = new Map<string, string>();
  const mockLocalStorage = {
    getItem: (key: string) => storageMap.get(key) ?? null,
    setItem: (key: string, val: string) => storageMap.set(key, String(val)),
    removeItem: (key: string) => storageMap.delete(key),
    clear: () => storageMap.clear()
  };

  beforeEach(() => {
    storageMap.clear();
    // @ts-expect-error polyfill global localStorage
    globalThis.localStorage = mockLocalStorage;
  });

  it('loads voice and VAD settings with defaults', () => {
    const s = getSettings();
    expect(s.tts_pace).toBe(1.0);
    expect(s.tts_speaker_te).toBe('ananya');
    expect(s.tts_speaker_en).toBe('meera');
    expect(s.bargeinMinMs).toBe(350);
    expect(s.endSilenceMs).toBe(700);
  });

  it('saves and merges settings overrides', () => {
    saveSettings({
      tts_pace: 1.15,
      tts_speaker_te: 'meera',
      speechThreshold: 0.025,
      bargeinThreshold: 0.05
    });

    const updated = getSettings();
    expect(updated.tts_pace).toBe(1.15);
    expect(updated.tts_speaker_te).toBe('meera');
    expect(updated.speechThreshold).toBe(0.025);
    expect(updated.bargeinThreshold).toBe(0.05);

    // Non-overridden values remain intact
    expect(updated.bargeinMinMs).toBe(350);
  });
});
