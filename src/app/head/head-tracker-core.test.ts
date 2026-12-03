import { afterEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_CONFIG } from "../../shared/config";
import type { EventDraft } from "../../shared/events";
import { makeRunId } from "../../shared/ids";
import type { HeadRollRow } from "../../shared/protocols/logger";
import { masterMs } from "../../shared/time";
import type { HeadTrackerStart } from "../../shared/ports";
import { HeadTrackerCore } from "./head-tracker-core";
import { FRAME_MS, concat, dropout, still, tiltShape } from "./synthetic-traces";
import type { TiltSample } from "./tilt-detector";

const cfg = DEFAULT_CONFIG;
const START = { segment: "B1", attempt: 1 } as unknown as HeadTrackerStart;

function setup() {
  let nowMs = 0;
  const keys: string[] = [];
  const dispatched: string[] = [];
  const events: EventDraft[] = [];
  const rows: HeadRollRow[] = [];
  const core = new HeadTrackerCore({ cfg, run: makeRunId(3), now: () => masterMs(nowMs), dispatchKey: (k) => dispatched.push(k) });
  core.onKey((k) => keys.push(k));
  core.onEvent((e) => events.push(e));
  core.onRoll((r) => rows.push(r));
  const feed = (samples: TiltSample[]) => {
    for (const s of samples) {
      nowMs = s.t_ms;
      core.processFrame({ t_ms: masterMs(s.t_ms), frame_t_ms: s.t_ms + 5, roll_deg: s.roll_deg });
    }
  };
  return { core, feed, keys, dispatched, events, rows };
}

afterEach(() => vi.useRealTimers());

describe("HeadTrackerCore", () => {
  it("turns a tilt into an event, a key dispatch and a key callback, in that order of meaning", () => {
    const { core, feed, keys, dispatched, events } = setup();
    core.start(START);
    feed(concat([{ fn: still(0), ms: 300 }, tiltShape(-20, 400), { fn: still(0), ms: 400 }, tiltShape(20, 400), { fn: still(0), ms: 300 }]));
    expect(events.map((e) => e.ev)).toEqual(["tilt_left", "tilt_right"]);
    expect(keys).toEqual(["ArrowLeft", "ArrowRight"]);
    expect(dispatched).toEqual(["ArrowLeft", "ArrowRight"]);
    expect(events[0]).toMatchObject({ src: "head", block: "B1", attempt: 1 });
  });

  it("logs every frame raw while active, including no-face frames as null roll, and never thins them", () => {
    const { core, feed, rows } = setup();
    core.start(START);
    const s = concat([{ fn: still(3), ms: 300 }, { fn: dropout(), ms: 200 }, { fn: still(3), ms: 100 }]);
    feed(s);
    expect(rows).toHaveLength(s.length);
    expect(rows[0]).toMatchObject({ run_id: "r3", roll_deg: 3, face_found: true });
    expect(rows[0]!.frame_t_ms).toBeCloseTo(rows[0]!.t_ms + 5, 9);
    const lost = rows.filter((r) => !r.face_found);
    expect(lost.length).toBeGreaterThan(0);
    expect(lost.every((r) => r.roll_deg === null)).toBe(true);
  });

  it("is silent before start and after stop, but still tracks the frame rate", () => {
    const { core, feed, rows, events, keys } = setup();
    feed(concat([{ fn: still(0), ms: 200 }, tiltShape(20, 400), { fn: still(0), ms: 300 }]));
    core.start(START);
    core.stop();
    feed(concat([tiltShape(20, 400), { fn: still(0), ms: 600 }], 1100));
    expect(rows).toHaveLength(0);
    expect(events).toHaveLength(0);
    expect(keys).toHaveLength(0);
    core.setReady(true);
    expect(core.status().state).toBe("ok");
  });

  it("regression: start() after a pause does not report a spurious face_found for the gap while idle", () => {
    const { core, feed, events } = setup();
    core.start(START);
    feed(concat([{ fn: still(0), ms: 300 }]));
    core.stop();
    feed(concat([{ fn: still(0), ms: 5000 }], 1000));
    core.start(START);
    feed(concat([{ fn: still(0), ms: 300 }], 7000));
    expect(events.filter((e) => e.ev === "face_found")).toHaveLength(0);
  });

  it("emits face_lost and face_found for a dropout longer than the hold, with the duration", () => {
    const { core, feed, events } = setup();
    core.start(START);
    feed(concat([{ fn: still(0), ms: 300 }, { fn: dropout(), ms: 900 }, { fn: still(0), ms: 300 }]));
    expect(events.map((e) => e.ev)).toEqual(["face_lost", "face_found"]);
    const found = events[1] as Extract<EventDraft, { ev: "face_found" }>;
    expect(found.d.lost_for_ms).toBeGreaterThan(850);
  });

  it("calibrates neutral as the mean of the configured number of face frames, then measures against it", async () => {
    const { core, feed, events } = setup();
    const p = core.calibrateNeutral();
    // 10 no-face frames first (skipped), then calibration frames around 6 degrees
    const calib = concat([{ fn: dropout(), ms: 10 * FRAME_MS }, { fn: still(0), ms: cfg.tilt.neutralCalibrationFrames * FRAME_MS }]);
    feed(calib.map((x, i) => (x.roll_deg === null ? x : { ...x, roll_deg: 6 + (i % 2 ? 1 : -1) })));
    await expect(p).resolves.toEqual({ neutral_deg: 6 });
    const ns = events.find((e) => e.ev === "neutral_set") as Extract<EventDraft, { ev: "neutral_set" }>;
    expect(ns.d.frames).toBe(cfg.tilt.neutralCalibrationFrames);
    expect(ns.d.sd_deg).toBeCloseTo(1, 6);
    expect(ns.block).toBeNull();
    // after calibration, resting at 6 is not a tilt but 6+13 is
    core.start(START);
    feed(concat([{ fn: still(6), ms: 400 }, { fn: still(19), ms: 400 }, { fn: still(6), ms: 400 }], 3000));
    expect(events.filter((e) => e.ev === "tilt_right")).toHaveLength(1);
  });

  it("does not fire tilts while calibrating", () => {
    const { core, feed, keys } = setup();
    void core.calibrateNeutral();
    feed(concat([{ fn: still(0), ms: 300 }, { fn: still(30), ms: 1000 }]));
    core.start(START);
    expect(keys).toHaveLength(0);
  });

  it("rejects calibration when no face is seen in time", async () => {
    vi.useFakeTimers();
    const { core } = setup();
    const p = core.calibrateNeutral();
    const assertion = expect(p).rejects.toThrow(/timed out/);
    await vi.advanceTimersByTimeAsync(11_000);
    await assertion;
  });

  it("reports the webcam link: failure reason, then ok", () => {
    const { core, feed } = setup();
    expect(core.status().state).toBe("warn");
    core.setFailure("no camera found");
    expect(core.status()).toEqual({ name: "webcam", state: "fail", detail: "no camera found" });
    core.setReady(true);
    feed(concat([{ fn: still(0), ms: 1000 }]));
    expect(core.status().state).toBe("ok");
  });

  it("unsubscribe stops delivery", () => {
    const { core, feed } = setup();
    const got: HeadRollRow[] = [];
    const off = core.onRoll((r) => got.push(r));
    core.start(START);
    feed(concat([{ fn: still(0), ms: 100 }]));
    const n = got.length;
    off();
    feed(concat([{ fn: still(0), ms: 100 }], 1000));
    expect(got).toHaveLength(n);
  });
});
