import express, { Express } from 'express';
import path from 'path';
import fs from 'fs';
import { miscRouter } from './api/misc';
import { turnRouter } from './api/turn';
import { config } from './config';

export function createApp(): Express {
  const app = express();

  // Basic request logging
  app.use((req, res, next) => {
    const start = Date.now();
    res.on('finish', () => {
      const duration = Date.now() - start;
      if (req.path !== '/health') {
        console.log(`[${new Date().toISOString()}] ${req.method} ${req.path} ${res.statusCode} ${duration}ms`);
      }
    });
    next();
  });

  // Standard middleware
  app.use(express.json({ limit: '3mb' }));
  app.use(express.urlencoded({ extended: true, limit: '3mb' }));

  // API and health routes
  app.use(miscRouter);
  app.use(turnRouter);

  // Determine static path (support running from dist/ or src/ or cwd)
  const candidateStaticDirs = [
    path.resolve(process.cwd(), 'static'),
    path.join(__dirname, '..', 'static'),
    path.join(__dirname, 'static')
  ];

  const staticDir = candidateStaticDirs.find((d) => fs.existsSync(d)) || candidateStaticDirs[0];

  // Serve static files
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

export function startServer(port = config.port, host = '0.0.0.0') {
  const app = createApp();
  const server = app.listen(port, host, () => {
    console.log(`[VSA] Server listening on http://${host}:${port}`);
  });
  return server;
}

if (require.main === module) {
  startServer();
}

