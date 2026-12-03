import { describe, expect, it } from "vitest";
import { createConfig, DEFAULT_CONFIG } from "../../shared/config";
import { buildBeatSchedule } from "../../shared/schedule";
import { ctxFrame, masterMs } from "../../shared/time";
import { analyseCalibration } from "./calibration-analysis";
import { DEFAULT_AUDIO_DSP_PARAMS } from "./params";
import { addNoise, addToneBurst, prng } from "./test-signals";

const SR = 48000;
const T0_FRAME = 200_000;

interface Synth {
  clickLatencyMs: (k: number) => number;
  hapticLatencyMs: (k: number) => number;
  nBeats: number;
  noiseRms?: number;
  clickAmp?: number;
  /** Pulses to leave out. */
  dropClick?: number[];
  dropHaptic?: number[];
}

function synth(o: Synth) {
  const cfg = createConfig({ timing: { blockLengthMs: o.nBeats * 750 } });
  const rows = buildBeatSchedule(cfg, { T0_master_ms: masterMs(1000), ctxT0_frame: ctxFrame(T0_FRAME), sampleRate: SR, nBeats: o.nBeats });
  const first = T0_FRAME - SR; // the recording starts a second before T0, so beat 0's window is inside
  const x = new Float32Array(SR * 2 + Math.round(o.nBeats * 0.75 * SR));
  const r = prng(77);
  const click: number[] = [];
  const hap: number[] = [];
  for (const row of rows) {
    const cAt = row.ctx_frame_nominal + Math.round((o.clickLatencyMs(row.k) / 1000) * SR);
    // The generator places the first non-zero sample at `at`; the true onset of the click is `at`.
    if (!o.dropClick?.includes(row.k)) addToneBurst(x, SR, cAt - first, { freq: 1000, amp: o.clickAmp ?? 0.6, attackMs: 2, lengthMs: 40 });
    click.push(cAt);
    const hAt = row.ctx_frame_nominal + Math.round((o.hapticLatencyMs(row.k) / 1000) * SR);
    if (!o.dropHaptic?.includes(row.k)) addToneBurst(x, SR, hAt - first, { freq: 180, amp: 0.35 + 0.05 * (r() - 0.5), attackMs: 6, lengthMs: 90 });
    hap.push(hAt);
  }
  addNoise(x, o.noiseRms ?? 0.02, 5);
  return { cfg, rows, x, first, click, hap };
}

const analyse = (s: ReturnType<typeof synth>, cues = { click: true, haptic: true }) =>
  analyseCalibration({ samples: s.x, firstFrame: s.first, sampleRate: SR, rows: s.rows, cfg: s.cfg, params: DEFAULT_AUDIO_DSP_PARAMS, cues });

describe("calibration analysis on a synthetic recording", () => {
  it("recovers the click latency to under 0.5 ms and the haptic minus click difference to under 1.5 ms", () => {
    const s = synth({ clickLatencyMs: () => 31.3, hapticLatencyMs: () => 62.8, nBeats: 60 });
    const a = analyse(s);
    expect(a.click!.n).toBe(60);
    expect(a.haptic!.n).toBe(60);
    // truth onset is the 20 percent point of a 2 ms attack: 0.4 ms after the burst start
    expect(Math.abs(a.click!.median_ms - (31.3 + 0.4))).toBeLessThan(0.5);
    expect(a.click!.sd_ms).toBeLessThan(0.2);
    expect(Math.abs(a.haptic_minus_click_median_ms! - (62.8 - 31.3))).toBeLessThan(1.5);
    expect(a.missed).toEqual({ click: 0, haptic: 0 });
  });

  it("measures jitter, a first-pulse outlier and drift over a full 240 beat block", () => {
    const r = prng(9);
    const jitter = Array.from({ length: 240 }, () => (r() - 0.5) * 3); // +-1.5 ms
    const s = synth({
      clickLatencyMs: (k) => 30 + 0.008 * k + jitter[k] + (k === 0 ? 12 : 0),
      hapticLatencyMs: (k) => 55 + jitter[(k + 7) % 240],
      nBeats: 240,
    });
    const a = analyse(s);
    expect(a.click!.n).toBe(240);
    expect(a.click!.first_pulse_outlier_ms).toBeGreaterThan(9);
    // true drift: median of last 10 minus median of first 10 of the actual latencies placed
    const lat = (k: number) => ((s.click[k] - s.rows[k].ctx_frame_nominal) / SR) * 1000;
    const med = (v: number[]) => [...v].sort((p, q) => p - q)[Math.floor(v.length / 2)];
    const truthDrift = med(Array.from({ length: 10 }, (_, i) => lat(230 + i))) - med(Array.from({ length: 10 }, (_, i) => lat(i)));
    expect(truthDrift).toBeGreaterThan(1.4);
    expect(Math.abs(a.click!.drift_ms - truthDrift)).toBeLessThan(1);
    expect(a.click!.sd_ms).toBeGreaterThan(0.6);
    expect(a.click!.sd_ms).toBeLessThan(1.8);
  }, 60_000);

  it("reports missed pulses instead of inventing onsets", () => {
    const s = synth({ clickLatencyMs: () => 30, hapticLatencyMs: () => 60, nBeats: 30, dropClick: [4, 5], dropHaptic: [9] });
    const a = analyse(s);
    expect(a.missed).toEqual({ click: 2, haptic: 1 });
    expect(a.click!.n).toBe(28);
    expect(a.pulses[4].click_onset_frame).toBeNull();
    expect(a.pulses[5].click_onset_frame).toBeNull();
    expect(a.pulses[9].haptic_onset_frame).toBeNull();
  });

  it("separates the two cues even when the motor starts before the click (overlap in time)", () => {
    const s = synth({ clickLatencyMs: () => 50, hapticLatencyMs: () => 20, nBeats: 30 });
    const a = analyse(s);
    expect(a.haptic_minus_click_median_ms!).toBeLessThan(-25);
    expect(a.haptic_minus_click_median_ms!).toBeGreaterThan(-35);
  });

  it("click-only run (earcup, no phone) analyses the click and leaves the haptic half null", () => {
    const s = synth({ clickLatencyMs: () => 30, hapticLatencyMs: () => 60, nBeats: 20 });
    const a = analyse(s, { click: true, haptic: false });
    expect(a.haptic).toBeNull();
    expect(a.haptic_minus_click_median_ms).toBeNull();
    expect(a.click!.n).toBe(20);
  });

  it("applies the same fraction rule: halving the fraction moves both cues earlier", () => {
    const s = synth({ clickLatencyMs: () => 30, hapticLatencyMs: () => 60, nBeats: 20 });
    const base = analyse(s);
    const cfgLow = createConfig({ timing: { blockLengthMs: 15_000 }, audio: { calibrationOnsetFraction: 0.1 } });
    const low = analyseCalibration({ samples: s.x, firstFrame: s.first, sampleRate: SR, rows: s.rows, cfg: cfgLow, params: DEFAULT_AUDIO_DSP_PARAMS, cues: { click: true, haptic: true } });
    expect(low.click!.median_ms).toBeLessThan(base.click!.median_ms);
    expect(low.haptic!.median_ms).toBeLessThan(base.haptic!.median_ms);
    expect(DEFAULT_CONFIG.audio.calibrationOnsetFraction).toBe(0.2);
  });
});
