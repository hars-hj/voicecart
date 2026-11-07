import { Router, Request, Response } from 'express';
import multer from 'multer';
import { processTurn, TurnRequestPayload } from '../core/orchestrator';
import { LLMAdapter } from '../adapters/llm';

export const turnRouter = Router();
const upload = multer({
  limits: {
    fileSize: 3 * 1024 * 1024 // 3 MB max
  }
});

// Dependency injection point for testing with mock adapters
let testAdapterOverride: LLMAdapter | null = null;
export function setTestAdapterOverride(adapter: LLMAdapter | null): void {
  testAdapterOverride = adapter;
}

turnRouter.post(
  '/api/turn',
  upload.fields([{ name: 'audio', maxCount: 1 }]),
  async (req: Request, res: Response) => {
    // 1. Parse payload: either JSON in req.body.payload (multipart) or req.body directly (json)
    let payload: TurnRequestPayload;
    try {
      if (typeof req.body.payload === 'string') {
        payload = JSON.parse(req.body.payload);
      } else if (req.body && typeof req.body === 'object' && req.body.turn_id) {
        payload = req.body;
      } else {
        res.status(400).json({ error: 'Missing or invalid turn payload.' });
        return;
      }
    } catch (err: any) {
      res.status(400).json({ error: `JSON parse error on payload: ${err.message}` });
      return;
    }

    // 2. Set up SSE headers with proxy buffering disabled
    res.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache, no-transform',
      'Connection': 'keep-alive',
      'X-Accel-Buffering': 'no'
    });
    if (typeof (res as any).flushHeaders === 'function') {
      (res as any).flushHeaders();
    }

    // 3. Heartbeat comment every 10s
    res.write(': ping\n\n');
    const heartbeatTimer = setInterval(() => {
      res.write(': ping\n\n');
    }, 10000);

    let isClosed = false;
    req.on('close', () => {
      isClosed = true;
      clearInterval(heartbeatTimer);
    });

    const sendEvent = (eventName: string, data: any) => {
      if (isClosed) return;
      res.write(`event: ${eventName}\ndata: ${JSON.stringify(data)}\n\n`);
    };

    try {
      await processTurn(
        payload,
        {
          onTranscript: (ev) => sendEvent('transcript', ev),
          onStatus: (ev) => sendEvent('status', ev),
          onTool: (ev) => sendEvent('tool', ev),
          onProducts: (ev) => sendEvent('products', ev),
          onState: (ev) => sendEvent('state', ev),
          onSentence: (ev) => sendEvent('sentence', ev),
          onDone: (ev) => sendEvent('done', ev),
          onError: (ev) => sendEvent('error', ev)
        },
        {
          adapterOverride: testAdapterOverride || undefined
        }
      );
    } catch (err: any) {
      sendEvent('error', {
        code: 'unhandled_error',
        recoverable: false,
        spoken_key: 'error',
        message: err?.message || 'Server error.'
      });
    } finally {
      clearInterval(heartbeatTimer);
      res.end();
    }
  }
);
