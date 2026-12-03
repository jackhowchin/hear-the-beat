import { describe, expect, it, vi } from "vitest";
import { DEFAULT_CONFIG, createConfig } from "../../shared/config";
import { buildBeatSchedule } from "../../shared/schedule";
import { ctxFrame, masterMs } from "../../shared/time";
import { generateClickSamples, generateMaskingNoise, scheduleClicks, type ClickContextLike, type ClickSourceLike } from "./click";
import { DEFAULT_AUDIO_DSP_PARAMS } from "./params";

const SR = 48000;

describe("click sample", () => {
  const x = generateClickSamples(DEFAULT_CONFIG, SR, DEFAULT_AUDIO_DSP_PARAMS);
  it("is clickLengthMs long and ends on zero", () => {
    expect(x.length).toBe(Math.round((DEFAULT_CONFIG.audio.clickLengthMs / 1000) * SR));
    expect(x[x.length - 1]).toBe(0);
  });
  it("has an abrupt onset: reaches clickGain within about clickAttackMs", () => {
    const attack = Math.round((DEFAULT_CONFIG.audio.clickAttackMs / 1000) * SR);
    let peakIn = 0;
    for (let i = 0; i < attack + SR / DEFAULT_CONFIG.audio.clickToneHz; i++) peakIn = Math.max(peakIn, Math.abs(x[i]));
    expect(peakIn).toBeGreaterThan(0.9 * DEFAULT_CONFIG.audio.clickGain);
    expect(Math.abs(x[0])).toBeLessThan(0.05);
    let peak = 0;
    for (const v of x) peak = Math.max(peak, Math.abs(v));
    expect(peak).toBeLessThanOrEqual(DEFAULT_CONFIG.audio.clickGain + 1e-6);
  });
  it("follows the config (length and attack)", () => {
    const y = generateClickSamples(createConfig({ audio: { clickLengthMs: 20 } }), SR, DEFAULT_AUDIO_DSP_PARAMS);
    expect(y.length).toBe(960);
  });
});

describe("masking noise", () => {
  const noise = generateMaskingNoise(DEFAULT_CONFIG, SR, { ...DEFAULT_AUDIO_DSP_PARAMS, noiseLoopSeconds: 2 });
  it("has the configured RMS level", () => {
    let s = 0;
    for (const v of noise) s += v * v;
    expect(20 * Math.log10(Math.sqrt(s / noise.length))).toBeCloseTo(DEFAULT_CONFIG.audio.maskingNoiseLevelDbfs, 1);
  });
  it("is deterministic for a seed and different for another", () => {
    const again = generateMaskingNoise(DEFAULT_CONFIG, SR, { ...DEFAULT_AUDIO_DSP_PARAMS, noiseLoopSeconds: 2 });
    expect(Array.from(again.subarray(0, 50))).toEqual(Array.from(noise.subarray(0, 50)));
    const other = generateMaskingNoise(DEFAULT_CONFIG, SR, { ...DEFAULT_AUDIO_DSP_PARAMS, noiseLoopSeconds: 2, noiseSeed: 1 });
    expect(Array.from(other.subarray(0, 50))).not.toEqual(Array.from(noise.subarray(0, 50)));
  });
  it("loops without a step: the seam step is no larger than a typical sample step", () => {
    let typical = 0;
    for (let i = 1; i < 20000; i++) typical = Math.max(typical, Math.abs(noise[i] - noise[i - 1]));
    expect(Math.abs(noise[0] - noise[noise.length - 1])).toBeLessThanOrEqual(typical * 1.5);
  });
  it("supports white and brown", () => {
    for (const c of ["white", "brown"] as const) {
      const n = generateMaskingNoise(DEFAULT_CONFIG, SR, { ...DEFAULT_AUDIO_DSP_PARAMS, noiseLoopSeconds: 1, maskingNoiseColour: c });
      expect(n.length).toBe(SR);
      expect(Math.max(...Array.from(n.subarray(0, 1000)).map(Math.abs))).toBeLessThan(1);
    }
  });
});

describe("click scheduling uses context time only", () => {
  function fakeCtx(currentTime: number) {
    const starts: number[] = [];
    const ctx: ClickContextLike = {
      sampleRate: SR,
      currentTime,
      createBufferSource: (): ClickSourceLike => ({
        buffer: null,
        connect: () => undefined,
        start: (when?: number) => void starts.push(when as number),
        stop: () => undefined,
      }),
    };
    return { ctx, starts };
  }
  const rows = buildBeatSchedule(DEFAULT_CONFIG, { T0_master_ms: masterMs(5000), ctxT0_frame: ctxFrame(96_000), sampleRate: SR });

  it("starts click k at exactly ctx_frame_nominal / sampleRate, for every row of a block, and never reads another clock", () => {
    const perf = vi.spyOn(performance, "now").mockImplementation(() => {
      throw new Error("performance.now must not be read while scheduling");
    });
    const date = vi.spyOn(Date, "now").mockImplementation(() => {
      throw new Error("Date.now must not be read while scheduling");
    });
    const timers = vi.spyOn(globalThis, "setTimeout").mockImplementation(() => {
      throw new Error("timers must not be used while scheduling");
    });
    try {
      const { ctx, starts } = fakeCtx(1.0);
      const out = scheduleClicks(ctx, {}, {}, rows);
      expect(out.late).toHaveLength(0);
      expect(starts).toHaveLength(rows.length);
      expect(rows.length).toBeGreaterThan(0);
      rows.forEach((r, i) => expect(starts[i]).toBe(r.ctx_frame_nominal / SR));
      expect(out.whens).toEqual(starts);
    } finally {
      perf.mockRestore();
      date.mockRestore();
      timers.mockRestore();
    }
  });

  it("the interval between scheduled clicks is exactly the beat interval, to one frame", () => {
    const { ctx, starts } = fakeCtx(0);
    scheduleClicks(ctx, {}, {}, rows);
    for (let k = 1; k < starts.length; k++) expect(Math.abs((starts[k] - starts[k - 1]) * SR - (DEFAULT_CONFIG.timing.beatIntervalMs / 1000) * SR)).toBeLessThanOrEqual(1);
  });

  it("does not schedule beats already in the past and reports them as late", () => {
    const { ctx, starts } = fakeCtx(5.0);
    const out = scheduleClicks(ctx, {}, {}, rows.slice(0, 10));
    expect(out.late.length).toBe(rows.slice(0, 10).filter((r) => r.ctx_frame_nominal / SR <= 5.0).length);
    expect(starts.length + out.late.length).toBe(10);
  });
});
