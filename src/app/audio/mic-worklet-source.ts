/**
 * Source of the AudioWorklet that streams the raw mic. It is kept as a string and loaded from a Blob URL, so it
 * needs no bundler support and the same text runs under Vite dev, a build and the headless browser check.
 *
 * Each batch is posted with `firstFrame`: the AudioContext frame of its first sample, taken from
 * `currentFrame` of the `process()` call that delivered that sample (the first call of a batch). If two
 * consecutive calls are not contiguous (the audio thread skipped frames), the batch so far is posted and a new
 * one starts at the new frame, so the main thread sees the jump instead of a silently stitched stream.
 * The worklet processes nothing: no gain, no filter, no resampling.
 */
export const MIC_WORKLET_NAME = "raw-mic-recorder";

export const MIC_WORKLET_SOURCE = `
class RawMicRecorder extends AudioWorkletProcessor {
  constructor(options) {
    super();
    const o = (options && options.processorOptions) || {};
    this.batch = o.batchFrames > 0 ? o.batchFrames : 1024;
    this.buf = new Float32Array(this.batch);
    this.n = 0;
    this.first = 0;
    this.expected = -1;
  }
  post() {
    if (this.n === 0) return;
    const out = this.buf.slice(0, this.n);
    this.port.postMessage({ firstFrame: this.first, samples: out }, [out.buffer]);
    this.n = 0;
  }
  process(inputs) {
    const input = inputs[0];
    const ch = input && input[0];
    if (!ch) { this.post(); this.expected = -1; return true; }
    if (this.n > 0 && currentFrame !== this.expected) this.post();
    let pos = 0;
    while (pos < ch.length) {
      if (this.n === 0) this.first = currentFrame + pos;
      const take = Math.min(this.batch - this.n, ch.length - pos);
      this.buf.set(ch.subarray(pos, pos + take), this.n);
      this.n += take;
      pos += take;
      if (this.n === this.batch) this.post();
    }
    this.expected = currentFrame + ch.length;
    return true;
  }
}
registerProcessor(${JSON.stringify(MIC_WORKLET_NAME)}, RawMicRecorder);
`;
