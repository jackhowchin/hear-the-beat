/** Second-order Butterworth high-pass and low-pass (RBJ cookbook), plus a zero-phase forward-backward filter. */

export interface BiquadCoeffs {
  b0: number;
  b1: number;
  b2: number;
  a1: number;
  a2: number;
}

const BUTTERWORTH_Q = Math.SQRT1_2;

function normalise(b0: number, b1: number, b2: number, a0: number, a1: number, a2: number): BiquadCoeffs {
  return { b0: b0 / a0, b1: b1 / a0, b2: b2 / a0, a1: a1 / a0, a2: a2 / a0 };
}

function check(fc: number, fs: number): void {
  if (!(fc > 0 && fc < fs / 2)) throw new RangeError(`cutoff ${fc} Hz must be between 0 and Nyquist (${fs / 2} Hz)`);
}

export function highpassCoeffs(fc: number, fs: number): BiquadCoeffs {
  check(fc, fs);
  const w = (2 * Math.PI * fc) / fs;
  const cos = Math.cos(w);
  const alpha = Math.sin(w) / (2 * BUTTERWORTH_Q);
  return normalise((1 + cos) / 2, -(1 + cos), (1 + cos) / 2, 1 + alpha, -2 * cos, 1 - alpha);
}

export function lowpassCoeffs(fc: number, fs: number): BiquadCoeffs {
  check(fc, fs);
  const w = (2 * Math.PI * fc) / fs;
  const cos = Math.cos(w);
  const alpha = Math.sin(w) / (2 * BUTTERWORTH_Q);
  return normalise((1 - cos) / 2, 1 - cos, (1 - cos) / 2, 1 + alpha, -2 * cos, 1 - alpha);
}

/** Causal direct-form I filter, zero initial state. Double precision internally. */
export function biquadFilter(x: ArrayLike<number>, c: BiquadCoeffs): Float64Array {
  const y = new Float64Array(x.length);
  let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
  for (let i = 0; i < x.length; i++) {
    const xi = x[i];
    const yi = c.b0 * xi + c.b1 * x1 + c.b2 * x2 - c.a1 * y1 - c.a2 * y2;
    y[i] = yi;
    x2 = x1;
    x1 = xi;
    y2 = y1;
    y1 = yi;
  }
  return y;
}

/**
 * Zero-phase filtering: filter forward, then backward. No group delay, so an onset or a peak is not moved in
 * time (a causal filter would delay a low-pass and a high-pass by different amounts and bias the calibration).
 * The cost is symmetric pre-ringing, which stays far below the 20 percent onset threshold for a clean pulse.
 * The magnitude response is squared (4th order overall).
 */
export function filtfilt(x: ArrayLike<number>, c: BiquadCoeffs): Float64Array {
  const fwd = biquadFilter(x, c);
  fwd.reverse();
  const back = biquadFilter(fwd, c);
  back.reverse();
  return back;
}
