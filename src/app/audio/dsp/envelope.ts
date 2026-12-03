/** Rectified, smoothed amplitude envelope. Pure. */

/**
 * Centred moving average of |x| over `windowSamples`. Centred, so the envelope has no delay: a pulse that
 * starts at sample N0 raises the envelope from about N0 minus half a window (the smoothing smears the onset
 * by at most half a window, the same for every cue). `windowSamples` 1 returns plain |x|.
 * Output has the same length as the input.
 */
export function rectifiedEnvelope(x: ArrayLike<number>, windowSamples: number): Float64Array {
  const n = x.length;
  const w = Math.max(1, Math.floor(windowSamples));
  const out = new Float64Array(n);
  if (w === 1) {
    for (let i = 0; i < n; i++) out[i] = Math.abs(x[i]);
    return out;
  }
  const prefix = new Float64Array(n + 1);
  for (let i = 0; i < n; i++) prefix[i + 1] = prefix[i] + Math.abs(x[i]);
  const before = Math.floor((w - 1) / 2);
  const after = w - 1 - before;
  for (let i = 0; i < n; i++) {
    const lo = Math.max(0, i - before);
    const hi = Math.min(n - 1, i + after);
    out[i] = (prefix[hi + 1] - prefix[lo]) / w;
  }
  return out;
}

export function median(values: ArrayLike<number>): number {
  const n = values.length;
  if (n === 0) return NaN;
  const sorted = Float64Array.from(values as ArrayLike<number>).sort();
  const mid = n >> 1;
  return n % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}
