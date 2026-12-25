import { describe, it, expect } from 'vitest';
import fs from 'fs';
import path from 'path';

describe('Client Public Assets & Delivery (tests/unit/staticFiles.test.ts)', () => {
  const publicDir = path.resolve(process.cwd(), 'client', 'public');

  it('client/public/pcmWorklet.js exists and registers the PCM capture processor', () => {
    const workletPath = path.join(publicDir, 'pcmWorklet.js');
    expect(fs.existsSync(workletPath)).toBe(true);
    const content = fs.readFileSync(workletPath, 'utf-8');
    expect(content).toContain('pcm-capture-processor');
  });

  it('all 4 pre-rendered English fixed WAV audio clips exist with valid RIFF headers in client/public/audio/', () => {
    const audioClips = [
      'greeting_en.wav',
      'didnt_catch_en.wav',
      'error_en.wav',
      'slow_en.wav'
    ];

    for (const clip of audioClips) {
      const clipPath = path.join(publicDir, 'audio', clip);
      expect(fs.existsSync(clipPath), `Missing audio clip ${clip}`).toBe(true);
      const buffer = fs.readFileSync(clipPath);
      expect(buffer.length).toBeGreaterThanOrEqual(44);

      // Verify WAV RIFF header
      expect(buffer.subarray(0, 4).toString('ascii')).toBe('RIFF');
      expect(buffer.subarray(8, 12).toString('ascii')).toBe('WAVE');
    }
  });
});
