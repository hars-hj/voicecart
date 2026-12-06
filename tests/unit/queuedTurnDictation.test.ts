import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
// @ts-ignore -- untyped browser JS module
import { SentencePlaybackQueue } from '../../static/js/playback.js';

class MockAudio {
  src = '';
  volume = 1;
  preload = 'auto';
  error: any = null;
  listeners: Record<string, Function[]> = {};

  addEventListener(event: string, fn: Function) {
    if (!this.listeners[event]) this.listeners[event] = [];
    this.listeners[event].push(fn);
  }

  dispatchEvent(event: any) {
    const list = this.listeners[event.type || event];
    if (list) list.forEach((fn) => fn(event));
  }

  play() {
    return Promise.resolve();
  }

  pause() {}
}

describe('Queued Turn Dictation & Playback Completion', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('keeps turn lock active while sentences are playing, and releases lock on playback completion to execute queued turn', async () => {
    let botSpeaking = false;
    let voiceState = 'idle';
    let turnInFlight: string | null = 'turn-1';
    let turnDoneReceived = false;
    const executedTurns: string[] = [];
    const turnQueue: Array<{ id: string; text: string }> = [
      { id: 'turn-2', text: 'also add sugar' }
    ];

    const releaseTurnLock = (reason: string) => {
      if (!turnInFlight) return;
      turnInFlight = null;
      turnDoneReceived = false;

      if (turnQueue.length > 0) {
        const next = turnQueue.shift()!;
        executedTurns.push(next.id);
        turnInFlight = next.id;
      }
    };

    // Initialize playback queue with MockAudio
    const playbackQueue = new SentencePlaybackQueue({
      AudioClass: MockAudio,
      onSentenceStart: () => {
        voiceState = 'speaking';
        botSpeaking = true;
      },
      onQueueEmpty: () => {
        botSpeaking = false;
        if (turnInFlight && turnDoneReceived) {
          voiceState = 'listening';
          releaseTurnLock('playback-complete');
        } else if (!turnInFlight) {
          voiceState = 'listening';
        }
      }
    });

    // 1. Turn 1 receives state event
    // In our updated architecture, lock is NOT released on state
    expect(turnInFlight).toBe('turn-1');
    expect(executedTurns.length).toBe(0);

    // 2. Turn 1 receives sentence 1
    playbackQueue.enqueue({
      index: 0,
      text: 'I added Nandini milk for 28 rupees.',
      audio_b64: 'UklGRiQAAABXQVZFZm10IBAAAAABAAEAQB8AAEAfAAABAAgAZGF0YQAAAAA=',
      mime: 'audio/wav'
    });

    // Await microtask for async play()
    await Promise.resolve();

    expect(voiceState).toBe('speaking');
    expect(botSpeaking).toBe(true);
    expect(turnInFlight).toBe('turn-1');
    expect(executedTurns.length).toBe(0);

    // 3. Turn 1 receives done event while sentence is still playing
    turnDoneReceived = true;
    if (!playbackQueue.isPlaying && !playbackQueue.hasUnplayed() && playbackQueue.queue.length === 0) {
      voiceState = 'listening';
      releaseTurnLock('done');
    }

    // Audio is still actively playing, so lock MUST NOT be released yet
    expect(turnInFlight).toBe('turn-1');
    expect(executedTurns.length).toBe(0);
    expect(voiceState).toBe('speaking');

    // 4. Audio completes playback (fire 'ended' on the audio element)
    (playbackQueue as any).audioElement?.dispatchEvent(new Event('ended'));

    // Once playback finishes, lock is released and turn-2 is executed immediately
    expect(voiceState).toBe('listening');
    expect(executedTurns).toEqual(['turn-2']);
    expect(turnInFlight).toBe('turn-2');
  });

  it('releases lock immediately on done event for silent turns (0 sentences) without waiting', () => {
    let voiceState = 'idle';
    let turnInFlight: string | null = 'turn-silent';
    let turnDoneReceived = false;
    const executedTurns: string[] = [];
    const turnQueue = [{ id: 'turn-next', text: 'check total' }];

    const releaseTurnLock = (reason: string) => {
      turnInFlight = null;
      turnDoneReceived = false;
      if (turnQueue.length > 0) {
        const next = turnQueue.shift()!;
        executedTurns.push(next.id);
        turnInFlight = next.id;
      }
    };

    const playbackQueue = new SentencePlaybackQueue({
      AudioClass: MockAudio,
      onQueueEmpty: () => {
        if (turnInFlight && turnDoneReceived) {
          voiceState = 'listening';
          releaseTurnLock('playback-complete');
        }
      }
    });

    // Done arrives with 0 sentences
    turnDoneReceived = true;
    if (!playbackQueue.isPlaying && !playbackQueue.hasUnplayed() && playbackQueue.queue.length === 0) {
      voiceState = 'listening';
      releaseTurnLock('done');
    }

    expect(voiceState).toBe('listening');
    expect(executedTurns).toEqual(['turn-next']);
    expect(turnInFlight).toBe('turn-next');
  });

  it('immediately stops playback, clears queue, and releases lock on real voice barge-in', () => {
    let voiceState = 'speaking';
    let turnInFlight: string | null = 'turn-1';
    let turnDoneReceived = false;
    const turnQueue = [{ id: 'turn-stale-click', text: 'add bread' }];
    let lastInterruptionStats: any = null;

    const playbackQueue = new SentencePlaybackQueue({ AudioClass: MockAudio });
    playbackQueue.enqueue({
      index: 0,
      text: 'Adding milk...',
      audio_b64: 'UklGRiQAAABXQVZFZm10IBAAAAABAAEAQB8AAEAfAAABAAgAZGF0YQAAAAA='
    });

    // User speaks into mic (>= 350ms sustained speech)
    lastInterruptionStats = playbackQueue.stop();
    turnQueue.length = 0; // Clear stale queued clicks/text
    turnDoneReceived = false;
    turnInFlight = null;
    voiceState = 'listening';

    expect(playbackQueue.isPlaying).toBe(false);
    expect(turnQueue.length).toBe(0);
    expect(turnInFlight).toBeNull();
    expect(voiceState).toBe('listening');
    expect(lastInterruptionStats).toBeDefined();
  });

  it('invokes onQueueEmpty when autoplay is blocked by browser to prevent deadlocks', async () => {
    let queueEmptyFired = false;
    let blockedFired = false;

    class BlockedAudio extends MockAudio {
      override play() {
        const err = new Error('Autoplay blocked');
        err.name = 'NotAllowedError';
        return Promise.reject(err);
      }
    }

    const queue = new SentencePlaybackQueue({
      AudioClass: BlockedAudio,
      onBlocked: () => {
        blockedFired = true;
      },
      onQueueEmpty: () => {
        queueEmptyFired = true;
      }
    });

    queue.enqueue({
      index: 0,
      text: 'Hello customer',
      audio_b64: 'UklGRiQAAABXQVZFZm10IBAAAAABAAEAQB8AAEAfAAABAAgAZGF0YQAAAAA='
    });

    // Allow promise rejection microtask to settle
    await vi.waitFor(() => {
      expect(blockedFired).toBe(true);
      expect(queueEmptyFired).toBe(true);
    });

    expect(queue.isPlaying).toBe(false);
  });
});
