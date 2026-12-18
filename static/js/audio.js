// static/js/audio.js
// Audio capture, Web Audio VAD, noise calibration, and 16 kHz WAV encoding (Section 5.3, 5.4)

/**
 * Encodes Float32Array PCM samples at a given sample rate into a 16-bit mono PCM WAV ArrayBuffer.
 * @param {Float32Array} samples - Normalized audio samples in range [-1.0, 1.0]
 * @param {number} sampleRate - e.g. 16000
 * @returns {ArrayBuffer}
 */
export function encodeWav(samples, sampleRate = 16000) {
  const numChannels = 1;
  const bytesPerSample = 2; // 16-bit
  const blockAlign = numChannels * bytesPerSample;
  const byteRate = sampleRate * blockAlign;
  const dataSize = samples.length * bytesPerSample;
  const buffer = new ArrayBuffer(44 + dataSize);
  const view = new DataView(buffer);

  // Helper to write ASCII strings
  const writeString = (offset, string) => {
    for (let i = 0; i < string.length; i++) {
      view.setUint8(offset + i, string.charCodeAt(i));
    }
  };

  // RIFF Chunk
  writeString(0, 'RIFF');
  view.setUint32(4, 36 + dataSize, true);
  writeString(8, 'WAVE');

  // fmt Subchunk
  writeString(12, 'fmt ');
  view.setUint32(16, 16, true);          // Subchunk1Size (16 for PCM)
  view.setUint16(20, 1, true);           // AudioFormat (1 for PCM)
  view.setUint16(22, numChannels, true); // NumChannels (1 = mono)
  view.setUint32(24, sampleRate, true);  // SampleRate
  view.setUint32(28, byteRate, true);    // ByteRate
  view.setUint16(32, blockAlign, true);  // BlockAlign
  view.setUint16(34, 16, true);          // BitsPerSample

  // data Subchunk
  writeString(36, 'data');
  view.setUint32(40, dataSize, true);

  // Write 16-bit PCM samples with clipping
  let offset = 44;
  for (let i = 0; i < samples.length; i++, offset += 2) {
    const s = Math.max(-1, Math.min(1, samples[i]));
    const intSample = s < 0 ? s * 0x8000 : s * 0x7FFF;
    view.setInt16(offset, intSample, true);
  }

  return buffer;
}

/**
 * Resamples Float32 audio buffer from source sample rate to target sample rate (linear interpolation).
 * @param {Float32Array} input - Input samples
 * @param {number} inRate - Input sample rate (e.g. 48000 or 44100)
 * @param {number} outRate - Target sample rate (e.g. 16000)
 * @returns {Float32Array}
 */
export function resampleAudio(input, inRate, outRate = 16000) {
  if (inRate === outRate) return input;
  const ratio = inRate / outRate;
  const outputLength = Math.round(input.length / ratio);
  const output = new Float32Array(outputLength);

  for (let i = 0; i < outputLength; i++) {
    const srcIndex = i * ratio;
    const i1 = Math.floor(srcIndex);
    const i2 = Math.min(i1 + 1, input.length - 1);
    const fraction = srcIndex - i1;
    output[i] = input[i1] + fraction * (input[i2] - input[i1]);
  }

  return output;
}

/**
 * Converts normalized Float32Array samples [-1.0, 1.0] to 16-bit signed PCM Int16Array (linear16).
 * @param {Float32Array} samples
 * @returns {Int16Array}
 */
export function float32ToInt16(samples) {
  const int16 = new Int16Array(samples.length);
  for (let i = 0; i < samples.length; i++) {
    const s = Math.max(-1, Math.min(1, samples[i]));
    int16[i] = s < 0 ? s * 0x8000 : s * 0x7FFF;
  }
  return int16;
}

/**
 * Calculates Root Mean Square (RMS) energy of an audio buffer.
 * @param {Float32Array} buffer
 * @returns {number}
 */
export function computeRMS(buffer) {
  let sum = 0;
  for (let i = 0; i < buffer.length; i++) {
    sum += buffer[i] * buffer[i];
  }
  return Math.sqrt(sum / (buffer.length || 1));
}

/**
 * Single VAD configuration object for Voice Shopping Assistant.
 * Conforms to Silero VAD / @ricky0123/vad-web parameter semantics.
 * Can be tuned dynamically via window.VAD_CONFIG in the browser console.
 */
export const VAD_CONFIG = {
  // End-of-speech & padding detection settings
  endSilenceMs: 1100,            // Raised from 700 ms to 1100 ms (redemption setting)
  negativeSpeechThreshold: 0.3,  // Negative speech threshold set to 0.3
  prerollMs: 400,                // Pre-speech padding raised from 300 ms to 400 ms

  // Equivalent parameter names for @ricky0123/vad-web (Silero VAD)
  redemptionFrames: 35,          // ~1100ms at ~31.25ms/frame
  preSpeechPadFrames: 13,        // ~400ms at ~31.25ms/frame

  // Speech start & minimum duration thresholds (set to 250 ms / 8 frames)
  speechThreshold: 0.02,         // Speech start RMS threshold
  positiveSpeechThreshold: 0.6,  // Speech start probability threshold
  bargeinThreshold: 0.04,        // Barge-in RMS threshold
  bargeinMinMs: 350,             // Minimum barge-in speech duration (ms)
  minSpeechFrames: 8,            // Minimum speech frames (Silero vad-web default is 3 frames = ~96ms; now 8 frames = 250ms)
  minSpeechMs: 250,              // Minimum speech ms (250 ms)
  minUtteranceMs: 250,           // Minimum utterance speech duration (ms)
  maxUtteranceS: 25              // Maximum utterance duration cap (s)
};

if (typeof window !== 'undefined') {
  window.VAD_CONFIG = window.VAD_CONFIG || VAD_CONFIG;
}

export class AudioController {
  constructor(options = {}) {
    const activeConfig = (typeof window !== 'undefined' && window.VAD_CONFIG) ? window.VAD_CONFIG : VAD_CONFIG;
    const cfg = { ...activeConfig, ...options };
    this.config = cfg;

    this.sampleRate = 16000;
    this.speechThreshold = cfg.speechThreshold ?? 0.02; // RMS threshold
    this.positiveSpeechThreshold = cfg.positiveSpeechThreshold ?? 0.6;
    this.bargeinThreshold = cfg.bargeinThreshold ?? 0.04;
    this.bargeinMinMs = cfg.bargeinMinMs ?? 350;
    this.endSilenceMs = cfg.endSilenceMs ?? 1100;
    this.negativeSpeechThreshold = cfg.negativeSpeechThreshold ?? 0.3;
    const effectiveMinSpeechMs = cfg.minSpeechMs ?? (cfg.minSpeechFrames ? Math.round(cfg.minSpeechFrames * 31.25) : (cfg.minUtteranceMs ?? 250));
    this.minUtteranceMs = effectiveMinSpeechMs;
    this.minSpeechMs = effectiveMinSpeechMs;
    this.minSpeechFrames = cfg.minSpeechFrames ?? Math.round(effectiveMinSpeechMs / 31.25);
    this.prerollMs = cfg.prerollMs ?? 400;
    this.maxUtteranceS = cfg.maxUtteranceS ?? 25;

    this.mediaStream = null;
    this.audioContext = null;
    this.sourceNode = null;
    this.processorNode = null;
    this.workletNode = null;
    this._frameInterceptor = null;

    this.isListening = false;
    this.isRecording = false; // Actively capturing an utterance
    this.isTapToTalk = false;
    this.botIsSpeaking = false;
    this.botSpeakingAtSpeechStart = false;
    this.activeSpeechMs = 0;
    this.lastClipDurationMs = 0;
    this._streamUtteranceActive = false;

    // Preroll ring buffer
    this.prerollBuffer = [];
    this.prerollMaxSamples = Math.round((this.sampleRate * this.prerollMs) / 1000);

    // Active speech buffer
    this.speechSamples = [];
    this.speechStartTimestamp = 0;
    this.lastSpeechTimestamp = 0;
    this.speechConfirmed = false;

    // Callbacks
    this.onSpeechStart = options.onSpeechStart || null;       // Potential speech (ducking)
    this.onSpeechRealStart = options.onSpeechRealStart || null; // Sustained speech (stop)
    this.onSpeechEnd = options.onSpeechEnd || null;           // Silence reached (returns WAV Blob)
    this.onMisfire = options.onMisfire || null;               // Too short (restore)
    this.onAmbientCalibrated = options.onAmbientCalibrated || null;
    this.onRMSUpdate = options.onRMSUpdate || null;
    this.shouldStream = options.shouldStream || null;
    this.onAudioStreamStart = options.onAudioStreamStart || null;
    this.onAudioChunk = options.onAudioChunk || null;
    this.onAudioStreamEnd = options.onAudioStreamEnd || null;
    this.onAudioStreamCancel = options.onAudioStreamCancel || null;
    this.ambientNoise = 0.01;
  }

  getCalibration() {
    return {
      ambientNoise: this.ambientNoise,
      speechThreshold: this.speechThreshold,
      positiveSpeechThreshold: this.positiveSpeechThreshold,
      bargeinThreshold: this.bargeinThreshold,
      bargeinMinMs: this.bargeinMinMs,
      endSilenceMs: this.endSilenceMs,
      negativeSpeechThreshold: this.negativeSpeechThreshold,
      minUtteranceMs: this.minUtteranceMs,
      minSpeechMs: this.minSpeechMs,
      minSpeechFrames: this.minSpeechFrames,
      prerollMs: this.prerollMs
    };
  }

  /**
   * Initializes microphone stream and AudioContext.
   */
  async init() {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      throw new Error('getUserMedia is not supported by your browser.');
    }

    this.mediaStream = await navigator.mediaDevices.getUserMedia({
      audio: {
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
        channelCount: 1
      }
    });

    const AudioContextClass = window.AudioContext || window.webkitAudioContext;
    this.audioContext = new AudioContextClass();
    this.sourceNode = this.audioContext.createMediaStreamSource(this.mediaStream);

    // Connecting to destination is required in some browsers to pump audio
    // Connect via a zero-gain node to prevent microphone feedback
    const silentGain = this.audioContext.createGain();
    silentGain.gain.value = 0;

    let workletReady = false;
    if (this.audioContext.audioWorklet && typeof AudioWorkletNode !== 'undefined') {
      try {
        await this.audioContext.audioWorklet.addModule('/js/pcmWorklet.js');
        this.workletNode = new AudioWorkletNode(this.audioContext, 'pcm-capture-processor');
        this.workletNode.port.onmessage = (event) => {
          const frame = event.data;
          if (frame && frame.length > 0) {
            this._dispatchFrame(frame, this.audioContext.sampleRate);
          }
        };
        this.sourceNode.connect(this.workletNode);
        this.workletNode.connect(silentGain);
        silentGain.connect(this.audioContext.destination);
        workletReady = true;
      } catch (err) {
        console.warn('[Browser:Audio] AudioWorklet unavailable, falling back to ScriptProcessorNode:', err?.message || err);
      }
    }

    if (!workletReady) {
      // ScriptProcessor fallback for cross-browser audio frame capture
      this.processorNode = this.audioContext.createScriptProcessor(2048, 1, 1);
      this.processorNode.onaudioprocess = (e) => {
        this._dispatchFrame(e.inputBuffer.getChannelData(0), e.inputBuffer.sampleRate);
      };
      this.sourceNode.connect(this.processorNode);
      this.processorNode.connect(silentGain);
      silentGain.connect(this.audioContext.destination);
    }

    return true;
  }

  _dispatchFrame(inputData, nativeSampleRate) {
    if (typeof this._frameInterceptor === 'function') {
      this._frameInterceptor(inputData);
    }
    this._handleAudioProcessFrame(inputData, nativeSampleRate);
  }

  /**
   * Measures ambient noise level for ~1.5 s and raises speech threshold slightly if room is noisy.
   */
  async calibrateNoiseFloor(durationMs = 1500) {
    if (!this.audioContext) return;

    let totalRms = 0;
    let count = 0;
    const start = Date.now();

    return new Promise((resolve) => {
      this._frameInterceptor = (input) => {
        totalRms += computeRMS(input);
        count++;

        if (Date.now() - start >= durationMs) {
          this._frameInterceptor = null;
          const avgNoise = count > 0 ? totalRms / count : 0.01;
          this.ambientNoise = avgNoise;
          // Set threshold to 2.5x ambient noise, capped between 0.015 and 0.08
          this.speechThreshold = Math.max(0.015, Math.min(0.08, avgNoise * 2.5));
          this.bargeinThreshold = Math.max(0.08, this.speechThreshold * 2.5);
          console.log(`Calibrated noise floor: avg=${avgNoise.toFixed(4)}, threshold=${this.speechThreshold.toFixed(4)}, bargein=${this.bargeinThreshold.toFixed(4)}`);
          if (typeof this.onAmbientCalibrated === 'function') {
            this.onAmbientCalibrated(this.getCalibration());
          }
          resolve(this.speechThreshold);
        }
      };
    });
  }

  setBotSpeaking(isSpeaking) {
    this.botIsSpeaking = Boolean(isSpeaking);
    console.log(`[Browser:Audio] setBotSpeaking: ${isSpeaking} (active threshold: ${(this.botIsSpeaking ? this.bargeinThreshold : this.speechThreshold).toFixed(4)})`);
  }

  startListening() {
    this.isListening = true;
    this.isRecording = false;
    this.speechConfirmed = false;
    this.speechSamples = [];
    this.prerollBuffer = [];
    console.log('mode switched (auto)');
  }

  stopListening() {
    this.isListening = false;
    this.isRecording = false;
    this.speechConfirmed = false;
    this.speechSamples = [];
  }

  _isStreamingMode() {
    return typeof this.shouldStream === 'function' && Boolean(this.shouldStream());
  }

  _emitPcmChunks(floatSamples) {
    if (!this._streamUtteranceActive || typeof this.onAudioChunk !== 'function') return;
    if (!floatSamples || floatSamples.length === 0) return;

    const maxSamplesPerChunk = 1600; // 100 ms at 16 kHz (3,200 bytes)
    const int16 = float32ToInt16(floatSamples);
    for (let offset = 0; offset < int16.length; offset += maxSamplesPerChunk) {
      const slice = int16.subarray(offset, Math.min(offset + maxSamplesPerChunk, int16.length));
      this.onAudioChunk(slice);
    }
  }

  startTapToTalk() {
    console.log('mode switched (held)');
    console.log('held recording started');
    this.isTapToTalk = true;
    this.isListening = true;
    this.isRecording = true;
    this.speechConfirmed = true;
    this.speechSamples = [];
    this.speechStartTimestamp = Date.now();
    this.lastSpeechTimestamp = this.speechStartTimestamp;
    this.botSpeakingAtSpeechStart = this.botIsSpeaking;
    this.activeSpeechMs = 0;
    this._streamUtteranceActive = this._isStreamingMode();
    console.log(`[VAD ${new Date().toISOString()}] Speech start | botIsSpeaking: ${this.botIsSpeaking}`);
    if (typeof this.onSpeechStart === 'function') {
      this.onSpeechStart();
    }
    if (this._streamUtteranceActive && typeof this.onAudioStreamStart === 'function') {
      this.onAudioStreamStart();
    }
  }

  stopTapToTalk() {
    if (!this.isTapToTalk) return null;
    const durationMs = Date.now() - this.speechStartTimestamp;
    const wasHeld = this.isTapToTalk;
    this.isTapToTalk = false;
    this.isRecording = false;

    if (this.speechSamples.length === 0) {
      console.log('clip dropped (empty samples)');
      console.log(`held recording ended (${durationMs}, 0)`);
      if (this._streamUtteranceActive && typeof this.onAudioStreamCancel === 'function') {
        this.onAudioStreamCancel();
      }
      this._streamUtteranceActive = false;
      this.startListening();
      return null;
    }

    // A held clip with missing or zero duration must not be dropped.
    // Auto VAD minimum speech duration misfire checks do not apply to explicit held recordings.
    const speechDuration = Math.max(0, durationMs);
    const wavBlob = this._finalizeUtterance(speechDuration, wasHeld);
    const byteSize = wavBlob ? wavBlob.size : 0;
    console.log(`held recording ended (${durationMs}, ${byteSize})`);

    // Switch back to auto mode: restart VAD listening
    this.startListening();

    return wavBlob;
  }

  _handleAudioProcess(e) {
    this._handleAudioProcessFrame(e.inputBuffer.getChannelData(0), e.inputBuffer.sampleRate);
  }

  _handleAudioProcessFrame(inputData, nativeSampleRate) {
    if (!this.isListening) return;

    const resampled16k = resampleAudio(inputData, nativeSampleRate, this.sampleRate);
    const rms = computeRMS(resampled16k);
    const now = Date.now();
    const frameDurationMs = Math.round((resampled16k.length / this.sampleRate) * 1000);

    if (typeof this.onRMSUpdate === 'function') {
      this.onRMSUpdate(rms, this.botIsSpeaking ? this.bargeinThreshold : this.speechThreshold);
    }

    // In Tap-To-Talk mode, record everything until manually stopped
    if (this.isTapToTalk) {
      for (let i = 0; i < resampled16k.length; i++) {
        this.speechSamples.push(resampled16k[i]);
      }
      this.activeSpeechMs += frameDurationMs;
      if (this._streamUtteranceActive) {
        this._emitPcmChunks(resampled16k);
      }
      return;
    }

    // Determine active threshold: stricter while bot is speaking
    const activeThreshold = this.botIsSpeaking ? this.bargeinThreshold : this.speechThreshold;
    const isSpeechFrame = rms >= activeThreshold;

    if (!this.isRecording) {
      // Maintain pre-roll buffer when not yet recording
      for (let i = 0; i < resampled16k.length; i++) {
        this.prerollBuffer.push(resampled16k[i]);
      }
      while (this.prerollBuffer.length > this.prerollMaxSamples) {
        this.prerollBuffer.shift();
      }

      if (isSpeechFrame) {
        // Speech onset detected
        this.isRecording = true;
        this.speechConfirmed = false;
        this.speechStartTimestamp = now;
        this.lastSpeechTimestamp = now;
        this.activeSpeechMs = frameDurationMs;
        this.botSpeakingAtSpeechStart = this.botIsSpeaking;
        this._streamUtteranceActive = this._isStreamingMode();

        console.log(`[VAD ${new Date().toISOString()}] Speech start | botIsSpeaking: ${this.botIsSpeaking}`);
        console.log(`[Browser:Audio] ⚡ Speech onset detected: rms=${rms.toFixed(4)} >= thresh=${activeThreshold.toFixed(4)}`);

        // Copy pre-roll samples into active speech buffer
        this.speechSamples = [...this.prerollBuffer];
        for (let i = 0; i < resampled16k.length; i++) {
          this.speechSamples.push(resampled16k[i]);
        }

        if (typeof this.onSpeechStart === 'function') {
          this.onSpeechStart();
        }
        if (this._streamUtteranceActive && typeof this.onAudioStreamStart === 'function') {
          this.onAudioStreamStart();
          this._emitPcmChunks(new Float32Array(this.speechSamples));
        }
      }
    } else {
      // Actively recording an utterance
      for (let i = 0; i < resampled16k.length; i++) {
        this.speechSamples.push(resampled16k[i]);
      }
      if (this._streamUtteranceActive) {
        this._emitPcmChunks(resampled16k);
      }

      // Negative speech threshold determines silence cutoff during ongoing speech (hysteresis)
      const negativeRatio = (this.negativeSpeechThreshold && this.positiveSpeechThreshold)
        ? (this.negativeSpeechThreshold / this.positiveSpeechThreshold)
        : 0.5;
      const speechContinuationThreshold = activeThreshold * Math.min(1.0, Math.max(0.2, negativeRatio));
      const isOngoingSpeechFrame = rms >= speechContinuationThreshold;

      if (isOngoingSpeechFrame) {
        this.lastSpeechTimestamp = now;
        this.activeSpeechMs += frameDurationMs;
      }

      const elapsedSinceStart = now - this.speechStartTimestamp;
      const silenceDuration = now - this.lastSpeechTimestamp;
      // Actual speech duration: elapsed time between first and last detected speech frames
      const actualSpeechDuration = Math.max(this.activeSpeechMs, (this.lastSpeechTimestamp - this.speechStartTimestamp) + frameDurationMs);
      const minRequired = this.botIsSpeaking ? this.bargeinMinMs : this.minUtteranceMs;

      // Confirm sustained speech only when actual speech reaches minRequired
      if (!this.speechConfirmed && actualSpeechDuration >= minRequired) {
        this.speechConfirmed = true;
        console.log(`[VAD ${new Date().toISOString()}] Real speech start | actualSpeech: ${actualSpeechDuration}ms >= min: ${minRequired}ms | botIsSpeaking: ${this.botIsSpeaking}`);
        if (typeof this.onSpeechRealStart === 'function') {
          this.onSpeechRealStart();
        }
      }

      // Hard cap at 25 seconds
      if (elapsedSinceStart >= this.maxUtteranceS * 1000) {
        console.log('Hard utterance cap reached (25s), flushing.');
        if (actualSpeechDuration < this.minUtteranceMs) {
          console.log(`clip dropped (hard cap misfire: ${actualSpeechDuration}ms < ${this.minUtteranceMs}ms)`);
          console.log(`[VAD ${new Date().toISOString()}] Segment dropped (misfire) | speechDuration: ${actualSpeechDuration}ms < min: ${this.minUtteranceMs}ms | botIsSpeaking: ${this.botIsSpeaking}`);
          this._discardUtterance(actualSpeechDuration);
        } else {
          this._finalizeUtterance(actualSpeechDuration);
        }
        return;
      }

      // End of speech after silence duration (redemption window)
      if (silenceDuration >= this.endSilenceMs) {
        if (!this.speechConfirmed || actualSpeechDuration < this.minUtteranceMs) {
          // Misfire: actual speech shorter than minSpeechMs (250 ms) - DROP and DO NOT SEND
          console.log(`clip dropped (misfire: ${actualSpeechDuration}ms < ${this.minUtteranceMs}ms)`);
          console.log(`[VAD ${new Date().toISOString()}] Segment dropped (misfire) | speechDuration: ${actualSpeechDuration}ms < min: ${this.minUtteranceMs}ms | botIsSpeaking: ${this.botIsSpeaking}`);
          this._discardUtterance(actualSpeechDuration);
        } else {
          console.log(`[Browser:Audio] Silence reached: silence=${silenceDuration}ms >= ${this.endSilenceMs}ms, actual speech=${actualSpeechDuration}ms. Finalizing...`);
          this._finalizeUtterance(actualSpeechDuration);
        }
      }
    }
  }

  _discardUtterance(actualSpeechDuration = 0) {
    this.isRecording = false;
    this.speechConfirmed = false;
    this.speechSamples = [];
    this.activeSpeechMs = 0;
    const wasStreaming = this._streamUtteranceActive;
    this._streamUtteranceActive = false;
    if (wasStreaming && typeof this.onAudioStreamCancel === 'function') {
      this.onAudioStreamCancel();
    }
    if (typeof this.onMisfire === 'function') {
      this.onMisfire(actualSpeechDuration);
    }
  }

  _finalizeUtterance(detectedSpeechDuration = null, wasTapToTalk = false) {
    this.isRecording = false;
    this.speechConfirmed = false;

    if (this.speechSamples.length === 0) {
      console.log('clip dropped (empty samples)');
      if (this._streamUtteranceActive && typeof this.onAudioStreamCancel === 'function') {
        this.onAudioStreamCancel();
      }
      this._streamUtteranceActive = false;
      return null;
    }

    const wasStreaming = this._streamUtteranceActive;
    this._streamUtteranceActive = false;
    const floatSamples = new Float32Array(this.speechSamples);
    this.speechSamples = [];
    this.activeSpeechMs = 0;

    const totalClipLengthMs = Math.round((floatSamples.length / this.sampleRate) * 1000);
    // User formula: speech duration (clip length minus pre-roll minus end silence)
    const isHeld = wasTapToTalk || this.isTapToTalk;
    const endSilenceDeduction = isHeld ? 0 : this.endSilenceMs;
    const prerollDeduction = isHeld ? 0 : this.prerollMs;
    const computedSpeechDuration = Math.max(0, totalClipLengthMs - prerollDeduction - endSilenceDeduction);
    const speechDurationMs = computedSpeechDuration > 0
      ? computedSpeechDuration
      : (detectedSpeechDuration !== null && detectedSpeechDuration !== undefined ? detectedSpeechDuration : totalClipLengthMs);

    const botSpeakingWhenStarted = Boolean(this.botSpeakingAtSpeechStart);
    this.lastClipDurationMs = totalClipLengthMs;

    if (wasStreaming && typeof this.onAudioStreamEnd === 'function') {
      console.log('clip sent (streaming PCM)');
      console.log(`[VAD ${new Date().toISOString()}] Stream ended | speech duration: ${speechDurationMs}ms | total clip length: ${totalClipLengthMs}ms | bot was speaking when speech started: ${botSpeakingWhenStarted}`);
      this.onAudioStreamEnd({
        speechDurationMs,
        totalClipLengthMs,
        botSpeakingWhenStarted
      });
      return null;
    }

    console.log('clip sent');
    // Requirement 4: For every clip that IS sent, log:
    // speech duration (clip length minus pre-roll minus end silence), total clip length, and whether the bot was speaking when speech started
    console.log(`[VAD ${new Date().toISOString()}] Clip sent | speech duration: ${speechDurationMs}ms | total clip length: ${totalClipLengthMs}ms | bot was speaking when speech started: ${botSpeakingWhenStarted}`);

    const wavBuffer = encodeWav(floatSamples, this.sampleRate);
    const wavBlob = new Blob([wavBuffer], { type: 'audio/wav' });
    console.log(`[Browser:Audio] 📦 Finalized utterance: ${(floatSamples.length / this.sampleRate).toFixed(2)}s, WAV: ${wavBlob.size} bytes`);

    if (typeof this.onSpeechEnd === 'function') {
      this.onSpeechEnd(wavBlob, {
        speechDurationMs,
        totalClipLengthMs,
        botSpeakingWhenStarted
      });
    }

    return wavBlob;
  }

  destroy() {
    this.stopListening();
    this._frameInterceptor = null;
    if (this.workletNode) {
      this.workletNode.disconnect();
      this.workletNode.port.onmessage = null;
    }
    if (this.processorNode) {
      this.processorNode.disconnect();
      this.processorNode.onaudioprocess = null;
    }
    if (this.sourceNode) {
      this.sourceNode.disconnect();
    }
    if (this.mediaStream) {
      this.mediaStream.getTracks().forEach(track => track.stop());
    }
    if (this.audioContext && this.audioContext.state !== 'closed') {
      this.audioContext.close();
    }
  }
}
