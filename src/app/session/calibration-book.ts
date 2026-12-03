/**
 * The bookkeeping behind `calibration.json` for one page load: the runs so far, the cue-only peak counts, the
 * pre-advance in force and the test-retest verdict. Pure, so the rules (applied plus residual, never the residual
 * alone; compare implied pre-advances, not raw medians) are tested without a browser.
 */
import type { Config } from "../../shared/config";
import type { Modality } from "../../shared/blocks";
import { nextPreAdvanceMs, type CalibrationRecord, type CalibrationRun } from "../../shared/plan";

export class CalibrationBook {
  private preAdvance: number;
  private readonly runs: CalibrationRun[] = [];
  private readonly peaks: { aud: number | null; hap: number | null } = { aud: null, hap: null };

  constructor(
    private readonly cfg: Config,
    initialPreAdvanceMs: number = cfg.haptic.hapticPreAdvanceMs,
  ) {
    this.preAdvance = initialPreAdvanceMs;
  }

  /** The pre-advance in force now. */
  get preAdvanceMs(): number {
    return this.preAdvance;
  }

  setCueOnlyPeaks(modality: Modality, count: number): void {
    if (modality === "aud") this.peaks.aud = count;
    else if (modality === "hap") this.peaks.hap = count;
  }

  /** Add a finished calibration run and adopt its pre-advance (`nextPreAdvanceMs`). Returns the new value. */
  addRun(run: CalibrationRun): number {
    this.runs.push(run);
    this.preAdvance = nextPreAdvanceMs(run);
    return this.preAdvance;
  }

  /** Two runs agree when their implied pre-advances differ by at most `calibrationToleranceMs`. Null with fewer than two. */
  testRetestPass(): boolean | null {
    if (this.runs.length < 2) return null;
    const a = nextPreAdvanceMs(this.runs[this.runs.length - 2]!);
    const b = nextPreAdvanceMs(this.runs[this.runs.length - 1]!);
    return Math.abs(a - b) <= this.cfg.audio.calibrationToleranceMs;
  }

  record(): CalibrationRecord {
    return {
      haptic_pre_advance_ms: this.preAdvance,
      haptic_time_scale: this.cfg.haptic.hapticTimeScale,
      runs: this.runs.map((r) => ({ ...r })),
      test_retest_pass: this.testRetestPass(),
      cue_only_peaks: { ...this.peaks },
    };
  }
}
