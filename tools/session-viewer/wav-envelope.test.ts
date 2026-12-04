import { describe, expect, it } from "vitest";
import { encodeWav, floatToPcmS16Bytes } from "../../src/shared/wav";
import { decodeWav, minMaxEnvelope, peakAbs } from "./wav-envelope";

describe("minMaxEnvelope", () => {
  it("takes the min and max of each column", () => {
    const x = Float32Array.from([0, 1, -1, 0.5, 0.25, -0.25, 0, 0]);
    const e = minMaxEnvelope(x, 0, 8, 4);
    expect(Array.from(e.min)).toEqual([0, -1, -0.25, 0]);
    expect(Array.from(e.max)).toEqual([1, 0.5, 0.25, 0]);
  });

  it("uses the same samples as a brute force pass for uneven columns", () => {
    const x = new Float32Array(1000).map((_, i) => Math.sin(i / 7) * Math.cos(i / 131));
    const e = minMaxEnvelope(x, 100, 900, 7);
    for (let c = 0; c < 7; c++) {
      const lo = Math.floor(100 + (c * 800) / 7);
      const hi = Math.max(lo + 1, Math.ceil(100 + ((c + 1) * 800) / 7));
      const part = Array.from(x.subarray(lo, hi));
      expect(e.min[c]).toBe(Math.min(...part));
      expect(e.max[c]).toBe(Math.max(...part));
    }
  });

  it("returns NaN outside the recording, never zero", () => {
    const x = Float32Array.from([0.1, 0.2, 0.3, 0.4]);
    const e = minMaxEnvelope(x, -4, 8, 6);
    expect(Number.isNaN(e.min[0])).toBe(true);
    expect(Number.isNaN(e.max[1])).toBe(true);
    expect(e.max[3]).toBeCloseTo(0.4);
    expect(Number.isNaN(e.min[5])).toBe(true);
  });

  it("shows real samples when there are more columns than samples", () => {
    const x = Float32Array.from([0, 0.5, -0.5, 0]);
    const e = minMaxEnvelope(x, 1, 3, 8);
    expect(Array.from(e.max).every((v) => v === 0.5 || v === -0.5)).toBe(true);
  });

  it("gives an empty result for an empty range", () => {
    const e = minMaxEnvelope(Float32Array.from([1]), 5, 5, 3);
    expect(Array.from(e.min).every(Number.isNaN)).toBe(true);
  });
});

describe("decodeWav", () => {
  it("round trips a WAV the rig writes and measures the peak", () => {
    const x = Float32Array.from([0, 0.5, -0.25, 0.75]);
    const bytes = encodeWav({ sampleFormat: "pcm_s16le", channels: 1, sampleRate: 44100 }, floatToPcmS16Bytes(x));
    const w = decodeWav(bytes);
    expect(w.sampleRate).toBe(44100);
    expect(w.samples.length).toBe(4);
    expect(w.samples[3]).toBeCloseTo(0.75, 3);
    expect(peakAbs(w.samples)).toBeCloseTo(0.75, 3);
  });

  it("reads the data a file holds when its header was never finalized", () => {
    const bytes = encodeWav({ sampleFormat: "pcm_s16le", channels: 1, sampleRate: 8000 }, floatToPcmS16Bytes(Float32Array.from([0.5, -0.5, 0.25])));
    new DataView(bytes.buffer).setUint32(40, 0, true);
    expect(decodeWav(bytes).samples.length).toBe(3);
  });
});
