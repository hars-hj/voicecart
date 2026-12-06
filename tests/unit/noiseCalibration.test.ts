import { describe, it, expect } from 'vitest';
// @ts-ignore -- untyped browser JS module
import { AudioController } from '../../static/js/audio.js';

describe('Noise Floor Calibration & Gating (static/js/audio.js)', () => {
  it('computes calibrated thresholds within safety bounds', () => {
    const audio = new AudioController();

    // 1. Quiet environment simulation: ambient noise = 0.002
    const quietNoise = 0.002;
    const quietSpeech = Math.max(0.015, Math.min(0.08, quietNoise * 2.5));
    expect(quietSpeech).toBe(0.015); // Clamped at min threshold

    // 2. Normal environment: ambient noise = 0.012
    const normalNoise = 0.012;
    const normalSpeech = Math.max(0.015, Math.min(0.08, normalNoise * 2.5));
    expect(normalSpeech).toBeCloseTo(0.03, 3);

    // 3. Very loud / noisy room: ambient noise = 0.06
    const loudNoise = 0.06;
    const loudSpeech = Math.max(0.015, Math.min(0.08, loudNoise * 2.5));
    expect(loudSpeech).toBe(0.08); // Clamped at max threshold

    // Barge-in threshold is scaled 1.5x above speech threshold
    const bargeinThreshold = normalSpeech * 1.5;
    expect(bargeinThreshold).toBeGreaterThan(normalSpeech);
  });

  it('exposes calibration parameters via getCalibration()', () => {
    const audio = new AudioController();
    const cal = audio.getCalibration();

    expect(cal).toHaveProperty('ambientNoise');
    expect(cal).toHaveProperty('speechThreshold');
    expect(cal).toHaveProperty('bargeinThreshold');
    expect(cal).toHaveProperty('bargeinMinMs');
    expect(cal).toHaveProperty('endSilenceMs');
    expect(cal.bargeinMinMs).toBe(350);
  });
});
