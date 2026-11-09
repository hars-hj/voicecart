// static/js/playback.js
// Sentence Audio Playback Queue and Fixed Phrase Player for Voice Shopping Assistant (Section 5.4, 5.5)

/**
 * Converts a base64 string to a native Blob URL for reliable HTML5 audio playback.
 * Avoids browser data URI length limits and decoding stalls.
 */
function base64ToBlobUrl(b64Data, contentType = 'audio/wav') {
  const binaryString = atob(b64Data);
  const bytes = new Uint8Array(binaryString.length);
  for (let i = 0; i < binaryString.length; i++) {
    bytes[i] = binaryString.charCodeAt(i);
  }
  const blob = new Blob([bytes], { type: contentType });
  return URL.createObjectURL(blob);
}

export class SentencePlaybackQueue {
  constructor(options = {}) {
    this.AudioClass = options.AudioClass || (typeof Audio !== 'undefined' ? Audio : null);
    this.audioElement = this.AudioClass ? new this.AudioClass() : null;
    if (this.audioElement) {
      this.audioElement.preload = 'auto';
    }
    this.duckVolume = options.duckVolume ?? 0.2;

    this.queue = [];
    this.unplayedBuffer = []; // Retained for resume() on false barge-in
    this.sentenceTexts = [];  // All enqueued sentence texts in order
    this.isPlaying = false;
    this.currentSentence = null;
    this.currentBlobUrl = null;
    this.heardCount = 0;
    this.totalEnqueued = 0;

    this.onSentenceStart = options.onSentenceStart || null;
    this.onSentenceEnd = options.onSentenceEnd || null;
    this.onQueueEmpty = options.onQueueEmpty || null;
    this.onBlocked = options.onBlocked || null;

    if (this.audioElement) {
      this._bindEvents();
    }
  }

  _bindEvents() {
    if (!this.audioElement) return;

    this.audioElement.addEventListener('ended', () => {
      console.log(`[Browser:Playback] ✓ Sentence ${this.currentSentence?.index} finished playback.`);
      if (this.currentBlobUrl) {
        URL.revokeObjectURL(this.currentBlobUrl);
        this.currentBlobUrl = null;
      }
      if (this.currentSentence) {
        this.heardCount++;
        if (typeof this.onSentenceEnd === 'function') {
          this.onSentenceEnd(this.currentSentence, this.heardCount, this.totalEnqueued);
        }
      }
      this.currentSentence = null;
      this._playNext();
    });

    this.audioElement.addEventListener('error', (e) => {
      console.warn('[Browser:Playback] ⚠ Audio playback error on current clip:', e, this.audioElement.error);
      if (this.currentBlobUrl) {
        URL.revokeObjectURL(this.currentBlobUrl);
        this.currentBlobUrl = null;
      }
      this.currentSentence = null;
      this._playNext();
    });
  }

  /**
   * Resets the queue state for a fresh turn.
   */
  resetTurn() {
    this.stop();
    this.queue = [];
    this.unplayedBuffer = [];
    this.sentenceTexts = [];
    this.heardCount = 0;
    this.totalEnqueued = 0;
    this.currentSentence = null;
  }

  /**
   * Enqueues a sentence audio clip received from SSE.
   * @param {{ index: number, text: string, audio_b64: string, mime?: string, language?: string }} sentence
   */
  enqueue(sentence) {
    if (!sentence || !sentence.audio_b64) {
      console.log(`[Browser:Playback] Sentence ${sentence?.index} has no audio; text only: "${sentence?.text}"`);
      return;
    }
    console.log(`[Browser:Playback] 🎵 Enqueued sentence ${sentence.index}: "${sentence.text}" (${sentence.audio_b64.length} b64 chars)`);
    this.totalEnqueued++;
    this.queue.push(sentence);
    this.unplayedBuffer.push(sentence);
    if (sentence.text) {
      this.sentenceTexts.push(sentence.text);
    }

    if (!this.isPlaying) {
      this._playNext();
    }
  }

  /**
   * Returns concatenated text of sentences that have completed playback.
   * @returns {string}
   */
  getHeardText() {
    return this.sentenceTexts.slice(0, this.heardCount).join(' ').trim();
  }

  /**
   * Whether there are queued or unplayed sentences remaining.
   * @returns {boolean}
   */
  hasUnplayed() {
    return this.unplayedBuffer.length > 0;
  }

  /**
   * Plays the next sentence in the queue.
   */
  async _playNext() {
    if (this.queue.length === 0) {
      this.isPlaying = false;
      this.currentSentence = null;
      if (typeof this.onQueueEmpty === 'function') {
        this.onQueueEmpty();
      }
      return;
    }

    this.isPlaying = true;
    this.currentSentence = this.queue.shift();
    // Remove from unplayedBuffer as it is now actively playing
    const idx = this.unplayedBuffer.findIndex(s => s.index === this.currentSentence.index);
    if (idx !== -1) {
      this.unplayedBuffer.splice(idx, 1);
    }

    const mime = this.currentSentence.mime || 'audio/wav';
    let src = '';
    if (typeof atob === 'function' && typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function') {
      try {
        if (this.currentBlobUrl) {
          URL.revokeObjectURL(this.currentBlobUrl);
        }
        this.currentBlobUrl = base64ToBlobUrl(this.currentSentence.audio_b64, mime);
        src = this.currentBlobUrl;
      } catch (e) {
        console.warn('[Browser:Playback] Failed converting base64 to Blob URL, falling back to data URI:', e);
        src = `data:${mime};base64,${this.currentSentence.audio_b64}`;
      }
    } else {
      src = `data:${mime};base64,${this.currentSentence.audio_b64}`;
    }

    if (!this.audioElement) {
      // Mock / headless environment
      if (typeof this.onSentenceStart === 'function') {
        this.onSentenceStart(this.currentSentence, this.heardCount, this.totalEnqueued);
      }
      return;
    }

    try {
      this.audioElement.src = src;
      this.audioElement.volume = 1.0;
      console.log(`[Browser:Playback] ▶ Playing sentence ${this.currentSentence.index}: "${this.currentSentence.text}"`);
      await this.audioElement.play();

      if (typeof this.onSentenceStart === 'function') {
        this.onSentenceStart(this.currentSentence, this.heardCount, this.totalEnqueued);
      }
    } catch (err) {
      if (err.name === 'NotAllowedError') {
        console.warn('[Browser:Playback] ⚠ Autoplay blocked by browser. User gesture needed.');
        this.isPlaying = false;
        if (typeof this.onBlocked === 'function') {
          this.onBlocked();
        }
        if (typeof this.onQueueEmpty === 'function') {
          this.onQueueEmpty();
        }
      } else {
        console.error('[Browser:Playback] ❌ Audio play failed:', err);
        if (this.currentBlobUrl) {
          URL.revokeObjectURL(this.currentBlobUrl);
          this.currentBlobUrl = null;
        }
        this.currentSentence = null;
        this._playNext();
      }
    }
  }

  /**
   * Ducks audio volume to ~20% on potential speech detection.
   */
  duck() {
    if (this.isPlaying && this.audioElement) {
      this.audioElement.volume = this.duckVolume;
    }
  }

  /**
   * Restores audio volume to 100% on VAD misfire.
   */
  restore() {
    if (this.isPlaying && this.audioElement) {
      this.audioElement.volume = 1.0;
    }
  }

  /**
   * Immediately stops playback and clears queued sentences.
   * Records and returns { heard_sentences, total_sentences, heard_text }.
   */
  stop() {
    const stats = {
      heard_sentences: this.heardCount,
      total_sentences: this.totalEnqueued,
      heard_text: this.getHeardText()
    };

    if (this.currentBlobUrl) {
      try {
        URL.revokeObjectURL(this.currentBlobUrl);
      } catch (_) {}
      this.currentBlobUrl = null;
    }

    if (this.audioElement) {
      try {
        this.audioElement.pause();
        this.audioElement.currentTime = 0;
      } catch (_) {}
    }

    // Keep currentSentence in unplayedBuffer if stopped before completion
    if (this.currentSentence) {
      this.unplayedBuffer.unshift(this.currentSentence);
    }

    this.queue = [];
    this.isPlaying = false;
    this.currentSentence = null;

    return stats;
  }

  /**
   * Resumes playback of unplayed sentences if interruption was false/noise.
   */
  resume() {
    if (this.unplayedBuffer.length > 0 && !this.isPlaying) {
      this.queue = [...this.unplayedBuffer];
      this._playNext();
    }
  }

  /**
   * Plays a pre-rendered fixed audio clip (e.g. greeting, didnt_catch, error, slow).
   * @param {string} key - e.g. 'greeting', 'didnt_catch', 'error', 'slow'
   * @param {string} lang - 'en' or 'te'
   * @param {object} [manifest] - optional manifest from /api/config
   */
  async playFixed(key, lang = 'en', manifest = null) {
    this.stop();

    let clipUrl = `/audio/${key}_${lang}.wav`;
    if (manifest && manifest[key] && manifest[key][lang]) {
      clipUrl = manifest[key][lang];
    }

    console.log(`[Browser:Playback] 📢 Playing fixed phrase '${key}_${lang}' from ${clipUrl}...`);

    if (!this.audioElement) {
      return true;
    }

    try {
      this.isPlaying = true;
      this.audioElement.src = clipUrl;
      this.audioElement.volume = 1.0;
      await this.audioElement.play();

      return new Promise((resolve) => {
        const onEnd = () => {
          console.log(`[Browser:Playback] ✓ Fixed phrase '${key}_${lang}' playback completed.`);
          this.audioElement.removeEventListener('ended', onEnd);
          this.audioElement.removeEventListener('error', onEnd);
          this.isPlaying = false;
          if (typeof this.onQueueEmpty === 'function') {
            this.onQueueEmpty();
          }
          resolve(true);
        };
        this.audioElement.addEventListener('ended', onEnd);
        this.audioElement.addEventListener('error', onEnd);
      });
    } catch (err) {
      this.isPlaying = false;
      if (err.name === 'NotAllowedError' && typeof this.onBlocked === 'function') {
        this.onBlocked();
      } else {
        console.warn(`Failed to play fixed phrase ${key}_${lang}:`, err);
      }
      return false;
    }
  }
}
