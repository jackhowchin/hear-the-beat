/**
 * The output settle before T0 and the tolerated PCM gap (session P75: the context clock paused 84 and 89 ms when
 * the masking noise woke the output after a long silence, so the ctxT0_frame read before it was off by the pause).
 */
import { describe, expect, it } from "vitest";
import { blocksForOrderGroup, type BlockMeta, type BlockSpec } from "../../shared/blocks";
import type { EventDraft, LogEvent } from "../../shared/events";
import type { DocPut } from "../../shared/protocols/logger";
import type { AudioBlockEnded, AudioBlockStart, AudioBlockStarted, ClockPort, EventSink, Unsubscribe } from "../../shared/ports";
import type { Config } from "../../shared/config";
import { ctxFrame, masterMs, masterMsToCtxFrame, type ClockMapping } from "../../shared/time";
import { FakeAudioPort } from "../../fakes";
import { runSegment, type FlowResult } from "./block-flow";
import { driveUntil, makeFakeRig, type FakeRig } from "./test-rig";

const hapFirst = blocksForOrderGroup("hap_first");
const B3 = hapFirst[2]!; // clap alone, sound
const B4 = hapFirst[3]!; // combined, vibration

interface Script {
  /** How far the context clock falls behind master when the output wakes, ms. */
  stepMs: number;
  /** When, after `startOutput`, the pause happens. */
  stepAfterMs: number;
  /** The output timestamp stops moving once the output starts (never settles). */
  frozen?: boolean;
}

/** A fake port with an output that can be started early and a mapping that steps like P75. */
class SettlingAudio extends FakeAudioPort {
  readonly calls: string[] = [];
  outputOn = false;
  private outputAt: number | null = null;
  private last: ClockMapping | null = null;
  private sinks = new Set<EventSink>();
  constructor(
    private readonly clk: ClockPort,
    cfg: Config,
    private readonly script: Script,
  ) {
    super({ clock: clk, cfg });
  }
  startOutput(): void {
    this.calls.push("startOutput");
    if (this.outputOn) return;
    this.outputOn = true;
    this.outputAt = this.clk.nowMs();
  }
  stopOutput(): void {
    this.calls.push("stopOutput");
    this.outputOn = false;
  }
  /** The mapping the port would report at master time `at`, pause included once it has happened. */
  mappingAt(at: number): ClockMapping {
    const lag = this.outputAt !== null && at >= this.outputAt + this.script.stepAfterMs ? this.script.stepMs : 0;
    const sr = this.cfg_().audio.expectedSampleRateHz;
    return { ctx_frame: ctxFrame(Math.round(((at - lag) / 1000) * sr)), master_ms: masterMs(at), sample_rate: sr };
  }
  sampleMapping(): ClockMapping | null {
    this.calls.push("sample");
    const now = this.clk.nowMs();
    const m = this.script.frozen && this.outputAt !== null ? this.mappingAt(this.outputAt) : this.mappingAt(now);
    this.last = m;
    for (const s of this.sinks) s({ t: now, src: "audio", ev: "clock_audio", block: null, attempt: null, d: m });
    return m;
  }
  override mapping(): ClockMapping | null {
    return this.last ?? super.mapping();
  }
  override async startBlock(args: AudioBlockStart): Promise<AudioBlockStarted> {
    this.calls.push("startBlock");
    return super.startBlock(args);
  }
  override async stopBlock(): Promise<AudioBlockEnded> {
    this.calls.push("stopBlock");
    this.outputOn = false;
    return super.stopBlock();
  }
  override onEvent(listener: EventSink): Unsubscribe {
    this.sinks.add(listener);
    const off = super.onEvent(listener);
    return () => {
      this.sinks.delete(listener);
      off();
    };
  }
  private cfg_(): Config {
    return (this as unknown as { cfg: Config }).cfg;
  }
}

async function rigWith(script: Script | null): Promise<{ rig: FakeRig; audio: SettlingAudio | null }> {
  const rig = await makeFakeRig();
  if (!script) return { rig, audio: null };
  const audio = new SettlingAudio(rig.clock, rig.cfg, script);
  await audio.init();
  rig.audio = audio;
  rig.ports = { ...rig.ports, audio };
  return { rig, audio };
}

async function run(rig: FakeRig, spec: BlockSpec, opts: { abortAfterMs?: number; syncMs?: number } = {}): Promise<{ result: FlowResult; startedAt: number }> {
  const sink = (d: EventDraft) => void rig.logger.log(d);
  rig.audio.onEvent(sink);
  rig.haptic.onEvent(sink);
  rig.game.onEvent(sink);
  rig.head.onEvent(sink);
  rig.audio.onChunk((c) => rig.logger.sendChunk(c));
  if (opts.syncMs !== undefined) {
    const orig = rig.haptic.syncClock.bind(rig.haptic);
    rig.haptic.syncClock = async (n) => {
      const r = await orig(n);
      rig.clock.advance(opts.syncMs!);
      (rig.audio as SettlingAudio).calls?.push("sync");
      return r;
    };
  }
  const startedAt = rig.clock.nowMs();
  const handle = runSegment({ ports: rig.ports, cfg: rig.cfg, log: (d) => void rig.logger.log(d) }, { spec, attempt: 1, seed: spec.hasGame ? rig.cfg.game.fakeSeed : null });
  if (opts.abortAfterMs !== undefined) rig.clock.setTimeout(() => handle.abort("pause"), opts.abortAfterMs);
  // 5 ms steps so the 50 ms polls land on their exact virtual times.
  const result = await driveUntil(rig.clock, handle.done, 5, 1_000_000);
  return { result, startedAt };
}

const evs = (rig: FakeRig, name: string): LogEvent[] => rig.logger.events.filter((e) => e.ev === name);
const d = (e: LogEvent): Record<string, unknown> => e.d as unknown as Record<string, unknown>;
const metas = (rig: FakeRig): BlockMeta[] => rig.logger.docs.flatMap((x: DocPut) => (x.kind === "block_meta" ? [x.body] : []));

describe("the output settles before T0", () => {
  it("starts the noise at Next, waits out an 84 ms clock pause, and takes ctxT0_frame from the mapping after it", async () => {
    const { rig, audio } = await rigWith({ stepMs: 84, stepAfterMs: 200 });
    const { result, startedAt } = await run(rig, B3);
    expect(result.completed).toBe(true);
    expect(result.warnings.filter((w) => w.startsWith("output_settle"))).toEqual([]);
    expect(audio!.calls[0]).toBe("startOutput");
    expect(audio!.calls.indexOf("startBlock")).toBeGreaterThan(audio!.calls.lastIndexOf("sample") - 1);

    const settle = evs(rig, "output_settle");
    expect(settle).toHaveLength(1);
    const a = rig.cfg.audio;
    const expectedWait = a.outputSettleMinRenderMs + a.outputSettleAgreeingPairs * a.outputSettlePollMs; // 600 ms
    expect(d(settle[0]!)).toMatchObject({ settled: true, waited_ms: expectedWait });
    expect(Math.abs(d(settle[0]!).last_step_ms as number)).toBeLessThanOrEqual(a.outputSettleToleranceMs);

    const start = evs(rig, "block_start")[0]!;
    expect(settle[0]!.seq).toBeLessThan(start.seq);
    expect(start.t).toBe(startedAt + expectedWait);
    const t0 = d(start).T0_master_ms as number;
    expect(t0).toBe(startedAt + expectedWait + rig.cfg.timing.t0LeadMs);
    const after = audio!.mappingAt(t0 - 1);
    expect(d(start).ctxT0_frame).toBe(masterMsToCtxFrame(after, t0 as never));
    // the old flow would have used the pre-pause mapping: off by the 84 ms pause
    const before = { ...after, ctx_frame: ctxFrame(Math.round(((t0 - 1) / 1000) * after.sample_rate)) };
    expect(masterMsToCtxFrame(before, t0 as never) - (d(start).ctxT0_frame as number)).toBe(Math.round((84 / 1000) * after.sample_rate));

    // every poll is a raw clock_audio line (the step is visible in the log), before block_start
    const polls = evs(rig, "clock_audio").filter((e) => e.seq < start.seq && e.t >= startedAt);
    expect(polls.length).toBeGreaterThanOrEqual(expectedWait / a.outputSettlePollMs);
    expect(metas(rig).at(-1)!.ctxT0_frame).toBe(d(start).ctxT0_frame);
    expect(audio!.outputOn).toBe(false);
  });

  it("a pause that comes after the minimum render time is still caught: it settles two polls after it", async () => {
    const { rig } = await rigWith({ stepMs: 89, stepAfterMs: 550 });
    const { result, startedAt } = await run(rig, B3);
    expect(result.completed).toBe(true);
    const settle = d(evs(rig, "output_settle")[0]!);
    expect(settle).toMatchObject({ settled: true, waited_ms: 650 });
    expect(evs(rig, "block_start")[0]!.t).toBe(startedAt + 650);
  });

  it("a haptic block: noise first, then the clock sync, then the settle; a short sync overlaps the minimum render time", async () => {
    const { rig, audio } = await rigWith({ stepMs: 84, stepAfterMs: 100 });
    const { result, startedAt } = await run(rig, B4, { syncMs: 300 });
    expect(result.completed).toBe(true);
    const order = audio!.calls.filter((c) => c !== "sample");
    expect(order.slice(0, 3)).toEqual(["startOutput", "sync", "startBlock"]);
    expect(audio!.calls.indexOf("sample")).toBeGreaterThan(audio!.calls.indexOf("sync"));
    expect(evs(rig, "block_start")[0]!.t).toBe(startedAt + 600);
  });

  it("a long clock sync leaves only the agreeing pairs to wait for", async () => {
    const { rig } = await rigWith({ stepMs: 84, stepAfterMs: 100 });
    const { result, startedAt } = await run(rig, B4, { syncMs: 800 });
    expect(result.completed).toBe(true);
    expect(evs(rig, "block_start")[0]!.t).toBe(startedAt + 800 + 2 * rig.cfg.audio.outputSettlePollMs);
  });

  it("a mapping that never settles does NOT block the session: the block runs on the latest mapping, flagged", async () => {
    const { rig, audio } = await rigWith({ stepMs: 0, stepAfterMs: 0, frozen: true });
    const { result, startedAt } = await run(rig, B3);
    expect(result.completed).toBe(true);
    const settle = evs(rig, "output_settle");
    expect(d(settle[0]!)).toMatchObject({ settled: false, waited_ms: rig.cfg.audio.outputSettleTimeoutMs });
    expect(result.warnings.some((w) => w.startsWith("output_settle") && w.includes(`${rig.cfg.audio.outputSettleTimeoutMs} ms`))).toBe(true);
    const start = evs(rig, "block_start")[0]!;
    expect(start.t).toBe(startedAt + rig.cfg.audio.outputSettleTimeoutMs);
    expect(d(start).ctxT0_frame).toBe(masterMsToCtxFrame(audio!.mapping()!, d(start).T0_master_ms as never));
    expect(evs(rig, "block_end")).toHaveLength(1);
  });

  it("a pause pressed while the output settles stops the noise and starts nothing", async () => {
    const { rig, audio } = await rigWith({ stepMs: 84, stepAfterMs: 200 });
    const { result } = await run(rig, B3, { abortAfterMs: 300 });
    expect(result).toMatchObject({ completed: false, started: false, reason: "pause" });
    expect(evs(rig, "block_start")).toHaveLength(0);
    expect(evs(rig, "output_settle")).toHaveLength(0);
    expect(audio!.calls).toContain("stopOutput");
    expect(audio!.calls).not.toContain("startBlock");
    expect(audio!.outputOn).toBe(false);
    // nothing keeps polling afterwards
    const n = audio!.calls.length;
    rig.clock.advance(5000);
    expect(audio!.calls.length).toBe(n);
  });

  it("a phone sync that fails after the noise started stops the noise", async () => {
    const { rig, audio } = await rigWith({ stepMs: 84, stepAfterMs: 200 });
    rig.haptic.syncClock = async () => {
      throw new Error("no sync pongs received");
    };
    const { result } = await run(rig, B4);
    expect(result).toMatchObject({ completed: false, started: false });
    expect(result.reason).toMatch(/clock_sync_failed/);
    expect(audio!.calls).toEqual(["startOutput", "stopOutput"]);
  });

  it("an audio start that fails after the settle still stops the noise (stopBlock with no block)", async () => {
    const { rig, audio } = await rigWith({ stepMs: 84, stepAfterMs: 200 });
    audio!.startBlock = async () => {
      audio!.calls.push("startBlock");
      throw new Error("late: test");
    };
    const { result } = await run(rig, B3);
    expect(result.reason).toMatch(/audio_failed/);
    expect(audio!.calls).toContain("stopBlock");
    expect(audio!.outputOn).toBe(false);
  });

  it("a port without startOutput (the plain fake) skips the settle and logs no output_settle", async () => {
    const { rig } = await rigWith(null);
    const { result, startedAt } = await run(rig, B3);
    expect(result.completed).toBe(true);
    expect(evs(rig, "output_settle")).toHaveLength(0);
    expect(evs(rig, "block_start")[0]!.t).toBe(startedAt);
  });
});

describe("a recording with a tiny gap", () => {
  const quantumGap = (at: number) => ({ expected_chunk_index: 4, got_chunk_index: 4, expected_first_frame: at, got_first_frame: at + 128 });

  it("one lost render quantum, every frame written: the block completes, flagged, with pcm_gap_frames in the meta", async () => {
    const { rig } = await rigWith(null);
    rig.logger.endPcm = async (a) => ({ ok: false, gaps: [quantumGap(100_000)], frames_written: a.total_frames });
    const { result } = await run(rig, B3);
    expect(result.completed).toBe(true);
    expect(result.reason).toBeNull();
    expect(result.warnings.some((w) => w.startsWith("pcm_gap_tolerated") && w.includes("128 frames"))).toBe(true);
    const tol = evs(rig, "pcm_gap_tolerated");
    expect(tol).toHaveLength(1);
    expect(d(tol[0]!)).toEqual({ missing_frames: 128, gap_count: 1, tolerated_frames: 480 });
    const end = evs(rig, "block_end")[0]!;
    expect(tol[0]!.seq).toBeLessThan(end.seq);
    expect(d(end).completed).toBe(true);
    expect(metas(rig).at(-1)).toMatchObject({ completed: true, pcm_gap_frames: 128 });
  });

  it("a whole recording has no pcm_gap_frames key and no warning", async () => {
    const { rig } = await rigWith(null);
    const { result } = await run(rig, B3);
    expect(result.completed).toBe(true);
    expect(evs(rig, "pcm_gap_tolerated")).toHaveLength(0);
    expect("pcm_gap_frames" in metas(rig).at(-1)!).toBe(false);
  });

  it("small gaps that sum over the tolerance fail the block as before", async () => {
    const { rig } = await rigWith(null);
    rig.logger.endPcm = async (a) => ({ ok: false, gaps: [quantumGap(1000), quantumGap(9000), quantumGap(20_000), quantumGap(30_000)], frames_written: a.total_frames });
    const { result } = await run(rig, B3);
    expect(result.completed).toBe(false);
    expect(result.reason).toMatch(/pcm_gaps: .*512 frames lost/);
    expect(evs(rig, "pcm_gap_tolerated")).toHaveLength(0);
    expect(metas(rig).at(-1)!.completed).toBe(false);
  });

  it("a tiny gap but the server wrote fewer frames than were sent (a lost tail) fails", async () => {
    const { rig } = await rigWith(null);
    rig.logger.endPcm = async (a) => ({ ok: false, gaps: [quantumGap(1000)], frames_written: a.total_frames - 4096 });
    const { result } = await run(rig, B3);
    expect(result.completed).toBe(false);
    expect(result.reason).toMatch(/pcm_gaps: 1 small gap/);
  });

  it("a tiny gap with no frame count from the server fails (cannot confirm the rest arrived)", async () => {
    const { rig } = await rigWith(null);
    rig.logger.endPcm = async () => ({ ok: false, gaps: [quantumGap(1000)] });
    const { result } = await run(rig, B3);
    expect(result.completed).toBe(false);
  });

  it("a refused recording with no gap listed fails", async () => {
    const { rig } = await rigWith(null);
    rig.logger.endPcm = async (a) => ({ ok: false, gaps: [], frames_written: a.total_frames - 4096 });
    const { result } = await run(rig, B3);
    expect(result.completed).toBe(false);
    expect(result.reason).toMatch(/pcm_gaps/);
  });
});
