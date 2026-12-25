import fs from 'fs';
import path from 'path';
import WebSocket from 'ws';
import { config } from '../../config';
import { CatalogProduct } from '../../types';
import { RequestAbortedError } from '../../util/abort';
import { STTAdapter, STTResult } from './types';

export interface SarvamSTTWsOptions {
  apiKey?: string;
  wsUrl?: string;
  model?: string;
  languageCode?: string;
  streamType?: string;
  mode?: string;
  sampleRate?: number;
  keyterms?: string[];
  connectTimeoutMs?: number;
  finalTimeoutMs?: number;
  flushAfterMs?: number;
  keepaliveMs?: number;
}

export interface StreamingSTTResult extends STTResult {
  stt_ms: number;
  usedFallback: boolean;
}

interface ActiveUtterance {
  pcmChunks: Buffer[];
  fallbackMode: boolean;
  cancelled: boolean;
  onPartial?: (text: string) => void;
  audioEndAt: number;
  sendChain: Promise<void>;
  resolveFinal?: (res: StreamingSTTResult) => void;
  rejectFinal?: (err: Error) => void;
  flushTimer?: ReturnType<typeof setTimeout>;
  finalTimer?: ReturnType<typeof setTimeout>;
}

const MAX_CHUNK_BYTES = 3200; // 100 ms at 16 kHz mono 16-bit PCM (32,000 bytes/sec)

/**
 * Extracts up to `maxTerms` (default 50) unique high-value product names, brands,
 * and Indian aliases (each <= `maxLen` chars, default 64) from catalog data.
 */
export function buildCatalogKeyterms(
  productsOrPath?: CatalogProduct[] | string,
  maxTerms = 50,
  maxLen = 64
): string[] {
  let products: CatalogProduct[] = [];

  if (Array.isArray(productsOrPath)) {
    products = productsOrPath;
  } else {
    const catalogPath =
      typeof productsOrPath === 'string'
        ? productsOrPath
        : path.resolve(process.cwd(), 'data', 'catalog.json');
    try {
      const raw = fs.readFileSync(catalogPath, 'utf8');
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        products = parsed;
      }
    } catch {
      return [];
    }
  }

  const seen = new Set<string>();
  const terms: string[] = [];

  const tryAdd = (rawTerm: unknown) => {
    if (terms.length >= maxTerms || typeof rawTerm !== 'string') return;
    const cleaned = rawTerm.trim().replace(/\s+/g, ' ');
    if (!cleaned || cleaned.length > maxLen) return;
    const key = cleaned.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    terms.push(cleaned);
  };

  // Prioritize Indian aliases and brands first, then product names
  for (const item of products) {
    if (Array.isArray(item.aliases)) {
      for (const alias of item.aliases) {
        tryAdd(alias);
      }
    }
  }
  for (const item of products) {
    tryAdd(item.brand);
  }
  for (const item of products) {
    tryAdd(item.name);
  }

  return terms;
}

/**
 * Wraps raw 16-bit mono linear16 PCM audio in a standard 44-byte RIFF/WAVE header.
 */
export function encodePcm16ToWav(pcmBuffer: Buffer, sampleRate = 16000): Buffer {
  const numChannels = 1;
  const bitsPerSample = 16;
  const blockAlign = (numChannels * bitsPerSample) / 8;
  const byteRate = sampleRate * blockAlign;
  const dataSize = pcmBuffer.length;
  const header = Buffer.alloc(44);

  header.write('RIFF', 0, 'ascii');
  header.writeUInt32LE(36 + dataSize, 4);
  header.write('WAVE', 8, 'ascii');
  header.write('fmt ', 12, 'ascii');
  header.writeUInt32LE(16, 16); // Subchunk1Size (PCM)
  header.writeUInt16LE(1, 20); // AudioFormat (1 = PCM)
  header.writeUInt16LE(numChannels, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(byteRate, 28);
  header.writeUInt16LE(blockAlign, 32);
  header.writeUInt16LE(bitsPerSample, 34);
  header.write('data', 36, 'ascii');
  header.writeUInt32LE(dataSize, 40);

  return Buffer.concat([header, pcmBuffer]);
}

export class SarvamSTTWsClient {
  private readonly apiKey: string;
  private readonly wsUrl: string;
  private readonly model: string;
  private readonly languageCode: string;
  private readonly streamType: string;
  private readonly mode: string;
  private readonly sampleRate: number;
  private readonly keyterms: string[];
  private readonly connectTimeoutMs: number;
  private readonly finalTimeoutMs: number;
  private readonly flushAfterMs: number;
  private readonly keepaliveMs: number;

  private ws: WebSocket | null = null;
  private connectPromise: Promise<void> | null = null;
  private sessionReady = false;
  private closed = false;
  private keepaliveTimer: ReturnType<typeof setInterval> | null = null;
  private activeUtterance: ActiveUtterance | null = null;

  constructor(options: SarvamSTTWsOptions = {}) {
    this.apiKey = (
      options.apiKey !== undefined
        ? options.apiKey
        : process.env.SARVAM_API_KEY || config.sarvamApiKey || ''
    ).trim();
    this.wsUrl = options.wsUrl || 'wss://api.sarvam.ai/speech-to-text-realtime/ws';
    this.model = options.model || 'saaras:v4';
    this.languageCode =
      options.languageCode || process.env.SARVAM_STT_LANGUAGE_CODE || 'en-IN';
    this.streamType = options.streamType || 'fast';
    this.mode = options.mode || 'transcribe';
    this.sampleRate = options.sampleRate ?? 16000;
    this.keyterms = options.keyterms ?? buildCatalogKeyterms();
    this.connectTimeoutMs = options.connectTimeoutMs ?? 3000;
    this.finalTimeoutMs = options.finalTimeoutMs ?? 8000;
    this.flushAfterMs = options.flushAfterMs ?? 1500;
    this.keepaliveMs = options.keepaliveMs ?? 25000;
  }

  public getConnectionUrl(): string {
    const params = new URLSearchParams({
      model: this.model,
      language_code: this.languageCode,
      stream_type: this.streamType,
      mode: this.mode,
      encoding: 'linear16',
      sample_rate: String(this.sampleRate),
      endpointing: 'manual'
    });
    if (this.keyterms.length > 0) {
      params.set('keyterms', JSON.stringify(this.keyterms));
    }
    const sep = this.wsUrl.includes('?') ? '&' : '?';
    return `${this.wsUrl}${sep}${params.toString()}`;
  }

  public isSessionReady(): boolean {
    return this.sessionReady;
  }

  public async connect(): Promise<void> {
    if (this.closed) {
      throw new RequestAbortedError('Sarvam STT WebSocket client is closed');
    }
    if (!this.apiKey) {
      throw new Error('SARVAM_API_KEY is not configured for Realtime STT.');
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
          reject(new Error(`Sarvam STT WebSocket connect timed out after ${this.connectTimeoutMs}ms`));
        }
      }, this.connectTimeoutMs);

      ws.once('open', () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        this.connectPromise = null;
        this._startKeepalive();
        resolve();
      });

      ws.on('message', (raw) => {
        this._handleMessage(raw);
      });

      ws.on('error', (err) => {
        console.error('[SarvamSTTWs] Socket error:', err?.message || err);
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          this.ws = null;
          this.connectPromise = null;
          reject(err);
          return;
        }
        this._triggerUtteranceFallback('WebSocket error mid-utterance');
      });

      ws.on('close', (code, reason) => {
        this._stopKeepalive();
        this.sessionReady = false;
        if (this.ws === ws) {
          this.ws = null;
        }
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          this.connectPromise = null;
          reject(new Error(`Sarvam STT WebSocket closed before open (code=${code})`));
          return;
        }
        if (this.activeUtterance && !this.activeUtterance.cancelled) {
          console.warn(
            `[SarvamSTTWs] Closed during active utterance (code=${code}, reason=${reason?.toString() || 'none'})`
          );
          this._triggerUtteranceFallback('WebSocket closed mid-utterance');
        }
      });
    });

    return this.connectPromise;
  }

  private _startKeepalive(): void {
    this._stopKeepalive();
    this.keepaliveTimer = setInterval(() => {
      if (this.ws && this.ws.readyState === WebSocket.OPEN) {
        try {
          this.ws.send(JSON.stringify({ event: 'ping' }));
        } catch {}
      }
    }, this.keepaliveMs);
  }

  private _stopKeepalive(): void {
    if (this.keepaliveTimer) {
      clearInterval(this.keepaliveTimer);
      this.keepaliveTimer = null;
    }
  }

  private _sendJson(payload: Record<string, any>): void {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify(payload));
    }
  }

  private _handleMessage(raw: WebSocket.RawData): void {
    let msg: any;
    try {
      msg = JSON.parse(raw.toString('utf8'));
    } catch {
      return;
    }
    if (!msg || typeof msg !== 'object') return;

    const eventType = msg.event || msg.type;

    if (eventType === 'session.begin') {
      this.sessionReady = true;
      return;
    }

    if (eventType === 'transcript.partial') {
      const text = typeof msg.text === 'string'
        ? msg.text
        : (typeof msg.data?.text === 'string' ? msg.data.text : '');
      if (this.activeUtterance && !this.activeUtterance.cancelled && text) {
        this.activeUtterance.onPartial?.(text);
      }
      return;
    }

    if (eventType === 'transcript.final') {
      const utt = this.activeUtterance;
      if (!utt || utt.cancelled) return;
      const rawText = typeof msg.text === 'string'
        ? msg.text
        : (typeof msg.data?.text === 'string' ? msg.data.text : '');
      const text = rawText.trim();
      const languageCode =
        msg.language_code || msg.data?.language_code || this.languageCode;

      if (utt.resolveFinal) {
        this._clearUtteranceTimers(utt);
        const sttMs = utt.audioEndAt > 0 ? Math.max(0, Date.now() - utt.audioEndAt) : 0;
        const resolve = utt.resolveFinal;
        this.activeUtterance = null;
        resolve({
          text,
          language_code: languageCode,
          duration_ms: sttMs,
          stt_ms: sttMs,
          usedFallback: false
        });
      }
      return;
    }

    if (eventType === 'error') {
      const errData = msg.data && typeof msg.data === 'object' ? msg.data : msg;
      const code = errData.code || 'unknown_error';
      const message = errData.message || 'Sarvam Realtime STT error';
      const isFatal = Boolean(errData.is_fatal);
      console.error('[SarvamSTTWs] Server error frame:', { code, message, is_fatal: isFatal });

      if (isFatal || this.activeUtterance?.resolveFinal) {
        this._triggerUtteranceFallback(`${code}: ${message}`);
      } else if (this.activeUtterance) {
        this.activeUtterance.fallbackMode = true;
      }
    }
  }

  private _clearUtteranceTimers(utt: ActiveUtterance): void {
    if (utt.flushTimer) {
      clearTimeout(utt.flushTimer);
      utt.flushTimer = undefined;
    }
    if (utt.finalTimer) {
      clearTimeout(utt.finalTimer);
      utt.finalTimer = undefined;
    }
  }

  private _triggerUtteranceFallback(reason: string): void {
    const utt = this.activeUtterance;
    if (!utt || utt.cancelled) return;
    utt.fallbackMode = true;
    if (utt.rejectFinal) {
      this._clearUtteranceTimers(utt);
      const reject = utt.rejectFinal;
      utt.resolveFinal = undefined;
      utt.rejectFinal = undefined;
      reject(new Error(reason));
    }
  }

  public async startUtterance(onPartial?: (text: string) => void): Promise<void> {
    if (this.activeUtterance) {
      this._clearUtteranceTimers(this.activeUtterance);
    }

    const utt: ActiveUtterance = {
      pcmChunks: [],
      fallbackMode: false,
      cancelled: false,
      onPartial,
      audioEndAt: 0,
      sendChain: Promise.resolve()
    };
    this.activeUtterance = utt;

    utt.sendChain = (async () => {
      try {
        await this.connect();
        if (!utt.cancelled && !utt.fallbackMode && this.ws?.readyState === WebSocket.OPEN) {
          this._sendJson({ event: 'speech_start' });
        }
      } catch (err: any) {
        console.warn(
          `[SarvamSTTWs] Connect failed (${err?.message || err}); buffering PCM for REST fallback.`
        );
        utt.fallbackMode = true;
      }
    })();

    await utt.sendChain;
  }

  public sendAudioChunk(pcm16: Buffer): void {
    const utt = this.activeUtterance;
    if (!utt || utt.cancelled || !pcm16 || pcm16.length === 0) return;

    utt.pcmChunks.push(pcm16);

    utt.sendChain = utt.sendChain.then(() => {
      if (utt.cancelled || utt.fallbackMode || !this.ws || this.ws.readyState !== WebSocket.OPEN) {
        return;
      }
      // Never exceed 100ms (3,200 bytes) per audio_input frame (well below Sarvam's 500ms / 16,000B cap)
      for (let offset = 0; offset < pcm16.length; offset += MAX_CHUNK_BYTES) {
        const slice = pcm16.subarray(offset, Math.min(offset + MAX_CHUNK_BYTES, pcm16.length));
        this._sendJson({
          event: 'audio_input',
          audio: slice.toString('base64')
        });
      }
    });
  }

  public cancelUtterance(): void {
    const utt = this.activeUtterance;
    if (!utt) return;
    utt.cancelled = true;
    this._clearUtteranceTimers(utt);
    utt.pcmChunks = [];
    if (utt.resolveFinal) {
      const resolve = utt.resolveFinal;
      utt.resolveFinal = undefined;
      utt.rejectFinal = undefined;
      resolve({
        text: '',
        duration_ms: 0,
        stt_ms: 0,
        usedFallback: false
      });
    }
    this.activeUtterance = null;
  }

  public async endUtterance(
    restFallbackAdapter: STTAdapter,
    signal?: AbortSignal
  ): Promise<StreamingSTTResult> {
    const utt = this.activeUtterance;
    if (!utt || utt.cancelled) {
      return { text: '', duration_ms: 0, stt_ms: 0, usedFallback: false };
    }

    utt.audioEndAt = Date.now();
    await utt.sendChain;

    if (utt.cancelled || this.activeUtterance !== utt) {
      return { text: '', duration_ms: 0, stt_ms: 0, usedFallback: false };
    }

    if (utt.fallbackMode || !this.ws || this.ws.readyState !== WebSocket.OPEN) {
      this.activeUtterance = null;
      return this._runRestFallback(utt.pcmChunks, restFallbackAdapter, utt.audioEndAt, signal);
    }

    try {
      const wsResult = await new Promise<StreamingSTTResult>((resolve, reject) => {
        utt.resolveFinal = resolve;
        utt.rejectFinal = reject;

        this._sendJson({ event: 'speech_end' });

        utt.flushTimer = setTimeout(() => {
          if (this.activeUtterance === utt && !utt.cancelled && this.ws?.readyState === WebSocket.OPEN) {
            this._sendJson({ event: 'flush' });
          }
        }, this.flushAfterMs);

        utt.finalTimer = setTimeout(() => {
          if (this.activeUtterance === utt) {
            this._clearUtteranceTimers(utt);
            reject(new Error(`Sarvam STT WS transcript.final timed out after ${this.finalTimeoutMs}ms`));
          }
        }, this.finalTimeoutMs);
      });

      return wsResult;
    } catch (err: any) {
      console.warn(
        `[SarvamSTTWs] Falling back to REST STT after WS failure: ${err?.message || err}`
      );
      if (this.activeUtterance === utt) {
        this._clearUtteranceTimers(utt);
        this.activeUtterance = null;
      }
      return this._runRestFallback(utt.pcmChunks, restFallbackAdapter, utt.audioEndAt, signal);
    }
  }

  private async _runRestFallback(
    pcmChunks: Buffer[],
    restFallbackAdapter: STTAdapter,
    audioEndAt: number,
    signal?: AbortSignal
  ): Promise<StreamingSTTResult> {
    const pcmBuffer = Buffer.concat(pcmChunks);
    if (pcmBuffer.length === 0) {
      return { text: '', duration_ms: 0, stt_ms: 0, usedFallback: true };
    }
    const wavBuffer = encodePcm16ToWav(pcmBuffer, this.sampleRate);
    const res = await restFallbackAdapter.transcribe(wavBuffer, { signal });
    const sttMs = Math.max(0, Date.now() - audioEndAt);
    return {
      text: res.text,
      language_code: res.language_code,
      duration_ms: res.duration_ms,
      stt_ms: sttMs,
      usedFallback: true
    };
  }

  public close(): void {
    this.closed = true;
    this._stopKeepalive();
    if (this.activeUtterance) {
      this.cancelUtterance();
    }
    if (this.ws) {
      try {
        if (this.ws.readyState === WebSocket.OPEN) {
          this.ws.send(JSON.stringify({ event: 'end' }));
        }
        this.ws.close(1000, 'Client close');
      } catch {}
      this.ws = null;
    }
  }
}
