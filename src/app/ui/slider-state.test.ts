import { describe, expect, it } from "vitest";
import { RATING_VALUES, TLX_VALUES } from "./form-labels";
import { RATING_SCALE, TLX_SCALE } from "../../shared/forms";
import {
  UNTOUCHED,
  fractionToValue,
  pointerFraction,
  pressAt,
  setFromInput,
  tickFraction,
  tickValues,
  type SliderScale,
} from "./slider-state";

const rating: SliderScale = { min: RATING_SCALE.min, max: RATING_SCALE.max, step: 1 };
const tlx: SliderScale = { min: TLX_SCALE.min, max: TLX_SCALE.max, step: 5 };

describe("slider state: untouched to touched", () => {
  it("starts with no answer and not touched", () => {
    expect(UNTOUCHED).toEqual({ touched: false, value: null });
  });

  it("a first press exactly at the middle registers an answer (a native range fires no event there)", () => {
    expect(pressAt(UNTOUCHED, 0.5, rating)).toEqual({ touched: true, value: 4 });
    expect(pressAt(UNTOUCHED, 0.5, tlx)).toEqual({ touched: true, value: 50 });
  });

  it("a press always updates the value, touched or not, and never mutates the old state", () => {
    const first = pressAt(UNTOUCHED, 0, rating);
    const second = pressAt(first, 1, rating);
    expect(first).toEqual({ touched: true, value: 1 });
    expect(second).toEqual({ touched: true, value: 7 });
    expect(UNTOUCHED).toEqual({ touched: false, value: null });
  });

  it("an input event from the control registers the value, snapped and clamped", () => {
    expect(setFromInput(UNTOUCHED, 5, rating)).toEqual({ touched: true, value: 5 });
    expect(setFromInput(UNTOUCHED, 37, tlx)).toEqual({ touched: true, value: 35 });
    expect(setFromInput(UNTOUCHED, 99, rating)).toEqual({ touched: true, value: 7 });
  });

  it("a value that is not a number never registers an answer", () => {
    expect(setFromInput(UNTOUCHED, Number.NaN, rating)).toBe(UNTOUCHED);
    expect(setFromInput(UNTOUCHED, Number.POSITIVE_INFINITY, rating)).toBe(UNTOUCHED);
    expect(pressAt(UNTOUCHED, Number.NaN, rating)).toBe(UNTOUCHED);
  });
});

describe("slider state: pointer fraction to step value", () => {
  it("maps the ends and the middle", () => {
    expect(fractionToValue(0, rating)).toBe(1);
    expect(fractionToValue(1, rating)).toBe(7);
    expect(fractionToValue(0.5, rating)).toBe(4);
    expect(fractionToValue(0, tlx)).toBe(0);
    expect(fractionToValue(1, tlx)).toBe(100);
  });

  it("rounds to the nearest step, with the boundary between two steps going to the upper one", () => {
    expect(fractionToValue(0.07, tlx)).toBe(5);
    expect(fractionToValue(0.02, tlx)).toBe(0);
    expect(fractionToValue(1 / 12 - 0.001, rating)).toBe(1);
    expect(fractionToValue(1 / 12 + 0.001, rating)).toBe(2);
  });

  it("clamps a fraction outside the track", () => {
    expect(fractionToValue(-3, rating)).toBe(1);
    expect(fractionToValue(9, tlx)).toBe(100);
  });

  it("every value a scale offers is reached from its own tick position and nothing else comes out", () => {
    for (const v of RATING_VALUES) expect(fractionToValue(tickFraction(v, rating), rating)).toBe(v);
    for (const v of TLX_VALUES) expect(fractionToValue(tickFraction(v, tlx), tlx)).toBe(v);
    for (let f = -0.1; f <= 1.1; f += 0.003) {
      expect(TLX_VALUES).toContain(fractionToValue(f, tlx));
      expect(RATING_VALUES).toContain(fractionToValue(f, rating));
    }
  });

  it("converts a pointer position to a fraction with the thumb inset at both ends", () => {
    expect(pointerFraction(100, 100, 400, 20)).toBe(0);
    expect(pointerFraction(500, 100, 400, 20)).toBe(1);
    expect(pointerFraction(300, 100, 400, 20)).toBe(0.5);
    expect(pointerFraction(105, 100, 400, 20)).toBe(0);
    expect(pointerFraction(900, 100, 400, 20)).toBe(1);
    expect(pointerFraction(160, 100, 400, 0)).toBeCloseTo(0.15);
  });

  it("a track narrower than the thumb never divides by zero", () => {
    expect(pointerFraction(10, 0, 10, 10)).toBe(0);
  });
});

describe("slider state: ticks", () => {
  it("has 7 ticks for a rating and 21 for TLX, ends included", () => {
    expect(tickValues(rating)).toEqual([1, 2, 3, 4, 5, 6, 7]);
    expect(tickValues(tlx)).toHaveLength(21);
    expect(tickValues(tlx)[0]).toBe(0);
    expect(tickValues(tlx).at(-1)).toBe(100);
  });

  it("puts the first tick at 0 and the last at 1", () => {
    expect(tickFraction(1, rating)).toBe(0);
    expect(tickFraction(7, rating)).toBe(1);
    expect(tickFraction(25, tlx)).toBe(0.25);
  });
});
