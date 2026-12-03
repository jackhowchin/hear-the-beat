/** How long the mic recording of a segment runs (it starts at T0). Pure. */
import type { Config } from "../../shared/config";
import type { BlockSpec } from "../../shared/blocks";
import { expectedWavFrames } from "../../shared/schedule";

/**
 * Length of the recording window, before the tail, in ms:
 *  - practice: `practiceLengthMs`
 *  - cue-only and calibration: the beat rows given (the caller chose the count), else `cueOnlyBeats` or `blockLengthMs`
 *  - everything else (B1..B5): `blockLengthMs`
 */
export function recordingLengthMs(cfg: Config, spec: BlockSpec, beatCount: number): number {
  const ioi = cfg.timing.beatIntervalMs;
  switch (spec.kind) {
    case "practice":
      return cfg.timing.practiceLengthMs;
    case "cue_only":
      return (beatCount > 0 ? beatCount : cfg.timing.cueOnlyBeats) * ioi;
    case "calibration":
      return beatCount > 0 ? beatCount * ioi : cfg.timing.blockLengthMs;
    default:
      return cfg.timing.blockLengthMs;
  }
}

/** Frames of the whole recording: window plus `recordTailMs` (`expectedWavFrames`). */
export function recordingFrames(cfg: Config, spec: BlockSpec, beatCount: number, sampleRate: number): number {
  return expectedWavFrames(cfg, sampleRate, recordingLengthMs(cfg, spec, beatCount));
}
