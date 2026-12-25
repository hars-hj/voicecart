// client/src/services/audioEngine.ts
// 16 kHz mono PCM capture, AudioWorklet (/pcmWorklet.js) with ScriptProcessorNode fallback,
// RMS VAD, noise floor calibration, and explicit 'live' vs 'hold' input modes.
// Runs strictly outside React render cycles.

import type { VadConfig, VoiceInputMode } from '../types/protocol';

export interface SpeechEndMeta {
  speechDurationMs: number;
  totalClipLengthMs: number;
  botSpeakingWhenStarted: boolean;
}

export interface AudioCalibration {
  ambientNoise: number;
  speechThreshold: number;
  positiveSpeechThreshold: number;
  bargeinThreshold: number;
  bargeinMinMs: number;
  endSilenceMs: number;
  negativeSpeechThreshold: number;
  minUtteranceMs: number;
  minSpeechMs: number;
  minSpeechFrames: number;
  prerollMs: number;
}

export interface AudioEngineCallbacks {
  onSpeechStart?: () => void;
  onSpeechRealStart?: () => void;
  onSpeechEnd?: (wavBlob: Blob, meta: SpeechEndMeta) => void;
  onMisfire?: (durationMs: number) => void;
  onAmbientCalibrated?: (cal: AudioCalibration) => void;
  onRMSUpdate?: (rms: number, threshold: number) => void;
  shouldStream?: () => boolean;
  onAudioStreamStart?: () => void;
  onAudioChunk?: (chunk: Int16Array) => void;
  onAudioStreamEnd?: (meta: SpeechEndMeta) => void;
  onAudioStreamCancel?: () => void;
}

export type AudioEngineOptions = Partial<VadConfig> & AudioEngineCallbacks;

export const DEFAULT_VAD_CONFIG: VadConfig = {
  endSilenceMs: 1100,
  negativeSpeechThreshold: 0.3,
  prerollMs: 400,
  redemptionFrames: 35,
  preSpeechPadFrames: 13,
  speechThreshold: 0.02, // RMS threshold
  positiveSpeechThreshold: 0.6,
  bargeinThreshold: 0.04, // RMS threshold
  bargeinMinMs: 350,
  minSpeechFrames: 8,
  minSpeechMs: 250,
  minUtteranceMs: 250,
  maxUtteranceS: 25,
  duckVolume: 0.2
};

export function encodeWav(samples: Float32Array, sampleRate = 16000): ArrayBuffer {
  const numChannels = 1;
  const bytesPerSample = 2;
  const blockAlign = numChannels * bytesPerSample;
  const byteRate = sampleRate * blockAlign;
  const dataSize = samples.length * bytesPerSample;
  const buffer = new ArrayBuffer(44 + dataSize);
  const view = new DataView(buffer);

  const writeString = (offset: number, value: string) => {
    for (let i = 0; i < value.length; i++) {
      view.setUint8(offset + i, value.charCodeAt(i));
    }
  };

  writeString(0, 'RIFF');
  view.setUint32(4, 36 + dataSize, true);
  writeString(8, 'WAVE');

  writeString(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, numChannels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, byteRate, true);
  view.setUint16(32, blockAlign, true);
  view.setUint16(34, 16, true);

  writeString(36, 'data');
  view.setUint32(40, dataSize, true);

  let offset = 44;
  for (let i = 0; i < samples.length; i++, offset += 2) {
    const s = Math.max(-1, Math.min(1, samples[i]));
    const intSample = s < 0 ? s * 0x8000 : s * 0x7fff;
    view.setInt16(offset, intSample, true);
  }

  return buffer;
}

export function resampleAudio(
  input: Float32Array,
  inRate: number,
  outRate = 16000
): Float32Array {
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

export function float32ToInt16(samples: Float32Array): Int16Array {
  const int16 = new Int16Array(samples.length);
  for (let i = 0; i < samples.length; i++) {
    const s = Math.max(-1, Math.min(1, samples[i]));
    int16[i] = s < 0 ? s * 0x8000 : s * 0x7fff;
  }
  return int16;
}

export function computeRMS(buffer: Float32Array): number {
  let sum = 0;
  for (let i = 0; i < buffer.length; i++) {
    sum += buffer[i] * buffer[i];
  }
  return Math.sqrt(sum / (buffer.length || 1));
}

const MAX_PCM_SAMPLES_PER_CHUNK = 1600; // 100 ms at 16 kHz = 3,200 bytes

export class AudioEngine {
  public readonly sampleRate = 16000;
  public speechThreshold: number;
  public positiveSpeechThreshold: number;
  public bargeinThreshold: number;
  public bargeinMinMs: number;
  public endSilenceMs: number;
  public negativeSpeechThreshold: number;
  public minUtteranceMs: number;
  public minSpeechMs: number;
  public minSpeechFrames: number;
  public prerollMs: number;
  public maxUtteranceS: number;

  public ambientNoise = 0.01;
  public captureMode: 'worklet' | 'script-processor' | 'none' = 'none';

  private inputMode: VoiceInputMode = 'live';
  private isMuted = false;
  private isInitialized = false;
  private isListening = false;
  private isRecording = false;
  private isHoldActive = false;
  private botIsSpeaking = false;
  private botSpeakingAtSpeechStart = false;
  private speechConfirmed = false;
  private activeSpeechMs = 0;
  private streamUtteranceActive = false;

  private mediaStream: MediaStream | null = null;
  private audioContext: AudioContext | null = null;
  private sourceNode: MediaStreamAudioSourceNode | null = null;
  private workletNode: AudioWorkletNode | null = null;
  private processorNode: ScriptProcessorNode | null = null;
  private silentGainNode: GainNode | null = null;
  private frameInterceptor: ((input: Float32Array) => void) | null = null;

  private prerollBuffer: number[] = [];
  private prerollMaxSamples: number;
  private speechSamples: number[] = [];
  private speechStartTimestamp = 0;
  private lastSpeechTimestamp = 0;

  private readonly callbacks: AudioEngineCallbacks;

  constructor(options: AudioEngineOptions = {}) {
    const cfg: VadConfig = { ...DEFAULT_VAD_CONFIG, ...options };
    this.speechThreshold = cfg.speechThreshold;
    this.positiveSpeechThreshold = cfg.positiveSpeechThreshold;
    this.bargeinThreshold = cfg.bargeinThreshold;
    this.bargeinMinMs = cfg.bargeinMinMs;
    this.endSilenceMs = cfg.endSilenceMs;
    this.negativeSpeechThreshold = cfg.negativeSpeechThreshold;
    this.minUtteranceMs = cfg.minUtteranceMs;
    this.minSpeechMs = cfg.minSpeechMs;
    this.minSpeechFrames = cfg.minSpeechFrames;
    this.prerollMs = cfg.prerollMs;
    this.maxUtteranceS = cfg.maxUtteranceS;
    this.prerollMaxSamples = Math.round((this.sampleRate * this.prerollMs) / 1000);

    this.callbacks = {
      onSpeechStart: options.onSpeechStart,
      onSpeechRealStart: options.onSpeechRealStart,
      onSpeechEnd: options.onSpeechEnd,
      onMisfire: options.onMisfire,
      onAmbientCalibrated: options.onAmbientCalibrated,
      onRMSUpdate: options.onRMSUpdate,
      shouldStream: options.shouldStream,
      onAudioStreamStart: options.onAudioStreamStart,
      onAudioChunk: options.onAudioChunk,
      onAudioStreamEnd: options.onAudioStreamEnd,
      onAudioStreamCancel: options.onAudioStreamCancel
    };
  }

  public getCalibration(): AudioCalibration {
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

  public isReady(): boolean {
    return this.isInitialized && Boolean(this.audioContext);
  }

  public isUserSpeaking(): boolean {
    return this.isRecording || this.isHoldActive;
  }

  public getInputMode(): VoiceInputMode {
    return this.inputMode;
  }

  public applyServerVadConfig(vad: Partial<VadConfig>): void {
    if (typeof vad.endSilenceMs === 'number' && vad.endSilenceMs > 0) {
      this.endSilenceMs = vad.endSilenceMs;
    }
    if (typeof vad.prerollMs === 'number' && vad.prerollMs > 0) {
      this.prerollMs = vad.prerollMs;
      this.prerollMaxSamples = Math.round((this.sampleRate * this.prerollMs) / 1000);
    }
    if (typeof vad.bargeinMinMs === 'number' && vad.bargeinMinMs >= 0) {
      this.bargeinMinMs = vad.bargeinMinMs;
    }
    if (typeof vad.negativeSpeechThreshold === 'number' && vad.negativeSpeechThreshold > 0) {
      this.negativeSpeechThreshold = vad.negativeSpeechThreshold;
    }
    // Backend /api/config ships Silero probability thresholds (0.6/0.8), not RMS values.
    // Only apply RMS thresholds when values are in a plausible RMS range (< 0.25).
    if (
      typeof vad.speechThreshold === 'number' &&
      vad.speechThreshold > 0 &&
      vad.speechThreshold < 0.25
    ) {
      this.speechThreshold = vad.speechThreshold;
    }
    if (
      typeof vad.bargeinThreshold === 'number' &&
      vad.bargeinThreshold > 0 &&
      vad.bargeinThreshold < 0.25
    ) {
      this.bargeinThreshold = vad.bargeinThreshold;
    }
  }

  public async init(): Promise<boolean> {
    if (this.isInitialized && this.audioContext) {
      if (this.audioContext.state === 'suspended') {
        await this.audioContext.resume();
      }
      return true;
    }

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

    const AudioContextClass =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    this.audioContext = new AudioContextClass();
    if (this.audioContext.state === 'suspended') {
      await this.audioContext.resume();
    }

    this.sourceNode = this.audioContext.createMediaStreamSource(this.mediaStream);
    this.silentGainNode = this.audioContext.createGain();
    this.silentGainNode.gain.value = 0;

    let workletReady = false;
    if (this.audioContext.audioWorklet && typeof AudioWorkletNode !== 'undefined') {
      try {
        await this.audioContext.audioWorklet.addModule('/pcmWorklet.js');
        this.workletNode = new AudioWorkletNode(this.audioContext, 'pcm-capture-processor');
        this.workletNode.port.onmessage = (event: MessageEvent<Float32Array>) => {
          const frame = event.data;
          if (frame && frame.length > 0 && this.audioContext) {
            this.dispatchFrame(frame, this.audioContext.sampleRate);
          }
        };
        this.sourceNode.connect(this.workletNode);
        this.workletNode.connect(this.silentGainNode);
        this.silentGainNode.connect(this.audioContext.destination);
        this.captureMode = 'worklet';
        workletReady = true;
      } catch (err) {
        console.warn(
          '[VoiceCart:Audio] AudioWorklet unavailable, falling back to ScriptProcessorNode:',
          err instanceof Error ? err.message : err
        );
      }
    }

    if (!workletReady) {
      this.processorNode = this.audioContext.createScriptProcessor(2048, 1, 1);
      this.processorNode.onaudioprocess = (event: AudioProcessingEvent) => {
        this.dispatchFrame(
          event.inputBuffer.getChannelData(0),
          event.inputBuffer.sampleRate
        );
      };
      this.sourceNode.connect(this.processorNode);
      this.processorNode.connect(this.silentGainNode);
      this.silentGainNode.connect(this.audioContext.destination);
      this.captureMode = 'script-processor';
    }

    this.isInitialized = true;
    return true;
  }

  private dispatchFrame(inputData: Float32Array, nativeSampleRate: number): void {
    if (this.frameInterceptor) {
      this.frameInterceptor(inputData);
    }
    this.handleAudioFrame(inputData, nativeSampleRate);
  }

  public async calibrateNoiseFloor(durationMs = 1500): Promise<number> {
    if (!this.audioContext) return this.speechThreshold;

    let totalRms = 0;
    let count = 0;
    const start = Date.now();

    return new Promise<number>((resolve) => {
      this.frameInterceptor = (input) => {
        totalRms += computeRMS(input);
        count += 1;

        if (Date.now() - start >= durationMs) {
          this.frameInterceptor = null;
          const avgNoise = count > 0 ? totalRms / count : 0.01;
          this.ambientNoise = avgNoise;
          this.speechThreshold = Math.max(0.015, Math.min(0.08, avgNoise * 2.5));
          this.bargeinThreshold = Math.max(0.08, this.speechThreshold * 2.5);
          this.callbacks.onAmbientCalibrated?.(this.getCalibration());
          resolve(this.speechThreshold);
        }
      };
    });
  }

  public setBotSpeaking(isSpeaking: boolean): void {
    this.botIsSpeaking = Boolean(isSpeaking);
  }

  public setInputMode(mode: VoiceInputMode): void {
    if (this.inputMode === mode) return;
    this.inputMode = mode;

    // If leaving 'live' while auto-VAD had an active clip open, cancel it cleanly.
    if (mode === 'hold' && this.isRecording && !this.isHoldActive) {
      this.discardUtterance(0);
    }
    this.prerollBuffer = [];
  }

  public setMuted(muted: boolean): void {
    this.isMuted = Boolean(muted);
    if (this.mediaStream) {
      for (const track of this.mediaStream.getAudioTracks()) {
        track.enabled = !this.isMuted;
      }
    }
    if (this.isMuted && (this.isRecording || this.isHoldActive)) {
      this.isHoldActive = false;
      this.discardUtterance(0);
    }
  }

  public startListening(): void {
    this.isListening = true;
    this.isRecording = false;
    this.speechConfirmed = false;
    this.speechSamples = [];
    this.prerollBuffer = [];
  }

  public stopListening(): void {
    this.isListening = false;
    this.isRecording = false;
    this.isHoldActive = false;
    this.speechConfirmed = false;
    this.speechSamples = [];
    if (this.streamUtteranceActive) {
      this.streamUtteranceActive = false;
      this.callbacks.onAudioStreamCancel?.();
    }
  }

  public startHoldToTalk(): void {
    if (!this.isInitialized || this.isMuted) return;
    if (this.isHoldActive) return;

    // Cancel any background live-VAD capture before starting explicit hold capture.
    if (this.isRecording && !this.isHoldActive) {
      this.discardUtterance(0);
    }

    this.isHoldActive = true;
    this.isListening = true;
    this.isRecording = true;
    this.speechConfirmed = true;
    this.speechSamples = [];
    this.speechStartTimestamp = Date.now();
    this.lastSpeechTimestamp = this.speechStartTimestamp;
    this.botSpeakingAtSpeechStart = this.botIsSpeaking;
    this.activeSpeechMs = 0;
    this.streamUtteranceActive = this.isStreamingMode();

    this.callbacks.onSpeechStart?.();
    if (this.streamUtteranceActive) {
      this.callbacks.onAudioStreamStart?.();
    }
  }

  public stopHoldToTalk(): Blob | null {
    if (!this.isHoldActive) return null;
    const durationMs = Date.now() - this.speechStartTimestamp;
    this.isHoldActive = false;
    this.isRecording = false;

    if (this.speechSamples.length === 0) {
      if (this.streamUtteranceActive) {
        this.callbacks.onAudioStreamCancel?.();
      }
      this.streamUtteranceActive = false;
      return null;
    }

    return this.finalizeUtterance(Math.max(0, durationMs), true);
  }

  private isStreamingMode(): boolean {
    return Boolean(this.callbacks.shouldStream?.());
  }

  private emitPcmChunks(floatSamples: Float32Array): void {
    if (!this.streamUtteranceActive || !this.callbacks.onAudioChunk) return;
    if (floatSamples.length === 0) return;

    const int16 = float32ToInt16(floatSamples);
    for (let offset = 0; offset < int16.length; offset += MAX_PCM_SAMPLES_PER_CHUNK) {
      const slice = int16.subarray(
        offset,
        Math.min(offset + MAX_PCM_SAMPLES_PER_CHUNK, int16.length)
      );
      this.callbacks.onAudioChunk(slice);
    }
  }

  private handleAudioFrame(inputData: Float32Array, nativeSampleRate: number): void {
    if (!this.isListening || this.isMuted) return;

    const resampled16k = resampleAudio(inputData, nativeSampleRate, this.sampleRate);
    const rms = computeRMS(resampled16k);
    const activeThreshold = this.botIsSpeaking ? this.bargeinThreshold : this.speechThreshold;
    this.callbacks.onRMSUpdate?.(rms, activeThreshold);

    const now = Date.now();
    const frameDurationMs = Math.round((resampled16k.length / this.sampleRate) * 1000);

    // Explicit hold-to-talk captures everything until stopHoldToTalk().
    if (this.isHoldActive) {
      for (let i = 0; i < resampled16k.length; i++) {
        this.speechSamples.push(resampled16k[i]);
      }
      this.activeSpeechMs += frameDurationMs;
      if (this.streamUtteranceActive) {
        this.emitPcmChunks(resampled16k);
      }
      return;
    }

    // In 'hold' mode, bypass continuous RMS VAD auto-triggers completely.
    if (this.inputMode === 'hold') {
      return;
    }

    const isSpeechFrame = rms >= activeThreshold;

    if (!this.isRecording) {
      for (let i = 0; i < resampled16k.length; i++) {
        this.prerollBuffer.push(resampled16k[i]);
      }
      while (this.prerollBuffer.length > this.prerollMaxSamples) {
        this.prerollBuffer.shift();
      }

      if (isSpeechFrame) {
        this.isRecording = true;
        this.speechConfirmed = false;
        this.speechStartTimestamp = now;
        this.lastSpeechTimestamp = now;
        this.activeSpeechMs = frameDurationMs;
        this.botSpeakingAtSpeechStart = this.botIsSpeaking;
        this.streamUtteranceActive = this.isStreamingMode();

        this.speechSamples = [...this.prerollBuffer];
        for (let i = 0; i < resampled16k.length; i++) {
          this.speechSamples.push(resampled16k[i]);
        }

        this.callbacks.onSpeechStart?.();
        if (this.streamUtteranceActive) {
          this.callbacks.onAudioStreamStart?.();
          this.emitPcmChunks(new Float32Array(this.speechSamples));
        }
      }
      return;
    }

    for (let i = 0; i < resampled16k.length; i++) {
      this.speechSamples.push(resampled16k[i]);
    }
    if (this.streamUtteranceActive) {
      this.emitPcmChunks(resampled16k);
    }

    const negativeRatio =
      this.negativeSpeechThreshold && this.positiveSpeechThreshold
        ? this.negativeSpeechThreshold / this.positiveSpeechThreshold
        : 0.5;
    const continuationThreshold =
      activeThreshold * Math.min(1.0, Math.max(0.2, negativeRatio));

    if (rms >= continuationThreshold) {
      this.lastSpeechTimestamp = now;
      this.activeSpeechMs += frameDurationMs;
    }

    const elapsedSinceStart = now - this.speechStartTimestamp;
    const silenceDuration = now - this.lastSpeechTimestamp;
    const actualSpeechDuration = Math.max(
      this.activeSpeechMs,
      this.lastSpeechTimestamp - this.speechStartTimestamp + frameDurationMs
    );
    const minRequired = this.botIsSpeaking ? this.bargeinMinMs : this.minUtteranceMs;

    if (!this.speechConfirmed && actualSpeechDuration >= minRequired) {
      this.speechConfirmed = true;
      this.callbacks.onSpeechRealStart?.();
    }

    if (elapsedSinceStart >= this.maxUtteranceS * 1000) {
      if (actualSpeechDuration < this.minUtteranceMs) {
        this.discardUtterance(actualSpeechDuration);
      } else {
        this.finalizeUtterance(actualSpeechDuration, false);
      }
      return;
    }

    if (silenceDuration >= this.endSilenceMs) {
      if (!this.speechConfirmed || actualSpeechDuration < this.minUtteranceMs) {
        this.discardUtterance(actualSpeechDuration);
      } else {
        this.finalizeUtterance(actualSpeechDuration, false);
      }
    }
  }

  private discardUtterance(actualSpeechDuration: number): void {
    this.isRecording = false;
    this.speechConfirmed = false;
    this.speechSamples = [];
    this.activeSpeechMs = 0;
    const wasStreaming = this.streamUtteranceActive;
    this.streamUtteranceActive = false;
    if (wasStreaming) {
      this.callbacks.onAudioStreamCancel?.();
    }
    this.callbacks.onMisfire?.(actualSpeechDuration);
  }

  private finalizeUtterance(
    detectedSpeechDuration: number | null,
    wasHeld: boolean
  ): Blob | null {
    this.isRecording = false;
    this.speechConfirmed = false;

    if (this.speechSamples.length === 0) {
      if (this.streamUtteranceActive) {
        this.callbacks.onAudioStreamCancel?.();
      }
      this.streamUtteranceActive = false;
      return null;
    }

    const wasStreaming = this.streamUtteranceActive;
    this.streamUtteranceActive = false;
    const floatSamples = new Float32Array(this.speechSamples);
    this.speechSamples = [];
    this.activeSpeechMs = 0;

    const totalClipLengthMs = Math.round((floatSamples.length / this.sampleRate) * 1000);
    const endSilenceDeduction = wasHeld ? 0 : this.endSilenceMs;
    const prerollDeduction = wasHeld ? 0 : this.prerollMs;
    const computedSpeechDuration = Math.max(
      0,
      totalClipLengthMs - prerollDeduction - endSilenceDeduction
    );
    const speechDurationMs =
      computedSpeechDuration > 0
        ? computedSpeechDuration
        : detectedSpeechDuration ?? totalClipLengthMs;

    const meta: SpeechEndMeta = {
      speechDurationMs,
      totalClipLengthMs,
      botSpeakingWhenStarted: Boolean(this.botSpeakingAtSpeechStart)
    };

    if (wasStreaming) {
      this.callbacks.onAudioStreamEnd?.(meta);
      return null;
    }

    const wavBuffer = encodeWav(floatSamples, this.sampleRate);
    const wavBlob = new Blob([wavBuffer], { type: 'audio/wav' });
    this.callbacks.onSpeechEnd?.(wavBlob, meta);
    return wavBlob;
  }

  public destroy(): void {
    this.stopListening();
    this.frameInterceptor = null;
    this.isInitialized = false;
    this.captureMode = 'none';

    if (this.workletNode) {
      this.workletNode.disconnect();
      this.workletNode.port.onmessage = null;
      this.workletNode = null;
    }
    if (this.processorNode) {
      this.processorNode.disconnect();
      this.processorNode.onaudioprocess = null;
      this.processorNode = null;
    }
    if (this.silentGainNode) {
      this.silentGainNode.disconnect();
      this.silentGainNode = null;
    }
    if (this.sourceNode) {
      this.sourceNode.disconnect();
      this.sourceNode = null;
    }
    if (this.mediaStream) {
      for (const track of this.mediaStream.getTracks()) {
        track.stop();
      }
      this.mediaStream = null;
    }
    if (this.audioContext && this.audioContext.state !== 'closed') {
      void this.audioContext.close();
      this.audioContext = null;
    }
  }
}
