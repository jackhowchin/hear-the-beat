/**
 * The event vocabulary (engineering plan section 6, iOS-first). One line of `events.ndjson` is one `LogEvent`.
 *
 * Envelope on every event: `seq` (per run, starts at 0, +1 each, no gaps), `run`, `t` (MASTER ms of the run's
 * `performance.now()`, always, even for audio and phone events), `src`, `ev`, `block` and `attempt` (null
 * outside a block, practice, cue-only or calibration segment), and `d` (the payload).
 * Game events also carry `t_sim_ms` (simulation time, 0 at the block's `T0_master_ms`) at the TOP LEVEL
 * beside `t`, not inside `d`.
 *
 * Who emits what: the app tab emits EVERY event, including the phone ones. The Node hub relays haptic frames
 * and never writes events. The `t` of a phone event is the moment the tab received the frame (master time),
 * not a time on the phone clock; phone-clock times are inside `d`.
 *
 * To add or change an event: edit the catalog below, `EVENT_DATA_KEYS`, the sample in `samples/events.ts`
 * and docs/contracts.md in the same change. The compiler enforces the first three agree.
 */
import type { Config } from "./config";
import type { Attempt, RunId, SegmentId } from "./ids";
import type { BeatRow, BlockKind, BlockModality, OrderGroup } from "./blocks";
import type { ClockMapping, CtxFrame, MasterMs } from "./time";
import type { OperatorCommand } from "./protocols/operator";

export type Lane = number; // 0 = leftmost

/* ---------- payloads, grouped by src ---------- */

export interface EventCatalog {
  sys: {
    /** First event of every run. */
    run_start: { page_load_iso: string; user_agent: string; protocol_version: number; git_hash: string | null };
    session_start: {
      participant_id: string;
      participant_no: number;
      order_group: OrderGroup;
      group_source: "derived" | "override";
      session_folder: string;
    };
    session_end: { reason: "completed" | "aborted" };
    block_start: {
      kind: BlockKind;
      modality: BlockModality | null;
      seed: number | null;
      T0_master_ms: MasterMs;
      ctxT0_frame: CtxFrame;
      ioi_ms: number;
      n_beats: number;
      lead_in_beats: number;
    };
    block_end: { completed: boolean; duration_ms: number };
    block_abort: { reason: string };
    config_snapshot: { config: Config };
    /**
     * Logged before `block_start` by a shell whose audio port can start its output early: whether the
     * context-to-master mapping settled after the masking noise started (contracts v4). `settled` false means the
     * settle timed out and T0 was taken from the latest mapping anyway: the block is flagged, not blocked.
     * `waited_ms` runs from the noise start; `last_step_ms` is the step of the last sample pair (null with fewer than two).
     */
    output_settle: { settled: boolean; waited_ms: number; samples: number; last_step_ms: number | null };
    /** Logged before `block_end`: the recording lost a few frames, within `audio.pcmGapToleratedMs`, and the block is kept. */
    pcm_gap_tolerated: { missing_frames: number; gap_count: number; tolerated_frames: number };
  };
  audio: {
    /** One per scheduled click (auditory blocks). */
    beat_scheduled: BeatRow;
    /** A sample of the audio-to-master mapping. */
    clock_audio: ClockMapping;
    /**
     * NOT EMITTED since contracts v3: one line per chunk is about 2000 lines a block, and the PCM frame header
     * (`chunk_index`, `first_frame`) and the server's chunk index carry the same facts. Kept in the vocabulary
     * only so a log that has one still parses.
     */
    mic_chunk: { chunk_index: number; first_frame: CtxFrame; frame_count: number };
  };
  phone: {
    phone_connected: { client: "ios-native" | "android-web"; model: string; os: string; app_version: string };
    phone_armed: { armed: boolean };
    /** One per ping-pong probe. */
    clock_sync: {
      probe: number;
      rtt_ms: number;
      offset_ms: number;
      /** The min-RTT estimate in force after this probe. */
      best_offset_ms: number;
      drift_ppm: number | null;
      phase: "pre_block" | "in_block" | "idle";
    };
    /** Android backup only: one per beat. */
    vibrate_fired: { k: number; t_client_ms: number; t_master_ms: MasterMs | null };
    /**
     * iOS: the record of the one `start(atTime:)` call of a block. The phone sends it right after the call, so
     * its `t` is shortly after the pattern was sent, NOT at the first beat. Onsets are measured acoustically.
     */
    haptic_pattern_started: { requested_start_ms: number; engine_time_s: number; engine_start_at_s: number; uptime_ms: number };
    /** The haptic engine stopped. The block is invalid (validator). */
    engine_stopped: { reason: string };
    /** Logged by the tab when no heartbeat arrives for `heartbeatLossThresholdMs` or the hub reports `phone_link` false. */
    phone_lost: { last_heartbeat_age_ms: number };
    /** Added by M0: the preflight pulse and the operator's "can you feel this?" answer. */
    phone_preflight: { preflight_id: number; played: boolean; felt: boolean | null };
  };
  head: {
    tilt_left: TiltData;
    tilt_right: TiltData;
    neutral_set: { neutral_deg: number; frames: number; sd_deg: number };
    face_lost: Record<string, never>;
    face_found: { lost_for_ms: number };
  };
  game: {
    /** A3: an obstacle blocks the player's lane or two of three lanes. */
    obstacle_spawn: { obstacle: number; blocked_lanes: Lane[]; player_lane: Lane; requires_change: boolean };
    obstacle_passed: { obstacle: number; player_lane: Lane; requires_change: boolean };
    collision: { obstacle: number; lane: Lane; requires_change: boolean; hits_total: number };
    lane_change: { from_lane: Lane; to_lane: Lane; key: "ArrowLeft" | "ArrowRight" };
    score: { hits_total: number; obstacles_passed: number };
  };
  ui: {
    form_submitted: { form: "post_block" | "end" | "demographics"; answers: Record<string, number | string> };
    break_start: Record<string, never>;
    break_end: Record<string, never>;
    /** The marked clap at the start of a block, visible in video and in the mic WAV. */
    sync_clap: { marker: number };
    operator_note: { text: string };
    /** Added by M0: the operator page's pause, abort, redo, next, resume as they were applied. */
    operator_command: { cmd: OperatorCommand };
  };
}

export interface TiltData {
  /** Roll at the moment of emit, degrees. Positive means the head tilts to the participant's right. */
  roll_deg: number;
  neutral_deg: number;
  /** Consecutive frames above the on threshold when emitted. */
  dwell_frames: number;
  dwell_ms: number;
}

export type Src = keyof EventCatalog;

/** Every (src, ev) pair, runtime form. Kept in step with `EventCatalog` by the compiler (see `_catalogCheck`). */
export const EVENT_NAMES = {
  sys: ["run_start", "session_start", "session_end", "block_start", "block_end", "block_abort", "config_snapshot", "output_settle", "pcm_gap_tolerated"],
  audio: ["beat_scheduled", "clock_audio", "mic_chunk"],
  phone: [
    "phone_connected",
    "phone_armed",
    "clock_sync",
    "vibrate_fired",
    "haptic_pattern_started",
    "engine_stopped",
    "phone_lost",
    "phone_preflight",
  ],
  head: ["tilt_left", "tilt_right", "neutral_set", "face_lost", "face_found"],
  game: ["obstacle_spawn", "obstacle_passed", "collision", "lane_change", "score"],
  ui: ["form_submitted", "break_start", "break_end", "sync_clap", "operator_note", "operator_command"],
} as const satisfies { [S in Src]: readonly (keyof EventCatalog[S] & string)[] };

// Compile-time proof that EVENT_NAMES lists every catalog key and nothing else.
type _NamesOf<S extends Src> = (typeof EVENT_NAMES)[S][number];
type _Missing = { [S in Src]: Exclude<keyof EventCatalog[S] & string, _NamesOf<S>> }[Src];
const _catalogCheck: [_Missing] extends [never] ? true : never = true;
void _catalogCheck;

/* ---------- the union ---------- */

interface Envelope<S extends Src, E extends string, D> {
  seq: number;
  run: RunId;
  /** Master timeline, ms. */
  t: MasterMs;
  src: S;
  ev: E;
  block: SegmentId | null;
  attempt: Attempt | null;
  d: D;
}

type GameExtra<S extends Src> = S extends "game" ? { t_sim_ms: number } : unknown;

export type EventOf<S extends Src, E extends keyof EventCatalog[S] & string> = Envelope<S, E, EventCatalog[S][E]> &
  GameExtra<S>;

export type LogEvent = {
  [S in Src]: { [E in keyof EventCatalog[S] & string]: EventOf<S, E> }[keyof EventCatalog[S] & string];
}[Src];

export type EventName = { [S in Src]: keyof EventCatalog[S] & string }[Src];
export type GameEvent = Extract<LogEvent, { src: "game" }>;

/** An event before the logger assigns `seq` and `run`. This is what modules emit. */
export type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;
export type EventDraft = DistributiveOmit<LogEvent, "seq" | "run">;

/**
 * Required payload keys per event, for runtime parsing of untrusted lines (validator, server).
 * Typed so a key that is not in the payload fails to compile. Optional keys are not listed.
 */
export const EVENT_DATA_KEYS: { [S in Src]: { [E in keyof EventCatalog[S] & string]: readonly (keyof EventCatalog[S][E] & string)[] } } = {
  sys: {
    run_start: ["page_load_iso", "user_agent", "protocol_version", "git_hash"],
    session_start: ["participant_id", "participant_no", "order_group", "group_source", "session_folder"],
    session_end: ["reason"],
    block_start: ["kind", "modality", "seed", "T0_master_ms", "ctxT0_frame", "ioi_ms", "n_beats", "lead_in_beats"],
    block_end: ["completed", "duration_ms"],
    block_abort: ["reason"],
    config_snapshot: ["config"],
    output_settle: ["settled", "waited_ms", "samples", "last_step_ms"],
    pcm_gap_tolerated: ["missing_frames", "gap_count", "tolerated_frames"],
  },
  audio: {
    beat_scheduled: ["k", "ctx_frame_nominal", "t_master_nominal_ms", "commanded", "in_analysis"],
    clock_audio: ["ctx_frame", "master_ms", "sample_rate"],
    mic_chunk: ["chunk_index", "first_frame", "frame_count"],
  },
  phone: {
    phone_connected: ["client", "model", "os", "app_version"],
    phone_armed: ["armed"],
    clock_sync: ["probe", "rtt_ms", "offset_ms", "best_offset_ms", "drift_ppm", "phase"],
    vibrate_fired: ["k", "t_client_ms", "t_master_ms"],
    haptic_pattern_started: ["requested_start_ms", "engine_time_s", "engine_start_at_s", "uptime_ms"],
    engine_stopped: ["reason"],
    phone_lost: ["last_heartbeat_age_ms"],
    phone_preflight: ["preflight_id", "played", "felt"],
  },
  head: {
    tilt_left: ["roll_deg", "neutral_deg", "dwell_frames", "dwell_ms"],
    tilt_right: ["roll_deg", "neutral_deg", "dwell_frames", "dwell_ms"],
    neutral_set: ["neutral_deg", "frames", "sd_deg"],
    face_lost: [],
    face_found: ["lost_for_ms"],
  },
  game: {
    obstacle_spawn: ["obstacle", "blocked_lanes", "player_lane", "requires_change"],
    obstacle_passed: ["obstacle", "player_lane", "requires_change"],
    collision: ["obstacle", "lane", "requires_change", "hits_total"],
    lane_change: ["from_lane", "to_lane", "key"],
    score: ["hits_total", "obstacles_passed"],
  },
  ui: {
    form_submitted: ["form", "answers"],
    break_start: [],
    break_end: [],
    sync_clap: ["marker"],
    operator_note: ["text"],
    operator_command: ["cmd"],
  },
};

/** Flat list of every (src, ev) pair. */
export const ALL_EVENTS: readonly { src: Src; ev: string }[] = (Object.keys(EVENT_NAMES) as Src[]).flatMap((src) =>
  EVENT_NAMES[src].map((ev) => ({ src, ev })),
);

export function isKnownEvent(src: unknown, ev: unknown): boolean {
  return typeof src === "string" && typeof ev === "string" && src in EVENT_NAMES && (EVENT_NAMES[src as Src] as readonly string[]).includes(ev);
}

export type ParseResult<T> = { ok: true; value: T } | { ok: false; error: string };

/**
 * Parse one NDJSON line (or an already-parsed object) into a `LogEvent`. Checks the envelope, that the
 * (src, ev) pair is known, that game events have `t_sim_ms`, and that every required payload key is present.
 * It does not check payload value types (the compiler does that for producers).
 */
export function parseLogEvent(input: unknown): ParseResult<LogEvent> {
  let obj: unknown = input;
  if (typeof input === "string") {
    try {
      obj = JSON.parse(input);
    } catch {
      return { ok: false, error: "not valid JSON" };
    }
  }
  if (typeof obj !== "object" || obj === null || Array.isArray(obj)) return { ok: false, error: "not an object" };
  const o = obj as Record<string, unknown>;
  if (!Number.isInteger(o.seq) || (o.seq as number) < 0) return { ok: false, error: "seq must be a non-negative integer" };
  if (typeof o.run !== "string" || o.run.length === 0) return { ok: false, error: "run must be a string" };
  if (typeof o.t !== "number" || !Number.isFinite(o.t)) return { ok: false, error: "t must be a finite number" };
  if (!isKnownEvent(o.src, o.ev)) return { ok: false, error: `unknown event ${String(o.src)}/${String(o.ev)}` };
  if (o.block !== null && typeof o.block !== "string") return { ok: false, error: "block must be a string or null" };
  if (o.attempt !== null && !Number.isInteger(o.attempt)) return { ok: false, error: "attempt must be an integer or null" };
  if (typeof o.d !== "object" || o.d === null || Array.isArray(o.d)) return { ok: false, error: "d must be an object" };
  if (o.src === "game" && (typeof o.t_sim_ms !== "number" || !Number.isFinite(o.t_sim_ms))) {
    return { ok: false, error: "game events need a numeric t_sim_ms" };
  }
  const keys = (EVENT_DATA_KEYS[o.src as Src] as Record<string, readonly string[]>)[o.ev as string] ?? [];
  const d = o.d as Record<string, unknown>;
  for (const k of keys) if (!(k in d)) return { ok: false, error: `d is missing "${k}"` };
  return { ok: true, value: o as unknown as LogEvent };
}

/* ---------- builder ---------- */

export interface EventBuilder {
  /** Assign the next `seq` and the run id to a draft. */
  build(draft: EventDraft): LogEvent;
  /** The seq the next built event will get (equals the number of events built so far). */
  readonly nextSeq: number;
  readonly run: RunId;
}

/** One builder per run. `seq` starts at `startSeq` (default 0) and increases by exactly 1 per event. */
export function createEventBuilder(run: RunId, startSeq = 0): EventBuilder {
  let next = startSeq;
  return {
    run,
    get nextSeq() {
      return next;
    },
    build(draft) {
      const event = { seq: next, run, ...draft } as LogEvent;
      next += 1;
      return event;
    },
  };
}

/** Serialize one event as an NDJSON line (no trailing newline). */
export const serializeEvent = (e: LogEvent): string => JSON.stringify(e);
