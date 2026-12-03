import { describe, expect, it } from "vitest";
import {
  DEFAULT_CONFIG,
  buildBeatSchedule,
  beatsToCsv,
  clientToMasterMs,
  ctxFrame,
  ctxFrameToMasterMs,
  masterMs,
  masterMsToCtxFrame,
  masterToClientMs,
  pickT0,
  createConfig,
  type ClockMapping,
} from "../src/shared";

describe("clock mapping", () => {
  const m: ClockMapping = { ctx_frame: ctxFrame(48_000), master_ms: masterMs(1000), sample_rate: 48_000 };
  it("maps frames to master ms and back", () => {
    expect(ctxFrameToMasterMs(m, ctxFrame(48_000))).toBe(1000);
    expect(ctxFrameToMasterMs(m, ctxFrame(96_000))).toBe(2000);
    expect(masterMsToCtxFrame(m, masterMs(1750))).toBe(48_000 + 36_000);
    for (const f of [0, 1, 47_999, 480_001, 8_640_000]) {
      expect(masterMsToCtxFrame(m, ctxFrameToMasterMs(m, ctxFrame(f)))).toBe(f);
    }
  });
  it("uses the mapping's own sample rate, not an assumed one", () => {
    const m44: ClockMapping = { ctx_frame: ctxFrame(0), master_ms: masterMs(0), sample_rate: 44_100 };
    expect(ctxFrameToMasterMs(m44, ctxFrame(44_100))).toBe(1000);
  });
  it("converts between master and client clocks", () => {
    const e = { client_minus_master_ms: 41_203.5, rtt_ms: 3, probes_used: 20 };
    expect(masterToClientMs(e, masterMs(100))).toBe(41_303.5);
    expect(clientToMasterMs(e, masterToClientMs(e, masterMs(100)))).toBe(100);
  });
});

describe("T0", () => {
  it("is master now plus 3000 ms by default (the silent Starting in 3, 2, 1)", () => {
    expect(pickT0(masterMs(10_000), DEFAULT_CONFIG)).toBe(13_000);
    expect(pickT0(masterMs(10_000), createConfig({ timing: { t0LeadMs: 500 } }))).toBe(10_500);
  });
});

describe("beat schedule", () => {
  const input = { T0_master_ms: masterMs(12_000), ctxT0_frame: ctxFrame(576_000), sampleRate: 48_000 };
  const rows = buildBeatSchedule(DEFAULT_CONFIG, input);

  it("has 80 beats (a 60 s block), 8 of them lead-in", () => {
    expect(rows).toHaveLength(80);
    expect(rows.filter((r) => !r.in_analysis)).toHaveLength(8);
    expect(rows[7]!.in_analysis).toBe(false);
    expect(rows[8]!.in_analysis).toBe(true);
  });

  it("puts beat 0 at T0 and spaces beats by the interval on both timelines", () => {
    expect(rows[0]!.k).toBe(0);
    expect(rows[0]!.ctx_frame_nominal).toBe(576_000);
    expect(rows[0]!.t_master_nominal_ms).toBe(12_000);
    expect(rows[1]!.ctx_frame_nominal - rows[0]!.ctx_frame_nominal).toBe(36_000);
    expect(rows[79]!.t_master_nominal_ms).toBe(12_000 + 79 * 750);
  });

  it("is deterministic (same input, identical rows)", () => {
    expect(JSON.stringify(buildBeatSchedule(DEFAULT_CONFIG, input))).toBe(JSON.stringify(rows));
  });

  it("follows the actual sample rate and the time scale for pattern times", () => {
    const r44 = buildBeatSchedule(DEFAULT_CONFIG, { ...input, sampleRate: 44_100 });
    expect(r44[1]!.ctx_frame_nominal - r44[0]!.ctx_frame_nominal).toBe(33_075);
    const scaled = buildBeatSchedule(createConfig({ haptic: { hapticTimeScale: 1.001 } }), input, "pattern_ms");
    expect(scaled[2]!.commanded).toBeCloseTo(1501.5, 6);
  });

  it("supports shorter schedules and writes the CSV with the plan's columns", () => {
    const short = buildBeatSchedule(DEFAULT_CONFIG, { ...input, nBeats: 3 });
    expect(short).toHaveLength(3);
    const csv = beatsToCsv(short).trim().split("\n");
    expect(csv[0]).toBe("k,ctx_frame_nominal,t_master_nominal_ms,commanded,in_analysis");
    expect(csv[1]).toBe("0,576000,12000,576000,0");
    expect(csv).toHaveLength(4);
  });
});
