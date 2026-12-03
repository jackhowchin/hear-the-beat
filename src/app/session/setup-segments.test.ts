import { describe, expect, it } from "vitest";
import { cueOnlySpec, calibrationSpec, blocksForOrderGroup, type BeatRow } from "../../shared/blocks";
import { createConfig, type Config } from "../../shared/config";
import type { PcmChunk } from "../../shared/protocols/pcm";
import type { AudioBlockEnded, AudioBlockStart, AudioBlockStarted, AudioInfo, AudioPort, HapticBlockStart } from "../../shared/ports";
import { patternTimeMs } from "../../shared/schedule";
import { ctxFrame, masterMs, type ClockMapping } from "../../shared/time";
import { RecordingAssembler } from "../audio/recording-assembler";
import { recordingFrames } from "../audio/recording-window";
import { addNoise, addToneBurst } from "../audio/test-signals";
import { runSegment } from "./block-flow";
import { CalibrationBook } from "./calibration-book";
import { runSetupSegment } from "./setup-segments";
import { driveUntil, makeFakeRig, type FakeRig } from "./test-rig";

const SR = 48000;

interface World {
  clickLatencyMs: number;
  hapticLatencyMs: number;
  /** Click level in the mic: the earcup against the mic in a calibration, a leak in a cue-only segment. */
  clickAmp: number;
  hapticAmp: number;
}

/** An audio port that "hears" its own click and the phone's pulses, synthesised, and hands back real chunks at the end. */
class LoopAudio implements AudioPort {
  started: AudioBlockStart | null = null;
  hapticRows: { rows: readonly BeatRow[]; startOffsetMs: number } | null = null;
  private listeners = new Set<(c: PcmChunk) => void>();
  constructor(
    private cfg: Config,
    private world: World,
  ) {}
  async init(): Promise<AudioInfo> {
    return { sample_rate: SR, device_label: "loop", mic_label: "loop", mic_settings: {} };
  }
  mapping(): ClockMapping {
    return { ctx_frame: ctxFrame(0), master_ms: masterMs(0), sample_rate: SR };
  }
  async startBlock(a: AudioBlockStart): Promise<AudioBlockStarted> {
    this.started = a;
    return { ctxT0_frame: a.ctxT0_frame, wav_first_sample_ctx_frame: a.ctxT0_frame, sampleRate: SR, commanded_unit: a.play_click ? "ctx_frame" : null, beats: a.beats };
  }
  async stopBlock(): Promise<AudioBlockEnded> {
    const a = this.started!;
    const beats = Math.max(a.beats.length, this.hapticRows?.rows.length ?? 0, a.spec.kind === "cue_only" ? this.cfg.timing.cueOnlyBeats : 0);
    const total = recordingFrames(this.cfg, a.spec, beats, SR);
    const x = new Float32Array(total);
    if (a.play_click) for (const r of a.beats) addToneBurst(x, SR, r.ctx_frame_nominal - a.ctxT0_frame + Math.round((this.world.clickLatencyMs / 1000) * SR), { freq: 1000, amp: this.world.clickAmp, attackMs: 2, lengthMs: 40 });
    if (this.hapticRows) {
      for (const r of this.hapticRows.rows) addToneBurst(x, SR, Math.round(((patternTimeMs(this.cfg, r.k) + this.hapticRows.startOffsetMs + this.world.hapticLatencyMs) / 1000) * SR), { freq: 180, amp: this.world.hapticAmp, attackMs: 6, lengthMs: 90 });
    }
    addNoise(x, 0.02, 11);
    const chunks: PcmChunk[] = [];
    const asm = new RecordingAssembler({ segment: a.segment, attempt: a.attempt, sampleRate: SR, chunkFrames: this.cfg.audio.micChunkFrames, format: "pcm_s16le", channels: 1, startFrame: a.ctxT0_frame, endFrame: a.ctxT0_frame + total, onChunk: (c) => chunks.push(c) });
    for (let i = 0; i < total; i += 1024) asm.push(a.ctxT0_frame + i, x.subarray(i, Math.min(total, i + 1024)));
    asm.finish();
    for (const c of chunks) for (const l of this.listeners) l(c);
    return { chunk_count: chunks.length, total_frames: asm.stats.totalFrames };
  }
  micLevel() {
    return null;
  }
  onEvent() {
    return () => {};
  }
  onChunk(l: (c: PcmChunk) => void) {
    this.listeners.add(l);
    return () => this.listeners.delete(l);
  }
  status() {
    return { name: "audio", state: "ok" as const, detail: "loop" };
  }
  dispose(): void {}
}

async function rigWithLoop(world: Partial<World> = {}, over: Parameters<typeof createConfig>[0] = {}) {
  const cfg = createConfig({ timing: { blockLengthMs: 60 * 750, cueOnlyBeats: 8, practiceLengthMs: 6000 }, ...over });
  const rig: FakeRig = await makeFakeRig({ cfg });
  const audio = new LoopAudio(cfg, { clickLatencyMs: 30, hapticLatencyMs: 60, clickAmp: 0.6, hapticAmp: 0.35, ...world });
  const ports = { ...rig.ports, audio };
  audio.onChunk((c) => rig.logger.sendChunk(c)); // the conductor does this wiring in the app
  // The phone's pattern is heard in the mic, offset by the pre-advance in force (the contract: start = T0 minus pre-advance).
  const start = rig.haptic.startBlock.bind(rig.haptic);
  rig.haptic.startBlock = async (a: HapticBlockStart) => {
    audio.hapticRows = { rows: a.beats, startOffsetMs: -rig.haptic.preAdvanceMs() };
    return start(a);
  };
  const written: unknown[] = [];
  const book = new CalibrationBook(cfg, rig.haptic.preAdvanceMs());
  const deps = (log: ReturnType<typeof makeLog>) => ({
    ports,
    cfg,
    log: log.fn,
    enforceWavLength: false,
    book,
    writeCalibration: async () => {
      written.push(JSON.parse(JSON.stringify(book.record())));
    },
  });
  return { cfg, rig, ports, audio, book, written, deps };
}
const makeLog = () => {
  const events: { ev: string; d: unknown }[] = [];
  return { events, fn: (d: { ev: string; d: unknown }) => void events.push({ ev: d.ev, d: d.d }) };
};

describe("calibration and cue-only through the session shell's T0 flow", () => {
  it("CAL: runs the flow, finds both cues, applies applied plus residual to the phone and writes calibration.json", async () => {
    const t = await rigWithLoop();
    const log = makeLog();
    const h = runSetupSegment(t.deps(log), { spec: calibrationSpec(), attempt: 1, seed: null });
    const r = await driveUntil(t.rig.clock, h.done);
    expect(r.completed, r.reason ?? "").toBe(true);
    expect(log.events.map((e) => e.ev)).toContain("block_start");
    expect(log.events.map((e) => e.ev)).toContain("block_end");
    // motor 60 ms minus click 30 ms: the pre-advance to apply is about 30 ms, from 0 applied
    expect(t.rig.haptic.preAdvanceMs()).toBeGreaterThan(29);
    expect(t.rig.haptic.preAdvanceMs()).toBeLessThan(31);
    const rec = t.written.at(-1) as { haptic_pre_advance_ms: number; runs: { pre_advance_applied_ms: number; haptic_minus_click_median_ms: number }[]; test_retest_pass: boolean | null };
    expect(rec.runs).toHaveLength(1);
    expect(rec.runs[0]!.pre_advance_applied_ms).toBe(0);
    expect(rec.runs[0]!.haptic_minus_click_median_ms).toBeGreaterThan(29);
    expect(rec.haptic_pre_advance_ms).toBe(t.rig.haptic.preAdvanceMs());
    expect(rec.test_retest_pass).toBeNull();
    expect(r.warnings.some((w) => w.includes("now"))).toBe(true);
  });

  it("a second CAL run records the pre-advance it was recorded with, finds a residual near zero, and passes test-retest", async () => {
    const t = await rigWithLoop();
    const log = makeLog();
    await driveUntil(t.rig.clock, runSetupSegment(t.deps(log), { spec: calibrationSpec(), attempt: 1, seed: null }).done);
    const after1 = t.rig.haptic.preAdvanceMs();
    const r2 = await driveUntil(t.rig.clock, runSetupSegment(t.deps(log), { spec: calibrationSpec(), attempt: 2, seed: null }).done);
    expect(r2.completed).toBe(true);
    const rec = t.written.at(-1) as { runs: { pre_advance_applied_ms: number; haptic_minus_click_median_ms: number }[]; test_retest_pass: boolean | null };
    expect(rec.runs).toHaveLength(2);
    expect(rec.runs[1]!.pre_advance_applied_ms).toBeCloseTo(after1, 9);
    expect(Math.abs(rec.runs[1]!.haptic_minus_click_median_ms)).toBeLessThan(1); // applied once, not twice
    expect(t.rig.haptic.preAdvanceMs()).toBeCloseTo(after1, 0);
    expect(rec.test_retest_pass).toBe(true);
  });

  it("CAL with no usable pulses is not complete (redo it), leaves the pre-advance alone and still closes the recording", async () => {
    const t = await rigWithLoop({ clickAmp: 0, hapticAmp: 0 });
    const log = makeLog();
    const r = await driveUntil(t.rig.clock, runSetupSegment(t.deps(log), { spec: calibrationSpec(), attempt: 1, seed: null }).done);
    expect(r.completed).toBe(false);
    expect(r.reason).toMatch(/^calibration_unusable/);
    expect(t.rig.haptic.preAdvanceMs()).toBe(0);
    expect(t.rig.logger.docs.some((d) => d.kind === "block_meta" && d.segment === "CAL")).toBe(true);
  });

  it("cue-only: counts the clap detector's peaks, zero when nothing leaks, and records them in calibration.json", async () => {
    const t = await rigWithLoop({ clickAmp: 0.0001 });
    const log = makeLog();
    const r = await driveUntil(t.rig.clock, runSetupSegment(t.deps(log), { spec: cueOnlySpec("aud"), attempt: 1, seed: null }).done);
    expect(r.completed, r.reason ?? "").toBe(true);
    expect(r.warnings.filter((w) => w.includes("peak"))).toEqual([]);
    expect((t.written.at(-1) as { cue_only_peaks: unknown }).cue_only_peaks).toEqual({ aud: 0, hap: null });
  });

  it("cue-only: a click leaking into the mic gives peaks and a warning, and the count is recorded", async () => {
    const t = await rigWithLoop({ clickAmp: 0.6 });
    const log = makeLog();
    const r = await driveUntil(t.rig.clock, runSetupSegment(t.deps(log), { spec: cueOnlySpec("aud"), attempt: 1, seed: null }).done);
    expect(r.completed).toBe(true);
    const peaks = (t.written.at(-1) as { cue_only_peaks: { aud: number } }).cue_only_peaks.aud;
    expect(peaks).toBeGreaterThan(0);
    expect(r.warnings.some((w) => w.includes(`${peaks} peak(s) in a no-clap segment`))).toBe(true);
  });

  it("an abort during the segment ends it without analysis and without writing calibration.json", async () => {
    const t = await rigWithLoop();
    const log = makeLog();
    const h = runSetupSegment(t.deps(log), { spec: calibrationSpec(), attempt: 1, seed: null });
    t.rig.clock.advance(2500);
    h.abort("abort");
    const r = await driveUntil(t.rig.clock, h.done);
    expect(r.completed).toBe(false);
    expect(r.reason).toBe("abort");
    expect(t.written).toEqual([]);
  });

  it("a block after a calibration starts the phone with the new pre-advance and records it in the block meta", async () => {
    const t = await rigWithLoop();
    const log = makeLog();
    await driveUntil(t.rig.clock, runSetupSegment(t.deps(log), { spec: calibrationSpec(), attempt: 1, seed: null }).done);
    const applied = t.rig.haptic.preAdvanceMs();
    const spec = blocksForOrderGroup("hap_first")[1]!; // clap alone, haptic
    const log2 = makeLog();
    const h = runSegment({ ports: t.ports, cfg: t.cfg, log: log2.fn, enforceWavLength: false }, { spec, attempt: 1, seed: null });
    const r = await driveUntil(t.rig.clock, h.done);
    expect(r.meta!.haptic_pre_advance_ms).toBeCloseTo(applied, 9);
    const t0 = r.meta!.T0_master_ms;
    expect(r.meta!.haptic_start_at_client_ms).toBeCloseTo(t0 + (r.meta!.haptic_sync_offset_ms ?? 0) - applied, 3);
  });
});
