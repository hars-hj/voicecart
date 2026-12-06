import { describe, it, expect, vi, beforeEach } from 'vitest';
// @ts-ignore -- untyped browser JS module
import { AudioController } from '../../static/js/audio.js';

describe('Tap-to-Talk Lifecycle & Mode Switching (static/js/audio.js)', () => {
  let consoleLogSpy: any;

  beforeEach(() => {
    consoleLogSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
  });

  it('correctly transitions between auto mode and tap-to-talk mode without disabling VAD listening', () => {
    const audio = new AudioController();
    expect(audio.isListening).toBe(false);

    // 1. Assistant starts in auto mode
    audio.startListening();
    expect(audio.isListening).toBe(true);
    expect(audio.isTapToTalk).toBe(false);
    expect(consoleLogSpy).toHaveBeenCalledWith('mode switched (auto)');

    // 2. User presses click-and-hold (tap-to-talk)
    audio.startTapToTalk();
    expect(audio.isListening).toBe(true);
    expect(audio.isTapToTalk).toBe(true);
    expect(audio.isRecording).toBe(true);
    expect(consoleLogSpy).toHaveBeenCalledWith('mode switched (held)');
    expect(consoleLogSpy).toHaveBeenCalledWith('held recording started');

    // Simulate buffered audio samples during hold
    audio.speechSamples = [0.1, 0.2, -0.1, 0.05];

    // 3. User releases click-and-hold
    const wavBlob = audio.stopTapToTalk();
    expect(wavBlob).not.toBeNull();
    expect(audio.isTapToTalk).toBe(false);

    // CRITICAL: Switching back to auto mode must leave VAD listening active!
    expect(audio.isListening).toBe(true);
    expect(audio.isRecording).toBe(false);
    expect(consoleLogSpy).toHaveBeenCalledWith(expect.stringContaining('held recording ended ('));
    expect(consoleLogSpy).toHaveBeenCalledWith('clip sent');
    expect(consoleLogSpy).toHaveBeenCalledWith('mode switched (auto)');
  });

  it('does not drop held clips with missing, zero, or short (<250ms) duration', () => {
    let sentBlob: any = null;
    let sentMeta: any = null;

    const audio = new AudioController({
      onSpeechEnd: (blob: any, meta: any) => {
        sentBlob = blob;
        sentMeta = meta;
      }
    });

    audio.startListening();
    audio.startTapToTalk();

    // Fast click-and-hold (e.g. 100 ms hold with audio samples)
    audio.speechSamples = [0.05, 0.08, -0.05, 0.0];
    const blob = audio.stopTapToTalk();

    // Must not be dropped as misfire
    expect(blob).not.toBeNull();
    expect(sentBlob).not.toBeNull();
    expect(sentMeta).toBeDefined();
    // VAD remains listening
    expect(audio.isListening).toBe(true);
  });

  it('handles empty speech samples gracefully and restarts VAD listening', () => {
    const audio = new AudioController();
    audio.startListening();
    audio.startTapToTalk();

    // Empty samples (e.g. instant release before audio frame arrival)
    audio.speechSamples = [];
    const blob = audio.stopTapToTalk();

    expect(blob).toBeNull();
    expect(consoleLogSpy).toHaveBeenCalledWith('clip dropped (empty samples)');
    // VAD must still be restarted back into listening mode
    expect(audio.isListening).toBe(true);
    expect(consoleLogSpy).toHaveBeenCalledWith('mode switched (auto)');
  });
});
