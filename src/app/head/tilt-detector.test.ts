import { describe, expect, it } from "vitest";
import { DEFAULT_CONFIG } from "../../shared/config";
import { TiltDetector, type DetectorEvent, type TiltSample } from "./tilt-detector";
import { FRAME_MS, addNoise, bobbing, concat, dropout, noisy, still, tiltShape, trace, withOverride, type RollFn } from "./synthetic-traces";

const cfg = DEFAULT_CONFIG.tilt;

function run(samples: TiltSample[], neutral = 0): DetectorEvent[] {
  const d = new TiltDetector(cfg, neutral);
  return samples.flatMap((s) => d.push(s));
}
const tilts = (ev: DetectorEvent[]) => ev.filter((e): e is Extract<DetectorEvent, { kind: "tilt" }> => e.kind === "tilt");
const dirs = (ev: DetectorEvent[]) => tilts(ev).map((e) => e.dir);
const frames = (ms: number) => Math.round(ms / FRAME_MS);

describe("clean tilts", () => {
  it("emits one event per tilt, with the right side and payload", () => {
    const left = tiltShape(-20, 400);
    const right = tiltShape(20, 400);
    const s = concat([{ fn: still(0), ms: 500 }, left, { fn: still(0), ms: 500 }, right, { fn: still(0), ms: 500 }]);
    const ev = run(s);
    expect(dirs(ev)).toEqual(["left", "right"]);
    const first = tilts(ev)[0]!;
    expect(first.dwell_frames).toBe(cfg.consecutiveFrames);
    expect(first.neutral_deg).toBe(0);
    expect(first.roll_deg).toBeLessThan(-cfg.onDeg);
    expect(first.dwell_ms).toBeCloseTo((cfg.consecutiveFrames - 1) * FRAME_MS, 3);
  });

  it("counts 40 scripted tilts alternating sides exactly, with noise", () => {
    const parts: Array<{ fn: RollFn; ms: number }> = [{ fn: still(0), ms: 600 }];
    for (let i = 0; i < 40; i++) {
      parts.push(tiltShape(i % 2 === 0 ? -18 : 18, 350), { fn: still(0), ms: 700 });
    }
    const ev = run(addNoise(concat(parts), 1.2, 7));
    expect(tilts(ev)).toHaveLength(40);
    expect(dirs(ev).filter((d) => d === "left")).toHaveLength(20);
  });

  it("fires once for a tilt that is held for seconds (never double-fires)", () => {
    const ev = run(concat([{ fn: still(0), ms: 300 }, tiltShape(25, 5000), { fn: still(0), ms: 300 }]));
    expect(tilts(ev)).toHaveLength(1);
  });

  it("does not fire when the tilt stays at or below the on threshold", () => {
    expect(tilts(run(concat([{ fn: still(0), ms: 300 }, tiltShape(cfg.onDeg - 1, 1000), { fn: still(0), ms: 300 }])))).toHaveLength(0);
    // strictly greater than: exactly onDeg does not count
    expect(tilts(run(concat([{ fn: still(0), ms: 300 }, tiltShape(cfg.onDeg, 1000), { fn: still(0), ms: 300 }])))).toHaveLength(0);
  });

  it("needs the configured number of consecutive frames", () => {
    for (const n of [1, 2]) {
      const s = concat([{ fn: still(0), ms: 300 }, { fn: still(20), ms: n * FRAME_MS }, { fn: still(0), ms: 300 }]);
      expect(tilts(run(s))).toHaveLength(0);
    }
    const s3 = concat([{ fn: still(0), ms: 300 }, { fn: still(20), ms: cfg.consecutiveFrames * FRAME_MS }, { fn: still(0), ms: 300 }]);
    expect(tilts(run(s3))).toHaveLength(1);
  });

  it("measures against a per-participant neutral", () => {
    // neutral 8: a roll of 21 is a right tilt (+13), a roll of -5 is a left tilt (-13)
    expect(dirs(run(concat([{ fn: still(8), ms: 400 }, { fn: still(21), ms: 400 }, { fn: still(8), ms: 400 }]), 8))).toEqual(["right"]);
    expect(dirs(run(concat([{ fn: still(8), ms: 400 }, { fn: still(-5), ms: 400 }, { fn: still(8), ms: 400 }]), 8))).toEqual(["left"]);
    // the same resting roll of 8 against a neutral of 0 is inside the band, no event
    expect(run(concat([{ fn: still(0), ms: 400 }, { fn: still(8), ms: 2000 }]), 0)).toEqual([]);
  });
});

describe("hysteresis and refractory", () => {
  it("does not re-fire while the head hovers between off and on after a tilt", () => {
    const wobble = (t: number) => (Math.floor(t / 200) % 2 === 0 ? 15 : 9); // above on, then between off and on
    const s = concat([{ fn: still(0), ms: 300 }, { fn: wobble, ms: 3000 }]);
    expect(tilts(run(s))).toHaveLength(1);
  });

  it("re-arms after the head returns below off, and fires again after the refractory period", () => {
    const s = concat([
      { fn: still(0), ms: 300 },
      tiltShape(20, 300),
      { fn: still(0), ms: cfg.refractoryMs + 200 },
      tiltShape(20, 300),
      { fn: still(0), ms: 300 },
    ]);
    expect(tilts(run(s))).toHaveLength(2);
  });

  it("blocks a second tilt that starts and ends inside the refractory period", () => {
    // first tilt emits ~2 frames into its hold; the head snaps back below off, then a 3-frame tilt to the other
    // side fits entirely inside the refractory window
    const first = tiltShape(20, 200, 60);
    const s = concat([
      { fn: still(0), ms: 300 },
      first,
      { fn: still(0), ms: 2 * FRAME_MS },
      { fn: still(-20), ms: cfg.consecutiveFrames * FRAME_MS },
      { fn: still(0), ms: 1000 },
    ]);
    const ev = run(s);
    expect(dirs(ev)).toEqual(["right"]);
  });

  it("fires a held second tilt only once the refractory period is over, if the head was re-armed in between", () => {
    const d = new TiltDetector(cfg);
    const s = concat([
      { fn: still(0), ms: 300 },
      { fn: still(20), ms: 5 * FRAME_MS },
      { fn: still(0), ms: 2 * FRAME_MS }, // re-armed inside the refractory window
      { fn: still(-20), ms: 1500 },
      { fn: still(0), ms: 300 },
    ]);
    const emits: Array<{ t: number; dir: string }> = [];
    for (const x of s) for (const e of d.push(x)) if (e.kind === "tilt") emits.push({ t: x.t_ms, dir: e.dir });
    expect(emits.map((e) => e.dir)).toEqual(["right", "left"]);
    expect(emits[1]!.t - emits[0]!.t).toBeGreaterThanOrEqual(cfg.refractoryMs);
  });

  it("does not fire a tilt in the first frames of the trace before the head was seen at rest", () => {
    // starts tilted: disarmed until a frame below off
    const s = concat([{ fn: still(20), ms: 1000 }, { fn: still(0), ms: 300 }]);
    expect(tilts(run(s))).toHaveLength(0);
  });
});

describe("rhythmic bobbing is not a tilt", () => {
  it.each([1, 2, 3])("ignores roll leakage of 6 degrees at %i Hz with noise, over a minute", (hz) => {
    const s = trace(noisy(bobbing(6, hz), 1, 11), 60_000);
    expect(run(s)).toHaveLength(0);
  });

  it("ignores fast bobbing whose peaks clear on_deg for less than the required frames", () => {
    // 14 degree amplitude at 3 Hz is above 12 degrees for about 57 ms: 1 or 2 frames, never 3
    const s = trace(bobbing(14, 3), 60_000);
    expect(tilts(run(s))).toHaveLength(0);
  });

  it("ignores a 40 bob block where only pitch moves (roll stays at rest with noise)", () => {
    const s = trace(noisy(still(1.5), 1.5, 5), 40 * 700);
    expect(run(s)).toHaveLength(0);
  });

  it("bobbing on top of a held tilt does not add events", () => {
    const s = concat([{ fn: still(0), ms: 300 }, { fn: (t) => 18 + bobbing(5, 2)(t), ms: 4000 }]);
    expect(tilts(run(s))).toHaveLength(1);
  });
});

describe("slow drift", () => {
  it("stays quiet while the head drifts inside the on band", () => {
    const s = trace((t) => (t / 120_000) * (cfg.onDeg - 1), 120_000); // slow lean up to 11 degrees
    expect(run(s)).toHaveLength(0);
  });

  it("fires once when a slow lean crosses on_deg, and not again while it stays there with noise", () => {
    const s = trace(noisy((t) => Math.min(25, t / 800), 0.8, 3), 60_000);
    const ev = tilts(run(s));
    expect(ev).toHaveLength(1);
    expect(ev[0]!.dir).toBe("right");
  });

  it("does not chatter when the roll hovers around on_deg with noise", () => {
    const s = concat([{ fn: still(0), ms: 300 }, { fn: noisy(still(cfg.onDeg + 0.5), 1.5, 9), ms: 30_000 }]);
    expect(tilts(run(s)).length).toBeLessThanOrEqual(1);
  });

  it("a lean back to rest does not fire the opposite side", () => {
    const s = concat([{ fn: still(0), ms: 300 }, tiltShape(20, 500, 3000), { fn: still(0), ms: 1000 }]);
    expect(dirs(run(s))).toEqual(["right"]);
  });
});

describe("landmark glitches", () => {
  it("ignores single-frame spikes of any size, sign and spacing", () => {
    const r = [60, -60, 89, -89, 30, -30];
    let fn = still(0);
    r.forEach((v, i) => (fn = withOverride(fn, 1000 + i * 500, 1000 + i * 500 + FRAME_MS * 0.9, v)));
    const s = trace(fn, 5000);
    expect(tilts(run(s))).toHaveLength(0);
  });

  it("ignores two-frame spikes", () => {
    let fn = still(0);
    for (let i = 0; i < 6; i++) fn = withOverride(fn, 1000 + i * 500, 1000 + i * 500 + FRAME_MS * 1.9, i % 2 ? -50 : 50);
    expect(tilts(run(trace(fn, 5000)))).toHaveLength(0);
  });

  it("a spike on the opposite side in the middle of a tilt restarts the count instead of firing the wrong way", () => {
    const s = concat([{ fn: still(0), ms: 300 }, { fn: still(20), ms: 2 * FRAME_MS }, { fn: still(-20), ms: 1 * FRAME_MS }, { fn: still(20), ms: 2 * FRAME_MS }, { fn: still(0), ms: 400 }]);
    expect(tilts(run(s))).toHaveLength(0);
  });

  it("treats NaN and Infinity as no face", () => {
    const d = new TiltDetector(cfg);
    const out: DetectorEvent[] = [];
    out.push(...d.push({ t_ms: 0, roll_deg: 0 }));
    out.push(...d.push({ t_ms: 33, roll_deg: Number.NaN }));
    out.push(...d.push({ t_ms: 66, roll_deg: Number.POSITIVE_INFINITY }));
    out.push(...d.push({ t_ms: 100, roll_deg: 0 }));
    expect(out).toEqual([]);
  });
});

describe("dropouts", () => {
  it("holds state through a 300 ms dropout in the middle of building a tilt, then fires once", () => {
    const s = concat([{ fn: still(0), ms: 300 }, { fn: still(20), ms: 2 * FRAME_MS }, { fn: dropout(), ms: 300 }, { fn: still(20), ms: 600 }, { fn: still(0), ms: 300 }]);
    const ev = run(s);
    expect(tilts(ev)).toHaveLength(1);
    expect(ev.filter((e) => e.kind !== "tilt")).toHaveLength(0); // a held dropout is not reported as face_lost
  });

  it("regression: a dropout of exactly dropoutHoldMs at 30 fps holds (float rounding of the frame period)", () => {
    const n = frames(cfg.dropoutHoldMs);
    const s = concat([{ fn: still(0), ms: 300 }, { fn: still(20), ms: FRAME_MS }, { fn: dropout(), ms: n * FRAME_MS }, { fn: still(20), ms: 600 }, { fn: still(0), ms: 300 }]);
    expect(tilts(run(s))).toHaveLength(1);
  });

  it("resets after a dropout longer than the hold: a tilt that was not seen to begin is not fired late", () => {
    const s = concat([
      { fn: still(0), ms: 300 },
      { fn: still(20), ms: 2 * FRAME_MS },
      { fn: dropout(), ms: 600 },
      { fn: still(20), ms: 1500 }, // still tilted when the face comes back
      { fn: still(0), ms: 400 },
    ]);
    const ev = run(s);
    expect(tilts(ev)).toHaveLength(0);
    expect(ev.map((e) => e.kind)).toEqual(["face_lost", "face_found"]);
    const found = ev.find((e) => e.kind === "face_found") as Extract<DetectorEvent, { kind: "face_found" }>;
    expect(found.lost_for_ms).toBeGreaterThan(550);
    expect(found.lost_for_ms).toBeLessThan(700);
  });

  it("after a long dropout the next real tilt works once the head is seen at rest", () => {
    const s = concat([{ fn: still(0), ms: 300 }, { fn: dropout(), ms: 800 }, { fn: still(0), ms: 400 }, tiltShape(-20, 400), { fn: still(0), ms: 300 }]);
    expect(dirs(run(s))).toEqual(["left"]);
  });

  it("hand crossing the face after the tilt fired: no double fire, tilt still held", () => {
    const s = concat([{ fn: still(0), ms: 300 }, { fn: still(20), ms: 500 }, { fn: dropout(), ms: 250 }, { fn: still(20), ms: 1000 }, { fn: still(0), ms: 300 }]);
    expect(tilts(run(s))).toHaveLength(1);
  });

  it("hand crossing hides the return to rest, then the next tilt fires once", () => {
    const s = concat([
      { fn: still(0), ms: 300 },
      { fn: still(20), ms: 400 },
      { fn: dropout(), ms: 250 },
      { fn: still(0), ms: 600 },
      tiltShape(20, 400),
      { fn: still(0), ms: 300 },
    ]);
    expect(dirs(run(s))).toEqual(["right", "right"]);
  });

  it("clapping hands crossing the face every 750 ms never fire anything", () => {
    // face hidden 250 ms of every 750, with a garbage first frame as the face reappears
    const period = 750;
    const fn = (t: number) => {
      const phase = t % period;
      if (phase < 250) return null;
      if (phase < 250 + FRAME_MS) return 55; // half-occluded landmarks on the first frame back
      return 0;
    };
    const ev = run(trace(noisy(fn, 0.8, 21), 60_000));
    expect(tilts(ev)).toHaveLength(0);
  });

  it("a stall with no frames longer than the hold counts as a dropout", () => {
    const a = concat([{ fn: still(0), ms: 300 }, { fn: still(20), ms: 2 * FRAME_MS }]);
    const lastT = a[a.length - 1]!.t_ms;
    const b = trace(still(20), 600, lastT + 1000);
    const ev = run([...a, ...b]);
    expect(tilts(ev)).toHaveLength(0);
    expect(ev.map((e) => e.kind)).toEqual(["face_found"]);
  });

  it("dropouts before any face was seen produce nothing", () => {
    expect(run(trace(dropout(), 2000))).toEqual([]);
  });

  it("reports face_lost once per dropout, not once per null frame", () => {
    const ev = run(concat([{ fn: still(0), ms: 300 }, { fn: dropout(), ms: 2000 }, { fn: still(0), ms: 300 }]));
    expect(ev.map((e) => e.kind)).toEqual(["face_lost", "face_found"]);
  });
});

describe("input hygiene", () => {
  it("ignores samples whose time does not advance (regression: a duplicate frame must not count twice)", () => {
    const d = new TiltDetector(cfg);
    const out: DetectorEvent[] = [];
    out.push(...d.push({ t_ms: 0, roll_deg: 0 }));
    out.push(...d.push({ t_ms: 33, roll_deg: 20 }));
    out.push(...d.push({ t_ms: 33, roll_deg: 20 }));
    out.push(...d.push({ t_ms: 20, roll_deg: 20 }));
    out.push(...d.push({ t_ms: 66, roll_deg: 20 }));
    expect(out).toEqual([]);
    out.push(...d.push({ t_ms: 100, roll_deg: 20 }));
    expect(tilts(out)).toHaveLength(1);
  });

  it("setNeutral clears a half-built count and disarms until rest", () => {
    const d = new TiltDetector(cfg);
    d.push({ t_ms: 0, roll_deg: 0 });
    d.push({ t_ms: 33, roll_deg: 20 });
    d.push({ t_ms: 66, roll_deg: 20 });
    d.setNeutral(20);
    expect(d.isArmed).toBe(false);
    expect(d.push({ t_ms: 100, roll_deg: 20 })).toEqual([]);
    expect(d.isArmed).toBe(true);
  });

  it("reset keeps the neutral and forgets time", () => {
    const d = new TiltDetector(cfg, 5);
    d.push({ t_ms: 1000, roll_deg: 5 });
    d.reset();
    expect(d.neutralDeg).toBe(5);
    expect(d.push({ t_ms: 10, roll_deg: 5 })).toEqual([]); // earlier t is accepted after reset, no face_found
  });
});
