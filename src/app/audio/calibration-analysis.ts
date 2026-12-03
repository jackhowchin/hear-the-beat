/**
 * Calibration analysis (plan section 5, steps 3 to 5). PURE: a recording (samples plus the frame of the first
 * sample) and the beat rows in, per-pulse onsets and `OnsetStats` out. Both cues are in the SAME mic recording.
 *
 * Separation of the two cues: the click is isolated with a high-pass, the motor with a low-pass (both
 * zero-phase, so neither adds delay), because the two pulses overlap in time. For each beat a search window
 * around the nominal frame is used; the onset is the first sample where that band's envelope crosses
 * `calibrationOnsetFraction` of THAT pulse's peak, the same rule for both cues.
 */
import type { Config } from "../../shared/config";
import type { BeatRow } from "../../shared/blocks";
import type { OnsetStats } from "../../shared/plan";
import { filtfilt, highpassCoeffs, lowpassCoeffs, type BiquadCoeffs } from "./dsp/biquad";
import { rectifiedEnvelope, median } from "./dsp/envelope";
import { onsetInWindow } from "./dsp/onset";
import { onsetStats } from "./dsp/stats";
import { msToSamples, type AudioDspParams } from "./params";

export interface PulseOnset {
  k: number;
  nominal_frame: number;
  /** Detected onset frame on the audio timeline, or null when no pulse was found in the window. */
  click_onset_frame: number | null;
  haptic_onset_frame: number | null;
}

export interface CalibrationAnalysis {
  click: OnsetStats | null;
  haptic: OnsetStats | null;
  pulses: PulseOnset[];
  /** median over beats of (haptic onset minus click onset) in ms; null unless both cues were analysed. */
  haptic_minus_click_median_ms: number | null;
  /** Beats where a pulse was expected but not found, per cue. */
  missed: { click: number; haptic: number };
}

export interface CalibrationAnalysisInput {
  samples: ArrayLike<number>;
  /** Frame number of samples[0]. */
  firstFrame: number;
  sampleRate: number;
  rows: readonly BeatRow[];
  cfg: Config;
  params: AudioDspParams;
  cues: { click: boolean; haptic: boolean };
}

function bandOnsets(
  x: ArrayLike<number>,
  firstFrame: number,
  sampleRate: number,
  rows: readonly BeatRow[],
  coeffs: BiquadCoeffs,
  cfg: Config,
  params: AudioDspParams,
): (number | null)[] {
  const env = rectifiedEnvelope(filtfilt(x, coeffs), msToSamples(params.envelopeWindowMs, sampleRate));
  const ioiSamples = (cfg.timing.beatIntervalMs / 1000) * sampleRate;
  return rows.map((r) => {
    const idx = r.ctx_frame_nominal - firstFrame;
    const res = onsetInWindow(env, idx - params.calWindowBeforeIoiFraction * ioiSamples, idx + params.calWindowAfterIoiFraction * ioiSamples, {
      fraction: cfg.audio.calibrationOnsetFraction,
      minPeakOverFloor: params.calMinPeakOverFloor,
      minPeak: 0,
    });
    return res ? firstFrame + res.onset : null;
  });
}

export function analyseCalibration(input: CalibrationAnalysisInput): CalibrationAnalysis {
  const { samples, firstFrame, sampleRate, rows, cfg, params, cues } = input;
  const click = cues.click ? bandOnsets(samples, firstFrame, sampleRate, rows, highpassCoeffs(params.calClickHighpassHz, sampleRate), cfg, params) : null;
  const hap = cues.haptic ? bandOnsets(samples, firstFrame, sampleRate, rows, lowpassCoeffs(params.calHapticLowpassHz, sampleRate), cfg, params) : null;
  const toMs = (frames: number) => (frames / sampleRate) * 1000;
  const offsets = (onsets: (number | null)[]) => onsets.map((o, i) => (o === null ? null : toMs(o - rows[i].ctx_frame_nominal)));
  const pulses: PulseOnset[] = rows.map((r, i) => ({
    k: r.k,
    nominal_frame: r.ctx_frame_nominal,
    click_onset_frame: click ? click[i] : null,
    haptic_onset_frame: hap ? hap[i] : null,
  }));
  const diffs: number[] = [];
  if (click && hap) {
    for (let i = 0; i < rows.length; i++) {
      const c = click[i];
      const h = hap[i];
      if (c !== null && h !== null) diffs.push(toMs(h - c));
    }
  }
  return {
    click: click ? onsetStats(offsets(click), params.calDriftPulseCount) : null,
    haptic: hap ? onsetStats(offsets(hap), params.calDriftPulseCount) : null,
    pulses,
    haptic_minus_click_median_ms: click && hap ? median(diffs) : null,
    missed: { click: click ? click.filter((x) => x === null).length : 0, haptic: hap ? hap.filter((x) => x === null).length : 0 },
  };
}
