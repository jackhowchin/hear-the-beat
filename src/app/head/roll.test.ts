import { describe, expect, it } from "vitest";
import { rollFromEyeCorners, summarizeNeutral, toPixels } from "./roll";

// A raw (unmirrored) frame: the participant's right eye is on the image left.
const W = 640;
const H = 480;
const eyes = (tiltDegToParticipantRight: number, dist = 100) => {
  const a = (tiltDegToParticipantRight * Math.PI) / 180;
  const cx = 320;
  const cy = 240;
  // image-left eye goes down (larger y) for a tilt to the participant's right
  return {
    left: { x: cx - (dist / 2) * Math.cos(a), y: cy + (dist / 2) * Math.sin(a) },
    right: { x: cx + (dist / 2) * Math.cos(a), y: cy - (dist / 2) * Math.sin(a) },
  };
};

describe("rollFromEyeCorners", () => {
  it("is 0 for level eyes", () => {
    const e = eyes(0);
    expect(rollFromEyeCorners(e.left, e.right)).toBeCloseTo(0, 9);
  });

  it("is positive for a tilt to the participant's right, negative for the left", () => {
    const r = eyes(15);
    const l = eyes(-15);
    expect(rollFromEyeCorners(r.left, r.right)).toBeCloseTo(15, 6);
    expect(rollFromEyeCorners(l.left, l.right)).toBeCloseTo(-15, 6);
  });

  it("does not depend on the order of the two points (landmark labels)", () => {
    const e = eyes(20);
    expect(rollFromEyeCorners(e.right, e.left)).toBeCloseTo(rollFromEyeCorners(e.left, e.right)!, 9);
  });

  it("flips sign for a source that is mirrored before MediaPipe sees it", () => {
    const e = eyes(20);
    expect(rollFromEyeCorners(e.left, e.right, true)).toBeCloseTo(-20, 6);
  });

  it("returns null for non-finite points or a vertical line", () => {
    expect(rollFromEyeCorners({ x: Number.NaN, y: 0 }, { x: 1, y: 0 })).toBeNull();
    expect(rollFromEyeCorners({ x: 5, y: 0 }, { x: 5, y: 10 })).toBeNull();
  });

  it("regression: pixel coordinates, not normalized ones, give the true angle on a 4:3 frame", () => {
    const e = eyes(20);
    const n = (p: { x: number; y: number }) => ({ x: p.x / W, y: p.y / H });
    const viaPixels = rollFromEyeCorners(toPixels(n(e.left), W, H), toPixels(n(e.right), W, H))!;
    const viaNormalized = rollFromEyeCorners(n(e.left), n(e.right))!;
    expect(viaPixels).toBeCloseTo(20, 6);
    expect(Math.abs(viaNormalized - 20)).toBeGreaterThan(3); // normalized skews by the aspect ratio
  });
});

describe("summarizeNeutral", () => {
  it("returns mean, count and sd, and null for nothing", () => {
    expect(summarizeNeutral([])).toBeNull();
    const s = summarizeNeutral([1, 3])!;
    expect(s).toEqual({ neutral_deg: 2, frames: 2, sd_deg: 1 });
  });
});
