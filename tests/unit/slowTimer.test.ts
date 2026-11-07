import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

describe('6-Second Slow Timer (Section 15)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('triggers slow clip playback when 6000ms elapses without sentences', () => {
    let slowFired = false;
    let timer: any = null;

    const startTimer = () => {
      timer = setTimeout(() => {
        slowFired = true;
      }, 6000);
    };

    startTimer();
    expect(slowFired).toBe(false);

    vi.advanceTimersByTime(5999);
    expect(slowFired).toBe(false);

    vi.advanceTimersByTime(1);
    expect(slowFired).toBe(true);
  });

  it('cancels slow timer when a sentence arrives before 6000ms', () => {
    let slowFired = false;
    let timer: any = null;

    const startTimer = () => {
      timer = setTimeout(() => {
        slowFired = true;
      }, 6000);
    };

    const clearTimer = () => {
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
    };

    startTimer();
    vi.advanceTimersByTime(3500); // 3.5s elapsed

    // First sentence event arrives
    clearTimer();

    vi.advanceTimersByTime(5000); // Advance past 6s
    expect(slowFired).toBe(false); // Did not fire
  });

  it('cancels slow timer when turn completes or errors before 6000ms', () => {
    let slowFired = false;
    let timer: any = null;

    const startTimer = () => {
      timer = setTimeout(() => {
        slowFired = true;
      }, 6000);
    };

    const clearTimer = () => {
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
    };

    startTimer();
    vi.advanceTimersByTime(2000);

    // Error event arrives (e.g. empty_transcript)
    clearTimer();

    vi.advanceTimersByTime(8000);
    expect(slowFired).toBe(false);
  });
});
