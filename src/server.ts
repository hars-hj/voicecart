import express, { Express } from 'express';
import path from 'path';
import fs from 'fs';
import { miscRouter } from './api/misc';
import { createTurnRouter } from './api/turn';
import { createAuthRouter } from './api/auth';
import { createSessionRouter } from './api/session';
import { createProductsRouter } from './api/products';
import { createOrdersRouter } from './api/orders';
import { applySecurityMiddleware } from './api/middleware/security';
import { createRateLimitMiddleware } from './api/middleware/rateLimit';
import { createSessionMiddleware } from './api/middleware/session';
import { config } from './config';
import { closeDbConnection, DbConnection, getDbConnection } from './db/client';
import { Catalog, defaultCatalog } from './tools/catalog';
import { PostgresCatalog } from './tools/postgresCatalog';
import { PostgresSessionStore } from './core/sessionStore';
import { createEmbeddingAdapter } from './adapters/embedding';
import { attachWebSocketServer } from './api/ws';

export interface ServerDeps {
  dbConn?: DbConnection | null;
  catalog?: Catalog;
  sessionStore?: PostgresSessionStore | null;
  enableRateLimit?: boolean;
}

export function createApp(deps: ServerDeps = {}): Express {
  const app = express();

  applySecurityMiddleware(app);

  // Basic request logging
  app.use((req, res, next) => {
    const start = Date.now();
    res.on('finish', () => {
      const duration = Date.now() - start;
      if (req.path !== '/health' && req.path !== '/health/live') {
        console.log(`[${new Date().toISOString()}] ${req.method} ${req.path} ${res.statusCode} ${duration}ms`);
      }
    });
    next();
  });

  // Standard middleware
  app.use(express.json({ limit: '3mb' }));
  app.use(express.urlencoded({ extended: true, limit: '3mb' }));

  const dbConn = deps.dbConn !== undefined ? deps.dbConn : null;
  const catalog = deps.catalog || defaultCatalog;
  const sessionStore = deps.sessionStore !== undefined ? deps.sessionStore : null;

  // Health & config routes (before session middleware so probes stay DB-light)
  app.use(miscRouter);

  // Session cookie middleware for API routes
  if (sessionStore) {
    app.use('/api', createSessionMiddleware(sessionStore));
  }

  const authRateLimit = createRateLimitMiddleware({
    maxRequests: 20,
    enabled: deps.enableRateLimit !== false && config.rateLimitEnabled,
    keyPrefix: 'auth'
  });

  app.use('/api/auth', authRateLimit);
  app.use(createAuthRouter(sessionStore, dbConn));
  app.use(createSessionRouter(sessionStore, catalog));
  app.use(createProductsRouter(catalog));
  app.use(createOrdersRouter(sessionStore));
  app.use(
    createTurnRouter({
      catalog,
      sessionStore,
      enableRateLimit: deps.enableRateLimit
    })
  );

  // Determine built React frontend directory (support running from dist/ or src/ or cwd)
  const candidateStaticDirs = [
    path.resolve(process.cwd(), 'dist', 'public'),
    path.join(__dirname, 'public'),
    path.join(__dirname, '..', 'dist', 'public')
  ];

  const staticDir = candidateStaticDirs.find((d) => fs.existsSync(d)) || candidateStaticDirs[0];

  // Serve built frontend static assets
  app.use(express.static(staticDir));

  // Catch-all for HTML fallback
  app.get('*', (req, res, next) => {
    if (req.accepts('html')) {
      const indexPath = path.join(staticDir, 'index.html');
      if (fs.existsSync(indexPath)) {
        return res.sendFile(indexPath);
      }
    }
    next();
  });

  return app;
}

export async function startServer(port = config.port, host = '0.0.0.0') {
  let deps: ServerDeps = {};
  let embeddingAdapter: ReturnType<typeof createEmbeddingAdapter> = null;

  if (config.databaseUrl) {
    const dbConn = getDbConnection(config.databaseUrl);
    if (dbConn) {
      embeddingAdapter = createEmbeddingAdapter();
      const pgCatalog = new PostgresCatalog(dbConn, embeddingAdapter);
      try {
        const count = await pgCatalog.loadFromDb();
        console.log(`[VSA] Loaded ${count} products from PostgreSQL`);
      } catch (err: any) {
        console.warn(`[VSA] Failed to preload PostgreSQL catalog (run db:migrate & db:seed): ${err?.message || err}`);
      }
      const sessionStore = new PostgresSessionStore(dbConn, pgCatalog, config.sessionTtlDays);
      deps = { dbConn, catalog: pgCatalog, sessionStore };
    }
  } else {
    console.log('[VSA] DATABASE_URL not set; running in stateless in-memory catalog mode.');
  }

  const app = createApp(deps);
  const server = app.listen(port, host, () => {
    console.log(`[VSA] Server listening on http://${host}:${port}`);
    if (embeddingAdapter?.warmup) {
      void embeddingAdapter.warmup().catch((err) => {
        console.warn(`[VSA] Embedding warmup failed: ${err?.message || err}`);
      });
    }
  });
  const wsServer = attachWebSocketServer(server, {
    catalog: deps.catalog,
    sessionStore: deps.sessionStore
  });

  const shutdown = async () => {
    await wsServer.close();
    server.close(async () => {
      await closeDbConnection();
      process.exit(0);
    });
  };
  process.once('SIGTERM', shutdown);
  process.once('SIGINT', shutdown);

  return server;
}

if (require.main === module) {
  startServer().catch((err) => {
    console.error('[VSA] Fatal startup error:', err);
    process.exit(1);
  });
}
