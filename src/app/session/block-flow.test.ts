import { describe, expect, it } from "vitest";
import { cueOnlySpec, blocksForOrderGroup, calibrationSpec, practiceForOrderGroup, type BlockMeta, type BlockSpec } from "../../shared/blocks";
import { createConfig } from "../../shared/config";
import { parseLogEvent, serializeEvent, type EventDraft, type LogEvent } from "../../shared/events";
import { masterMsToCtxFrame, masterToClientMs } from "../../shared/time";
import type { DocPut } from "../../shared/protocols/logger";
import { FakeAudioPort } from "../../fakes";
import { runSegment, type FlowSnapshot } from "./block-flow";
import { driveUntil, makeFakeRig, shortConfig, type FakeRig } from "./test-rig";

const hapFirst = blocksForOrderGroup("hap_first");
const B1 = hapFirst[0]!;
const B2 = hapFirst[1]!; // clap alone, haptic
const B3 = hapFirst[2]!; // clap alone, aud
const B4 = hapFirst[3]!; // combined, haptic
const B5 = hapFirst[4]!; // combined, aud

function wire(rig: FakeRig): void {
  const sink = (d: EventDraft) => void rig.logger.log(d);
  rig.audio.onEvent(sink);
  rig.haptic.onEvent(sink);
  rig.game.onEvent(sink);
  rig.head.onEvent(sink);
  rig.audio.onChunk((c) => rig.logger.sendChunk(c));
  rig.head.onKey((k) => rig.game.input(k === "ArrowLeft" ? "left" : "right"));
  rig.head.onRoll((r) => rig.logger.logRoll(r));
}

async function runOne(spec: BlockSpec, opts: { rig?: FakeRig; abortAt?: { afterMs: number; reason: string } } = {}) {
  const rig = opts.rig ?? (await makeFakeRig());
  wire(rig);
  const snapshots: FlowSnapshot[] = [];
  const startedAt = rig.clock.nowMs();
  const handle = runSegment({ ports: rig.ports, cfg: rig.cfg, log: (d) => void rig.logger.log(d), onSnapshot: (s) => snapshots.push(s) }, { spec, attempt: 1, seed: spec.hasGame ? rig.cfg.game.fakeSeed : null });
  if (opts.abortAt) rig.clock.setTimeout(() => handle.abort(opts.abortAt!.reason), opts.abortAt.afterMs);
  const result = await driveUntil(rig.clock, handle.done);
  return { rig, result, snapshots, startedAt };
}

const evs = (rig: FakeRig, name: string): LogEvent[] => rig.logger.events.filter((e) => e.ev === name);
const metaDocs = (rig: FakeRig): BlockMeta[] => rig.logger.docs.flatMap((d: DocPut) => (d.kind === "block_meta" ? [d.body] : []));
const d = (e: LogEvent): Record<string, unknown> => e.d as unknown as Record<string, unknown>;

describe("a combined haptic block (T0 flow, step by step)", () => {
  it("syncs the clock, THEN picks T0, then starts audio and haptic, and writes meta twice", async () => {
    const rig = await makeFakeRig();
    // The probes take 300 ms of virtual time: T0 must be picked AFTER them.
    const orig = rig.haptic.syncClock.bind(rig.haptic);
    const order: string[] = [];
    rig.haptic.syncClock = async (n) => {
      const r = await orig(n);
      rig.clock.advance(300);
      order.push("sync");
      return r;
    };
    const origStart = rig.haptic.startBlock.bind(rig.haptic);
    rig.haptic.startBlock = async (a) => {
      order.push("haptic.start");
      return origStart(a);
    };
    const before = rig.clock.nowMs();
    const { result } = await runOne(B4, { rig });
    expect(result.completed).toBe(true);
    expect(order).toEqual(["sync", "haptic.start"]);

    const start = evs(rig, "block_start")[0]!;
    expect(start.t).toBe(before + 300);
    const t0 = d(start).T0_master_ms as number;
    expect(t0).toBe(before + 300 + rig.cfg.timing.t0LeadMs); // pickT0: master now (after the sync) plus the lead
    // ctxT0_frame computed once from the mapping
    expect(d(start).ctxT0_frame).toBe(masterMsToCtxFrame(rig.audio.mapping()!, t0 as never));
    expect(d(start)).toMatchObject({ kind: "combined", modality: "hap", seed: rig.cfg.game.fakeSeed, ioi_ms: 750, n_beats: 16, lead_in_beats: 8 });
  });

  it("builds the rows once: the phone pattern, the beats document and the block meta agree", async () => {
    const { rig, result } = await runOne(B4);
    const meta = result.meta!;
    const t0 = meta.T0_master_ms;
    const sync = rig.haptic.phone.patterns[0]!;
    expect(sync.event_count).toBe(16);
    expect(sync.ahap).not.toHaveProperty("Metadata");
    // phone start = T0 in the phone clock minus the pre-advance (0 by default)
    const offset = rig.haptic.phone.clientOffsetMs;
    expect(sync.start_at_client_ms).toBeCloseTo(t0 + offset - rig.cfg.haptic.hapticPreAdvanceMs, 6);
    expect(meta.haptic_start_at_client_ms).toBeCloseTo(sync.start_at_client_ms, 6);
    expect(meta.haptic_sync_offset_ms).toBeCloseTo(offset, 6);
    expect(meta.haptic_sync_rtt_ms).not.toBeNull();
    expect(meta.haptic_pre_advance_ms).toBe(rig.cfg.haptic.hapticPreAdvanceMs);
    expect(meta.commanded_unit).toBe("pattern_ms");

    const beats = rig.logger.docs.find((x) => x.kind === "beats");
    expect(beats?.kind === "beats" && beats.rows).toHaveLength(16);
    if (beats?.kind === "beats") {
      expect(beats.rows[0]!.t_master_nominal_ms).toBe(t0);
      expect(beats.rows[1]!.t_master_nominal_ms).toBe(t0 + 750);
      expect(beats.rows.filter((r) => r.in_analysis)).toHaveLength(8);
      expect(beats.rows[0]!.ctx_frame_nominal).toBe(meta.ctxT0_frame);
    }
    // a haptic block gives audio no beats and asks for no click
    expect(evs(rig, "beat_scheduled")).toHaveLength(0);

    const metas = metaDocs(rig);
    expect(metas).toHaveLength(2);
    expect(metas[0]!.completed).toBe(false);
    expect(metas[1]!.completed).toBe(true);
    expect(metas[1]!.wav_frames).toBe(result.meta!.wav_frames);
    expect(meta.wav_first_sample_ctx_frame).toBe(meta.ctxT0_frame);
    expect(meta.sampleRate).toBe(rig.audio.mapping()!.sample_rate);
  });

  it("logs ordered, parseable events: block_start, phone start before T0, sync clap in the lead-in, block_end", async () => {
    const { rig, result } = await runOne(B4);
    const t0 = result.meta!.T0_master_ms;
    const events = rig.logger.events;
    expect(events.map((e) => e.seq)).toEqual(events.map((_, i) => i));
    for (const e of events) expect(parseLogEvent(serializeEvent(e)).ok, `${e.src}/${e.ev}`).toBe(true);
    for (const e of events) expect(e.block === "B4" || e.block === null, `${e.ev} block ${String(e.block)}`).toBe(true);

    const idx = (name: string) => events.findIndex((e) => e.ev === name);
    expect(idx("clock_sync")).toBeLessThan(idx("block_start"));
    expect(idx("block_start")).toBeLessThan(idx("haptic_pattern_started"));
    expect(idx("block_start")).toBeLessThan(idx("block_end"));
    const phoneStarted = evs(rig, "haptic_pattern_started")[0]!;
    expect(phoneStarted.t).toBeLessThan(t0 - rig.cfg.haptic.minStartLeadMs);

    // The sync clap is once per session, in the first practice round (see the practice test): not in a measured block.
    expect(evs(rig, "sync_clap")).toHaveLength(0);

    const end = evs(rig, "block_end")[0]!;
    expect(d(end).completed).toBe(true);
    expect(d(end).duration_ms as number).toBeGreaterThanOrEqual(rig.cfg.timing.blockLengthMs);
  });

  it("starts the game with T0 and the head tracker at T0, and stops both at T0 + length", async () => {
    const { rig, result } = await runOne(B4);
    const t0 = result.meta!.T0_master_ms;
    const gameEvents = rig.logger.events.filter((e) => e.src === "game");
    expect(gameEvents.length).toBeGreaterThan(0);
    for (const e of gameEvents) {
      expect(e.t).toBeGreaterThanOrEqual(t0);
      expect(e.t).toBeLessThanOrEqual(t0 + rig.cfg.timing.blockLengthMs);
      expect(typeof (e as { t_sim_ms: number }).t_sim_ms).toBe("number");
    }
    const tilts = rig.logger.events.filter((e) => e.src === "head" && (e.ev === "tilt_left" || e.ev === "tilt_right"));
    expect(tilts.map((e) => e.t - t0)).toEqual([2500, 4000]); // the fake counts its script from start(), which is T0
    expect(rig.logger.rolls.length).toBeGreaterThan(100);
  });

  it("records the whole window: contiguous chunks from the T0 frame and a WAV of the expected length", async () => {
    const { rig, result } = await runOne(B4);
    expect(rig.logger.chunks[0]!.header.first_frame).toBe(result.meta!.ctxT0_frame);
    const frames = rig.logger.chunks.reduce((n, c) => n + c.header.frame_count, 0);
    expect(frames).toBe(result.meta!.wav_frames);
    expect(await rig.logger.endPcm({ segment: "B4", attempt: 1, chunk_count: rig.logger.chunks.length, total_frames: frames })).toEqual({ ok: true, gaps: [] });
  });

  it("walks the block states countdown, running, ended", async () => {
    const { snapshots } = await runOne(B4);
    const states = snapshots.map((s) => s.state).filter((s, i, a) => i === 0 || a[i - 1] !== s);
    expect(states).toEqual(["countdown", "running", "ended"]);
    // No clap prompt in a measured block: the one marked clap of the session is in the first practice round.
    expect(snapshots.some((s) => s.syncClap)).toBe(false);
  });

  it("a full-length block at the real settings: 80 beats, the first 8 outside the analysis, a whole WAV", async () => {
    const cfg = createConfig({});
    const rig = await makeFakeRig({ cfg });
    const { result } = await runOne(B4, { rig });
    expect(result.completed).toBe(true);
    expect(result.meta!.n_beats).toBe(80);
    expect(result.meta!.block_length_ms).toBe(60_000);
    const beats = rig.logger.docs.find((x) => x.kind === "beats");
    expect(beats?.kind === "beats" && beats.rows.filter((r) => !r.in_analysis)).toHaveLength(8);
    expect(result.meta!.wav_frames).toBeGreaterThan(2_800_000);
  }, 30_000);
});

describe("other segment kinds", () => {
  it("clap alone with sound: the click is scheduled from the shell's rows, no game, no head, no phone", async () => {
    const { rig, result } = await runOne(B3);
    expect(result.completed).toBe(true);
    const beats = evs(rig, "beat_scheduled");
    expect(beats).toHaveLength(16);
    expect(d(beats[0]!).k).toBe(0);
    expect(rig.logger.events.some((e) => e.src === "game" || e.src === "head")).toBe(false);
    expect(rig.haptic.phone.patterns).toHaveLength(0);
    expect(evs(rig, "clock_sync")).toHaveLength(0);
    expect(result.meta).toMatchObject({ commanded_unit: "ctx_frame", haptic_pre_advance_ms: 0, haptic_time_scale: 1, haptic_start_at_client_ms: null, haptic_sync_offset_ms: null, haptic_sync_rtt_ms: null });
    expect(evs(rig, "sync_clap")).toHaveLength(0);
  });

  it("clap alone with vibration: no click, the phone pattern is the cue", async () => {
    const { rig, result } = await runOne(B2);
    expect(result.completed).toBe(true);
    expect(evs(rig, "beat_scheduled")).toHaveLength(0);
    expect(rig.haptic.phone.patterns).toHaveLength(1);
    expect(rig.logger.events.some((e) => e.src === "game")).toBe(false);
  });

  it("game alone: no cue, no beats document, no phone, game events present", async () => {
    const { rig, result } = await runOne(B1);
    expect(result.completed).toBe(true);
    expect(result.meta).toMatchObject({ n_beats: 0, lead_in_beats: 0, commanded_unit: null, modality: null });
    expect(rig.logger.docs.some((x) => x.kind === "beats")).toBe(false);
    expect(rig.haptic.phone.patterns).toHaveLength(0);
    expect(rig.logger.events.some((e) => e.src === "game")).toBe(true);
  });

  it("practice uses the practice length and has the same T0 flow", async () => {
    const pr = practiceForOrderGroup("hap_first")[0]!;
    const { rig, result } = await runOne(pr);
    expect(result.completed).toBe(true);
    expect(result.meta).toMatchObject({ block: "PR1", kind: "practice", block_length_ms: rig.cfg.timing.practiceLengthMs, n_beats: 8, modality: "hap" });
    expect(rig.haptic.phone.patterns).toHaveLength(1);
    expect(rig.logger.events.some((e) => e.src === "game")).toBe(true);
  });

  it("the first practice round holds the session's one marked clap, between two beats and inside the lead-in", async () => {
    const pr = practiceForOrderGroup("hap_first")[0]!;
    const { rig, result, snapshots } = await runOne(pr);
    const t0 = result.meta!.T0_master_ms;
    const clap = evs(rig, "sync_clap");
    expect(clap).toHaveLength(1);
    const clapAfterT0 = clap[0]!.t - t0;
    expect(clapAfterT0).toBeCloseTo(rig.cfg.session.syncClapAtBeats * rig.cfg.timing.beatIntervalMs, 6);
    expect(clapAfterT0).toBeLessThan(rig.cfg.timing.leadInBeats * rig.cfg.timing.beatIntervalMs);
    expect(snapshots.some((s) => s.syncClap)).toBe(true);
    expect(snapshots.at(-1)!.syncClap).toBe(false);
  });

  it("the second practice round has no marked clap", async () => {
    const pr = practiceForOrderGroup("hap_first")[1]!;
    const { rig } = await runOne(pr);
    expect(evs(rig, "sync_clap")).toHaveLength(0);
  });

  it("a cue-only segment has no clap prompt, no game and no head", async () => {
    const { rig, result } = await runOne(cueOnlySpec("aud"));
    expect(result.completed).toBe(true);
    expect(result.meta).toMatchObject({ block: "CO_aud", kind: "cue_only", n_beats: rig.cfg.timing.cueOnlyBeats, block_length_ms: rig.cfg.timing.cueOnlyBeats * 750 });
    expect(evs(rig, "sync_clap")).toHaveLength(0);
    expect(rig.logger.events.some((e) => e.src === "game" || e.src === "head")).toBe(false);
    expect(evs(rig, "beat_scheduled")).toHaveLength(rig.cfg.timing.cueOnlyBeats);
  });

  it("the calibration segment drives both cues on one recording", async () => {
    const { rig, result } = await runOne(calibrationSpec());
    expect(result.completed).toBe(true);
    expect(result.meta).toMatchObject({ block: "CAL", modality: "both", commanded_unit: "ctx_frame" });
    expect(evs(rig, "beat_scheduled")).toHaveLength(16);
    expect(rig.haptic.phone.patterns).toHaveLength(1);
    expect(evs(rig, "sync_clap")).toHaveLength(0);
  });

  it("B5 (combined, sound) clicks and plays the game", async () => {
    const { rig, result } = await runOne(B5);
    expect(result.completed).toBe(true);
    expect(evs(rig, "beat_scheduled")).toHaveLength(16);
    expect(rig.logger.events.some((e) => e.src === "game")).toBe(true);
    expect(rig.haptic.phone.patterns).toHaveLength(0);
  });
});

describe("aborts and failures", () => {
  it("a pause inside the block aborts it: block_abort with the reason, everything stopped, WAV closed, meta not completed", async () => {
    const rig = await makeFakeRig();
    const { result } = await runOne(B4, { rig, abortAt: { afterMs: 6000, reason: "pause" } });
    expect(result.completed).toBe(false);
    expect(result.reason).toBe("pause");
    expect(result.started).toBe(true);
    const abort = evs(rig, "block_abort");
    expect(abort).toHaveLength(1);
    expect(d(abort[0]!).reason).toBe("pause");
    expect(evs(rig, "block_end")).toHaveLength(0);
    const metas = metaDocs(rig);
    expect(metas.at(-1)!.completed).toBe(false);
    expect(metas.at(-1)!.wav_frames).toBeGreaterThan(0);
    // nothing keeps running after the abort
    const countNow = rig.logger.events.length;
    const chunksNow = rig.logger.chunks.length;
    const rollsNow = rig.logger.rolls.length;
    rig.clock.advance(20_000);
    expect(rig.logger.events.length).toBe(countNow);
    expect(rig.logger.chunks.length).toBe(chunksNow);
    expect(rig.logger.rolls.length).toBe(rollsNow);
  });

  it("an abort before T0 stops the block before the game and head ever start", async () => {
    const rig = await makeFakeRig();
    const { result } = await runOne(B4, { rig, abortAt: { afterMs: 500, reason: "abort" } });
    expect(result.completed).toBe(false);
    expect(result.reason).toBe("abort");
    expect(rig.logger.events.some((e) => e.src === "game" || e.src === "head")).toBe(false);
    expect(evs(rig, "block_abort")).toHaveLength(1);
  });

  it("a phone that is not armed means no block_start at all", async () => {
    const rig = await makeFakeRig({ phoneConnected: false });
    const { result } = await runOne(B4, { rig });
    expect(result).toMatchObject({ completed: false, started: false });
    expect(result.reason).toMatch(/haptic_not_ready/);
    expect(evs(rig, "block_start")).toHaveLength(0);
    expect(rig.logger.chunks).toHaveLength(0);
  });

  it("a phone that answers late aborts the block instead of starting it badly", async () => {
    // lead of 100 ms is below minStartLeadMs (500): the phone replies pattern_ready ok:false "late"
    const cfg = shortConfig({ timing: { t0LeadMs: 100 } });
    const rig = await makeFakeRig({ cfg });
    const { result } = await runOne(B4, { rig });
    expect(result.completed).toBe(false);
    expect(result.reason).toMatch(/haptic_not_ready: late/);
    expect(evs(rig, "block_abort")).toHaveLength(1);
    expect(evs(rig, "haptic_pattern_started")).toHaveLength(0);
    expect(rig.logger.events.some((e) => e.src === "game")).toBe(false);
  });

  it("a pattern the phone rejects aborts the block", async () => {
    const rig = await makeFakeRig({ rejectPatterns: true });
    const { result } = await runOne(B4, { rig });
    expect(result.completed).toBe(false);
    expect(result.reason).toMatch(/haptic_not_ready: .*rejected/);
  });

  it("an audio port that fails to start aborts the block and releases the phone", async () => {
    const rig = await makeFakeRig();
    rig.audio.startBlock = async () => {
      throw new Error("mic permission revoked");
    };
    const { result } = await runOne(B4, { rig });
    expect(result.completed).toBe(false);
    expect(result.reason).toBe("audio_failed: mic permission revoked");
    expect(rig.logger.events.some((e) => e.src === "game")).toBe(false);
  });

  it("an audio port that echoes a different T0 frame is refused (the anchors must not disagree)", async () => {
    const rig = await makeFakeRig();
    const orig = FakeAudioPort.prototype.startBlock.bind(rig.audio);
    rig.audio.startBlock = async (a) => ({ ...(await orig(a)), ctxT0_frame: (a.ctxT0_frame + 1) as typeof a.ctxT0_frame });
    const { result } = await runOne(B3, { rig });
    expect(result.reason).toMatch(/audio_anchor_mismatch/);
  });

  it("a recording with a gap is not a completed block", async () => {
    const rig = await makeFakeRig();
    rig.logger.endPcm = async () => ({ ok: false, gaps: [{ expected_chunk_index: 3, got_chunk_index: 5, expected_first_frame: 1, got_first_frame: 2 }] });
    const { result } = await runOne(B3, { rig });
    expect(result.completed).toBe(false);
    expect(result.reason).toMatch(/pcm_gaps/);
    const end = evs(rig, "block_end")[0]!;
    expect(d(end).completed).toBe(false);
    expect(metaDocs(rig).at(-1)!.completed).toBe(false);
  });

  it("a recording of the wrong length is not a completed block", async () => {
    const rig = await makeFakeRig();
    const orig = rig.audio.stopBlock.bind(rig.audio);
    rig.audio.stopBlock = async () => ({ ...(await orig()), total_frames: 1000 });
    const { result } = await runOne(B3, { rig });
    expect(result.completed).toBe(false);
    expect(result.reason).toMatch(/wav_length/);
  });

  it("a logger that never confirms does not hang the block: it is not completed, and the operator is told", async () => {
    const rig = await makeFakeRig();
    rig.logger.putDoc = () => new Promise<void>(() => {});
    rig.logger.endPcm = () => new Promise(() => {});
    const { result } = await runOne(B3, { rig });
    expect(result.completed).toBe(false);
    expect(result.reason).toMatch(/pcm_unconfirmed/);
    expect(result.warnings.join(" ")).toMatch(/was not confirmed within 10 s/);
  });

  it("an abort with a dead logger still finishes", async () => {
    const rig = await makeFakeRig();
    rig.logger.putDoc = () => new Promise<void>(() => {});
    rig.logger.endPcm = () => new Promise(() => {});
    const { result } = await runOne(B3, { rig, abortAt: { afterMs: 5000, reason: "abort" } });
    expect(result).toMatchObject({ completed: false, reason: "abort", started: true });
  });

  it("a port that throws mid-block stops everything and reports a flow error", async () => {
    const rig = await makeFakeRig();
    rig.game.start = () => {
      throw new Error("webgl context lost");
    };
    const { result } = await runOne(B4, { rig });
    expect(result.completed).toBe(false);
    expect(result.reason).toBe("flow_error: webgl context lost");
    expect(evs(rig, "block_abort")).toHaveLength(1);
  });
});

describe("determinism", () => {
  it("the same block twice gives the same event lines", async () => {
    const a = await runOne(B4);
    const b = await runOne(B4);
    expect(a.rig.logger.ndjson()).toBe(b.rig.logger.ndjson());
    expect(a.rig.logger.ndjson().length).toBeGreaterThan(1000);
  });

  it("T0 is derived from the master clock, so a different start time moves T0 and nothing else's meaning", async () => {
    const a = await runOne(B3, { rig: await makeFakeRig({ startMs: 1000 }) });
    const b = await runOne(B3, { rig: await makeFakeRig({ startMs: 5000 }) });
    expect(b.result.meta!.T0_master_ms - a.result.meta!.T0_master_ms).toBe(4000);
    expect(a.result.meta!.n_beats).toBe(b.result.meta!.n_beats);
  });

  it("masterToClientMs of T0 minus the pre-advance is what the phone is told", async () => {
    const cfg = shortConfig({ haptic: { hapticPreAdvanceMs: 20 } });
    const rig = await makeFakeRig({ cfg });
    const { result } = await runOne(B2, { rig });
    const est = { client_minus_master_ms: result.meta!.haptic_sync_offset_ms!, rtt_ms: result.meta!.haptic_sync_rtt_ms!, probes_used: 1 };
    expect(rig.haptic.phone.patterns[0]!.start_at_client_ms).toBeCloseTo(masterToClientMs(est, result.meta!.T0_master_ms) - 20, 6);
  });
});
