import { describe, expect, it } from "vitest";
import { ClockSyncEstimator, DEFAULT_CLOCK_SYNC_OPTIONS } from "./clock-sync";

/** Small seeded PRNG so the simulated jitter is the same on every run. */
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

interface SimOpts {
  /** Phone clock = master + offset0 + driftPpm * 1e-6 * master. */
  offset0: number;
  driftPpm?: number;
  /** Fixed one-way delays, ms. */
  forwardMs: number;
  backwardMs: number;
  /** Mean of an exponential extra delay per leg, ms (0 for none). */
  jitterMeanMs?: number;
  /** Phone processing time between receive and answer, ms. */
  processingMs?: number;
  seed?: number;
}

function makeSim(o: SimOpts) {
  const rnd = mulberry32(o.seed ?? 1);
  const expo = (mean: number) => (mean > 0 ? -Math.log(1 - rnd()) * mean : 0);
  const phoneAt = (master: number) => master + o.offset0 + (o.driftPpm ?? 0) * 1e-6 * master;
  const trueOffsetAt = (master: number) => o.offset0 + (o.driftPpm ?? 0) * 1e-6 * master;
  /** One probe sent at master time t0. Returns the four timestamps (t0, t1, t2, t3). */
  const probe = (t0: number, extraForward = 0): [number, number, number, number] => {
    const d1 = o.forwardMs + expo(o.jitterMeanMs ?? 0) + extraForward;
    const d2 = o.backwardMs + expo(o.jitterMeanMs ?? 0);
    const p = o.processingMs ?? 0.2;
    const t1 = phoneAt(t0 + d1);
    const t2 = phoneAt(t0 + d1 + p);
    const t3 = t0 + d1 + p + d2;
    return [t0, t1, t2, t3];
  };
  return { probe, trueOffsetAt };
}

describe("ClockSyncEstimator", () => {
  it("recovers the exact offset with symmetric delay and no jitter", () => {
    const sim = makeSim({ offset0: 41_203.5, forwardMs: 3, backwardMs: 3 });
    const est = new ClockSyncEstimator();
    for (let i = 0; i < 10; i++) est.add(...sim.probe(1000 + i * 20));
    const m = est.model(1200)!;
    expect(m.client_minus_master_ms).toBeCloseTo(41_203.5, 6);
    expect(m.rtt_min_ms).toBeCloseTo(6, 6);
    expect(m.max_error_ms).toBeCloseTo(3, 6);
    expect(m.drift_ppm).toBeNull(); // a short burst carries no slope information
  });

  it("stays inside the min-RTT bound under heavy symmetric-mean jitter", () => {
    const sim = makeSim({ offset0: -5_000.25, forwardMs: 2, backwardMs: 2, jitterMeanMs: 4, seed: 7 });
    const est = new ClockSyncEstimator();
    for (let i = 0; i < 20; i++) est.add(...sim.probe(10_000 + i * 25));
    const m = est.model(10_500)!;
    const err = m.client_minus_master_ms - sim.trueOffsetAt(10_500);
    // Worst case for kept probes is (rtt_min + slack) / 2.
    expect(Math.abs(err)).toBeLessThanOrEqual((m.rtt_min_ms + DEFAULT_CLOCK_SYNC_OPTIONS.rttSlackMs) / 2);
    expect(Math.abs(err)).toBeLessThan(2);
  });

  it("is not fooled by one probe delayed 200 ms on one leg only", () => {
    const sim = makeSim({ offset0: 100, forwardMs: 2, backwardMs: 2, seed: 3 });
    const est = new ClockSyncEstimator();
    for (let i = 0; i < 9; i++) est.add(...sim.probe(1000 + i * 20));
    est.add(...sim.probe(1200, 200)); // this one alone would be off by about 100 ms
    const m = est.model(1250)!;
    expect(Math.abs(m.client_minus_master_ms - 100)).toBeLessThan(0.05);
    expect(m.rtt_min_ms).toBeLessThan(5);
    expect(m.samples_kept).toBe(9);
  });

  it("cannot see asymmetric delay, but the error stays inside the reported worst case", () => {
    // Forward 2 ms, backward 10 ms: the NTP offset is wrong by (d1 - d2) / 2 = -4 ms and no filter can tell.
    const sim = makeSim({ offset0: 777, forwardMs: 2, backwardMs: 10, jitterMeanMs: 0.5, seed: 11 });
    const est = new ClockSyncEstimator();
    for (let i = 0; i < 20; i++) est.add(...sim.probe(5000 + i * 30));
    const m = est.model(5300)!;
    const err = m.client_minus_master_ms - sim.trueOffsetAt(5300);
    expect(err).toBeLessThan(-3); // the bias is really there: honest about it
    expect(err).toBeGreaterThan(-5);
    expect(Math.abs(err)).toBeLessThanOrEqual(m.max_error_ms + DEFAULT_CLOCK_SYNC_OPTIONS.rttSlackMs / 2);
  });

  it("fits drift from once-a-second probes and extrapolates to T0", () => {
    const sim = makeSim({ offset0: 41_203.5, driftPpm: 50, forwardMs: 2, backwardMs: 2, jitterMeanMs: 1.5, seed: 21 });
    const est = new ClockSyncEstimator();
    for (let i = 0; i < 120; i++) est.add(...sim.probe(1000 + i * 1000));
    const now = 1000 + 119 * 1000 + 10;
    const t0 = now + 2000; // T0 is two seconds after the last sync
    const m = est.model(t0)!;
    expect(m.drift_ppm).not.toBeNull();
    expect(Math.abs(m.drift_ppm! - 50)).toBeLessThan(15);
    const err = m.client_minus_master_ms - sim.trueOffsetAt(t0);
    expect(Math.abs(err)).toBeLessThan(0.5);
    // Without the slope the constant offset from 2 minutes ago would be off by about 6 ms: the fit matters.
    const naive = sim.trueOffsetAt(1000) - sim.trueOffsetAt(t0);
    expect(Math.abs(naive)).toBeGreaterThan(5);
  });

  it("a stale lucky probe from minutes ago does not hold the estimate hostage (drift, recent bucket kept)", () => {
    const sim = makeSim({ offset0: 2_000, driftPpm: -40, forwardMs: 1, backwardMs: 1, seed: 5 });
    const est = new ClockSyncEstimator();
    est.add(...sim.probe(1000)); // rtt 2.2
    const busy = makeSim({ offset0: 2_000, driftPpm: -40, forwardMs: 2.5, backwardMs: 2.5, jitterMeanMs: 0.3, seed: 6 });
    for (let i = 1; i < 200; i++) est.add(...busy.probe(1000 + i * 1000)); // rtt about 5.7 from then on
    const t = 1000 + 199 * 1000 + 3000;
    const m = est.model(t)!;
    expect(m.samples_kept).toBeGreaterThan(8);
    expect(Math.abs(m.client_minus_master_ms - busy.trueOffsetAt(t))).toBeLessThan(0.5);
  });

  it("ignores an implausible slope (a clock step) and falls back to the constant", () => {
    const est = new ClockSyncEstimator();
    // offset jumps from 0 to 500 ms over the window: slope of thousands of ppm, not two crystals.
    for (let i = 0; i < 20; i++) {
      const t0 = 1000 + i * 1000;
      const off = i * 25;
      est.add(t0, t0 + 1 + off, t0 + 1.2 + off, t0 + 2.2);
    }
    expect(est.model(21_000)!.drift_ppm).toBeNull();
  });

  it("rejects a negative-RTT sample and prunes the window", () => {
    const est = new ClockSyncEstimator({ windowMs: 10_000 });
    expect(est.add(100, 50, 60, 101)).toBeNull(); // 10 ms of phone work inside a 1 ms round trip: rtt below zero
    expect(est.count()).toBe(0);
    est.add(0, 5, 5, 10);
    est.add(30_000, 30_005, 30_005, 30_010);
    expect(est.count()).toBe(1);
    expect(est.model(30_010)).not.toBeNull();
    expect(new ClockSyncEstimator().model(0)).toBeNull();
  });

  it("returns a contract ClockSyncEstimate with the minimum RTT", () => {
    const sim = makeSim({ offset0: 12, forwardMs: 4, backwardMs: 4 });
    const est = new ClockSyncEstimator();
    for (let i = 0; i < 5; i++) est.add(...sim.probe(i * 10));
    const e = est.estimate(100)!;
    expect(e.client_minus_master_ms).toBeCloseTo(12, 6);
    expect(e.rtt_ms).toBeCloseTo(8, 6);
    expect(e.probes_used).toBe(5);
  });
});
