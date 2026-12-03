/** Onset of a pulse: the first sample where the envelope crosses a fraction of that pulse's peak. Pure. */
import { median } from "./envelope";

export interface Onset {
  /** Index (into the envelope array) of the first sample at or above `fraction * peak`. */
  onset: number;
  peak: number;
  peak_index: number;
  /** Median envelope inside the search window: the local noise floor. */
  floor: number;
}

export interface OnsetOptions {
  /** 0.2: decision D5, identical for the click and the haptic pulse. */
  fraction: number;
  /** Reject the window (return null) unless peak >= this multiple of the window's median envelope. 0 disables. */
  minPeakOverFloor: number;
  /** Reject the window unless the peak reaches this absolute level. 0 disables. */
  minPeak: number;
}

/**
 * Search `env[start, end)` for one pulse. Peak is the window maximum; onset is the first index in the window
 * where env >= fraction * peak. Returns null when the window holds no pulse above the floor.
 */
export function onsetInWindow(env: Float64Array, start: number, end: number, opts: OnsetOptions): Onset | null {
  const lo = Math.max(0, Math.floor(start));
  const hi = Math.min(env.length, Math.floor(end));
  if (hi - lo < 2) return null;
  let peak = -Infinity;
  let peakIndex = lo;
  for (let i = lo; i < hi; i++) {
    if (env[i] > peak) {
      peak = env[i];
      peakIndex = i;
    }
  }
  if (!(peak > 0) || peak < opts.minPeak) return null;
  const floor = median(env.subarray(lo, hi));
  if (opts.minPeakOverFloor > 0 && peak < opts.minPeakOverFloor * floor) return null;
  const threshold = opts.fraction * peak;
  let onset = lo;
  while (onset < hi && env[onset] < threshold) onset++;
  return { onset, peak, peak_index: peakIndex, floor };
}

/** Walk back from a known peak to the first sample (within `lookback`) from which the envelope stays at or above the threshold. */
export function onsetBeforePeak(env: Float64Array, peakIndex: number, fraction: number, lookback: number): number {
  const threshold = fraction * env[peakIndex];
  let i = peakIndex;
  const stop = Math.max(0, peakIndex - lookback);
  while (i > stop && env[i - 1] >= threshold) i--;
  return i;
}
