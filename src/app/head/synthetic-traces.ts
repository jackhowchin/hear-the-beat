/**
 * Synthetic roll traces for the detector tests. Deterministic: noise comes from a seeded generator, time is
 * a frame counter. A trace is the list of samples a tracker would deliver at `nominalFrameRateHz`.
 */
import type { TiltSample } from "./tilt-detector";

export const FPS = 30;
export const FRAME_MS = 1000 / FPS;

/** Small seeded PRNG (mulberry32): same seed, same noise. */
export function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export type RollFn = (t_ms: number) => number | null;

/** Samples every frame period from `startMs` for `durationMs`. */
export function trace(fn: RollFn, durationMs: number, startMs = 0): TiltSample[] {
  const out: TiltSample[] = [];
  const n = Math.round(durationMs / FRAME_MS);
  for (let i = 0; i < n; i++) {
    const t = startMs + i * FRAME_MS;
    out.push({ t_ms: t, roll_deg: fn(t) });
  }
  return out;
}

/** Concatenate segments, each continuing in time where the last one ended. Each fn gets time relative to its start. */
export function concat(parts: ReadonlyArray<{ fn: RollFn; ms: number }>, startMs = 0): TiltSample[] {
  const out: TiltSample[] = [];
  let t0 = startMs;
  for (const p of parts) {
    out.push(...trace((t) => p.fn(t - t0), p.ms, t0));
    t0 += Math.round(p.ms / FRAME_MS) * FRAME_MS;
  }
  return out;
}

export const still = (deg = 0): RollFn => () => deg;
export const dropout = (): RollFn => () => null;

/** Smooth tilt: ramp to `peak` over `rampMs`, hold for `holdMs`, ramp back. Total length is ramp + hold + ramp. */
export function tiltShape(peak: number, holdMs: number, rampMs = 90): { fn: RollFn; ms: number } {
  const total = rampMs + holdMs + rampMs;
  const fn: RollFn = (t) => {
    if (t < rampMs) return (peak * t) / rampMs;
    if (t < rampMs + holdMs) return peak;
    return peak * Math.max(0, 1 - (t - rampMs - holdMs) / rampMs);
  };
  return { fn, ms: total };
}

/** Add seeded gaussian-ish noise (sum of uniforms) with standard deviation about `sd` degrees. */
export function noisy(fn: RollFn, sd: number, seed: number): RollFn {
  const r = rng(seed);
  return (t) => {
    const v = fn(t);
    if (v === null) return null;
    const g = (r() + r() + r() + r() - 2) * Math.sqrt(3);
    return v + g * sd;
  };
}

/** Rhythmic bobbing: roll leakage of `amplitudeDeg` at `hz`, on top of `base`. */
export const bobbing =
  (amplitudeDeg: number, hz: number, base = 0): ((t_ms: number) => number) =>
  (t) =>
    base + amplitudeDeg * Math.sin(2 * Math.PI * hz * (t / 1000));

/** Replace the value with `value` for frames inside [fromMs, toMs). */
export function withOverride(fn: RollFn, fromMs: number, toMs: number, value: number | null): RollFn {
  return (t) => (t >= fromMs && t < toMs ? value : fn(t));
}

/** Add seeded noise to finished samples (null stays null). */
export function addNoise(samples: TiltSample[], sd: number, seed: number): TiltSample[] {
  const r = rng(seed);
  return samples.map((x) => {
    if (x.roll_deg === null) return x;
    const g = (r() + r() + r() + r() - 2) * Math.sqrt(3);
    return { t_ms: x.t_ms, roll_deg: x.roll_deg + g * sd };
  });
}
