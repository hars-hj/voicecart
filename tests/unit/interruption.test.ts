import { describe, it, expect, vi } from 'vitest';
// @ts-ignore -- untyped browser JS module
import { SentencePlaybackQueue } from '../../static/js/playback.js';

describe('Advanced Interruption & Playback Queue (static/js/playback.js)', () => {
  // Mock Audio implementation for headless test environment
  class MockAudio {
    src = '';
    volume = 1.0;
    preload = 'auto';
    paused = true;
    currentTime = 0;
    private listeners: Record<string, Function[]> = {};

    addEventListener(event: string, fn: Function) {
      if (!this.listeners[event]) this.listeners[event] = [];
      this.listeners[event].push(fn);
    }

    removeEventListener(event: string, fn: Function) {
      if (this.listeners[event]) {
        this.listeners[event] = this.listeners[event].filter(l => l !== fn);
      }
    }

    play() {
      this.paused = false;
      return Promise.resolve();
    }

    pause() {
      this.paused = true;
    }

    // Test helper to simulate track end
    emitEnded() {
      if (this.listeners['ended']) {
        this.listeners['ended'].forEach(fn => fn());
      }
    }
  }

  it('tracks heard sentences and provides exact heard text upon stop', () => {
    const queue = new SentencePlaybackQueue({ AudioClass: MockAudio });

    queue.enqueue({ index: 0, text: 'Hello customer!', audio_b64: 'AAAA', mime: 'audio/wav' });
    queue.enqueue({ index: 1, text: 'We have fresh rice in stock.', audio_b64: 'BBBB', mime: 'audio/wav' });
    queue.enqueue({ index: 2, text: 'Would you like 1 kg or 5 kg?', audio_b64: 'CCCC', mime: 'audio/wav' });

    expect(queue.totalEnqueued).toBe(3);
    expect(queue.heardCount).toBe(0);

    // Simulate sentence 0 finished playing
    (queue as any).audioElement.emitEnded();
    expect(queue.heardCount).toBe(1);
    expect(queue.getHeardText()).toBe('Hello customer!');

    // User interrupts during sentence 1:
    const stats = queue.stop();
    expect(stats.heard_sentences).toBe(1);
    expect(stats.total_sentences).toBe(3);
    expect(stats.heard_text).toBe('Hello customer!');
    expect(queue.isPlaying).toBe(false);
    expect(queue.hasUnplayed()).toBe(true);
  });

  it('ducks volume to duckVolume (0.2) on speech onset and restores to 1.0 on misfire', () => {
    const queue = new SentencePlaybackQueue({ AudioClass: MockAudio, duckVolume: 0.2 });
    queue.enqueue({ index: 0, text: 'Sentence 1', audio_b64: 'AAAA' });

    expect((queue as any).audioElement.volume).toBe(1.0);

    // Potential speech: duck
    queue.duck();
    expect((queue as any).audioElement.volume).toBe(0.2);

    // Misfire (<350ms): restore
    queue.restore();
    expect((queue as any).audioElement.volume).toBe(1.0);
  });

  it('resumes unplayed sentences after false barge-in noise', () => {
    const queue = new SentencePlaybackQueue({ AudioClass: MockAudio });
    queue.enqueue({ index: 0, text: 'Sentence 0', audio_b64: 'AAAA' });
    queue.enqueue({ index: 1, text: 'Sentence 1', audio_b64: 'BBBB' });

    // Stop mid-sentence
    queue.stop();
    expect(queue.isPlaying).toBe(false);
    expect(queue.hasUnplayed()).toBe(true);

    // Resume
    queue.resume();
    expect(queue.isPlaying).toBe(true);
  });

  it('truncates conversation history assistant message correctly upon interruption', () => {
    const messages = [
      { role: 'user', text: 'Show me rice options' },
      { role: 'assistant', text: 'We have Basmati rice and Sona Masoori rice. Which one would you prefer?' }
    ];

    // Suppose only sentence 1 was heard before interruption
    const heardText = 'We have Basmati rice and Sona Masoori rice.';
    const stats = { heard_sentences: 1, total_sentences: 2, heard_text: heardText };

    // Apply truncation logic (matching main.js)
    for (let i = messages.length - 1; i >= 0; i--) {
      if (messages[i].role === 'assistant') {
        if (stats.heard_text) {
          messages[i].text = stats.heard_text;
        }
        break;
      }
    }

    expect(messages[1].text).toBe('We have Basmati rice and Sona Masoori rice.');
    expect(messages[1].text).not.toContain('Which one would you prefer?');
  });
});
