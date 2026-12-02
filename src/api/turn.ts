import { Router, Request, Response } from 'express';
import multer from 'multer';
import { processTurn, TurnRequestPayload } from '../core/orchestrator';
import { LLMAdapter } from '../adapters/llm';
import { STTAdapter } from '../adapters/stt';
import { TTSAdapter } from '../adapters/tts';
import { RequestAbortedError } from '../util/abort';

export const turnRouter = Router();
const upload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: 3 * 1024 * 1024 // 3 MB max
  }
});

// Dependency injection point for testing with mock adapters
let testAdapterOverride: LLMAdapter | null = null;
let testSttAdapterOverride: STTAdapter | null = null;
let testTtsAdapterOverride: TTSAdapter | null = null;

export function setTestAdapterOverride(adapter: LLMAdapter | null): void {
  testAdapterOverride = adapter;
}

export function setTestSttAdapterOverride(adapter: STTAdapter | null): void {
  testSttAdapterOverride = adapter;
}

export function setTestTtsAdapterOverride(adapter: TTSAdapter | null): void {
  testTtsAdapterOverride = adapter;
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
        console.warn('[API:Turn] 400 Bad Request: Missing or invalid turn payload.');
        res.status(400).json({ error: 'Missing or invalid turn payload.' });
        return;
      }

      // Check for uploaded audio file
      const files = req.files as { [fieldname: string]: Express.Multer.File[] } | undefined;
      const audioFile = files?.audio?.[0];
      if (audioFile && audioFile.buffer) {
        payload.audioBuffer = audioFile.buffer;
      }

      console.log(`[API:Turn] ▶ Received turn: ${payload.turn_id} | audio: ${payload.audioBuffer ? `${payload.audioBuffer.length} bytes` : 'none'} | text: "${payload.text || ''}"`);
    } catch (err: any) {
      console.error('[API:Turn] 400 JSON parse error:', err.message);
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
    let isCompleted = false;
    const abortController = new AbortController();

    res.on('close', () => {
      isClosed = true;
      clearInterval(heartbeatTimer);
      if (!isCompleted && !res.writableEnded && !abortController.signal.aborted) {
        abortController.abort(new RequestAbortedError('Client closed SSE connection'));
      }
      console.log(`[API:Turn] Client closed connection for turn: ${payload.turn_id}`);
    });

    const sendEvent = (eventName: string, data: any) => {
      if (isClosed) return;
      console.log(`[API:Turn] ◀ SSE Event: ${eventName} (${JSON.stringify(data).slice(0, 100)}...)`);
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
          signal: abortController.signal,
          adapterOverride: testAdapterOverride || undefined,
          sttAdapterOverride: testSttAdapterOverride || undefined,
          ttsAdapterOverride: testTtsAdapterOverride || undefined
        }
      );
    } catch (err: any) {
      if (!abortController.signal.aborted) {
        sendEvent('error', {
          code: 'unhandled_error',
          recoverable: false,
          spoken_key: 'error',
          message: err?.message || 'Server error.'
        });
      }
    } finally {
      isCompleted = true;
      clearInterval(heartbeatTimer);
      res.end();
    }
  }
);
