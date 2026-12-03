/**
 * Session plan types, the counterbalancing contract, and the shapes of `session.json` and `calibration.json`.
 * The planner itself (participant number to plan, with the logged override) is lane M6. The order-group RULE
 * and the participant id format are fixed here so every lane agrees on them.
 */
import type { Config } from "./config";
import type { BlockSpec, OrderGroup } from "./blocks";

/** `P07` for participant 7. */
export function participantIdFor(participantNo: number, cfg: Config): string {
  if (!Number.isInteger(participantNo) || participantNo < 1 || participantNo > 99) {
    throw new RangeError(`participant number must be 1..99, got ${participantNo}`);
  }
  const id = `P${String(participantNo).padStart(2, "0")}`;
  if (!new RegExp(cfg.session.participantIdPattern).test(id)) throw new RangeError(`${id} does not match the configured id pattern`);
  return id;
}

/** Decision D9: odd participant numbers start with sound, even with vibration. */
export function derivedOrderGroup(participantNo: number): OrderGroup {
  if (!Number.isInteger(participantNo) || participantNo < 1) throw new RangeError(`bad participant number ${participantNo}`);
  return participantNo % 2 === 1 ? "aud_first" : "hap_first";
}

/** An explicit override: a replacement for an excluded participant inherits that participant's group. */
export interface PlanOverrideRequest {
  inherits_from_participant_no: number;
  order_group: OrderGroup;
  /** Free text, e.g. "replaces P05, excluded: tracker failed". Required, so the log explains itself. */
  reason: string;
}

/** The logged record of an override. Written into `session.json` and echoed as an `operator_note` event. */
export interface OverrideLogEntry extends PlanOverrideRequest {
  participant_no: number;
  participant_id: string;
  /** What the rule would have assigned without the override. */
  derived_group: OrderGroup;
}

export interface PlanInput {
  participant_no: number;
  override?: PlanOverrideRequest;
}

export interface SessionPlan {
  participant_no: number;
  participant_id: string;
  order_group: OrderGroup;
  group_source: "derived" | "override";
  override: OverrideLogEntry | null;
  /** PR1 then PR2 (`practiceForOrderGroup`). */
  practice: readonly BlockSpec[];
  /** B1 to B5 (`blocksForOrderGroup`). */
  blocks: readonly BlockSpec[];
  seeds: { practice: number; main: number };
}

export interface CounterbalancingPlanner {
  /** The rule without any override. */
  derivedGroup(participantNo: number): OrderGroup;
  /** Pure: same input, same plan. */
  plan(input: PlanInput): SessionPlan;
}

/** `session.json`. */
export interface SessionRecord {
  participant_id: string;
  participant_no: number;
  order_group: OrderGroup;
  group_source: "derived" | "override";
  override: OverrideLogEntry | null;
  /** The full config at session start. */
  config: Config;
  seeds: { practice: number; main: number };
  git_hash: string | null;
  chrome_version: string | null;
  node_version: string | null;
  hardware: {
    mic: string | null;
    headphones: string | null;
    /** Exact iPhone model and iOS version (decision T8): one dedicated phone for all participants. */
    phone_model: string | null;
    phone_os: string | null;
    laptop: string | null;
  };
  /** Actual audio device sample rate, recorded, never assumed. */
  audio_sample_rate: number | null;
  started_iso: string;
}

/** Onset statistics for one cue in a calibration run (decision D5: onset at 20 percent of pulse peak). */
export interface OnsetStats {
  n: number;
  /**
   * Median over pulses of (detected onset frame minus `ctx_frame_nominal`), in ms: the round-trip output
   * latency of that cue on THIS AudioContext run. It is only comparable within one AudioContext run (a reload
   * or a device change makes a new one). For the haptic cue it includes the pre-advance that was applied.
   */
  median_ms: number;
  mean_ms: number;
  sd_ms: number;
  /** First pulse minus median: a known outlier, only acceptable inside the lead-in. */
  first_pulse_outlier_ms: number;
  /** Median of the last 10 minus median of the first 10 onset offsets. */
  drift_ms: number;
}

export interface CalibrationRun {
  run_id: string;
  started_iso: string;
  ioi_ms: number;
  block_length_ms: number;
  click: OnsetStats;
  haptic: OnsetStats;
  /**
   * The pre-advance that was in force (config `hapticPreAdvanceMs`) while this run was recorded. Needed so a
   * recalibration does not double-count it.
   */
  pre_advance_applied_ms: number;
  /**
   * median(onset_haptic minus onset_click) MEASURED WITH `pre_advance_applied_ms` in force: the residual. Positive
   * means the haptic onset is still late. New pre-advance = `pre_advance_applied_ms` + this (`nextPreAdvanceMs`).
   */
  haptic_minus_click_median_ms: number;
  /** Zero is the pass value for the cue-only, no-clap segment (decision A11). */
  cue_only_peaks: { aud: number; hap: number };
}

/** `calibration.json`. The server (M5) reads `haptic_pre_advance_ms` when it builds a block pattern. */
export interface CalibrationRecord {
  /** The pre-advance in force (ms), SUBTRACTED from the phone start. Copied into config `hapticPreAdvanceMs` at session start. */
  haptic_pre_advance_ms: number;
  haptic_time_scale: number;
  runs: CalibrationRun[];
  /**
   * Pass when the implied pre-advance (`nextPreAdvanceMs`) of the last two runs differs by at most
   * `calibrationToleranceMs`; null until two runs exist. The pre-advance is compared, not the raw medians: the
   * haptic median includes whatever pre-advance was applied, and the click median is only comparable inside one
   * AudioContext run.
   */
  test_retest_pass: boolean | null;
  /**
   * Peaks the clap detector found in each no-clap cue-only segment of THIS page load (decision A11: zero is the
   * pass value); null when that segment has not been run yet. The raw recording is `CO_aud.wav` and `CO_hap.wav`.
   */
  cue_only_peaks: { aud: number | null; hap: number | null };
}

/** The pre-advance to use after a calibration run: what was applied plus what is still left over. */
export function nextPreAdvanceMs(run: Pick<CalibrationRun, "pre_advance_applied_ms" | "haptic_minus_click_median_ms">): number {
  return run.pre_advance_applied_ms + run.haptic_minus_click_median_ms;
}
