// client/src/services/playbackQueue.ts
// Sentence-level TTS playback queue with Blob URL lifecycle, duck/restore,
// interruption accounting, and playback_done notification hook.

import type { FixedPhrasesManifest, InterruptionStats } from '../types/protocol';

export interface QueuedSentence {
  turn_id?: string;
  index: number;
  text: string;
  audio_b64: string;
  mime?: string;
  language?: 'en' | 'te';
}

export interface SentencePlaybackQueueOptions {
  duckVolume?: number;
  onSentenceStart?: (sentence: QueuedSentence, heardCount: number, totalEnqueued: number) => void;
  onSentenceEnd?: (sentence: QueuedSentence, heardCount: number, totalEnqueued: number) => void;
  onAllEnded?: (turnId: string | null) => void;
  onBlocked?: () => void;
}

function base64ToBlobUrl(b64Data: string, contentType = 'audio/wav'): string {
  const binaryString = atob(b64Data);
  const bytes = new Uint8Array(binaryString.length);
  for (let i = 0; i < binaryString.length; i++) {
    bytes[i] = binaryString.charCodeAt(i);
  }
  const blob = new Blob([bytes], { type: contentType });
  return URL.createObjectURL(blob);
}

export class SentencePlaybackQueue {
  public duckVolume: number;
  public isPlaying = false;

  private readonly audioElement: HTMLAudioElement | null;
  private queue: QueuedSentence[] = [];
  private unplayedBuffer: QueuedSentence[] = [];
  private sentenceTexts: string[] = [];
  private currentSentence: QueuedSentence | null = null;
  private currentBlobUrl: string | null = null;
  private currentTurnId: string | null = null;
  private heardCount = 0;
  private totalEnqueued = 0;
  private isPlayingFixed = false;

  private readonly onSentenceStart?: (
    sentence: QueuedSentence,
    heardCount: number,
    totalEnqueued: number
  ) => void;
  private readonly onSentenceEnd?: (
    sentence: QueuedSentence,
    heardCount: number,
    totalEnqueued: number
  ) => void;
  private readonly onAllEnded?: (turnId: string | null) => void;
  private readonly onBlocked?: () => void;

  constructor(options: SentencePlaybackQueueOptions = {}) {
    this.duckVolume = options.duckVolume ?? 0.2;
    this.onSentenceStart = options.onSentenceStart;
    this.onSentenceEnd = options.onSentenceEnd;
    this.onAllEnded = options.onAllEnded;
    this.onBlocked = options.onBlocked;

    this.audioElement = typeof Audio !== 'undefined' ? new Audio() : null;
    if (this.audioElement) {
      this.audioElement.preload = 'auto';
      this.bindEvents();
    }
  }

  private bindEvents(): void {
    if (!this.audioElement) return;

    this.audioElement.addEventListener('ended', () => {
      if (this.isPlayingFixed) return;
      this.revokeCurrentBlobUrl();
      if (this.currentSentence) {
        this.heardCount += 1;
        this.onSentenceEnd?.(this.currentSentence, this.heardCount, this.totalEnqueued);
      }
      this.currentSentence = null;
      void this.playNext();
    });

    this.audioElement.addEventListener('error', () => {
      if (this.isPlayingFixed) return;
      this.revokeCurrentBlobUrl();
      this.currentSentence = null;
      void this.playNext();
    });
  }

  private revokeCurrentBlobUrl(): void {
    if (this.currentBlobUrl) {
      try {
        URL.revokeObjectURL(this.currentBlobUrl);
      } catch {
        // Ignore revoke error.
      }
      this.currentBlobUrl = null;
    }
  }

  public resetTurn(): void {
    this.stop();
    this.queue = [];
    this.unplayedBuffer = [];
    this.sentenceTexts = [];
    this.heardCount = 0;
    this.totalEnqueued = 0;
    this.currentSentence = null;
    this.currentTurnId = null;
  }

  public enqueue(sentence: QueuedSentence): void {
    if (!sentence || !sentence.audio_b64) return;
    if (sentence.turn_id) {
      this.currentTurnId = sentence.turn_id;
    }
    this.totalEnqueued += 1;
    this.queue.push(sentence);
    this.unplayedBuffer.push(sentence);
    if (sentence.text) {
      this.sentenceTexts.push(sentence.text);
    }

    if (!this.isPlaying || this.isPlayingFixed) {
      this.isPlayingFixed = false;
      void this.playNext();
    }
  }

  public getHeardText(): string {
    return this.sentenceTexts.slice(0, this.heardCount).join(' ').trim();
  }

  public hasUnplayed(): boolean {
    return this.unplayedBuffer.length > 0 || this.queue.length > 0;
  }

  public getQueuedCount(): number {
    return this.queue.length;
  }

  private async playNext(): Promise<void> {
    if (this.queue.length === 0) {
      this.isPlaying = false;
      this.currentSentence = null;
      const finishedTurnId = this.currentTurnId;
      this.onAllEnded?.(finishedTurnId);
      return;
    }

    this.isPlaying = true;
    const next = this.queue.shift()!;
    this.currentSentence = next;
    if (next.turn_id) {
      this.currentTurnId = next.turn_id;
    }

    const idx = this.unplayedBuffer.findIndex((s) => s.index === next.index);
    if (idx !== -1) {
      this.unplayedBuffer.splice(idx, 1);
    }

    const mime = next.mime || 'audio/wav';
    let src = '';
    if (
      typeof atob === 'function' &&
      typeof URL !== 'undefined' &&
      typeof URL.createObjectURL === 'function'
    ) {
      try {
        this.revokeCurrentBlobUrl();
        this.currentBlobUrl = base64ToBlobUrl(next.audio_b64, mime);
        src = this.currentBlobUrl;
      } catch {
        src = `data:${mime};base64,${next.audio_b64}`;
      }
    } else {
      src = `data:${mime};base64,${next.audio_b64}`;
    }

    if (!this.audioElement) {
      this.onSentenceStart?.(next, this.heardCount, this.totalEnqueued);
      return;
    }

    try {
      this.audioElement.src = src;
      this.audioElement.volume = 1.0;
      await this.audioElement.play();
      this.onSentenceStart?.(next, this.heardCount, this.totalEnqueued);
    } catch (err) {
      const errName = err instanceof Error ? err.name : '';
      if (errName === 'NotAllowedError') {
        this.isPlaying = false;
        this.onBlocked?.();
        this.onAllEnded?.(this.currentTurnId);
      } else {
        this.revokeCurrentBlobUrl();
        this.currentSentence = null;
        void this.playNext();
      }
    }
  }

  public duck(): void {
    if (this.isPlaying && this.audioElement) {
      this.audioElement.volume = this.duckVolume;
    }
  }

  public restore(): void {
    if (this.isPlaying && this.audioElement) {
      this.audioElement.volume = 1.0;
    }
  }

  public stop(): InterruptionStats {
    const stats: InterruptionStats = {
      heard_sentences: this.heardCount,
      total_sentences: this.totalEnqueued,
      heard_text: this.getHeardText()
    };

    this.isPlayingFixed = false;
    this.revokeCurrentBlobUrl();

    if (this.audioElement) {
      try {
        this.audioElement.pause();
        this.audioElement.currentTime = 0;
      } catch {
        // Ignore pause race.
      }
    }

    if (this.currentSentence) {
      this.unplayedBuffer.unshift(this.currentSentence);
    }

    this.queue = [];
    this.isPlaying = false;
    this.currentSentence = null;

    return stats;
  }

  public resume(): void {
    if (this.unplayedBuffer.length > 0 && !this.isPlaying) {
      this.queue = [...this.unplayedBuffer];
      void this.playNext();
    }
  }

  public async playFixed(key: string, manifest?: FixedPhrasesManifest | null): Promise<boolean> {
    this.stop();

    let clipUrl = `/audio/${key}_en.wav`;
    const entry = manifest?.[key];
    if (entry) {
      clipUrl = typeof entry === 'string' ? entry : entry.en || clipUrl;
    }

    if (!this.audioElement) {
      return true;
    }

    try {
      this.isPlaying = true;
      this.isPlayingFixed = true;
      this.audioElement.src = clipUrl;
      this.audioElement.volume = 1.0;
      await this.audioElement.play();

      return await new Promise<boolean>((resolve) => {
        const el = this.audioElement!;
        const onEnd = () => {
          el.removeEventListener('ended', onEnd);
          el.removeEventListener('error', onEnd);
          this.isPlaying = false;
          this.isPlayingFixed = false;
          this.onAllEnded?.(null);
          resolve(true);
        };
        el.addEventListener('ended', onEnd);
        el.addEventListener('error', onEnd);
      });
    } catch (err) {
      this.isPlaying = false;
      this.isPlayingFixed = false;
      const errName = err instanceof Error ? err.name : '';
      if (errName === 'NotAllowedError') {
        this.onBlocked?.();
      }
      return false;
    }
  }
}
