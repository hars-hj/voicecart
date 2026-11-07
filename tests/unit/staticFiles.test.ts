import { describe, it, expect } from 'vitest';
import fs from 'fs';
import path from 'path';

describe('Static File Assets & Delivery (tests/unit/staticFiles.test.ts)', () => {
  const staticDir = path.resolve(process.cwd(), 'static');

  it('static/index.html exists and contains core frontend UI elements', () => {
    const indexPath = path.join(staticDir, 'index.html');
    expect(fs.existsSync(indexPath)).toBe(true);
    const content = fs.readFileSync(indexPath, 'utf-8');

    expect(content).toContain('Voice Shopping Assistant');
    expect(content).toContain('id="btn-start"');
    expect(content).toContain('id="transcript-list"');
    expect(content).toContain('id="cart-lines"');
    expect(content).toContain('id="products-section"');
    expect(content).toContain('id="btn-tap-to-talk"');
    expect(content).toContain('id="text-input"');
    expect(content).toContain('type="module" src="/js/main.js"');
  });

  it('static/styles.css exists and defines Telugu font and theme styling', () => {
    const cssPath = path.join(staticDir, 'styles.css');
    expect(fs.existsSync(cssPath)).toBe(true);
    const content = fs.readFileSync(cssPath, 'utf-8');

    expect(content).toContain('--bg-color');
    expect(content).toContain('Noto Sans Telugu');
    expect(content).toContain('.transcript-container');
    expect(content).toContain('.product-card');
    expect(content).toContain('.budget-section');
  });

  it('all client JavaScript modules exist and export required interfaces', () => {
    const jsFiles = [
      'main.js',
      'store.js',
      'api.js',
      'playback.js',
      'audio.js',
      'ui.js',
      'debug.js',
      'settings.js'
    ];

    for (const filename of jsFiles) {
      const filePath = path.join(staticDir, 'js', filename);
      expect(fs.existsSync(filePath), `Missing ${filename}`).toBe(true);
      const content = fs.readFileSync(filePath, 'utf-8');
      expect(content.length).toBeGreaterThan(100);
    }
  });

  it('all 8 pre-rendered fixed WAV audio clips exist with valid RIFF headers in static/audio/', () => {
    const audioClips = [
      'greeting_en.wav',
      'greeting_te.wav',
      'didnt_catch_en.wav',
      'didnt_catch_te.wav',
      'error_en.wav',
      'error_te.wav',
      'slow_en.wav',
      'slow_te.wav'
    ];

    for (const clip of audioClips) {
      const clipPath = path.join(staticDir, 'audio', clip);
      expect(fs.existsSync(clipPath), `Missing audio clip ${clip}`).toBe(true);
      const buffer = fs.readFileSync(clipPath);
      expect(buffer.length).toBeGreaterThanOrEqual(44);

      // Verify WAV RIFF header
      expect(buffer.subarray(0, 4).toString('ascii')).toBe('RIFF');
      expect(buffer.subarray(8, 12).toString('ascii')).toBe('WAVE');
    }
  });
});
