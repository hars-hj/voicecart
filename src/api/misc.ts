import { Request, Response, Router } from 'express';

export const miscRouter = Router();

// GET /health - Fast health check
miscRouter.get('/health', (_req: Request, res: Response) => {
  res.status(200).json({ ok: true });
});

// GET /api/config - Non-secret configuration for the client
miscRouter.get('/api/config', (_req: Request, res: Response) => {
  res.status(200).json({
    languages: ['en', 'te'],
    vad: {
      speechThreshold: 0.6,
      bargeinThreshold: 0.8,
      bargeinMinMs: 350,
      endSilenceMs: 700,
      prerollMs: 300,
      duckVolume: 0.2
    },
    fixedPhrases: ['greeting', 'didnt_catch', 'error', 'slow']
  });
});

// GET /api/test-sse - Test SSE streaming endpoint for proxy/Render verification
miscRouter.get('/api/test-sse', (req: Request, res: Response) => {
  // Set SSE response headers
  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache, no-transform',
    'Connection': 'keep-alive',
    'X-Accel-Buffering': 'no'
  });
  res.flushHeaders();

  let isClosed = false;
  let timer: NodeJS.Timeout | null = null;
  let count = 0;
  const maxEvents = 5;

  const cleanup = () => {
    isClosed = true;
    if (timer) {
      clearInterval(timer);
      timer = null;
    }
  };

  req.on('close', cleanup);
  res.on('close', cleanup);

  // Send initial comment
  res.write(': ping\n\n');

  // Emit first event immediately
  res.write(`event: start\ndata: ${JSON.stringify({ message: 'SSE stream started', timestamp: Date.now() })}\n\n`);

  // Stream subsequent events every 500ms
  timer = setInterval(() => {
    if (isClosed) return;

    count++;
    if (count <= maxEvents) {
      res.write(`event: ping\ndata: ${JSON.stringify({ count, timestamp: Date.now() })}\n\n`);
    } else {
      res.write(`event: done\ndata: ${JSON.stringify({ totalEvents: count, message: 'Stream completed successfully' })}\n\n`);
      cleanup();
      res.end();
    }
  }, 500);
});

