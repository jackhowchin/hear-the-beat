import { describe, expect, it } from "vitest";
import { DEFAULT_CONFIG, analysisBeatCount, beatCountForMs, beatCountPerBlock, createConfig } from "../src/shared";

describe("config", () => {
  it("has the plan's named defaults", () => {
    const c = DEFAULT_CONFIG;
    // 3 Dec 2026: blocks are 60 s (was 180 s) and T0 is 3 s after Next (was 2 s) for the silent "Starting in 3, 2, 1".
    expect(c.timing).toMatchObject({ beatIntervalMs: 750, leadInBeats: 8, blockLengthMs: 60_000, t0LeadMs: 3000 });
    expect(c.session.countdownFromMs).toBe(c.timing.t0LeadMs);
    expect(c.audio.maskingNoiseLevelDbfs).toBe(-33);
    expect(c.tilt).toMatchObject({ onDeg: 12, offDeg: 6, consecutiveFrames: 3, refractoryMs: 300, dropoutHoldMs: 300 });
    expect(c.game).toMatchObject({ fixedStepHz: 120, laneCount: 3 });
    expect(c.haptic).toMatchObject({ hapticPreAdvanceMs: 0, hapticTimeScale: 1, clockSyncIntervalMs: 1000 });
    expect(c.audio).toMatchObject({ clickLengthMs: 40, clickAttackMs: 2, expectedSampleRateHz: 48_000 });
    expect(c.paths.dataRootDir).toBe("data");
  });

  it("keeps the lane-local tunables that moved into the config at the values they had in their lanes", () => {
    const c = DEFAULT_CONFIG;
    expect(c.audio.dsp).toEqual({
      maskingNoiseColour: "pink", noiseLoopSeconds: 8, noiseLoopCrossfadeMs: 250, noiseRampMs: 100, clickDecayEndDb: -60, noiseSeed: 20261202,
      envelopeWindowMs: 0.5, clapHighpassHz: 800, clapRefractoryMs: 200, clapThresholdOverFloor: 6, clapMinPeak: 0.02, clapPeakSearchMs: 30, clapOnsetLookbackMs: 30,
      calClickHighpassHz: 500, calHapticLowpassHz: 300, calWindowBeforeIoiFraction: 0.25, calWindowAfterIoiFraction: 0.75, calMinPeakOverFloor: 5, calDriftPulseCount: 10,
    });
    expect(c.tilt).toMatchObject({ calibrationTimeoutMs: 10_000, statsWindowFrames: 60, faceLostWarnShare: 0.2, noFrameFailMs: 1500, cameraWidthPx: 640, cameraHeightPx: 480 });
    expect(c.game.fpsWarnBelow).toBe(55);
    expect(c.haptic).toMatchObject({ probeTimeoutMs: 1000, preflightGraceMs: 2000, readyMinWaitMs: 1000, maxEstimateAgeMs: 30_000 });
    expect(c.haptic.clockSync).toEqual({ windowMs: 300_000, bucketMs: 5000, rttSlackMs: 2, bucketSlackMs: 5, minDriftSpanMs: 10_000, minDriftSamples: 8, maxPlausibleDriftPpm: 500, maxSamples: 2000 });
    expect(c.session).toMatchObject({ syncClapAtBeats: 3.5, syncClapPromptBeats: 1.5, joinPromptAtBeats: 4.5, joinPromptUntilBeats: 9.5, gamePromptMs: 4000, countdownFromMs: 3000, promptRefreshMs: 100, statusPublishIntervalMs: 250, setupStepTimeoutMs: 30_000, loggerConfirmMs: 10_000, refusalVisibleMs: 8000 });
    expect(c.network.wsPort).toBe(c.network.serverHttpPort);
  });

  it("derives the beat counts", () => {
    // 60 s at 80 BPM: 80 beats, the first 8 (the lead-in) outside the analysis.
    expect(beatCountPerBlock(DEFAULT_CONFIG)).toBe(80);
    expect(analysisBeatCount(DEFAULT_CONFIG)).toBe(72);
    expect(beatCountForMs(DEFAULT_CONFIG, DEFAULT_CONFIG.timing.practiceLengthMs)).toBe(40);
    expect(beatCountPerBlock(createConfig({ timing: { beatIntervalMs: 600 } }))).toBe(100);
  });

  it("creates modified copies without touching the default", () => {
    const c = createConfig({ tilt: { onDeg: 15 }, haptic: { hapticPreAdvanceMs: 22.5 } });
    expect(c.tilt.onDeg).toBe(15);
    expect(c.tilt.offDeg).toBe(6);
    expect(DEFAULT_CONFIG.tilt.onDeg).toBe(12);
    expect(DEFAULT_CONFIG.haptic.hapticPreAdvanceMs).toBe(0);
  });

  it("is plain JSON (it is written to session.json)", () => {
    expect(JSON.parse(JSON.stringify(DEFAULT_CONFIG))).toEqual(DEFAULT_CONFIG);
  });

  it("keeps hysteresis sane: off below on, seeds differ", () => {
    expect(DEFAULT_CONFIG.tilt.offDeg).toBeLessThan(DEFAULT_CONFIG.tilt.onDeg);
    expect(DEFAULT_CONFIG.game.mainSeed).not.toBe(DEFAULT_CONFIG.game.practiceSeed);
  });
});
