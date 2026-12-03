/**
 * The camera-free half of the head tracker: takes one roll sample per frame and turns it into what
 * `HeadTrackerPort` promises (events, raw roll rows, key presses, neutral calibration, link status). The
 * browser half (`mediapipe-head-tracker.ts`) only produces the samples. Keeping them apart lets the whole port
 * be tested on synthetic traces with no webcam and no DOM.
 */
import { DEFAULT_CONFIG, type Config } from "../../shared/config";
import type { EventDraft } from "../../shared/events";
import { makeRunId, type RunId } from "../../shared/ids";
import type { EventSink, HeadTrackerPort, HeadTrackerStart, LinkStatus, Unsubscribe } from "../../shared/ports";
import type { HeadRollRow } from "../../shared/protocols/logger";
import type { MasterMs } from "../../shared/time";
import { FrameStats, statusFromStats } from "./link-stats";
import { summarizeNeutral } from "./roll";
import { TiltDetector, type DetectorEvent } from "./tilt-detector";

type ArrowKey = "ArrowLeft" | "ArrowRight";

export interface FrameInput {
  /** Master time (`performance.now()`) when the frame was processed. */
  t_ms: MasterMs;
  /** The video frame's own timestamp, for jitter analysis. */
  frame_t_ms: number;
  /** Degrees, positive to the participant's right. Null: no face found. */
  roll_deg: number | null;
}

/** What the debug page shows for every frame. */
export interface FrameReport extends FrameInput {
  face_found: boolean;
  neutral_deg: number;
  armed: boolean;
  fps: number | null;
  active: boolean;
}

export interface HeadTrackerCoreOptions {
  cfg?: Config;
  run?: RunId;
  /** Master clock, `performance.now()` in the browser. */
  now: () => MasterMs;
  /** Called for every tilt. The browser half dispatches a real `KeyboardEvent` here. */
  dispatchKey: (key: ArrowKey) => void;
  calibrationTimeoutMs?: number;
}

interface Calibration {
  rolls: number[];
  resolve: (r: { neutral_deg: number }) => void;
  reject: (e: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

export class HeadTrackerCore implements HeadTrackerPort {
  private readonly cfg: Config;
  private readonly run: RunId;
  private readonly now: () => MasterMs;
  private readonly dispatchKey: (key: ArrowKey) => void;
  private readonly calibrationTimeoutMs: number;
  private readonly detector: TiltDetector;
  private readonly stats: FrameStats;

  private eventListeners = new Set<EventSink>();
  private rollListeners = new Set<(row: HeadRollRow) => void>();
  private keyListeners = new Set<(key: ArrowKey) => void>();
  private frameListeners = new Set<(r: FrameReport) => void>();

  private segment: HeadTrackerStart | null = null;
  private calibration: Calibration | null = null;
  private ready = false;
  private failure: string | null = null;

  constructor(opts: HeadTrackerCoreOptions) {
    this.cfg = opts.cfg ?? DEFAULT_CONFIG;
    this.run = opts.run ?? makeRunId(1);
    this.now = opts.now;
    this.dispatchKey = opts.dispatchKey;
    this.calibrationTimeoutMs = opts.calibrationTimeoutMs ?? this.cfg.tilt.calibrationTimeoutMs;
    this.stats = new FrameStats(this.cfg.tilt.statsWindowFrames);
    this.detector = new TiltDetector(this.cfg.tilt);
  }

  /* ---------- lifecycle the browser half drives ---------- */

  setReady(ready: boolean): void {
    this.ready = ready;
    if (ready) this.failure = null;
  }

  setFailure(reason: string): void {
    this.failure = reason;
    this.ready = false;
  }

  /* ---------- HeadTrackerPort ---------- */

  start(args: HeadTrackerStart): void {
    this.detector.reset();
    this.segment = args;
  }

  stop(): void {
    this.segment = null;
  }

  calibrateNeutral(): Promise<{ neutral_deg: number }> {
    if (this.calibration) return Promise.reject(new Error("calibration already running"));
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.calibration = null;
        reject(new Error("neutral calibration timed out: too few frames with a face"));
      }, this.calibrationTimeoutMs);
      this.calibration = { rolls: [], resolve, reject, timer };
    });
  }

  onEvent(listener: EventSink): Unsubscribe {
    this.eventListeners.add(listener);
    return () => this.eventListeners.delete(listener);
  }

  onRoll(listener: (row: HeadRollRow) => void): Unsubscribe {
    this.rollListeners.add(listener);
    return () => this.rollListeners.delete(listener);
  }

  onKey(listener: (key: ArrowKey) => void): Unsubscribe {
    this.keyListeners.add(listener);
    return () => this.keyListeners.delete(listener);
  }

  /** Not part of the port: every frame with detector state, for the debug page. */
  onFrame(listener: (r: FrameReport) => void): Unsubscribe {
    this.frameListeners.add(listener);
    return () => this.frameListeners.delete(listener);
  }

  status(): LinkStatus {
    return statusFromStats(
      this.stats,
      { ready: this.ready, failure: this.failure, running: this.segment !== null, now_ms: this.now() },
      this.cfg.validation.headStreamMinRateHz,
      this.cfg.tilt,
    );
  }

  dispose(): void {
    this.stop();
    if (this.calibration) {
      clearTimeout(this.calibration.timer);
      this.calibration.reject(new Error("head tracker disposed during calibration"));
      this.calibration = null;
    }
    this.eventListeners.clear();
    this.rollListeners.clear();
    this.keyListeners.clear();
    this.frameListeners.clear();
  }

  /* ---------- one frame ---------- */

  processFrame(f: FrameInput): void {
    const faceFound = f.roll_deg !== null && Number.isFinite(f.roll_deg);
    const roll = faceFound ? f.roll_deg : null;
    this.stats.add(f.t_ms, faceFound);
    const active = this.segment !== null;

    if (active) {
      const row: HeadRollRow = { run_id: this.run, t_ms: f.t_ms, roll_deg: roll, face_found: faceFound, frame_t_ms: f.frame_t_ms };
      for (const l of this.rollListeners) l(row);
    }

    if (this.calibration) {
      this.feedCalibration(f.t_ms, roll);
    } else if (active) {
      for (const ev of this.detector.push({ t_ms: f.t_ms, roll_deg: roll })) this.emitDetectorEvent(f.t_ms, ev);
    }

    if (this.frameListeners.size > 0) {
      const report: FrameReport = {
        ...f,
        roll_deg: roll,
        face_found: faceFound,
        neutral_deg: this.detector.neutralDeg,
        armed: this.detector.isArmed,
        fps: this.stats.fps(),
        active,
      };
      for (const l of this.frameListeners) l(report);
    }
  }

  private feedCalibration(t: MasterMs, roll: number | null): void {
    const cal = this.calibration;
    if (!cal || roll === null) return;
    cal.rolls.push(roll);
    if (cal.rolls.length < this.cfg.tilt.neutralCalibrationFrames) return;
    clearTimeout(cal.timer);
    this.calibration = null;
    const summary = summarizeNeutral(cal.rolls);
    if (!summary) return;
    this.detector.setNeutral(summary.neutral_deg);
    this.emit({
      t,
      src: "head",
      ev: "neutral_set",
      block: this.segment?.segment ?? null,
      attempt: this.segment?.attempt ?? null,
      d: { neutral_deg: summary.neutral_deg, frames: summary.frames, sd_deg: summary.sd_deg },
    });
    cal.resolve({ neutral_deg: summary.neutral_deg });
  }

  private emitDetectorEvent(t: MasterMs, ev: DetectorEvent): void {
    const base = { t, block: this.segment?.segment ?? null, attempt: this.segment?.attempt ?? null };
    switch (ev.kind) {
      case "tilt": {
        const d = { roll_deg: ev.roll_deg, neutral_deg: ev.neutral_deg, dwell_frames: ev.dwell_frames, dwell_ms: ev.dwell_ms };
        this.emit(ev.dir === "left" ? { ...base, src: "head", ev: "tilt_left", d } : { ...base, src: "head", ev: "tilt_right", d });
        const key = ev.dir === "left" ? this.cfg.tilt.leftKey : this.cfg.tilt.rightKey;
        this.dispatchKey(key);
        for (const l of this.keyListeners) l(key);
        break;
      }
      case "face_lost":
        this.emit({ ...base, src: "head", ev: "face_lost", d: {} });
        break;
      case "face_found":
        this.emit({ ...base, src: "head", ev: "face_found", d: { lost_for_ms: ev.lost_for_ms } });
        break;
    }
  }

  private emit(draft: EventDraft): void {
    for (const l of this.eventListeners) l(draft);
  }
}
