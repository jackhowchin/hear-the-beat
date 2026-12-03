import { describe, expect, it } from "vitest";
import { createConfig } from "../../shared/config";
import type { CalibrationRun, OnsetStats } from "../../shared/plan";
import { CalibrationBook } from "./calibration-book";

const stats: OnsetStats = { n: 60, median_ms: 40, mean_ms: 40, sd_ms: 0.3, first_pulse_outlier_ms: 0.1, drift_ms: 0.05 };
const run = (applied: number, residual: number): CalibrationRun => ({
  run_id: "r",
  started_iso: "2026-12-09T10:00:00.000Z",
  ioi_ms: 750,
  block_length_ms: 45_000,
  click: stats,
  haptic: stats,
  pre_advance_applied_ms: applied,
  haptic_minus_click_median_ms: residual,
  cue_only_peaks: { aud: 0, hap: 0 },
});

describe("calibration book", () => {
  const cfg = createConfig({});

  it("starts from the pre-advance in force and records it", () => {
    const b = new CalibrationBook(cfg, 12);
    expect(b.preAdvanceMs).toBe(12);
    expect(b.record()).toEqual({ haptic_pre_advance_ms: 12, haptic_time_scale: 1, runs: [], test_retest_pass: null, cue_only_peaks: { aud: null, hap: null } });
  });

  it("a run's new pre-advance is applied plus residual, so a recalibration never double counts", () => {
    const b = new CalibrationBook(cfg, 0);
    expect(b.addRun(run(0, 30))).toBe(30);
    expect(b.addRun(run(30, 0.5))).toBe(30.5);
    expect(b.addRun(run(30.5, -0.25))).toBe(30.25);
  });

  it("test-retest compares the implied pre-advances of the last two runs against the tolerance", () => {
    const b = new CalibrationBook(cfg, 0);
    b.addRun(run(0, 30));
    expect(b.testRetestPass()).toBeNull();
    b.addRun(run(30, 1.5)); // implied 31.5 against 30: 1.5 ms apart, tolerance 2
    expect(b.testRetestPass()).toBe(true);
    b.addRun(run(31.5, 4)); // implied 35.5 against 31.5
    expect(b.testRetestPass()).toBe(false);
  });

  it("keeps the cue-only peak counts per modality, null until run", () => {
    const b = new CalibrationBook(cfg, 0);
    b.setCueOnlyPeaks("aud", 0);
    b.setCueOnlyPeaks("hap", 3);
    expect(b.record().cue_only_peaks).toEqual({ aud: 0, hap: 3 });
  });
});
