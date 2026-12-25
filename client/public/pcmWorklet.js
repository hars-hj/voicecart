// client/public/pcmWorklet.js
// Lightweight AudioWorkletProcessor forwarding mono Float32 frames to the main thread.

class PcmCaptureProcessor extends AudioWorkletProcessor {
  process(inputs) {
    const input = inputs[0];
    if (input && input[0] && input[0].length > 0) {
      // Copy frame so the underlying buffer can be reused safely by the audio thread.
      this.port.postMessage(new Float32Array(input[0]));
    }
    return true;
  }
}

registerProcessor('pcm-capture-processor', PcmCaptureProcessor);
