import { describe, expect, it } from "vitest";
import { createConfig, type Config } from "../../shared/config";
import type { BeatRow } from "../../shared/blocks";
import type { PcmChunk } from "../../shared/protocols/pcm";
import { isContiguous } from "../../shared/protocols/pcm";
import { nextPreAdvanceMs } from "../../shared/plan";
import type { AudioBlockEnded, AudioBlockStart, AudioBlockStarted, AudioInfo, AudioPort, ClockPort, HapticBlockStart, HapticPort, HapticStartResult } from "../../shared/ports";
import { ctxFrame, masterMs, pickT0, type ClockMapping, type MasterMs } from "../../shared/time";
import { chunksToRecording, runCalibration, runCueOnly, type CalibrationDeps } from "./calibration";
import { RecordingAssembler } from "./recording-assembler";
import { addNoise, addToneBurst } from "./test-signals";
import { recordingFrames } from "./recording-window";

const SR = 48000;

/** A clock whose timers fire at once and move time forward: a whole 3 minute run takes milliseconds. */
class JumpClock implements ClockPort {
  private t = 1000;
  nowMs(): MasterMs {
    return masterMs(this.t);
  }
  setTimeout(fn: () => void, delayMs: number): number {
    this.t += Math.max(0, delayMs);
    queueMicrotask(fn);
    return 1;
  }
  clearTimeout(): void {}
  status() {
    return { name: "clock", state: "ok" as const, detail: "jump" };
  }
  dispose(): void {}
}

interface World {
  clickLatencyMs: number;
  hapticLatencyMs: number;
  /** Click level in the mic during a cue-only segment (leak) or the calibration (earcup against the mic). */
  clickAmp: number;
  noiseRms: number;
}

/** An `AudioPort` that "hears" its own click and the phone's pulses, synthesised, and hands back real chunks. */
class LoopbackAudio implements AudioPort {
  started: AudioBlockStart | null = null;
  stopCalls = 0;
  hapticRows: { rows: readonly BeatRow[]; startOffsetMs: number } | null = null;
  private listeners = new Set<(c: PcmChunk) => void>();
  constructor(private cfg: Config, private world: World, private clock: ClockPort) {}
  async init(): Promise<AudioInfo> {
    return { sample_rate: SR, device_label: "loop", mic_label: "loop", mic_settings: {} };
  }
  mapping(): ClockMapping {
    return { ctx_frame: ctxFrame(0), master_ms: masterMs(0), sample_rate: SR };
  }
  async startBlock(args: AudioBlockStart): Promise<AudioBlockStarted> {
    this.started = args;
    return { ctxT0_frame: args.ctxT0_frame, wav_first_sample_ctx_frame: args.ctxT0_frame, sampleRate: SR, commanded_unit: args.play_click ? "ctx_frame" : null, beats: args.beats };
  }
  async stopBlock(): Promise<AudioBlockEnded> {
    this.stopCalls++;
    const a = this.started;
    if (!a) return { chunk_count: 0, total_frames: 0 };
    const total = recordingFrames(this.cfg, a.spec, a.spec.kind === "cue_only" || a.spec.kind === "calibration" ? Math.max(a.beats.length, this.hapticRows?.rows.length ?? 0, a.spec.kind === "cue_only" ? this.cfg.timing.cueOnlyBeats : 0) : 0, SR);
    const x = new Float32Array(total);
    if (a.play_click) {
      for (const r of a.beats) addToneBurst(x, SR, r.ctx_frame_nominal - a.ctxT0_frame + Math.round((this.world.clickLatencyMs / 1000) * SR), { freq: 1000, amp: this.world.clickAmp, attackMs: 2, lengthMs: 40 });
    }
    if (this.hapticRows) {
      for (const r of this.hapticRows.rows) {
        const at = Math.round(((r.commanded + this.hapticRows.startOffsetMs + this.world.hapticLatencyMs) / 1000) * SR);
        addToneBurst(x, SR, at, { freq: 180, amp: 0.35, attackMs: 6, lengthMs: 90 });
      }
    }
    addNoise(x, this.world.noiseRms, 11);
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
    return { name: "audio", state: "ok" as const, detail: "loopback" };
  }
  dispose(): void {}
}

class StubHaptic implements HapticPort {
  ready = true;
  startOk = true;
  syncCalls = 0;
  stops = 0;
  private preAdvance: number;
  constructor(private audio: LoopbackAudio, private cfg: Config) {
    this.preAdvance = cfg.haptic.hapticPreAdvanceMs;
  }
  isReady() {
    return this.ready;
  }
  async preflight() {
    return { played: true, engine_running: true, error: null };
  }
  async syncClock() {
    this.syncCalls++;
    return { client_minus_master_ms: 0, rtt_ms: 5, probes_used: 20 };
  }
  async startBlock(args: HapticBlockStart): Promise<HapticStartResult> {
    if (!this.startOk) return { ok: false, start_at_client_ms: null, estimate: null, error: "late" };
    // Contract: the pattern starts at T0 minus the pre-advance, beat 0 at pattern time 0.
    this.audio.hapticRows = { rows: args.beats, startOffsetMs: -this.preAdvance };
    return { ok: true, start_at_client_ms: null, estimate: null, error: null };
  }
  stopBlock() {
    this.stops++;
  }
  preAdvanceMs() {
    return this.preAdvance;
  }
  setPreAdvanceMs(ms: number) {
    this.preAdvance = ms;
  }
  onEvent() {
    return () => {};
  }
  status() {
    return { name: "phone", state: "ok" as const, detail: "stub" };
  }
  dispose(): void {}
}

function setup(over: { cfg?: Config; world?: Partial<World> } = {}) {
  const cfg = over.cfg ?? createConfig({ timing: { blockLengthMs: 60 * 750 } });
  const clock = new JumpClock();
  const world: World = { clickLatencyMs: 30, hapticLatencyMs: 60, clickAmp: 0.6, noiseRms: 0.02, ...over.world };
  const audio = new LoopbackAudio(cfg, world, clock);
  const haptic = new StubHaptic(audio, cfg);
  const deps = (withHaptic: boolean): CalibrationDeps => ({ audio, haptic: withHaptic ? haptic : null, clock, cfg, pickT0 });
  return { cfg, clock, audio, haptic, deps };
}

describe("calibration runner", () => {
  it("click plus phone: onset stats, the residual and a CalibrationRun; the recommended pre-advance is applied plus residual", async () => {
    const s = setup({ cfg: createConfig({ timing: { blockLengthMs: 60 * 750 }, haptic: { hapticPreAdvanceMs: 10 } }) });
    const res = await runCalibration(s.deps(true), { nBeats: 60, cueOnlyPeaks: { aud: 0, hap: 0 } });
    expect(res.problems).toEqual([]);
    expect(s.haptic.syncCalls).toBe(1);
    expect(s.audio.started?.segment).toBe("CAL");
    expect(s.audio.started?.ctxT0_frame).toBe(Math.round(((1000 + s.cfg.timing.t0LeadMs) / 1000) * SR));
    const run = res.run!;
    expect(run.pre_advance_applied_ms).toBe(10);
    expect(run.click.n).toBe(60);
    expect(run.haptic.n).toBe(60);
    // motor latency 60 minus pre-advance 10 minus click latency 30 = residual 20 ms (plus the small onset-shape bias)
    expect(run.haptic_minus_click_median_ms).toBeGreaterThan(19);
    expect(run.haptic_minus_click_median_ms).toBeLessThan(21);
    // after applying the residual the cues are equal: the needed pre-advance is 60 - 30 = 30 ms
    expect(nextPreAdvanceMs(run)).toBeGreaterThan(29);
    expect(nextPreAdvanceMs(run)).toBeLessThan(31);
    expect(run.cue_only_peaks).toEqual({ aud: 0, hap: 0 });
    expect(run.block_length_ms).toBe(60 * 750);
    expect(res.recording.chunkCount).toBeGreaterThan(5);
  });

  it("the recording is contiguous, starts at T0 and has the expected length", async () => {
    const s = setup();
    const res = await runCalibration(s.deps(false), { nBeats: 20 });
    expect(res.recording.firstFrame).toBe(res.recording.ctxT0_frame);
    expect(res.recording.gaps).toEqual([]);
    expect(res.recording.samples.length).toBe(Math.round(((20 * 750 + s.cfg.timing.recordTailMs) / 1000) * SR));
  });

  it("click only: no phone is touched and no CalibrationRun is made, but jitter and drift are reported", async () => {
    const s = setup();
    const res = await runCalibration(s.deps(false), { nBeats: 30 });
    expect(s.haptic.syncCalls).toBe(0);
    expect(res.run).toBeNull();
    expect(res.analysis.haptic).toBeNull();
    expect(res.analysis.click!.n).toBe(30);
    expect(res.analysis.click!.median_ms).toBeGreaterThan(30);
    expect(res.analysis.click!.median_ms).toBeLessThan(31);
  });

  it("an unknown cue-only result stays NaN rather than a silent pass", async () => {
    const s = setup();
    const res = await runCalibration(s.deps(true), { nBeats: 20 });
    expect(res.run!.cue_only_peaks.aud).toBeNaN();
  });

  it("refuses when the phone is not ready, before anything starts", async () => {
    const s = setup();
    s.haptic.ready = false;
    await expect(runCalibration(s.deps(true), { nBeats: 10 })).rejects.toThrow(/not connected/);
    expect(s.audio.started).toBeNull();
  });

  it("aborts and stops the audio when the phone start is late", async () => {
    const s = setup();
    s.haptic.startOk = false;
    await expect(runCalibration(s.deps(true), { nBeats: 10 })).rejects.toThrow(/late/);
    expect(s.audio.stopCalls).toBeGreaterThan(0);
  });
});

describe("cue-only segments", () => {
  it("auditory: a click that stays out of the mic gives zero peaks", async () => {
    const s = setup({ world: { clickAmp: 0.01 } });
    const r = await runCueOnly(s.deps(false), "aud");
    expect(r.recording.segment).toBe("CO_aud");
    expect(s.audio.started?.play_click).toBe(true);
    expect(s.audio.started?.beats).toHaveLength(s.cfg.timing.cueOnlyBeats);
    expect(r.peak_count).toBe(0);
  });

  it("auditory: a click leaking loudly into the mic is flagged on every beat", async () => {
    const s = setup({ world: { clickAmp: 0.8 } });
    const r = await runCueOnly(s.deps(false), "aud");
    expect(r.peak_count).toBe(s.cfg.timing.cueOnlyBeats);
  });

  it("haptic: motor buzz alone gives zero peaks and the click is not played", async () => {
    const s = setup();
    const r = await runCueOnly(s.deps(true), "hap");
    expect(r.recording.segment).toBe("CO_hap");
    expect(s.audio.started?.play_click).toBe(false);
    expect(s.audio.started?.beats).toHaveLength(0);
    expect(r.peak_count).toBe(0);
  });
});

describe("chunksToRecording", () => {
  it("lists a hole as a gap and zero fills only the analysis copy", () => {
    const mk = (i: number, first: number, n: number): PcmChunk => ({
      header: { segment: "CAL", attempt: 1, sample_format: "pcm_f32le", chunk_index: i, frame_count: n, first_frame: ctxFrame(first), sample_rate: SR, channels: 1 },
      payload: new Uint8Array(new Float32Array(n).fill(1).buffer),
    });
    const chunks = [mk(0, 1000, 100), mk(1, 1100, 100), mk(2, 1300, 100)];
    expect(isContiguous(chunks[1].header, chunks[2].header)).toBe(false);
    const r = chunksToRecording(chunks);
    expect(r.gaps).toEqual([{ from_frame: 1200, frames: 100 }]);
    expect(r.samples).toHaveLength(400);
    expect(r.samples[250]).toBe(0);
    expect(r.samples[350]).toBe(1);
  });
});
