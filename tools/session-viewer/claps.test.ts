import { describe, expect, it } from "vitest";
import { DEFAULT_CONFIG } from "../../src/shared/config";
import { clapOffsets, detectBlockClaps, nearestBeat, type BeatTime } from "./claps";
import { FrameMap } from "./frame-map";

const beats = (n: number, ioiS: number, lead: number): BeatTime[] => Array.from({ length: n }, (_, k) => ({ k, t: k * ioiS, inAnalysis: k >= lead }));

describe("nearestBeat", () => {
  it("picks the closest beat and the earlier one on a tie", () => {
    const b = beats(5, 1, 0);
    expect(nearestBeat(2.4, b)?.k).toBe(2);
    expect(nearestBeat(2.6, b)?.k).toBe(3);
    expect(nearestBeat(2.5, b)?.k).toBe(2);
    expect(nearestBeat(1, [])).toBeNull();
  });
});

describe("clapOffsets", () => {
  const b = beats(10, 0.75, 4);
  it("is negative for an early clap and positive for a late one, in ms", () => {
    const o = clapOffsets(
      [
        { t: 3.0 + 0.03, peakT: 3.04, level: 0.5 },
        { t: 3.75 - 0.05, peakT: 3.71, level: 0.5 },
      ],
      b,
      750,
    );
    expect(o[0]!.beatK).toBe(4);
    expect(o[0]!.offsetMs).toBeCloseTo(30, 6);
    expect(o[1]!.beatK).toBe(5);
    expect(o[1]!.offsetMs).toBeCloseTo(-50, 6);
    expect(o.every((x) => x.inAnalysis)).toBe(true);
  });

  it("keeps lead-in claps (and the sync clap) out of the analysis, and claps far after the last beat", () => {
    const o = clapOffsets(
      [
        { t: 2.6, peakT: 2.6, level: 1 }, // 3.5 beats into the lead-in
        { t: 3.0, peakT: 3.0, level: 1 }, // first analysed beat
        { t: 6.75 + 0.1, peakT: 6.85, level: 1 }, // 0.1 s after the last beat
        { t: 6.75 + 0.5, peakT: 7.25, level: 1 }, // beyond half an interval after the last beat
      ],
      b,
      750,
    );
    expect(o.map((x) => x.inAnalysis)).toEqual([false, true, true, false]);
  });
});

describe("detectBlockClaps", () => {
  const sr = 44100;
  const params = DEFAULT_CONFIG.audio.dsp;
  const burst = (x: Float32Array, atS: number): void => {
    let seed = 12345;
    const start = Math.round(atS * sr);
    for (let i = 0; i < 0.02 * sr; i++) {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      x[start + i] = (seed / 0xffffffff - 0.5) * 1.2 * Math.exp(-i / (0.004 * sr));
    }
  };

  it("finds bursts at their true times, in audio-timeline seconds", () => {
    const x = new Float32Array(sr * 4);
    for (const t of [1.0, 1.75, 2.5]) burst(x, t);
    const map = new FrameMap([], 1000, x.length);
    const c = detectBlockClaps(x, sr, map, 1000, DEFAULT_CONFIG.audio.calibrationOnsetFraction, params);
    expect(c.length).toBe(3);
    c.forEach((clap, i) => expect(Math.abs(clap.t - (1.0 + i * 0.75))).toBeLessThan(0.01));
  });

  it("shifts claps after a recording gap by the frames lost", () => {
    const x = new Float32Array(sr * 2);
    burst(x, 1.5);
    const half = sr; // first chunk covers 1 s, the next starts 0.1 s of frames later
    const lost = Math.round(0.1 * sr);
    const map = new FrameMap([
      { first_frame: 0, frame_count: half },
      { first_frame: half + lost, frame_count: x.length - half },
    ]);
    const c = detectBlockClaps(x, sr, map, 0, DEFAULT_CONFIG.audio.calibrationOnsetFraction, params);
    expect(c.length).toBe(1);
    expect(Math.abs(c[0]!.t - 1.6)).toBeLessThan(0.01);
  });

  it("finds nothing in silence", () => {
    const x = new Float32Array(sr);
    const map = new FrameMap([], 0, x.length);
    expect(detectBlockClaps(x, sr, map, 0, 0.2, params)).toEqual([]);
  });
});
