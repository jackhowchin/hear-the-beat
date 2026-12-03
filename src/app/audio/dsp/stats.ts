/** Onset statistics for a cue: median, SD, first-pulse outlier, drift. Pure. */
import type { OnsetStats } from "../../../shared/plan";
import { median } from "./envelope";

export function mean(v: readonly number[]): number {
  return v.length === 0 ? NaN : v.reduce((a, b) => a + b, 0) / v.length;
}

/** Sample standard deviation (n minus 1). NaN for fewer than two values. */
export function sampleSd(v: readonly number[]): number {
  if (v.length < 2) return NaN;
  const m = mean(v);
  return Math.sqrt(v.reduce((a, b) => a + (b - m) ** 2, 0) / (v.length - 1));
}

/**
 * `offsetsMs[k]` is (detected onset minus nominal frame) in ms for beat k, or null when the pulse was missed.
 * `n` counts detected pulses. First-pulse outlier is the first detected offset minus the median. Drift is the
 * median of the last `driftCount` detected offsets minus the median of the first `driftCount`.
 * Everything is NaN when nothing was detected (JSON turns that into null; the caller reports it as a failure).
 */
export function onsetStats(offsetsMs: readonly (number | null)[], driftCount: number): OnsetStats {
  const v = offsetsMs.filter((x): x is number => x !== null);
  if (v.length === 0) return { n: 0, median_ms: NaN, mean_ms: NaN, sd_ms: NaN, first_pulse_outlier_ms: NaN, drift_ms: NaN };
  const med = median(v);
  const d = Math.min(driftCount, v.length);
  return {
    n: v.length,
    median_ms: med,
    mean_ms: mean(v),
    sd_ms: sampleSd(v),
    first_pulse_outlier_ms: v[0] - med,
    drift_ms: median(v.slice(v.length - d)) - median(v.slice(0, d)),
  };
}
