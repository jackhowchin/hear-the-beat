/**
 * Pure head-tilt detector (decision D11). No browser APIs and no clock: time arrives with every sample.
 *
 * Input: one sample per tracker frame, `{ t_ms, roll_deg }`, with `roll_deg` null when no face was found.
 * Output: events (tilt, face_lost, face_found) per sample, usually none.
 *
 * Rules, all values from `TiltConfig`:
 * - Deviation is `roll - neutral`. Positive (head to the participant's right) is a "right" tilt.
 * - A tilt is emitted when the deviation stays beyond `onDeg` for `consecutiveFrames` frames in a row, all on
 *   the same side. A frame at or below `onDeg` (or a sign flip) restarts the count.
 * - After an emit the detector is disarmed. It re-arms only after a frame below `offDeg` (hysteresis), and no
 *   tilt can be emitted before `refractoryMs` after the last one. A head held tilted therefore fires once.
 * - A dropout (null roll, or a gap in samples) up to `dropoutHoldMs` holds the state, so a hand crossing the face
 *   in the middle of a tilt does not lose it and does not double-fire. A dropout counts as the missing time:
 *   the gap between the last good sample and the next good one, minus one frame period. A longer dropout
 *   resets the count and disarms until the head is seen below `offDeg`, so a tilt that was not seen to
 *   begin is never fired late.
 * - Roll only: pitch (nodding) never reaches this module, which is how bobbing is ignored by construction.
 *   Rhythmic bobbing with some roll leakage stays under `onDeg`, or does not last `consecutiveFrames`.
 * - Non-finite roll is treated as no face. A sample whose time does not advance is ignored.
 */
import type { TiltConfig } from "../../shared/config";

export interface TiltSample {
  t_ms: number;
  /** Degrees, positive to the participant's right. Null: no face in this frame. */
  roll_deg: number | null;
}

export type TiltDirection = "left" | "right";

export type DetectorEvent =
  | { kind: "tilt"; dir: TiltDirection; roll_deg: number; neutral_deg: number; dwell_frames: number; dwell_ms: number }
  | { kind: "face_lost" }
  | { kind: "face_found"; lost_for_ms: number };

/** Float slack for comparing times that are multiples of a frame period. */
const TIME_EPSILON_MS = 1e-6;

export class TiltDetector {
  private readonly cfg: TiltConfig;
  private readonly framePeriodMs: number;
  private neutral: number;

  private armed = false;
  private refractoryUntil = Number.NEGATIVE_INFINITY;
  private count = 0;
  private countDir: TiltDirection | null = null;
  private firstAboveT = 0;

  private lastT = Number.NEGATIVE_INFINITY;
  private lastGoodT: number | null = null;
  private faceLostReported = false;

  constructor(cfg: TiltConfig, neutral_deg = 0) {
    this.cfg = cfg;
    this.framePeriodMs = 1000 / cfg.nominalFrameRateHz;
    this.neutral = neutral_deg;
  }

  get neutralDeg(): number {
    return this.neutral;
  }

  /** True once re-armed: a tilt can fire as soon as the refractory period is over and the count is met. */
  get isArmed(): boolean {
    return this.armed;
  }

  /** New neutral (per-participant calibration). Clears the count and disarms until the head is seen below `offDeg`. */
  setNeutral(neutral_deg: number): void {
    this.neutral = neutral_deg;
    this.resetCount();
    this.armed = false;
  }

  /** Forget everything except the neutral (for a new segment). */
  reset(): void {
    this.resetCount();
    this.armed = false;
    this.refractoryUntil = Number.NEGATIVE_INFINITY;
    this.lastT = Number.NEGATIVE_INFINITY;
    this.lastGoodT = null;
    this.faceLostReported = false;
  }

  push(sample: TiltSample): DetectorEvent[] {
    const t = sample.t_ms;
    if (!Number.isFinite(t) || t <= this.lastT) return [];
    this.lastT = t;
    const roll = sample.roll_deg;
    return roll === null || !Number.isFinite(roll) ? this.onNoFace(t) : this.onFace(t, roll);
  }

  private holdLimitMs(): number {
    return this.cfg.dropoutHoldMs + this.framePeriodMs + TIME_EPSILON_MS;
  }

  private resetCount(): void {
    this.count = 0;
    this.countDir = null;
  }

  private onNoFace(t: number): DetectorEvent[] {
    if (this.lastGoodT === null) return [];
    if (t - this.lastGoodT > this.holdLimitMs() && !this.faceLostReported) {
      this.faceLostReported = true;
      this.resetCount();
      this.armed = false;
      return [{ kind: "face_lost" }];
    }
    return [];
  }

  private onFace(t: number, roll: number): DetectorEvent[] {
    const out: DetectorEvent[] = [];
    if (this.lastGoodT !== null) {
      const gap = t - this.lastGoodT;
      if (gap > this.holdLimitMs()) {
        // The dropout outlived the hold (reported as face_lost by the null frames, or a stall with no frames).
        this.resetCount();
        this.armed = false;
        out.push({ kind: "face_found", lost_for_ms: gap - this.framePeriodMs });
      }
    }
    this.faceLostReported = false;
    this.lastGoodT = t;

    const dev = roll - this.neutral;
    const abs = Math.abs(dev);

    if (abs < this.cfg.offDeg) this.armed = true;

    const canFire = this.armed && t >= this.refractoryUntil;
    if (abs > this.cfg.onDeg && canFire) {
      const dir: TiltDirection = dev > 0 ? "right" : "left";
      if (this.countDir === dir) {
        this.count += 1;
      } else {
        this.countDir = dir;
        this.count = 1;
        this.firstAboveT = t;
      }
      if (this.count >= this.cfg.consecutiveFrames) {
        out.push({
          kind: "tilt",
          dir,
          roll_deg: roll,
          neutral_deg: this.neutral,
          dwell_frames: this.count,
          dwell_ms: t - this.firstAboveT,
        });
        this.armed = false;
        this.refractoryUntil = t + this.cfg.refractoryMs;
        this.resetCount();
      }
    } else {
      this.resetCount();
    }
    return out;
  }
}
