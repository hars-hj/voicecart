import { Router, Request, Response } from 'express';
import { PostgresSessionStore } from '../core/sessionStore';

export function createOrdersRouter(sessionStore: PostgresSessionStore | null): Router {
  const router = Router();

  router.get('/api/orders', async (req: Request, res: Response) => {
    if (!sessionStore || !req.vsaSession) {
      res.status(200).json({ orders: [] });
      return;
    }

    try {
      const orders = await sessionStore.listOrders({
        sessionId: req.vsaSession.sessionId,
        userId: req.vsaSession.userId
      });
      res.status(200).json({ orders });
    } catch (err: any) {
      console.error('[API:Orders] Error:', err?.message || err);
      res.status(500).json({ error: 'Failed to load orders.' });
    }
  });

  return router;
}
