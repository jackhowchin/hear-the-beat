/**
 * Reference beat schedule generator: a PURE function of config and T0. Both cue channels render the same rows
 * (the click from `ctx_frame_nominal`, the phone from `pattern_ms`), and the rows are the DTW reference.
 * Lane M2 may extend or wrap it but must not fork the maths: one schedule, two renderers.
 *
 * k is zero-based, beat 0 is at T0. The block length includes the lead-in, so a 60 s block at 750 ms has
 * 80 beats, the first 8 with `in_analysis = false`.
 */
import { beatCountPerBlock, type Config } from "./config";
import type { BeatRow, CommandedUnit } from "./blocks";
import type { AhapPattern } from "./protocols/haptic";
import { ctxFrame, masterMs, type CtxFrame, type MasterMs } from "./time";

export interface ScheduleInput {
  T0_master_ms: MasterMs;
  ctxT0_frame: CtxFrame;
  /** Actual context sample rate, never the expected one. */
  sampleRate: number;
  /** Override the beat count (practice, calibration, cue-only). Default: `beatCountPerBlock(cfg)`. */
  nBeats?: number;
}

/**
 * Time of beat k inside a haptic pattern, in ms from pattern start, time scale applied. Computed as a
 * multiplication (never accumulated), rounded to microseconds so rows and AHAP agree to the last digit.
 */
export function patternTimeMs(cfg: Config, k: number): number {
  return Math.round(k * cfg.timing.beatIntervalMs * cfg.haptic.hapticTimeScale * 1000) / 1000;
}

export function buildBeatSchedule(cfg: Config, input: ScheduleInput, unit: Exclude<CommandedUnit, "client_ms"> = "ctx_frame"): BeatRow[] {
  const n = input.nBeats ?? beatCountPerBlock(cfg);
  const ioi = cfg.timing.beatIntervalMs;
  const rows: BeatRow[] = [];
  for (let k = 0; k < n; k++) {
    const frame = ctxFrame(Math.round(input.ctxT0_frame + ((k * ioi) / 1000) * input.sampleRate));
    rows.push({
      k,
      ctx_frame_nominal: frame,
      t_master_nominal_ms: masterMs(input.T0_master_ms + k * ioi),
      commanded: unit === "ctx_frame" ? frame : patternTimeMs(cfg, k),
      in_analysis: k >= cfg.timing.leadInBeats,
    });
  }
  return rows;
}

/** Beat rows as CSV text (header plus one line per beat), columns per `BEAT_CSV_COLUMNS`. */
export function beatsToCsv(rows: readonly BeatRow[]): string {
  const lines = ["k,ctx_frame_nominal,t_master_nominal_ms,commanded,in_analysis"];
  for (const r of rows) lines.push(`${r.k},${r.ctx_frame_nominal},${r.t_master_nominal_ms},${r.commanded},${r.in_analysis ? 1 : 0}`);
  return lines.join("\n") + "\n";
}

/**
 * The AHAP pattern for a block: one event per beat row, `Time` in seconds from pattern start (the ONE place ms
 * become seconds), pulse shape from config. No `Metadata` key is ever added. The pattern starts at the first
 * beat, so beat 0 has `Time` 0; the phone start time (T0 minus pre-advance) places it. Real and fake clients
 * both use this.
 */
export function buildAhapPattern(cfg: Config, rows: readonly BeatRow[]): AhapPattern {
  const h = cfg.haptic;
  const continuous = h.pulseKind === "HapticContinuous";
  if (continuous && h.pulseDurationMs > h.maxContinuousEventMs) {
    throw new RangeError(`pulseDurationMs ${h.pulseDurationMs} exceeds the Core Haptics cap ${h.maxContinuousEventMs}`);
  }
  return {
    Version: 1,
    Pattern: rows.map((r) => ({
      Event: {
        Time: patternTimeMs(cfg, r.k) / 1000,
        EventType: h.pulseKind,
        ...(continuous ? { EventDuration: h.pulseDurationMs / 1000 } : {}),
        EventParameters: [
          { ParameterID: "HapticIntensity" as const, ParameterValue: h.pulseIntensity },
          { ParameterID: "HapticSharpness" as const, ParameterValue: h.pulseSharpness },
        ],
      },
    })),
  };
}

/**
 * Recording window of a segment: it starts at T0 and ends at T0 + `lengthMs` + `recordTailMs`. This is the
 * expected WAV length the validator compares against (within `wavLengthToleranceMs`). Pass `lengthMs` for
 * practice, cue-only and calibration segments; it defaults to `blockLengthMs`. The sync clap is made after T0,
 * inside the lead-in.
 */
export function expectedWavFrames(cfg: Config, sampleRate: number, lengthMs: number = cfg.timing.blockLengthMs): number {
  return Math.round(((lengthMs + cfg.timing.recordTailMs) / 1000) * sampleRate);
}
