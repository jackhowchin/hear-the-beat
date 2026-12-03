import { describe, expect, it } from "vitest";
import { DEFAULT_CONFIG } from "../../shared/config";
import { ctxFrame, masterMs, type ClockMapping } from "../../shared/time";
import { isFresh, mappingStepMs, pairAgrees, settledMapping, settleParams, type SettleSample } from "./mapping-settle";

const SR = 48_000;
/** A mapping whose context clock is `lagMs` behind a context that started at master 0. */
const m = (masterAt: number, lagMs = 0, sr = SR): ClockMapping => ({ ctx_frame: ctxFrame(Math.round(((masterAt - lagMs) / 1000) * sr)), master_ms: masterMs(masterAt), sample_rate: sr });
/** A sample read `ageMs` after the output timestamp it carries. */
const s = (masterAt: number, lagMs = 0, ageMs = 2): SettleSample => ({ mapping: m(masterAt, lagMs), takenAtMs: masterAt + ageMs });

const P = { minRenderMs: 500, agreeingPairs: 2, toleranceMs: 3, maxSampleAgeMs: 50 };

describe("mappingStepMs", () => {
  it("is 0 while the context runs in step with the master clock", () => {
    expect(mappingStepMs(m(1000), m(2000))).toBeCloseTo(0, 6);
  });
  it("is positive by the pause when the context clock stopped (the P75 case)", () => {
    expect(mappingStepMs(m(1000), m(2000, 84))).toBeCloseTo(84, 1);
  });
  it("is negative when the context ran ahead", () => {
    expect(mappingStepMs(m(1000), m(2000, -5.6))).toBeCloseTo(-5.6, 1);
  });
});

describe("pairAgrees", () => {
  it("agrees on a steady pair and refuses one that stepped", () => {
    expect(pairAgrees(m(1000), m(1050), 3)).toBe(true);
    expect(pairAgrees(m(1000), m(1050, 84), 3)).toBe(false);
  });
  it("the tolerance boundary is inclusive", () => {
    expect(pairAgrees(m(1000), m(1050, 3), 3)).toBe(true);
    expect(pairAgrees(m(1000), m(1050, 3.1), 3)).toBe(false);
    expect(pairAgrees(m(1000), m(1050, -3), 3)).toBe(true);
    expect(pairAgrees(m(1000), m(1050, -3.1), 3)).toBe(false);
  });
  it("a frozen timestamp is no evidence: the same sample twice does not agree", () => {
    expect(mappingStepMs(m(1000), m(1000))).toBe(0);
    expect(pairAgrees(m(1000), m(1000), 3)).toBe(false);
  });
  it("time must move on both clocks", () => {
    const a = m(1000);
    expect(pairAgrees(a, { ...m(1050), ctx_frame: a.ctx_frame }, 1000)).toBe(false);
    expect(pairAgrees(a, { ...m(1050), master_ms: a.master_ms }, 1000)).toBe(false);
    expect(pairAgrees(m(1050), a, 1000)).toBe(false);
  });
  it("two different sample rates never agree", () => {
    expect(pairAgrees(m(1000), m(1050, 0, 44_100), 1000)).toBe(false);
  });
});

describe("isFresh", () => {
  it("a sample read within the age limit is fresh, the boundary included", () => {
    expect(isFresh(s(1000, 0, 2), 50)).toBe(true);
    expect(isFresh(s(1000, 0, 50), 50)).toBe(true);
    expect(isFresh(s(1000, 0, 50.1), 50)).toBe(false);
  });
  it("an output timestamp in the near future (negative age) is fresh", () => {
    expect(isFresh(s(1000, 0, -5), 50)).toBe(true);
  });
  it("a stale cached mapping (P75: read 1002 ms after its timestamp) is not", () => {
    expect(isFresh(s(1000, 0, 1002), 50)).toBe(false);
  });
});

describe("settledMapping", () => {
  const start = 0;
  it("null with too few samples", () => {
    expect(settledMapping([], start, P)).toBeNull();
    expect(settledMapping([s(500), s(550)], start, P)).toBeNull();
  });
  it("returns the latest sample after two agreeing pairs, all after the minimum render time", () => {
    const out = settledMapping([s(500), s(550), s(600)], start, P);
    expect(out).toEqual(m(600));
  });
  it("a sample read before the minimum render time keeps it unsettled, the boundary included", () => {
    expect(settledMapping([s(450, 0, 49), s(550), s(600)], start, P)).toBeNull();
    expect(settledMapping([{ mapping: m(498), takenAtMs: 499.9 }, s(550), s(600)], start, P)).toBeNull();
    expect(settledMapping([{ mapping: m(498), takenAtMs: 500 }, s(550), s(600)], start, P)).toEqual(m(600));
  });
  it("only the last run counts: an old step before it does not matter", () => {
    const samples = [s(100), s(150), s(200, 84), s(500, 84), s(550, 84), s(600, 84)];
    expect(settledMapping(samples, start, P)).toEqual(m(600, 84));
  });
  it("a step inside the run keeps it unsettled, and it settles two pairs later on the new mapping", () => {
    const samples = [s(500), s(550), s(600, 84)];
    expect(settledMapping(samples, start, P)).toBeNull();
    expect(settledMapping([...samples, s(650, 84)], start, P)).toBeNull();
    expect(settledMapping([...samples, s(650, 84), s(700, 84)], start, P)).toEqual(m(700, 84));
  });
  it("a frozen timestamp repeated never settles", () => {
    const frozen = m(500);
    const samples = [600, 650, 700, 750].map((t) => ({ mapping: frozen, takenAtMs: t }));
    expect(settledMapping(samples, start, P)).toBeNull();
    // even with an unlimited age the repeat is still no agreement
    expect(settledMapping(samples, start, { ...P, maxSampleAgeMs: 1e9 })).toBeNull();
  });
  it("a stale sample in the run keeps it unsettled", () => {
    expect(settledMapping([s(500), s(550, 0, 60), s(600)], start, P)).toBeNull();
  });
  it("jitter within the tolerance settles, beyond it does not", () => {
    expect(settledMapping([s(500, 0), s(550, 2.5), s(600, 0)], start, P)).toEqual(m(600, 0));
    expect(settledMapping([s(500, 0), s(550, 3.5), s(600, 0)], start, P)).toBeNull();
  });
  it("more agreeing pairs need more samples", () => {
    const p3 = { ...P, agreeingPairs: 3 };
    expect(settledMapping([s(500), s(550), s(600)], start, p3)).toBeNull();
    expect(settledMapping([s(500), s(550), s(600), s(650)], start, p3)).toEqual(m(650));
  });
  it("the output start moves the minimum render time", () => {
    expect(settledMapping([s(500), s(550), s(600)], 100, P)).toBeNull();
    expect(settledMapping([s(600), s(650), s(700)], 100, P)).toEqual(m(700));
  });
});

describe("settleParams", () => {
  it("reads the four settle values from the audio config", () => {
    const a = DEFAULT_CONFIG.audio;
    expect(settleParams(a)).toEqual({ minRenderMs: a.outputSettleMinRenderMs, agreeingPairs: a.outputSettleAgreeingPairs, toleranceMs: a.outputSettleToleranceMs, maxSampleAgeMs: a.outputSettleMaxSampleAgeMs });
  });
});
