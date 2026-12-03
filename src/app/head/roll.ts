/**
 * Head roll from two eye-corner landmarks. Pure geometry, no browser APIs.
 *
 * Pixel coordinates, never normalized: MediaPipe returns x and y as fractions of the frame width and
 * height, and a 16:9 frame would skew the angle if the two fractions were used as if they were equal units.
 * Multiply by the frame size first.
 *
 * Mirroring. The landmarks are computed on the raw camera frame. A CSS mirror on the preview element
 * (what a participant expects, like a bathroom mirror) changes only what is drawn, not the landmark data, so
 * it needs no correction here. Only a camera source that is mirrored before MediaPipe sees it (some virtual
 * cameras) flips the sign, and `sourceMirrored: true` corrects for that.
 *
 * Sign convention (docs/contracts.md): positive roll means the head tilts to the participant's right and emits
 * ArrowRight. In a raw (unmirrored) frame the participant's right eye is on the image left. A tilt to the
 * participant's right lowers that eye in the image, so the image-left eye has the larger y (y grows
 * downward). The two corners are ordered by x, not by landmark id, so the result does not depend on which
 * of the two the model labels left or right.
 */

/** Outer eye corners in the 478 point face mesh: subject's right is 33, subject's left is 263. */
export const OUTER_EYE_CORNER_RIGHT = 33;
export const OUTER_EYE_CORNER_LEFT = 263;

export interface PixelPoint {
  x: number;
  y: number;
}

const RAD_TO_DEG = 180 / Math.PI;

/**
 * Roll in degrees, in (-90, 90]. Positive: head tilts to the participant's right. Returns null when either
 * point is not finite or both points coincide in x (the line is vertical, not a plausible eye line).
 */
export function rollFromEyeCorners(a: PixelPoint, b: PixelPoint, sourceMirrored = false): number | null {
  if (![a.x, a.y, b.x, b.y].every(Number.isFinite)) return null;
  const [imageLeft, imageRight] = a.x <= b.x ? [a, b] : [b, a];
  const dx = imageRight.x - imageLeft.x;
  if (dx <= 0) return null;
  // image-left eye lower (larger y) than image-right eye: positive in a raw frame.
  const dy = imageLeft.y - imageRight.y;
  const deg = Math.atan2(dy, dx) * RAD_TO_DEG;
  return sourceMirrored ? -deg : deg;
}

/** Normalized landmark to pixel point. */
export function toPixels(lm: { x: number; y: number }, width: number, height: number): PixelPoint {
  return { x: lm.x * width, y: lm.y * height };
}

export interface NeutralSummary {
  neutral_deg: number;
  frames: number;
  sd_deg: number;
}

/** Mean and population standard deviation of the calibration frames. Null when there are none. */
export function summarizeNeutral(rolls: readonly number[]): NeutralSummary | null {
  if (rolls.length === 0) return null;
  const mean = rolls.reduce((s, r) => s + r, 0) / rolls.length;
  const variance = rolls.reduce((s, r) => s + (r - mean) ** 2, 0) / rolls.length;
  return { neutral_deg: mean, frames: rolls.length, sd_deg: Math.sqrt(variance) };
}
