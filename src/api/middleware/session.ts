import { Request, Response, NextFunction } from 'express';
import { PostgresSessionStore, SessionRecord } from '../../core/sessionStore';
import { signCookieToken, verifySignedCookie } from '../../core/auth';
import { config } from '../../config';

export const SESSION_COOKIE_NAME = 'vsa_sid';

declare global {
  namespace Express {
    interface Request {
      vsaSession?: SessionRecord;
    }
  }
}

export function setSessionCookie(res: Response, rawToken: string): void {
  const signed = signCookieToken(rawToken, config.sessionSecret);
  res.cookie(SESSION_COOKIE_NAME, signed, {
    httpOnly: true,
    sameSite: 'lax',
    secure: config.env === 'production',
    path: '/',
    maxAge: config.sessionTtlDays * 86400 * 1000
  });
}

export function createSessionMiddleware(sessionStore: PostgresSessionStore | null) {
  return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    if (!sessionStore) {
      next();
      return;
    }

    try {
      const signedCookie = req.cookies?.[SESSION_COOKIE_NAME];
      const rawToken = verifySignedCookie(signedCookie, config.sessionSecret);
      const record = await sessionStore.getOrCreateSession(rawToken);
      if (record.newRawToken) {
        setSessionCookie(res, record.newRawToken);
      }
      req.vsaSession = record;
      next();
    } catch (err) {
      next(err);
    }
  };
}
