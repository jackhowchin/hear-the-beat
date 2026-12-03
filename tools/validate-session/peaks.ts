/**
 * A simple beat-locked peak detector for the cue-only, no-clap segments (decision A11, plan section 6). The
 * participant sits still there, so the mic must not show energy locked to the beat. This is a screen, not the
 * analysis: the analysis lane owns the real onset detector. Thresholds live here (the validator's lane) and
 * could move to `config.validation` once the pilot sets them.
 */
export interface PeakConfig {
  /** Length of the window after each beat that is measured, as a fraction of the beat interval. */
  windowFractionOfIoi: number;
  /** A beat window is flagged when its RMS exceeds the off-beat baseline RMS by this factor. */
  ratioToBaseline: number;
  /** ...and its RMS exceeds this linear amplitude (about -46 dBFS), so digital near-silence never flags. */
  minRms: number;
  /** The segment fails when at least this share of the measured beats is flagged. */
  minFlaggedShare: number;
}

export const DEFAULT_PEAK_CONFIG: PeakConfig = { windowFractionOfIoi: 0.2, ratioToBaseline: 4, minRms: 0.005, minFlaggedShare: 0.5 };

export interface PeakResult {
  measuredBeats: number;
  flaggedBeats: number;
  flaggedShare: number;
  baselineRms: number;
  failed: boolean;
}

const rms = (x: Float32Array, from: number, to: number): number => {
  const a = Math.max(0, from);
  const b = Math.min(x.length, to);
  if (b <= a) return NaN;
  let s = 0;
  for (let i = a; i < b; i++) s += x[i]! * x[i]!;
  return Math.sqrt(s / (b - a));
};

const median = (v: number[]): number => {
  const s = [...v].sort((p, q) => p - q);
  return s.length === 0 ? 0 : s.length % 2 ? s[(s.length - 1) / 2]! : (s[s.length / 2 - 1]! + s[s.length / 2]!) / 2;
};

/** `beatFrames` are sample indices into `samples` (not context frames) of the beats to examine. */
export function beatLockedPeaks(samples: Float32Array, sampleRate: number, ioiMs: number, beatFrames: readonly number[], cfg: PeakConfig = DEFAULT_PEAK_CONFIG): PeakResult {
  const ioi = (ioiMs / 1000) * sampleRate;
  const w = Math.max(1, Math.round(ioi * cfg.windowFractionOfIoi));
  const beat: number[] = [];
  const off: number[] = [];
  for (const b of beatFrames) {
    const on = rms(samples, b, b + w);
    const mid = rms(samples, Math.round(b + ioi / 2 - w / 2), Math.round(b + ioi / 2 + w / 2));
    if (Number.isFinite(on) && Number.isFinite(mid)) {
      beat.push(on);
      off.push(mid);
    }
  }
  const baseline = Math.max(median(off), 1e-9);
  const flagged = beat.filter((r) => r > baseline * cfg.ratioToBaseline && r > cfg.minRms).length;
  const share = beat.length === 0 ? 0 : flagged / beat.length;
  return { measuredBeats: beat.length, flaggedBeats: flagged, flaggedShare: share, baselineRms: baseline, failed: beat.length > 0 && share >= cfg.minFlaggedShare };
}
