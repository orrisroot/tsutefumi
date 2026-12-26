// Runs in the browser's audio thread, loaded by pcmCapture.ts. It is plain JavaScript because the
// file is served as it is: a separate asset, which the Content-Security-Policy allows, instead of
// an inlined data: URL, which it blocks.

/** Samples sent at a time: about 85 ms at 48 kHz. The browser hands over 128 per call. */
const CHUNK_SAMPLES = 4096;

class PcmCaptureProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.chunk = new Float32Array(CHUNK_SAMPLES);
    this.filled = 0;
  }

  process(inputs) {
    // No channel while the microphone delivers nothing
    const samples = inputs[0]?.[0];
    if (!samples) return true;
    let offset = 0;
    while (offset < samples.length) {
      const count = Math.min(samples.length - offset, CHUNK_SAMPLES - this.filled);
      this.chunk.set(samples.subarray(offset, offset + count), this.filled);
      this.filled += count;
      offset += count;
      if (this.filled === CHUNK_SAMPLES) {
        this.port.postMessage(this.chunk, [this.chunk.buffer]);
        this.chunk = new Float32Array(CHUNK_SAMPLES);
        this.filled = 0;
      }
    }
    return true;
  }
}

registerProcessor("pcm-capture", PcmCaptureProcessor);
