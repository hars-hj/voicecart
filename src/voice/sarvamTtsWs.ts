import WebSocket from 'ws';
import { config } from '../config';
import { RequestAbortedError } from '../util/abort';

export interface SarvamTTSWsOptions {
  apiKey?: string;
  wsUrl?: string;
  model?: string;
  speaker?: string;
  languageCode?: 'en-IN';
  timeoutMs?: number;
}

export interface SarvamTTSWsResult {
  audio_b64: string;
  mime: 'audio/mpeg';
  ms_tts: number;
}

export class SarvamTTSWsClient {
  private readonly apiKey: string;
  private readonly wsUrl: string;
  private readonly model: string;
  private readonly speaker: string;
  private readonly languageCode: 'en-IN';
  private readonly timeoutMs: number;

  private ws: WebSocket | null = null;
  private connectPromise: Promise<void> | null = null;
  private closed = false;
  private sendChain: Promise<void> = Promise.resolve();

  private activeChunks: Buffer[] = [];
  private activeResolve: ((res: SarvamTTSWsResult) => void) | null = null;
  private activeReject: ((err: Error) => void) | null = null;
  private activeStartMs = 0;

  constructor(options: SarvamTTSWsOptions = {}) {
    this.apiKey = (
      options.apiKey !== undefined
        ? options.apiKey
        : process.env.SARVAM_API_KEY || config.sarvamApiKey || ''
    ).trim();
    this.wsUrl = options.wsUrl || 'wss://api.sarvam.ai/text-to-speech/ws';
    this.model = options.model || config.tts.model || 'bulbul:v3';
    const rawSpeaker = options.speaker;
    this.speaker =
      rawSpeaker && rawSpeaker !== 'ananya' && rawSpeaker !== 'meera'
        ? rawSpeaker
        : config.tts.speakerEn || 'ishita';
    this.languageCode = options.languageCode || 'en-IN';
    this.timeoutMs = options.timeoutMs ?? (config.tts.timeoutS || 8) * 1000;
  }

  public getConnectionUrl(): string {
    const sep = this.wsUrl.includes('?') ? '&' : '?';
    return `${this.wsUrl}${sep}model=${encodeURIComponent(this.model)}&send_completion_event=true`;
  }

  public async connect(signal?: AbortSignal): Promise<void> {
    if (this.closed) {
      throw new RequestAbortedError('Sarvam TTS WebSocket client is closed');
    }
    if (signal?.aborted) {
      throw new RequestAbortedError('Sarvam TTS WebSocket aborted before connect');
    }
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      return;
    }
    if (this.connectPromise) {
      return this.connectPromise;
    }

    this.connectPromise = new Promise<void>((resolve, reject) => {
      const url = this.getConnectionUrl();
      const ws = new WebSocket(url, {
        headers: {
          'Api-Subscription-Key': this.apiKey
        }
      });
      this.ws = ws;

      let settled = false;
      const timer = setTimeout(() => {
        if (!settled) {
          settled = true;
          try {
            ws.terminate();
          } catch {}
          this.ws = null;
          this.connectPromise = null;
          reject(new Error(`Sarvam TTS WebSocket connect timed out after ${this.timeoutMs}ms`));
        }
      }, this.timeoutMs);

      const onAbort = () => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          try {
            ws.terminate();
          } catch {}
          this.ws = null;
          this.connectPromise = null;
          reject(new RequestAbortedError('Sarvam TTS WebSocket connect aborted'));
        }
      };
      if (signal) {
        signal.addEventListener('abort', onAbort, { once: true });
      }

      ws.once('open', () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (signal) signal.removeEventListener('abort', onAbort);

        // Initial config frame MUST be sent first before any text
        ws.send(
          JSON.stringify({
            type: 'config',
            data: {
              language_code: this.languageCode,
              speaker: this.speaker,
              speech_sample_rate: 22050,
              output_audio_codec: 'mp3',
              min_buffer_size: 50,
              max_chunk_length: 150
            }
          })
        );
        resolve();
      });

      ws.on('message', (raw) => {
        this.handleIncomingMessage(raw);
      });

      ws.once('error', (err) => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          if (signal) signal.removeEventListener('abort', onAbort);
          this.ws = null;
          this.connectPromise = null;
          reject(err instanceof Error ? err : new Error(String(err)));
        } else {
          this.failActive(err instanceof Error ? err : new Error(String(err)));
        }
      });

      ws.once('close', (code, reason) => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          if (signal) signal.removeEventListener('abort', onAbort);
          this.ws = null;
          this.connectPromise = null;
          reject(new Error(`Sarvam TTS WebSocket closed during connect (${code})`));
        } else {
          this.ws = null;
          this.connectPromise = null;
          this.failActive(
            this.closed
              ? new RequestAbortedError('Sarvam TTS WebSocket closed')
              : new Error(`Sarvam TTS WebSocket closed unexpectedly (${code}: ${reason?.toString() || ''})`)
          );
        }
      });
    });

    return this.connectPromise;
  }

  private handleIncomingMessage(raw: WebSocket.RawData): void {
    let msg: any;
    try {
      msg = JSON.parse(raw.toString('utf8'));
    } catch {
      return;
    }
    if (!msg || typeof msg !== 'object') return;

    if (msg.type === 'audio' && msg.data?.audio) {
      this.activeChunks.push(Buffer.from(msg.data.audio, 'base64'));
      return;
    }

    if (msg.type === 'event' && msg.data?.event_type === 'final') {
      if (this.activeResolve) {
        const resolve = this.activeResolve;
        const combined = Buffer.concat(this.activeChunks).toString('base64');
        const ms = Date.now() - this.activeStartMs;
        this.clearActive();
        resolve({
          audio_b64: combined,
          mime: 'audio/mpeg',
          ms_tts: ms
        });
      }
      return;
    }

    if (msg.type === 'error') {
      const errMsg = msg.data?.message || msg.message || 'Sarvam TTS WebSocket error';
      this.failActive(new Error(errMsg));
    }
  }

  private clearActive(): void {
    this.activeChunks = [];
    this.activeResolve = null;
    this.activeReject = null;
  }

  private failActive(err: Error): void {
    if (this.activeReject) {
      const reject = this.activeReject;
      this.clearActive();
      reject(err);
    }
  }

  public synthesizeSentence(text: string, signal?: AbortSignal): Promise<SarvamTTSWsResult> {
    const task = async (): Promise<SarvamTTSWsResult> => {
      if (this.closed || signal?.aborted) {
        throw new RequestAbortedError('Sarvam TTS WebSocket aborted');
      }

      await this.connect(signal);

      if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
        throw new Error('Sarvam TTS WebSocket is not open');
      }

      return await new Promise<SarvamTTSWsResult>((resolve, reject) => {
        this.activeChunks = [];
        this.activeStartMs = Date.now();

        let timer: NodeJS.Timeout | null = null;
        const cleanup = () => {
          if (timer) {
            clearTimeout(timer);
            timer = null;
          }
          if (signal) {
            signal.removeEventListener('abort', onAbort);
          }
        };

        const onAbort = () => {
          cleanup();
          this.clearActive();
          this.close();
          reject(new RequestAbortedError('Sarvam TTS WebSocket synthesis aborted'));
        };

        if (signal) {
          if (signal.aborted) {
            onAbort();
            return;
          }
          signal.addEventListener('abort', onAbort, { once: true });
        }

        timer = setTimeout(() => {
          cleanup();
          this.clearActive();
          this.close();
          reject(new Error(`Sarvam TTS WebSocket sentence timed out after ${this.timeoutMs}ms`));
        }, this.timeoutMs);

        this.activeResolve = (res) => {
          cleanup();
          resolve(res);
        };
        this.activeReject = (err) => {
          cleanup();
          reject(err);
        };

        try {
          this.ws!.send(JSON.stringify({ type: 'text', data: { text } }));
          this.ws!.send(JSON.stringify({ type: 'flush' }));
        } catch (err: any) {
          cleanup();
          this.clearActive();
          reject(err instanceof Error ? err : new Error(String(err)));
        }
      });
    };

    const next = this.sendChain.then(task, task);
    this.sendChain = next.then(
      () => undefined,
      () => undefined
    );
    return next;
  }

  public close(): void {
    this.closed = true;
    this.failActive(new RequestAbortedError('Sarvam TTS WebSocket closed'));
    if (this.ws) {
      try {
        this.ws.terminate();
      } catch {}
      this.ws = null;
    }
    this.connectPromise = null;
  }
}
