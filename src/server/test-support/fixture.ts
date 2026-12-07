/**
 * TEST SUPPORT (not used by the real server): a simulated app that drives the real `LoggerClient` over a real
 * WebSocket and records a fake session in the shape the contract describes. Used by the server tests and the
 * validator tests. Small config (short blocks, 8 kHz audio) keeps every test fast.
 */
import { promises as fsp } from "node:fs";
import { cueOnlySpec, blocksForOrderGroup, type BlockMeta, type BlockSpec } from "../../shared/blocks";
import type { Config } from "../../shared/config";
import { blockFormKind, postBlockItems } from "../../shared/forms";
import type { EventDraft } from "../../shared/events";
import { derivedOrderGroup } from "../../shared/plan";
import type { Attempt, RunId } from "../../shared/ids";
import type { ClockPort, TimerHandle } from "../../shared/ports";
import { buildBeatSchedule, expectedWavFrames } from "../../shared/schedule";
import { ctxFrame, masterMs } from "../../shared/time";
import { LoggerClient, type LoggerSocket } from "../../app/logging/logger-client";
import type { SessionRecord } from "../../shared/plan";

export { TEST_CFG, TEST_SAMPLE_RATE } from "./cfg";
import { TEST_CFG, TEST_SAMPLE_RATE } from "./cfg";

export const realClock = (): ClockPort => {
  const timers = new Map<number, ReturnType<typeof setTimeout>>();
  let next = 1;
  return {
    nowMs: () => masterMs(performance.now()),
    setTimeout(fn, delayMs) {
      const id = next++;
      timers.set(id, setTimeout(() => { timers.delete(id); fn(); }, delayMs));
      return id;
    },
    clearTimeout(h) {
      const t = timers.get(h);
      if (t !== undefined) clearTimeout(t);
      timers.delete(h);
    },
    status: () => ({ name: "clock", state: "ok", detail: "real" }),
    dispose() { for (const t of timers.values()) clearTimeout(t); timers.clear(); },
  };
};

export interface SegPlan {
  spec: BlockSpec;
  attempt: Attempt;
  /** Stop after this many chunks and abort the block (a redo follows as the next attempt). */
  abortAfterChunks?: number;
  /** Put a loud burst on every beat (clap-like). Used to break a cue-only segment. */
  burstOnBeats?: boolean;
  /** Stop sending after this many chunks and DO NOT end the block (a crash test kills the server here). */
  stopAfterChunks?: number;
  /** Pause between chunks (ms), so a test can kill the server while a block is recording. */
  chunkDelayMs?: number;
}

export const blockSpec = (id: "B1" | "B2" | "B3" | "B4" | "B5", participantNo = 7): BlockSpec =>
  blocksForOrderGroup(derivedOrderGroup(participantNo)).find((b) => b.id === id)!;
export { cueOnlySpec };

export function sessionRecord(cfg: Config, participantNo: number): SessionRecord {
  return {
    participant_id: `P${String(participantNo).padStart(2, "0")}`,
    participant_no: participantNo,
    order_group: derivedOrderGroup(participantNo),
    group_source: "derived",
    override: null,
    config: cfg,
    seeds: { practice: cfg.game.practiceSeed, main: cfg.game.mainSeed },
    git_hash: "abc1234",
    chrome_version: "142.0",
    node_version: "24.21.0",
    hardware: { mic: "Test mic", headphones: "Test headphones", phone_model: "iPhone15,4", phone_os: "iOS 26.1", laptop: "Test laptop" },
    audio_sample_rate: TEST_SAMPLE_RATE,
    started_iso: "2026-12-09T13:02:00.000Z",
  };
}

/** Deterministic quiet noise, so a fake recording is not digital silence. */
function noise(frames: number, seed: number, amp: number): Float32Array {
  const out = new Float32Array(frames);
  let x = seed >>> 0 || 1;
  for (let i = 0; i < frames; i++) {
    x = (Math.imul(x, 1664525) + 1013904223) >>> 0;
    out[i] = ((x / 0xffffffff) * 2 - 1) * amp;
  }
  return out;
}

function pcmChunkBytes(samples: Float32Array): Uint8Array {
  const out = new Uint8Array(samples.length * 2);
  const v = new DataView(out.buffer);
  for (let i = 0; i < samples.length; i++) v.setInt16(i * 2, Math.round(samples[i]! * 32767), true);
  return out;
}

export interface FakeApp {
  client: LoggerClient;
  run: RunId;
  /** The most recent raw socket, so a test can listen to relayed frames or send haptic frames as the tab. */
  rawSocket: () => WebSocket | null;
  /** Master time cursor (ms) the next segment starts after. */
  cursor: { t: number };
}

export async function openFakeApp(url: string, participantNo: number, stamp: string, resume = false, cfg = TEST_CFG): Promise<FakeApp> {
  let raw: WebSocket | null = null;
  const factory = (u: string): LoggerSocket => {
    raw = new WebSocket(u);
    return raw as unknown as LoggerSocket;
  };
  const client = new LoggerClient({ url, clock: realClock(), cfg, socketFactory: factory });
  const opened = await client.open({ participant_id: `P${String(participantNo).padStart(2, "0")}`, stamp, resume });
  return { client, run: opened.run, rawSocket: () => raw, cursor: { t: 1000 } };
}

const draft = (d: Record<string, unknown>): EventDraft => d as unknown as EventDraft;

/** Record one segment the way the session shell would. Returns the meta that was last written. */
export async function recordSegment(app: FakeApp, plan: SegPlan, cfg = TEST_CFG): Promise<BlockMeta> {
  const { client } = app;
  const { spec, attempt } = plan;
  const sr = TEST_SAMPLE_RATE;
  const isCueOnly = spec.kind === "cue_only";
  const lengthMs = isCueOnly ? cfg.timing.cueOnlyBeats * cfg.timing.beatIntervalMs : cfg.timing.blockLengthMs;
  const nBeats = spec.hasCue ? Math.floor(lengthMs / cfg.timing.beatIntervalMs) : 0;
  const t = app.cursor;
  const tStart = t.t;
  const T0 = tStart + cfg.timing.t0LeadMs;
  const ctxT0 = Math.round((T0 / 1000) * sr);
  const haptic = spec.modality === "hap" || spec.modality === "both";
  const meta = (completed: boolean, wavFrames: number | null): BlockMeta => ({
    block: spec.id, attempt, kind: spec.kind, modality: spec.modality, seed: spec.hasGame ? cfg.game.mainSeed : null,
    T0_master_ms: masterMs(T0), ctxT0_frame: ctxFrame(ctxT0), sampleRate: sr, wav_first_sample_ctx_frame: ctxFrame(ctxT0),
    ioi_ms: cfg.timing.beatIntervalMs, n_beats: nBeats, lead_in_beats: spec.hasCue ? cfg.timing.leadInBeats : 0, block_length_ms: lengthMs,
    commanded_unit: !spec.hasCue ? null : haptic ? "pattern_ms" : "ctx_frame",
    haptic_pre_advance_ms: 0, haptic_time_scale: 1,
    haptic_start_at_client_ms: haptic ? 50_000 + T0 : null, haptic_sync_offset_ms: haptic ? 41_203.4 : null, haptic_sync_rtt_ms: haptic ? 3.2 : null,
    completed, wav_frames: wavFrames,
  });
  const base = { block: spec.id, attempt };
  const evs: EventDraft[] = [];
  const queue = (e: EventDraft): void => void evs.push(e);
  const flushEvents = (): void => {
    evs.sort((x, y) => (x.t as number) - (y.t as number));
    for (const e of evs.splice(0)) client.log(e);
  };
  await client.putDoc({ kind: "block_meta", segment: spec.id, attempt, body: meta(false, null) });
  const rows = nBeats > 0 ? buildBeatSchedule(cfg, { T0_master_ms: masterMs(T0), ctxT0_frame: ctxFrame(ctxT0), sampleRate: sr, nBeats }, haptic ? "pattern_ms" : "ctx_frame") : [];
  if (spec.hasCue) await client.putDoc({ kind: "beats", segment: spec.id, attempt, rows });

  queue(draft({ ...base, t: masterMs(tStart), src: "sys", ev: "block_start", d: { kind: spec.kind, modality: spec.modality, seed: meta(false, null).seed, T0_master_ms: T0, ctxT0_frame: ctxT0, ioi_ms: cfg.timing.beatIntervalMs, n_beats: nBeats, lead_in_beats: meta(false, null).lead_in_beats } }));
  if (haptic) {
    for (let ms = -500; ms <= lengthMs + cfg.timing.recordTailMs; ms += cfg.haptic.clockSyncIntervalMs) {
      queue(draft({ ...base, t: masterMs(tStart + ms), src: "phone", ev: "clock_sync", d: { probe: ms, rtt_ms: 3.2, offset_ms: 41_203.4, best_offset_ms: 41_203.1, drift_ppm: null, phase: ms < 0 ? "pre_block" : "idle" } }));
    }
    queue(draft({ ...base, t: masterMs(tStart + 150), src: "phone", ev: "haptic_pattern_started", d: { requested_start_ms: 50_000 + T0, engine_time_s: 810.4, engine_start_at_s: 812.4, uptime_ms: 51_201.2 } }));
  }
  for (const r of rows) {
    if (!haptic) queue(draft({ ...base, t: masterMs(tStart + 200), src: "audio", ev: "beat_scheduled", d: r }));
  }
  queue(draft({ ...base, t: masterMs(tStart + 300), src: "ui", ev: "sync_clap", d: { marker: 1 } }));
  if (spec.hasGame) {
    queue(draft({ ...base, t: masterMs(T0 + 500), t_sim_ms: 500, src: "game", ev: "obstacle_spawn", d: { obstacle: 1, blocked_lanes: [1], player_lane: 1, requires_change: true } }));
    queue(draft({ ...base, t: masterMs(T0 + 1000), t_sim_ms: 1000, src: "game", ev: "lane_change", d: { from_lane: 1, to_lane: 0, key: "ArrowLeft" } }));
    const rate = cfg.tilt.nominalFrameRateHz;
    for (let i = 0; i * (1000 / rate) < lengthMs; i++) {
      client.logRoll({ run_id: app.run, t_ms: masterMs(T0 + i * (1000 / rate)), roll_deg: (i % 40 === 0 ? null : Math.sin(i / 10) * 5), face_found: i % 40 !== 0, frame_t_ms: i * (1000 / rate) });
    }
  }

  // audio: the whole recording window in chunks, frame stamped from the context T0
  const totalFrames = expectedWavFrames(cfg, sr, lengthMs);
  const chunkFrames = cfg.audio.micChunkFrames;
  const nChunks = Math.ceil(totalFrames / chunkFrames);
  const stopAt = plan.abortAfterChunks ?? plan.stopAfterChunks ?? nChunks;
  let sent = 0;
  let framesSent = 0;
  for (let i = 0; i < Math.min(nChunks, stopAt); i++) {
    const frames = Math.min(chunkFrames, totalFrames - i * chunkFrames);
    const samples = noise(frames, i + 17, 0.002);
    if (plan.burstOnBeats) {
      for (const r of rows) {
        const rel = r.ctx_frame_nominal - ctxT0 - i * chunkFrames;
        for (let j = 0; j < Math.round(0.02 * sr); j++) if (rel + j >= 0 && rel + j < frames) samples[rel + j] = 0.6 * Math.sin((j / sr) * 2 * Math.PI * 800);
      }
    }
    client.sendChunk({
      header: { segment: spec.id, attempt, sample_format: "pcm_s16le", chunk_index: i, frame_count: frames, first_frame: ctxFrame(ctxT0 + i * chunkFrames), sample_rate: sr, channels: 1 },
      payload: pcmChunkBytes(samples),
    });
    sent += 1;
    framesSent += frames;
    if (plan.chunkDelayMs) await new Promise((r) => setTimeout(r, plan.chunkDelayMs));
    else if (i % 5 === 4) await new Promise((r) => setTimeout(r, 2));
  }
  if (plan.stopAfterChunks !== undefined) {
    flushEvents();
    await client.flush();
    return meta(false, null);
  }
  const aborted = plan.abortAfterChunks !== undefined;
  const tEnd = tStart + cfg.timing.t0LeadMs + lengthMs + cfg.timing.recordTailMs;
  if (aborted) queue(draft({ ...base, t: masterMs(tEnd), src: "sys", ev: "block_abort", d: { reason: "operator abort" } }));
  else queue(draft({ ...base, t: masterMs(tEnd), src: "sys", ev: "block_end", d: { completed: true, duration_ms: lengthMs } }));
  flushEvents();
  const finalMeta = meta(!aborted, framesSent);
  await client.putDoc({ kind: "block_meta", segment: spec.id, attempt, body: finalMeta });
  const done = await client.endPcm({ segment: spec.id, attempt, chunk_count: sent, total_frames: framesSent });
  if (!done.ok && !aborted) throw new Error(`pcm_done not ok for ${spec.id}: ${JSON.stringify(done)}`);
  // Items of this block's form: its kind's list when forms follow every block, the original nine after a combined block when not.
  const formKind = cfg.questionnaire.afterEveryBlock ? blockFormKind(spec.kind) : null;
  const wantsForm = cfg.questionnaire.afterEveryBlock ? formKind !== null : spec.kind === "combined";
  if (wantsForm && !aborted) {
    const values: Record<string, number> = {
      rating_follow_beat: 5, rating_cue_intuitive: 6, rating_distraction: 2, rating_claps_match: 4, rating_concentration: 3, rating_attention_split: 5, rating_steering_affected: 2,
      tlx_mental: 40, tlx_physical: 20, tlx_temporal: 30, tlx_performance: 70, tlx_effort: 45, tlx_frustration: 15,
    };
    const answers = Object.fromEntries(postBlockItems(formKind).map((k) => [k, values[k]!]));
    client.log(draft({ block: spec.id, attempt, t: masterMs(tEnd + 100), src: "ui", ev: "form_submitted", d: { form: "post_block", answers } }));
    await client.putDoc({ kind: "form_row", form: "post_block", segment: spec.id, attempt, answers });
  }
  t.t = tEnd + 5000;
  return finalMeta;
}

/** Session-level documents and events the shell writes once per run. */
export async function startFakeSession(app: FakeApp, participantNo: number, cfg = TEST_CFG): Promise<void> {
  const { client } = app;
  await client.putDoc({ kind: "session_json", body: sessionRecord(cfg, participantNo) as unknown as Record<string, unknown> });
  await client.putDoc({ kind: "calibration_json", body: { haptic_pre_advance_ms: 0, haptic_time_scale: 1, runs: [], test_retest_pass: null, cue_only_peaks: { aud: 0, hap: 0 } } });
  client.log(draft({ block: null, attempt: null, t: masterMs(1), src: "sys", ev: "run_start", d: { page_load_iso: "2026-12-09T13:02:00.000Z", user_agent: "test", protocol_version: cfg.network.protocolVersion, git_hash: null } }));
  client.log(draft({ block: null, attempt: null, t: masterMs(2), src: "sys", ev: "config_snapshot", d: { config: cfg } }));
  client.log(draft({ block: null, attempt: null, t: masterMs(3), src: "phone", ev: "phone_connected", d: { client: "ios-native", model: "iPhone15,4", os: "iOS 26.1", app_version: "0.1.0" } }));
  client.log(draft({ block: null, attempt: null, t: masterMs(4), src: "phone", ev: "phone_armed", d: { armed: true } }));
}

/** The whole fake two-block session of the integration test: B4 (aud, with a redo) and B5 (hap). */
export async function recordTwoBlockSession(app: FakeApp, cfg = TEST_CFG): Promise<void> {
  await startFakeSession(app, 7, cfg);
  await recordSegment(app, { spec: blockSpec("B4"), attempt: 1, abortAfterChunks: 12 }, cfg);
  await recordSegment(app, { spec: blockSpec("B4"), attempt: 2 }, cfg);
  await recordSegment(app, { spec: blockSpec("B5"), attempt: 1 }, cfg);
  await app.client.flush();
}

export const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

export async function mkTmpRoot(prefix = "rig-test-"): Promise<string> {
  const os = await import("node:os");
  const path = await import("node:path");
  return fsp.mkdtemp(path.join(os.tmpdir(), prefix));
}

export type { TimerHandle };
