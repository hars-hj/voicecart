import { Router, Request, Response } from 'express';
import { PostgresSessionStore } from '../core/sessionStore';
import { Catalog, defaultCatalog } from '../tools/catalog';
import { getCartLines, getCartTotal } from '../tools/guards';
import { createInitialState } from '../core/state';

export function createSessionRouter(
  sessionStore: PostgresSessionStore | null,
  catalog: Catalog = defaultCatalog
): Router {
  const router = Router();

  router.get('/api/session', async (req: Request, res: Response) => {
    if (!sessionStore || !req.vsaSession) {
      const empty = createInitialState();
      res.status(200).json({
        mode: 'stateless',
        session_id: null,
        user: null,
        state: empty,
        cart_lines: [],
        cart_total: 0,
        messages: []
      });
      return;
    }

    const sess = req.vsaSession;
    res.status(200).json({
      mode: 'postgres',
      session_id: sess.sessionId,
      user: sess.user,
      state: sess.state,
      cart_lines: getCartLines(sess.state.cart, catalog),
      cart_total: getCartTotal(sess.state.cart, catalog),
      messages: sess.messages
    });
  });

  router.post('/api/session/reset', async (req: Request, res: Response) => {
    if (!sessionStore || !req.vsaSession) {
      const empty = createInitialState();
      res.status(200).json({
        ok: true,
        state: empty,
        cart_lines: [],
        cart_total: 0,
        messages: []
      });
      return;
    }

    try {
      const reset = await sessionStore.resetSession(req.vsaSession.sessionId);
      res.status(200).json({
        ok: true,
        session_id: reset.sessionId,
        user: reset.user,
        state: reset.state,
        cart_lines: [],
        cart_total: 0,
        messages: []
      });
    } catch (err: any) {
      console.error('[API:Session] Reset error:', err?.message || err);
      res.status(500).json({ error: 'Failed to reset session.' });
    }
  });

  return router;
}
