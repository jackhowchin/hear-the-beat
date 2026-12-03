/**
 * FAKE. A scripted stand-in for the webcam head tracker (lane M3 replaces it behind `HeadTrackerPort`). It
 * "tilts" on a script of `{ at_ms, dir }` entries, counted from the moment `start` is called, and reports the
 * key (`ArrowLeft` or `ArrowRight`) a real tracker would dispatch. Optionally emits a raw roll row per frame.
 */
import { DEFAULT_CONFIG, type Config } from "../../shared/config";
import { makeRunId, type RunId } from "../../shared/ids";
import type { HeadRollRow } from "../../shared/protocols/logger";
import type { ClockPort, EventSink, HeadTrackerPort, HeadTrackerStart, LinkStatus, TimerHandle, Unsubscribe } from "../../shared/ports";

/** FAKE value: scripted tilts overshoot the on threshold by this factor so a detector would fire. */
const FAKE_TILT_OVERSHOOT = 1.5;

export interface TiltScriptEntry {
  /** Ms after `start`. */
  at_ms: number;
  dir: "left" | "right";
}

export class FakeHeadTracker implements HeadTrackerPort {
  private readonly clock: ClockPort;
  private readonly cfg: Config;
  private readonly script: readonly TiltScriptEntry[];
  private readonly emitRoll: boolean;
  private readonly run: RunId;
  private eventListeners = new Set<EventSink>();
  private rollListeners = new Set<(r: HeadRollRow) => void>();
  private keyListeners = new Set<(k: "ArrowLeft" | "ArrowRight") => void>();
  private timers = new Set<TimerHandle>();
  private neutralDeg = 0;
  private tiltRoll = 0;
  private active = false;

  constructor(opts: { clock: ClockPort; cfg?: Config; script?: readonly TiltScriptEntry[]; emitRoll?: boolean; run?: RunId }) {
    this.clock = opts.clock;
    this.cfg = opts.cfg ?? DEFAULT_CONFIG;
    this.script = opts.script ?? [];
    this.emitRoll = opts.emitRoll ?? false;
    this.run = opts.run ?? makeRunId(1);
  }

  async calibrateNeutral(): Promise<{ neutral_deg: number }> {
    this.neutralDeg = 0;
    const t = this.clock.nowMs();
    for (const l of this.eventListeners) l({ t, src: "head", ev: "neutral_set", block: null, attempt: null, d: { neutral_deg: 0, frames: this.cfg.tilt.neutralCalibrationFrames, sd_deg: 0 } });
    return { neutral_deg: 0 };
  }

  private after(ms: number, fn: () => void): void {
    const h = this.clock.setTimeout(() => {
      this.timers.delete(h);
      if (this.active) fn();
    }, ms);
    this.timers.add(h);
  }

  start(args: HeadTrackerStart): void {
    this.active = true;
    const tilt = this.cfg.tilt;
    const dwellMs = (tilt.consecutiveFrames / tilt.nominalFrameRateHz) * 1000;
    for (const entry of this.script) {
      this.after(entry.at_ms, () => {
        const sign = entry.dir === "left" ? -1 : 1;
        const roll = sign * tilt.onDeg * FAKE_TILT_OVERSHOOT;
        this.tiltRoll = roll;
        this.after(tilt.refractoryMs, () => (this.tiltRoll = 0));
        const d = { roll_deg: roll, neutral_deg: this.neutralDeg, dwell_frames: tilt.consecutiveFrames, dwell_ms: dwellMs };
        const base = { t: this.clock.nowMs(), block: args.segment, attempt: args.attempt };
        for (const l of this.eventListeners) l(entry.dir === "left" ? { ...base, src: "head", ev: "tilt_left", d } : { ...base, src: "head", ev: "tilt_right", d });
        for (const l of this.keyListeners) l(entry.dir === "left" ? tilt.leftKey : tilt.rightKey);
      });
    }
    if (this.emitRoll) this.frame();
  }

  private frame(): void {
    this.after(1000 / this.cfg.tilt.nominalFrameRateHz, () => {
      const t = this.clock.nowMs();
      const row: HeadRollRow = { run_id: this.run, t_ms: t, roll_deg: this.tiltRoll, face_found: true, frame_t_ms: t };
      for (const l of this.rollListeners) l(row);
      this.frame();
    });
  }

  stop(): void {
    this.active = false;
    for (const h of this.timers) this.clock.clearTimeout(h);
    this.timers.clear();
  }

  onEvent(listener: EventSink): Unsubscribe {
    this.eventListeners.add(listener);
    return () => this.eventListeners.delete(listener);
  }

  onRoll(listener: (row: HeadRollRow) => void): Unsubscribe {
    this.rollListeners.add(listener);
    return () => this.rollListeners.delete(listener);
  }

  onKey(listener: (key: "ArrowLeft" | "ArrowRight") => void): Unsubscribe {
    this.keyListeners.add(listener);
    return () => this.keyListeners.delete(listener);
  }

  status(): LinkStatus {
    return { name: "webcam", state: "ok", detail: "FAKE scripted head tracker" };
  }

  dispose(): void {
    this.stop();
    this.eventListeners.clear();
    this.rollListeners.clear();
    this.keyListeners.clear();
  }
}
