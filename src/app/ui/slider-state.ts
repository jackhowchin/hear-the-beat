/**
 * The pure core of a questionnaire slider: no default answer, an explicit touched state, and the arithmetic from a
 * pointer position to a step value. Nothing here reads the DOM, so the rules are tested without a browser.
 *
 * Why an explicit state: a native range input always has a value, so an unanswered one cannot be told from one
 * answered at the middle, and a press exactly on the middle fires no change event. The view keeps one of these per
 * slider and counts an item as answered only once `touched` is true.
 */

export interface SliderScale {
  min: number;
  max: number;
  step: number;
}

export interface SliderState {
  touched: boolean;
  /** The chosen value, or null until the participant has answered. */
  value: number | null;
}

export const UNTOUCHED: SliderState = Object.freeze({ touched: false, value: null });

/** Round to the nearest step counted from `min` and keep the result inside the scale. */
function snap(raw: number, scale: SliderScale): number {
  const steps = Math.round((raw - scale.min) / scale.step);
  const maxSteps = Math.round((scale.max - scale.min) / scale.step);
  return scale.min + Math.min(maxSteps, Math.max(0, steps)) * scale.step;
}

/** Fraction along the track (0 at the left end, 1 at the right) to the nearest step value. Out-of-track fractions clamp. */
export function fractionToValue(fraction: number, scale: SliderScale): number {
  const f = Math.min(1, Math.max(0, fraction));
  return snap(scale.min + f * (scale.max - scale.min), scale);
}

/**
 * Pointer x to a fraction. The thumb centre travels from `insetPx` to `width - insetPx` (half a thumb in from each
 * end of the box), the way a native range input lays it out.
 */
export function pointerFraction(clientX: number, left: number, width: number, insetPx: number): number {
  const travel = width - 2 * insetPx;
  if (!(travel > 0)) return 0;
  return Math.min(1, Math.max(0, (clientX - left - insetPx) / travel));
}

/** A press on the track: always answers, even exactly at the middle. */
export function pressAt(state: SliderState, fraction: number, scale: SliderScale): SliderState {
  if (!Number.isFinite(fraction)) return state;
  return { touched: true, value: fractionToValue(fraction, scale) };
}

/** A value reported by the control itself (an input event, a key): answers with the snapped, clamped value. */
export function setFromInput(state: SliderState, raw: number, scale: SliderScale): SliderState {
  if (!Number.isFinite(raw)) return state;
  return { touched: true, value: snap(raw, scale) };
}

/** Every value the slider can take, in order, ends included. */
export function tickValues(scale: SliderScale): number[] {
  const count = Math.round((scale.max - scale.min) / scale.step) + 1;
  return Array.from({ length: count }, (_, i) => scale.min + i * scale.step);
}

/** Where a value sits along the track, 0 to 1. */
export function tickFraction(value: number, scale: SliderScale): number {
  return (value - scale.min) / (scale.max - scale.min);
}
