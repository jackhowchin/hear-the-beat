import { describe, expect, it } from "vitest";
import { createConfig, DEFAULT_CONFIG } from "../../shared/config";
import { micConstraints, verifyMicSettings } from "./mic-input";
import { recordingFrames, recordingLengthMs } from "./recording-window";
import { blocksForOrderGroup, calibrationSpec, cueOnlySpec, practiceForOrderGroup } from "../../shared/blocks";
import { expectedWavFrames } from "../../shared/schedule";
import { encodeWavPcm16 } from "./wav-encode";
import { levelOf } from "./level";

describe("mic constraints and verification", () => {
  it("asks for all processing off and mono, and never forces a sample rate", () => {
    const c = micConstraints(DEFAULT_CONFIG, "dev1").audio as MediaTrackConstraints;
    expect(c.echoCancellation).toBe(false);
    expect(c.noiseSuppression).toBe(false);
    expect(c.autoGainControl).toBe(false);
    expect(c.channelCount).toBe(1);
    expect(c.deviceId).toEqual({ exact: "dev1" });
    expect("sampleRate" in c).toBe(false);
    expect("deviceId" in (micConstraints(DEFAULT_CONFIG, null).audio as object)).toBe(false);
  });

  it("passes only when every processing setting is reported false", () => {
    expect(verifyMicSettings({ echoCancellation: false, noiseSuppression: false, autoGainControl: false }).ok).toBe(true);
  });
  it("fails loudly when any is still on, and flags what the browser did not report", () => {
    const r = verifyMicSettings({ echoCancellation: false, noiseSuppression: true, autoGainControl: false });
    expect(r.ok).toBe(false);
    expect(r.on).toEqual(["noiseSuppression"]);
    const u = verifyMicSettings({ echoCancellation: false, noiseSuppression: false });
    expect(u.ok).toBe(false);
    expect(u.unverified).toEqual(["autoGainControl"]);
  });
});

describe("recording window", () => {
  it("matches expectedWavFrames for every segment kind", () => {
    const [b1, b2] = blocksForOrderGroup("aud_first");
    const sr = 48000;
    expect(recordingFrames(DEFAULT_CONFIG, b1, 0, sr)).toBe(expectedWavFrames(DEFAULT_CONFIG, sr));
    expect(recordingFrames(DEFAULT_CONFIG, b2, 240, sr)).toBe(expectedWavFrames(DEFAULT_CONFIG, sr));
    expect(recordingLengthMs(DEFAULT_CONFIG, practiceForOrderGroup("aud_first")[0], 40)).toBe(DEFAULT_CONFIG.timing.practiceLengthMs);
    expect(recordingLengthMs(DEFAULT_CONFIG, cueOnlySpec("aud"), 20)).toBe(20 * 750);
    expect(recordingLengthMs(DEFAULT_CONFIG, cueOnlySpec("hap"), 0)).toBe(DEFAULT_CONFIG.timing.cueOnlyBeats * 750);
    expect(recordingLengthMs(createConfig({ timing: { blockLengthMs: 12_000 } }), calibrationSpec(), 0)).toBe(12_000);
    expect(recordingLengthMs(DEFAULT_CONFIG, calibrationSpec(), 240)).toBe(180_000);
  });
});

describe("small helpers", () => {
  it("WAV header and data length", () => {
    const w = encodeWavPcm16(new Float32Array(100), 44100);
    const v = new DataView(w.buffer);
    expect(String.fromCharCode(...w.subarray(0, 4))).toBe("RIFF");
    expect(v.getUint32(24, true)).toBe(44100);
    expect(v.getUint32(40, true)).toBe(200);
    expect(w.length).toBe(244);
  });
  it("level meter: peak, rms, clipping", () => {
    const l = levelOf(Float32Array.from([0.5, -0.5, 0.5, -0.5]));
    expect(l.peak_dbfs).toBeCloseTo(-6.02, 1);
    expect(l.rms_dbfs).toBeCloseTo(-6.02, 1);
    expect(l.clipping).toBe(false);
    expect(levelOf(Float32Array.from([1, 0])).clipping).toBe(true);
    expect(levelOf(new Float32Array(10)).peak_dbfs).toBe(-120);
  });
});
