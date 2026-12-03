import { describe, expect, it } from "vitest";
import { biquadFilter, filtfilt, highpassCoeffs, lowpassCoeffs } from "./biquad";
import { median, rectifiedEnvelope } from "./envelope";
import { onsetInWindow } from "./onset";
import { detectClaps } from "./clap-detector";
import { onsetStats } from "./stats";
import { DEFAULT_AUDIO_DSP_PARAMS } from "../params";
import { addClap, addNoise, addToneBurst, msToFrames } from "../test-signals";

const SR = 48000;
const OPTS = { fraction: 0.2, minPeakOverFloor: 0, minPeak: 0 };

function rmsOf(x: ArrayLike<number>, from: number, to: number): number {
  let s = 0;
  for (let i = from; i < to; i++) s += x[i] * x[i];
  return Math.sqrt(s / (to - from));
}

function sine(freq: number, n: number): Float32Array {
  const x = new Float32Array(n);
  for (let i = 0; i < n; i++) x[i] = Math.sin((2 * Math.PI * freq * i) / SR);
  return x;
}

describe("biquad filters", () => {
  it("high-pass removes a 100 Hz buzz and keeps a 3 kHz tone", () => {
    const hp = highpassCoeffs(800, SR);
    const low = filtfilt(sine(100, SR), hp);
    const high = filtfilt(sine(3000, SR), hp);
    expect(rmsOf(low, SR / 4, (3 * SR) / 4)).toBeLessThan(0.01);
    expect(rmsOf(high, SR / 4, (3 * SR) / 4)).toBeGreaterThan(0.69);
  });

  it("low-pass keeps 100 Hz and removes 3 kHz", () => {
    const lp = lowpassCoeffs(300, SR);
    expect(rmsOf(filtfilt(sine(100, SR), lp), SR / 4, (3 * SR) / 4)).toBeGreaterThan(0.65);
    expect(rmsOf(filtfilt(sine(3000, SR), lp), SR / 4, (3 * SR) / 4)).toBeLessThan(0.001);
  });

  it("zero-phase filtering does not move an impulse; a causal filter does", () => {
    const x = new Float32Array(4096);
    x[2000] = 1;
    const argmax = (y: ArrayLike<number>) => {
      let m = 0;
      for (let i = 0; i < y.length; i++) if (Math.abs(y[i]) > Math.abs(y[m])) m = i;
      return m;
    };
    expect(argmax(filtfilt(x, lowpassCoeffs(300, SR)))).toBe(2000);
    expect(argmax(biquadFilter(x, lowpassCoeffs(300, SR)))).toBeGreaterThan(2000);
  });

  it("rejects a cutoff at or above Nyquist", () => {
    expect(() => highpassCoeffs(SR / 2, SR)).toThrow(RangeError);
  });
});

describe("envelope", () => {
  it("window 1 is plain |x|", () => {
    expect(Array.from(rectifiedEnvelope([-1, 2, -3], 1))).toEqual([1, 2, 3]);
  });
  it("median of odd and even lengths", () => {
    expect(median([3, 1, 2])).toBe(2);
    expect(median([4, 1, 2, 3])).toBe(2.5);
  });
});

describe("onset by fraction of peak", () => {
  it("finds a step onset to the exact sample with no smoothing", () => {
    for (const n0 of [1000, 1001, 2345]) {
      const x = new Float32Array(6000);
      x.fill(1, n0, n0 + 400);
      const env = rectifiedEnvelope(x, 1);
      expect(onsetInWindow(env, 500, 5000, OPTS)?.onset).toBe(n0);
    }
  });

  it("with a smoothing window the onset moves earlier by a predictable amount (to the sample)", () => {
    const w = 24;
    const n0 = 3000;
    const x = new Float32Array(8000);
    x.fill(1, n0, n0 + 1000);
    const env = rectifiedEnvelope(x, w);
    // centred window: [i - 11, i + 12]; env >= 0.2 needs 5 of 24 samples past n0 => i + 12 - n0 + 1 >= 5.
    expect(onsetInWindow(env, 1000, 7000, OPTS)?.onset).toBe(n0 - 8);
  });

  it("finds the onset of a real click (2 ms attack) within 0.5 ms of the analytic 20 percent point", () => {
    const n0 = msToFrames(120, SR);
    const x = new Float32Array(SR);
    addToneBurst(x, SR, n0, { freq: 1000, amp: 0.8, attackMs: 2, lengthMs: 40 });
    const env = rectifiedEnvelope(filtfilt(x, highpassCoeffs(500, SR)), msToFrames(DEFAULT_AUDIO_DSP_PARAMS.envelopeWindowMs, SR));
    const res = onsetInWindow(env, n0 - 3000, n0 + 6000, OPTS)!;
    const truth = n0 + 0.2 * msToFrames(2, SR);
    expect(Math.abs(res.onset - truth)).toBeLessThan(msToFrames(0.5, SR));
  });

  it("stays within 0.5 ms with masking-level noise under the pulse (20 seeds)", () => {
    const n0 = msToFrames(120, SR);
    for (let seed = 1; seed <= 20; seed++) {
      const x = new Float32Array(SR / 2);
      addToneBurst(x, SR, n0, { freq: 1000, amp: 0.8, attackMs: 2, lengthMs: 40 });
      addNoise(x, 0.03, seed);
      const env = rectifiedEnvelope(filtfilt(x, highpassCoeffs(500, SR)), msToFrames(0.5, SR));
      const res = onsetInWindow(env, n0 - 3000, n0 + 6000, { ...OPTS, minPeakOverFloor: 5 })!;
      expect(Math.abs(res.onset - (n0 + 0.2 * msToFrames(2, SR)))).toBeLessThan(msToFrames(0.5, SR));
    }
  });

  it("returns null for a window of noise only", () => {
    const x = new Float32Array(SR / 2);
    addNoise(x, 0.03, 5);
    const env = rectifiedEnvelope(x, 24);
    expect(onsetInWindow(env, 0, x.length, { fraction: 0.2, minPeakOverFloor: 5, minPeak: 0 })).toBeNull();
  });

  it("close double pulse: the first crossing wins when the first pulse is at least 20 percent of the peak, else the big one", () => {
    const mk = (smallAmp: number) => {
      const x = new Float32Array(SR);
      addToneBurst(x, SR, 10000, { freq: 1000, amp: smallAmp, attackMs: 2, lengthMs: 20 });
      addToneBurst(x, SR, 10000 + msToFrames(30, SR), { freq: 1000, amp: 0.8, attackMs: 2, lengthMs: 20 });
      return rectifiedEnvelope(x, 24);
    };
    const first = onsetInWindow(mk(0.4), 5000, 30000, OPTS)!;
    expect(first.onset).toBeLessThan(10000 + msToFrames(5, SR));
    const second = onsetInWindow(mk(0.05), 5000, 30000, OPTS)!;
    expect(second.onset).toBeGreaterThan(10000 + msToFrames(30, SR) - 100);
  });
});

describe("clap detector", () => {
  const P = DEFAULT_AUDIO_DSP_PARAMS;
  const detect = (x: Float32Array, firstFrame = 0) => detectClaps({ samples: x, sampleRate: SR, firstFrame, onsetFraction: 0.2, params: P });

  it("finds every clap in masking noise and puts onsets near the true start", () => {
    const x = new Float32Array(SR * 6);
    const truth = [0.5, 1.25, 2.0, 2.75, 3.5, 4.25, 5.0].map((s) => msToFrames(s * 1000, SR));
    truth.forEach((at, i) => addClap(x, SR, at, 0.5, 100 + i));
    addNoise(x, 0.03, 9);
    const claps = detect(x);
    expect(claps.length).toBe(truth.length);
    claps.forEach((c, i) => {
      expect(c.onset_frame).toBeLessThanOrEqual(c.peak_frame);
      expect(Math.abs(c.onset_frame - truth[i])).toBeLessThan(msToFrames(1.5, SR));
    });
  });

  it("adds firstFrame so results are context frames", () => {
    const x = new Float32Array(SR);
    addClap(x, SR, 20000, 0.5, 1);
    const [c] = detect(x, 1_000_000);
    expect(c.onset_frame).toBeGreaterThan(1_020_000 - 100);
    expect(c.onset_frame).toBeLessThan(1_020_000 + 100);
  });

  it("the refractory period merges a double pulse 100 ms apart but keeps claps 300 ms apart", () => {
    const x = new Float32Array(SR * 2);
    addClap(x, SR, 10000, 0.5, 1);
    addClap(x, SR, 10000 + msToFrames(100, SR), 0.5, 2);
    expect(detect(x).length).toBe(1);
    const y = new Float32Array(SR * 2);
    addClap(y, SR, 10000, 0.5, 1);
    addClap(y, SR, 10000 + msToFrames(300, SR), 0.5, 2);
    expect(detect(y).length).toBe(2);
  });

  it("does not count a low frequency motor buzz as a clap, even a loud one", () => {
    const x = new Float32Array(SR * 4);
    for (let k = 0; k < 5; k++) addToneBurst(x, SR, msToFrames(300 + k * 750, SR), { freq: 180, amp: 0.7, attackMs: 5, lengthMs: 80 });
    addNoise(x, 0.03, 3);
    expect(detect(x).length).toBe(0);
  });

  it("flags a click that leaks into the mic as loudly as a clap (the cue-only check)", () => {
    const x = new Float32Array(SR * 4);
    for (let k = 0; k < 5; k++) addToneBurst(x, SR, msToFrames(300 + k * 750, SR), { freq: 1000, amp: 0.6, attackMs: 2, lengthMs: 40 });
    addNoise(x, 0.03, 3);
    expect(detect(x).length).toBe(5);
  });

  it("finds nothing in noise alone or in digital silence", () => {
    const n = new Float32Array(SR * 3);
    addNoise(n, 0.03, 4);
    expect(detect(n).length).toBe(0);
    expect(detect(new Float32Array(SR)).length).toBe(0);
    expect(detect(new Float32Array(0)).length).toBe(0);
  });
});

describe("onset statistics", () => {
  it("median, SD, first-pulse outlier and drift (first 10 versus last 10)", () => {
    const offsets: (number | null)[] = Array.from({ length: 40 }, (_, k) => 30 + k * 0.01);
    offsets[0] = 45;
    const s = onsetStats(offsets, 10);
    expect(s.n).toBe(40);
    expect(s.median_ms).toBeCloseTo(30.205, 3);
    expect(s.first_pulse_outlier_ms).toBeCloseTo(45 - s.median_ms, 6);
    // first 10 median: offsets 1..9 plus the outlier (30.01..30.09, 45) => 30.055; last 10: 30.30..30.39 => 30.345
    expect(s.drift_ms).toBeCloseTo(30.345 - 30.055, 3);
    expect(s.sd_ms).toBeGreaterThan(2);
  });

  it("skips missed pulses and reports NaN when none were found", () => {
    expect(onsetStats([null, 10, null, 12], 10).n).toBe(2);
    expect(onsetStats([null, null], 10).median_ms).toBeNaN();
  });
});
