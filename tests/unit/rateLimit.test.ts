import { describe, it, expect, vi } from 'vitest';
import { EventEmitter } from 'events';
import {
  SlidingWindowRateLimiter,
  createRateLimitMiddleware
} from '../../src/api/middleware/rateLimit';

describe('Rate Limiting Middleware & Sliding Window', () => {
  it('enforces maxRequests within the sliding window and resets after expiry', () => {
    const limiter = new SlidingWindowRateLimiter(3, 60_000);
    const t0 = 1_000_000;

    expect(limiter.check('ip:1.2.3.4', t0).allowed).toBe(true);
    expect(limiter.check('ip:1.2.3.4', t0 + 1000).allowed).toBe(true);
    expect(limiter.check('ip:1.2.3.4', t0 + 2000)).toEqual({
      allowed: true,
      remaining: 0,
      retryAfterSec: 0
    });

    const blocked = limiter.check('ip:1.2.3.4', t0 + 3000);
    expect(blocked.allowed).toBe(false);
    expect(blocked.retryAfterSec).toBeGreaterThan(0);

    // After 60s window expires from t0, next request succeeds
    const afterExpiry = limiter.check('ip:1.2.3.4', t0 + 60_001);
    expect(afterExpiry.allowed).toBe(true);
  });

  it('returns HTTP 429 with Retry-After header when limit exceeded', () => {
    const mw = createRateLimitMiddleware({ maxRequests: 1, enabled: true, keyPrefix: 'test' });

    const makeRes = () => {
      const headers: Record<string, string> = {};
      return {
        statusCode: 200,
        body: null as any,
        setHeader(k: string, v: string) {
          headers[k] = v;
        },
        getHeader(k: string) {
          return headers[k];
        },
        status(code: number) {
          this.statusCode = code;
          return this;
        },
        json(payload: any) {
          this.body = payload;
          return this;
        }
      };
    };

    const req: any = Object.assign(new EventEmitter(), { ip: '127.0.0.1' });
    const next1 = vi.fn();
    const res1 = makeRes();
    mw(req, res1 as any, next1);
    expect(next1).toHaveBeenCalledTimes(1);

    const next2 = vi.fn();
    const res2 = makeRes();
    mw(req, res2 as any, next2);
    expect(next2).not.toHaveBeenCalled();
    expect(res2.statusCode).toBe(429);
    expect(res2.body.code).toBe('rate_limited');
    expect(Number(res2.getHeader('Retry-After'))).toBeGreaterThan(0);
  });
});
