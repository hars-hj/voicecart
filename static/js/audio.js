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

export class AudioController {
  constructor(options = {}) {
    this.sampleRate = 16000;
    this.speechThreshold = options.speechThreshold ?? 0.02; // RMS threshold
    this.bargeinThreshold = options.bargeinThreshold ?? 0.04;
    this.bargeinMinMs = options.bargeinMinMs ?? 350;
    this.endSilenceMs = options.endSilenceMs ?? 700;
    this.minUtteranceMs = options.minUtteranceMs ?? 250;
    this.prerollMs = options.prerollMs ?? 300;
    this.maxUtteranceS = options.maxUtteranceS ?? 25;

    this.mediaStream = null;
    this.audioContext = null;
    this.sourceNode = null;
    this.processorNode = null;

    this.isListening = false;
    this.isRecording = false; // Actively capturing an utterance
    this.isTapToTalk = false;
    this.botIsSpeaking = false;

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
    this.ambientNoise = 0.01;
  }

  getCalibration() {
    return {
      ambientNoise: this.ambientNoise,
      speechThreshold: this.speechThreshold,
      bargeinThreshold: this.bargeinThreshold,
      bargeinMinMs: this.bargeinMinMs,
      endSilenceMs: this.endSilenceMs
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

    // ScriptProcessor for cross-browser audio frame capture
    // Buffer size 2048 gives ~46 ms chunks at 44.1kHz or ~42 ms chunks at 48kHz
    this.processorNode = this.audioContext.createScriptProcessor(2048, 1, 1);
    this.processorNode.onaudioprocess = (e) => this._handleAudioProcess(e);

    this.sourceNode.connect(this.processorNode);
    // Connecting to destination is required in some browsers to pump audio
    // Connect via a zero-gain node to prevent microphone feedback
    const silentGain = this.audioContext.createGain();
    silentGain.gain.value = 0;
    this.processorNode.connect(silentGain);
    silentGain.connect(this.audioContext.destination);

    return true;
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
      const calibrator = (e) => {
        const input = e.inputBuffer.getChannelData(0);
        totalRms += computeRMS(input);
        count++;

        if (Date.now() - start >= durationMs) {
          const avgNoise = count > 0 ? totalRms / count : 0.01;
          this.ambientNoise = avgNoise;
          // Set threshold to 2.5x ambient noise, capped between 0.015 and 0.08
          this.speechThreshold = Math.max(0.015, Math.min(0.08, avgNoise * 2.5));
          this.bargeinThreshold = this.speechThreshold * 1.5;
          console.log(`Calibrated noise floor: avg=${avgNoise.toFixed(4)}, threshold=${this.speechThreshold.toFixed(4)}, bargein=${this.bargeinThreshold.toFixed(4)}`);
          if (typeof this.onAmbientCalibrated === 'function') {
            this.onAmbientCalibrated(this.getCalibration());
          }
          resolve(this.speechThreshold);
        }
      };

      const originalHandler = this.processorNode.onaudioprocess;
      this.processorNode.onaudioprocess = (e) => {
        calibrator(e);
        if (Date.now() - start >= durationMs) {
          this.processorNode.onaudioprocess = originalHandler;
        }
      };
    });
  }

  setBotSpeaking(isSpeaking) {
    this.botIsSpeaking = Boolean(isSpeaking);
  }

  startListening() {
    this.isListening = true;
    this.isRecording = false;
    this.speechConfirmed = false;
    this.speechSamples = [];
    this.prerollBuffer = [];
  }

  stopListening() {
    this.isListening = false;
    this.isRecording = false;
    this.speechConfirmed = false;
    this.speechSamples = [];
  }

  startTapToTalk() {
    this.isTapToTalk = true;
    this.isListening = true;
    this.isRecording = true;
    this.speechConfirmed = true;
    this.speechSamples = [];
    this.speechStartTimestamp = Date.now();
    if (typeof this.onSpeechStart === 'function') {
      this.onSpeechStart();
    }
  }

  stopTapToTalk() {
    if (!this.isTapToTalk) return null;
    this.isTapToTalk = false;
    this.isListening = false;
    this.isRecording = false;
    return this._finalizeUtterance();
  }

  _handleAudioProcess(e) {
    if (!this.isListening) return;

    const inputData = e.inputBuffer.getChannelData(0);
    const nativeSampleRate = e.inputBuffer.sampleRate;
    const resampled16k = resampleAudio(inputData, nativeSampleRate, this.sampleRate);
    const rms = computeRMS(resampled16k);
    const now = Date.now();

    if (typeof this.onRMSUpdate === 'function') {
      this.onRMSUpdate(rms, this.botIsSpeaking ? this.bargeinThreshold : this.speechThreshold);
    }

    // In Tap-To-Talk mode, record everything until manually stopped
    if (this.isTapToTalk) {
      for (let i = 0; i < resampled16k.length; i++) {
        this.speechSamples.push(resampled16k[i]);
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

        // Copy pre-roll samples into active speech buffer
        this.speechSamples = [...this.prerollBuffer];
        for (let i = 0; i < resampled16k.length; i++) {
          this.speechSamples.push(resampled16k[i]);
        }

        if (typeof this.onSpeechStart === 'function') {
          this.onSpeechStart();
        }
      }
    } else {
      // Actively recording an utterance
      for (let i = 0; i < resampled16k.length; i++) {
        this.speechSamples.push(resampled16k[i]);
      }

      if (isSpeechFrame) {
        this.lastSpeechTimestamp = now;
      }

      const speechDuration = now - this.speechStartTimestamp;
      const silenceDuration = now - this.lastSpeechTimestamp;
      const minRequired = this.botIsSpeaking ? this.bargeinMinMs : this.minUtteranceMs;

      // Confirm sustained speech after minRequired (250 ms silent, 350 ms speaking)
      if (!this.speechConfirmed && speechDuration >= minRequired) {
        this.speechConfirmed = true;
        if (typeof this.onSpeechRealStart === 'function') {
          this.onSpeechRealStart();
        }
      }

      // Hard cap at 25 seconds
      if (speechDuration >= this.maxUtteranceS * 1000) {
        console.log('Hard utterance cap reached (25s), flushing.');
        this._finalizeUtterance();
        return;
      }

      // End of speech after silence duration
      if (silenceDuration >= this.endSilenceMs) {
        if (!this.speechConfirmed || speechDuration < this.minUtteranceMs) {
          // Misfire: shorter than 250 ms
          this.isRecording = false;
          this.speechConfirmed = false;
          this.speechSamples = [];
          if (typeof this.onMisfire === 'function') {
            this.onMisfire();
          }
        } else {
          this._finalizeUtterance();
        }
      }
    }
  }

  _finalizeUtterance() {
    this.isRecording = false;
    this.speechConfirmed = false;

    if (this.speechSamples.length === 0) return null;

    const floatSamples = new Float32Array(this.speechSamples);
    this.speechSamples = [];

    const wavBuffer = encodeWav(floatSamples, this.sampleRate);
    const wavBlob = new Blob([wavBuffer], { type: 'audio/wav' });

    if (typeof this.onSpeechEnd === 'function') {
      this.onSpeechEnd(wavBlob);
    }

    return wavBlob;
  }

  destroy() {
    this.stopListening();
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
