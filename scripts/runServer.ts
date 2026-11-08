// scripts/runServer.ts
// Starts the Express server for scenario evaluation and interactive testing

import { startServer } from '../src/server';
import { config } from '../src/config';

const port = parseInt(process.env.PORT || String(config.port || 8000), 10);
const server = startServer(port);

console.log(`[VSA] Server running on http://localhost:${port}`);

process.on('SIGINT', () => {
  console.log('[VSA] Shutting down server...');
  server.close(() => process.exit(0));
});

process.on('SIGTERM', () => {
  console.log('[VSA] Terminating server...');
  server.close(() => process.exit(0));
});
