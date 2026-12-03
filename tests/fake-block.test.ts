import { describe, expect, it } from "vitest";
import {
  blocksForOrderGroup,
  buildBeatSchedule,
  createConfig,
  hapticStartAtClientMs,
  masterMs,
  masterMsToCtxFrame,
  masterToClientMs,
  parseLogEvent,
  pickT0,
  serializeEvent,
  type Config,
  type EventDraft,
  type HeadRollRow,
} from "../src/shared";
import { FakeAudioPort, FakeClock, FakeGame, FakeHapticPort, FakeHeadTracker, FakeLoggerSink } from "../src/fakes";

/**
 * The wiring lane M6 will do for real, in miniature: one combined haptic block against the fakes, in the
 * order the contract fixes: syncClock, THEN pickT0, then audio and haptic start.
 */
async function runFakeBlock(opts: { rejectPatterns?: boolean; cfg?: Config } = {}) {
  const cfg = opts.cfg ?? createConfig({ timing: { blockLengthMs: 12_000 } });
  const clock = new FakeClock(1000);
  const logger = new FakeLoggerSink();
  const audio = new FakeAudioPort({ clock, cfg });
  const haptic = new FakeHapticPort({ clock, cfg, phoneOptions: { rejectPatterns: opts.rejectPatterns ?? false } });
  const game = new FakeGame({ clock, cfg });
  const head = new FakeHeadTracker({
    clock,
    cfg,
    script: [
      { at_ms: 2500, dir: "left" },
      { at_ms: 4000, dir: "right" },
      { at_ms: 6000, dir: "right" },
    ],
    emitRoll: true,
  });
  const sink = (d: EventDraft) => void logger.log(d);
  for (const unsub of [audio.onEvent(sink), haptic.onEvent(sink), game.onEvent(sink), head.onEvent(sink)]) void unsub;
  head.onKey((k) => game.input(k === "ArrowLeft" ? "left" : "right"));
  head.onRoll((r: HeadRollRow) => logger.logRoll(r));
  audio.onChunk((c) => logger.sendChunk(c));

  const spec = blocksForOrderGroup("hap_first")[3]!; // B4 combined, haptic first
  const attempt = 1;

  await audio.init();
  haptic.connect();
  expect(haptic.isReady()).toBe(true);
  const preflight = await haptic.preflight();
  const est = await haptic.syncClock(cfg.haptic.preBlockSyncProbeCount); // 1. sync

  const t0 = pickT0(clock.nowMs(), cfg); // 2. the session shell, and only it, picks T0, after the sync
  const ctxT0_frame = masterMsToCtxFrame(audio.mapping()!, t0); // computed once, from the mapping
  const beats = buildBeatSchedule(cfg, { T0_master_ms: t0, ctxT0_frame, sampleRate: audio.mapping()!.sample_rate }, "pattern_ms"); // rows built once
  const started = await audio.startBlock({ segment: spec.id, attempt, spec, t0_master_ms: t0, ctxT0_frame, beats: [], play_click: false });
  const hapticStart = await haptic.startBlock({ segment: spec.id, attempt, t0_master_ms: t0, beats });
  game.start({ segment: spec.id, attempt, seed: cfg.game.fakeSeed, t0_master_ms: t0 });
  clock.advance(t0 - clock.nowMs()); // reach T0
  head.start({ segment: spec.id, attempt });
  clock.advance(cfg.timing.blockLengthMs);
  game.stop();
  head.stop();
  const ended = await audio.stopBlock();
  const pcm = await logger.endPcm({ segment: spec.id, attempt, chunk_count: ended.chunk_count, total_frames: ended.total_frames });
  return { cfg, clock, logger, audio, haptic, game, head, t0, est, preflight, hapticStart, beats, pcm, ended, started, ctxT0_frame };
}

describe("a whole fake block runs against the fakes", () => {
  it("produces a valid, ordered event stream, with the phone start recorded right after the send", async () => {
    const r = await runFakeBlock();
    expect(r.preflight).toEqual({ played: true, engine_running: true, error: null });
    expect(r.est.client_minus_master_ms).toBeCloseTo(r.haptic.phone.clientOffsetMs, 9);
    expect(r.hapticStart.ok).toBe(true);

    const events = r.logger.events;
    expect(events.map((e) => e.seq)).toEqual(events.map((_, i) => i));
    for (const e of events) expect(parseLogEvent(serializeEvent(e)).ok, `${e.src}/${e.ev}`).toBe(true);

    const started = events.find((e) => e.ev === "haptic_pattern_started");
    expect(started).toBeDefined();
    expect(started!.block).toBe("B4");
    // The phone reports the start call at once, long before T0 (default lead 2000 ms, minimum lead 500 ms).
    expect(started!.t).toBeLessThan(r.t0 - r.cfg.haptic.minStartLeadMs);
    const d = (started as { d: { requested_start_ms: number; engine_start_at_s: number; engine_time_s: number; uptime_ms: number } }).d;
    expect(d.engine_start_at_s * 1000).toBeCloseTo(d.requested_start_ms, 6); // the fake engine runs on the client clock
    expect(d.engine_time_s * 1000).toBeCloseTo(d.uptime_ms, 6);

    const kinds = new Set(events.map((e) => e.ev));
    expect(kinds.has("mic_chunk" as never), "no per-chunk event: the PCM header carries the index").toBe(false);
    for (const ev of ["phone_connected", "phone_armed", "clock_sync", "phone_preflight", "clock_audio", "tilt_left", "tilt_right", "lane_change", "obstacle_spawn", "score"]) {
      expect(kinds.has(ev as never), ev).toBe(true);
    }
  });

  it("starts the phone at T0 converted to its clock minus the pre-advance (the sign must not flip)", async () => {
    const none = await runFakeBlock();
    expect(none.hapticStart.start_at_client_ms).toBeCloseTo(masterToClientMs(none.est, none.t0), 9);

    const cfg = createConfig({ timing: { blockLengthMs: 12_000 }, haptic: { hapticPreAdvanceMs: 20 } });
    const r = await runFakeBlock({ cfg });
    const expected = masterToClientMs(r.est, r.t0) - 20;
    expect(r.hapticStart.start_at_client_ms).toBeCloseTo(expected, 9);
    expect(r.haptic.phone.patterns[0]!.start_at_client_ms).toBeCloseTo(expected, 9);
    // a late motor is started EARLIER, never later
    expect(r.hapticStart.start_at_client_ms!).toBeLessThan(masterToClientMs(r.est, r.t0));
    expect(hapticStartAtClientMs(r.est, r.t0, 20)).toBeCloseTo(expected, 9);
    expect(hapticStartAtClientMs(r.est, r.t0, -5)).toBeGreaterThan(masterToClientMs(r.est, r.t0));
  });

  it("steers the game from the scripted head keys", async () => {
    const r = await runFakeBlock();
    const changes = r.logger.events.filter((e) => e.ev === "lane_change");
    const tilts = r.logger.events.filter((e) => e.ev === "tilt_left" || e.ev === "tilt_right");
    expect(tilts).toHaveLength(3);
    // start lane 1: left to 0, right to 1, right to 2
    expect(changes.map((e) => (e as { d: { to_lane: number } }).d.to_lane)).toEqual([0, 1, 2]);
    for (const e of changes) expect(typeof (e as { t_sim_ms: number }).t_sim_ms).toBe("number");
  });

  it("streams contiguous raw audio from the given T0 frame and the full beat pattern", async () => {
    const r = await runFakeBlock();
    expect(r.pcm).toEqual({ ok: true, gaps: [] });
    expect(r.ended.chunk_count).toBeGreaterThan(100);
    expect(r.started.wav_first_sample_ctx_frame).toBe(r.ctxT0_frame);
    expect(r.logger.chunks[0]!.header.first_frame).toBe(r.ctxT0_frame);
    expect(r.beats).toHaveLength(16);
    expect(r.haptic.phone.patterns[0]!.ahap.Pattern).toHaveLength(16);
    expect(r.haptic.phone.patterns[0]!.ahap).not.toHaveProperty("Metadata");
    expect(r.logger.rolls.length).toBeGreaterThan(300);
    expect(r.logger.rolls.some((x) => x.roll_deg !== 0)).toBe(true);
  });

  it("reports one green line per port", async () => {
    const r = await runFakeBlock();
    for (const p of [r.clock, r.logger, r.audio, r.haptic, r.game, r.head]) expect(p.status().state).toBe("ok");
  });

  it("is deterministic: the same run twice gives identical event lines", async () => {
    const a = await runFakeBlock();
    const b = await runFakeBlock();
    expect(a.logger.ndjson()).toBe(b.logger.ndjson());
    expect(a.logger.ndjson().length).toBeGreaterThan(1000);
  });

  it("surfaces a rejected pattern, a late start and a stopped engine instead of hiding them", async () => {
    const bad = await runFakeBlock({ rejectPatterns: true });
    expect(bad.hapticStart.ok).toBe(false);
    expect(bad.hapticStart.error).toMatch(/rejected/);

    // a start less than minStartLeadMs ahead of the phone clock is refused with "late"
    const lateCfg = createConfig({ timing: { blockLengthMs: 12_000, t0LeadMs: 100 } });
    const late = await runFakeBlock({ cfg: lateCfg });
    expect(late.hapticStart).toMatchObject({ ok: false, error: "late", estimate: null });
    expect(late.logger.events.some((e) => e.ev === "haptic_pattern_started")).toBe(false);

    const clock = new FakeClock(0);
    const haptic = new FakeHapticPort({ clock });
    const seen: string[] = [];
    haptic.onEvent((d) => seen.push(d.ev));
    haptic.connect();
    haptic.phone.stopEngine("audioSessionInterrupted");
    expect(seen).toContain("engine_stopped");
    expect(haptic.isReady()).toBe(false);
    expect(haptic.status().state).toBe("fail");
  });

  it("refuses to start without a clock estimate", async () => {
    const haptic = new FakeHapticPort({ clock: new FakeClock(0) });
    haptic.connect();
    const r = await haptic.startBlock({ segment: "B4", attempt: 1, t0_master_ms: masterMs(2000), beats: [] });
    expect(r).toMatchObject({ ok: false, error: "no clock estimate" });
  });

  it("the fake clock runs timers in time order", () => {
    const clock = new FakeClock(0);
    const order: number[] = [];
    clock.setTimeout(() => order.push(2), 20);
    clock.setTimeout(() => order.push(1), 10);
    clock.setTimeout(() => order.push(3), 20);
    clock.advance(25);
    expect(order).toEqual([1, 2, 3]);
    expect(clock.nowMs()).toBe(masterMs(25));
  });
});
