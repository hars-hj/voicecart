import { Request, Response, NextFunction } from 'express';

export interface RateLimitResult {
  allowed: boolean;
  remaining: number;
  retryAfterSec: number;
}

/**
 * Sliding-window in-memory rate limiter with periodic stale-key eviction.
 */
export class SlidingWindowRateLimiter {
  private readonly maxRequests: number;
  private readonly windowMs: number;
  private readonly buckets: Map<string, number[]> = new Map();
  private lastPruneAt = Date.now();

  constructor(maxRequests: number, windowMs = 60_000) {
    this.maxRequests = Math.max(1, maxRequests);
    this.windowMs = Math.max(1000, windowMs);
  }

  public check(key: string, now = Date.now()): RateLimitResult {
    const cutoff = now - this.windowMs;
    const timestamps = (this.buckets.get(key) || []).filter((ts) => ts > cutoff);

    if (timestamps.length >= this.maxRequests) {
      const oldest = timestamps[0];
      const retryAfterMs = Math.max(1000, oldest + this.windowMs - now);
      this.buckets.set(key, timestamps);
      return {
        allowed: false,
        remaining: 0,
        retryAfterSec: Math.ceil(retryAfterMs / 1000)
      };
    }

    timestamps.push(now);
    this.buckets.set(key, timestamps);

    if (now - this.lastPruneAt > this.windowMs) {
      this.prune(cutoff);
      this.lastPruneAt = now;
    }

    return {
      allowed: true,
      remaining: Math.max(0, this.maxRequests - timestamps.length),
      retryAfterSec: 0
    };
  }

  private prune(cutoff: number): void {
    for (const [k, list] of this.buckets.entries()) {
      const active = list.filter((ts) => ts > cutoff);
      if (active.length === 0) {
        this.buckets.delete(k);
      } else {
        this.buckets.set(k, active);
      }
    }
  }
}

export function createRateLimitMiddleware(options: {
  maxRequests: number;
  windowMs?: number;
  enabled?: boolean;
  keyPrefix?: string;
}) {
  const limiter = new SlidingWindowRateLimiter(options.maxRequests, options.windowMs ?? 60_000);
  const enabled = options.enabled !== false;
  const prefix = options.keyPrefix || 'ip';

  return (req: Request, res: Response, next: NextFunction): void => {
    if (!enabled) {
      next();
      return;
    }

    const clientIp = req.ip || req.socket?.remoteAddress || 'unknown';
    const result = limiter.check(`${prefix}:${clientIp}`);

    res.setHeader('X-RateLimit-Limit', String(options.maxRequests));
    res.setHeader('X-RateLimit-Remaining', String(result.remaining));

    if (!result.allowed) {
      res.setHeader('Retry-After', String(result.retryAfterSec));
      res.status(429).json({
        error: 'Rate limit exceeded. Please wait before sending more requests.',
        code: 'rate_limited',
        retry_after_s: result.retryAfterSec
      });
      return;
    }

    next();
  };
}
