import { Router, Request, Response } from 'express';
import { z } from 'zod';
import { DbConnection } from '../db/client';
import { PostgresSessionStore } from '../core/sessionStore';
import { hashPassword, verifyPassword } from '../core/auth';
import { setSessionCookie } from './middleware/session';

const RegisterSchema = z.object({
  email: z.string().trim().email().max(254),
  name: z.string().trim().min(1).max(100),
  password: z.string().min(8).max(128)
});

const LoginSchema = z.object({
  email: z.string().trim().email().max(254),
  password: z.string().min(1).max(128)
});

export function createAuthRouter(
  sessionStore: PostgresSessionStore | null,
  conn: DbConnection | null
): Router {
  const router = Router();

  router.get('/api/auth/me', (req: Request, res: Response) => {
    const user = req.vsaSession?.user || null;
    res.status(200).json({
      authenticated: Boolean(user),
      user
    });
  });

  router.post('/api/auth/register', async (req: Request, res: Response) => {
    if (!sessionStore || !conn) {
      res.status(503).json({ error: 'Authentication requires PostgreSQL database.' });
      return;
    }

    const parsed = RegisterSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: 'Invalid registration details.',
        details: parsed.error.flatten().fieldErrors
      });
      return;
    }

    const email = parsed.data.email.toLowerCase();
    const { name, password } = parsed.data;

    try {
      const existing = await conn.sql<{ id: string }[]>`
        SELECT id FROM users WHERE email = ${email} LIMIT 1
      `;
      if (existing.length > 0) {
        res.status(409).json({ error: 'An account with this email already exists.' });
        return;
      }

      const passwordHash = hashPassword(password);
      const inserted = await conn.sql<any[]>`
        INSERT INTO users (email, name, password_hash)
        VALUES (${email}, ${name}, ${passwordHash})
        RETURNING id, email, name, preferences, instructions, default_budget
      `;
      const userId = String(inserted[0].id);

      const currentSession = req.vsaSession || (await sessionStore.getOrCreateSession(null));
      const targetSessionId = await sessionStore.mergeGuestSessionIntoUser({
        guestSessionId: currentSession.sessionId,
        userId
      });
      const newToken = await sessionStore.rotateSessionToken(targetSessionId);
      setSessionCookie(res, newToken);

      const mergedSession = await sessionStore.loadSession(targetSessionId);
      res.status(201).json({
        user: mergedSession.user || {
          id: userId,
          email: String(inserted[0].email),
          name: String(inserted[0].name),
          preferences: inserted[0].preferences || {},
          instructions: Array.isArray(inserted[0].instructions) ? inserted[0].instructions : [],
          default_budget: inserted[0].default_budget !== null ? Number(inserted[0].default_budget) : null
        },
        session_id: targetSessionId
      });
    } catch (err: any) {
      console.error('[API:Auth] Register error:', err?.message || err);
      res.status(500).json({ error: 'Registration failed.' });
    }
  });

  router.post('/api/auth/login', async (req: Request, res: Response) => {
    if (!sessionStore || !conn) {
      res.status(503).json({ error: 'Authentication requires PostgreSQL database.' });
      return;
    }

    const parsed = LoginSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid email or password format.' });
      return;
    }

    const email = parsed.data.email.toLowerCase();
    const { password } = parsed.data;

    try {
      const rows = await conn.sql<any[]>`
        SELECT id, email, name, password_hash, preferences, instructions, default_budget
        FROM users
        WHERE email = ${email}
        LIMIT 1
      `;
      if (rows.length === 0 || !verifyPassword(password, String(rows[0].password_hash))) {
        res.status(401).json({ error: 'Invalid email or password.' });
        return;
      }

      const userId = String(rows[0].id);

      const currentSession = req.vsaSession || (await sessionStore.getOrCreateSession(null));
      const targetSessionId = await sessionStore.mergeGuestSessionIntoUser({
        guestSessionId: currentSession.sessionId,
        userId
      });
      const newToken = await sessionStore.rotateSessionToken(targetSessionId);
      setSessionCookie(res, newToken);

      const mergedSession = await sessionStore.loadSession(targetSessionId);
      res.status(200).json({
        user: mergedSession.user || {
          id: userId,
          email: String(rows[0].email),
          name: String(rows[0].name),
          preferences: rows[0].preferences || {},
          instructions: Array.isArray(rows[0].instructions) ? rows[0].instructions : [],
          default_budget: rows[0].default_budget !== null ? Number(rows[0].default_budget) : null
        },
        session_id: targetSessionId
      });
    } catch (err: any) {
      console.error('[API:Auth] Login error:', err?.message || err);
      res.status(500).json({ error: 'Login failed.' });
    }
  });

  router.post('/api/auth/logout', async (_req: Request, res: Response) => {
    if (!sessionStore) {
      res.status(200).json({ ok: true });
      return;
    }

    try {
      const freshGuest = await sessionStore.getOrCreateSession(null);
      if (freshGuest.newRawToken) {
        setSessionCookie(res, freshGuest.newRawToken);
      }
      res.status(200).json({ ok: true, session_id: freshGuest.sessionId });
    } catch (err: any) {
      console.error('[API:Auth] Logout error:', err?.message || err);
      res.status(500).json({ error: 'Logout failed.' });
    }
  });

  return router;
}
