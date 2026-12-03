/**
 * One typed sample of every event in the vocabulary. The type forces a sample for every (src, ev): add an
 * event to `EventCatalog` and this file stops compiling until its sample exists. Used by the tests and as
 * fixtures by any lane (validator tests, server tests, fakes).
 */
import { DEFAULT_CONFIG } from "../config";
import type { EventCatalog, EventOf, LogEvent, Src } from "../events";
import { makeRunId } from "../ids";
import { ctxFrame, masterMs } from "../time";

const run = makeRunId(2);

type Samples = { [S in Src]: { [E in keyof EventCatalog[S] & string]: EventOf<S, E> } };

export const SAMPLE_EVENTS: Samples = {
  sys: {
    run_start: { seq: 0, run, t: masterMs(0.5), src: "sys", ev: "run_start", block: null, attempt: null, d: { page_load_iso: "2026-12-09T13:02:11.000Z", user_agent: "Chrome/142", protocol_version: 2, git_hash: null } },
    session_start: { seq: 1, run, t: masterMs(3), src: "sys", ev: "session_start", block: null, attempt: null, d: { participant_id: "P07", participant_no: 7, order_group: "aud_first", group_source: "derived", session_folder: "P07_2026-12-09T13-02" } },
    session_end: { seq: 9000, run, t: masterMs(2_000_000), src: "sys", ev: "session_end", block: null, attempt: null, d: { reason: "completed" } },
    block_start: { seq: 12, run, t: masterMs(10_000), src: "sys", ev: "block_start", block: "B4", attempt: 1, d: { kind: "combined", modality: "aud", seed: 1203, T0_master_ms: masterMs(12_000), ctxT0_frame: ctxFrame(576_000), ioi_ms: 750, n_beats: 240, lead_in_beats: 8 } },
    block_end: { seq: 8000, run, t: masterMs(192_000), src: "sys", ev: "block_end", block: "B4", attempt: 1, d: { completed: true, duration_ms: 180_000 } },
    block_abort: { seq: 4000, run, t: masterMs(90_000), src: "sys", ev: "block_abort", block: "B4", attempt: 1, d: { reason: "operator abort" } },
    config_snapshot: { seq: 2, run, t: masterMs(4), src: "sys", ev: "config_snapshot", block: null, attempt: null, d: { config: DEFAULT_CONFIG } },
    output_settle: { seq: 11, run, t: masterMs(9_990), src: "sys", ev: "output_settle", block: "B4", attempt: 1, d: { settled: true, waited_ms: 601, samples: 13, last_step_ms: 0.4 } },
    pcm_gap_tolerated: { seq: 7999, run, t: masterMs(191_999), src: "sys", ev: "pcm_gap_tolerated", block: "B4", attempt: 1, d: { missing_frames: 128, gap_count: 1, tolerated_frames: 480 } },
  },
  audio: {
    beat_scheduled: { seq: 13, run, t: masterMs(10_001), src: "audio", ev: "beat_scheduled", block: "B4", attempt: 1, d: { k: 3, ctx_frame_nominal: ctxFrame(684_000), t_master_nominal_ms: masterMs(14_250), commanded: 684_000, in_analysis: false } },
    clock_audio: { seq: 14, run, t: masterMs(11_000), src: "audio", ev: "clock_audio", block: "B4", attempt: 1, d: { ctx_frame: ctxFrame(528_000), master_ms: masterMs(11_000), sample_rate: 48_000 } },
    mic_chunk: { seq: 15, run, t: masterMs(12_100), src: "audio", ev: "mic_chunk", block: "B4", attempt: 1, d: { chunk_index: 0, first_frame: ctxFrame(576_000), frame_count: 4096 } },
  },
  phone: {
    phone_connected: { seq: 5, run, t: masterMs(500), src: "phone", ev: "phone_connected", block: null, attempt: null, d: { client: "ios-native", model: "iPhone15,4", os: "iOS 26.1", app_version: "0.1.0" } },
    phone_armed: { seq: 6, run, t: masterMs(520), src: "phone", ev: "phone_armed", block: null, attempt: null, d: { armed: true } },
    clock_sync: { seq: 7, run, t: masterMs(8000), src: "phone", ev: "clock_sync", block: "B4", attempt: 1, d: { probe: 12, rtt_ms: 3.2, offset_ms: 41_203.4, best_offset_ms: 41_203.1, drift_ppm: null, phase: "pre_block" } },
    vibrate_fired: { seq: 16, run, t: masterMs(12_030), src: "phone", ev: "vibrate_fired", block: "B4", attempt: 1, d: { k: 0, t_client_ms: 53_233.5, t_master_ms: masterMs(12_030.4) } },
    haptic_pattern_started: { seq: 17, run, t: masterMs(12_004), src: "phone", ev: "haptic_pattern_started", block: "B5", attempt: 1, d: { requested_start_ms: 53_200, engine_time_s: 810.442, engine_start_at_s: 812.442, uptime_ms: 51_201.2 } },
    engine_stopped: { seq: 18, run, t: masterMs(60_000), src: "phone", ev: "engine_stopped", block: "B5", attempt: 1, d: { reason: "audioSessionInterrupted" } },
    phone_lost: { seq: 19, run, t: masterMs(61_000), src: "phone", ev: "phone_lost", block: "B5", attempt: 1, d: { last_heartbeat_age_ms: 3400 } },
    phone_preflight: { seq: 8, run, t: masterMs(7000), src: "phone", ev: "phone_preflight", block: null, attempt: null, d: { preflight_id: 1, played: true, felt: true } },
  },
  head: {
    tilt_left: { seq: 20, run, t: masterMs(13_000), src: "head", ev: "tilt_left", block: "B4", attempt: 1, d: { roll_deg: -14.2, neutral_deg: 0.8, dwell_frames: 3, dwell_ms: 100 } },
    tilt_right: { seq: 21, run, t: masterMs(15_000), src: "head", ev: "tilt_right", block: "B4", attempt: 1, d: { roll_deg: 15.9, neutral_deg: 0.8, dwell_frames: 3, dwell_ms: 100 } },
    neutral_set: { seq: 10, run, t: masterMs(6000), src: "head", ev: "neutral_set", block: null, attempt: null, d: { neutral_deg: 0.8, frames: 60, sd_deg: 0.4 } },
    face_lost: { seq: 22, run, t: masterMs(16_000), src: "head", ev: "face_lost", block: "B4", attempt: 1, d: {} },
    face_found: { seq: 23, run, t: masterMs(16_250), src: "head", ev: "face_found", block: "B4", attempt: 1, d: { lost_for_ms: 250 } },
  },
  game: {
    obstacle_spawn: { seq: 24, run, t: masterMs(12_500), t_sim_ms: 500, src: "game", ev: "obstacle_spawn", block: "B4", attempt: 1, d: { obstacle: 17, blocked_lanes: [1], player_lane: 1, requires_change: true } },
    obstacle_passed: { seq: 25, run, t: masterMs(17_500), t_sim_ms: 5500, src: "game", ev: "obstacle_passed", block: "B4", attempt: 1, d: { obstacle: 16, player_lane: 0, requires_change: true } },
    collision: { seq: 26, run, t: masterMs(73_204.5), t_sim_ms: 61_204, src: "game", ev: "collision", block: "B4", attempt: 1, d: { obstacle: 17, lane: 1, requires_change: true, hits_total: 4 } },
    lane_change: { seq: 27, run, t: masterMs(13_010), t_sim_ms: 1010, src: "game", ev: "lane_change", block: "B4", attempt: 1, d: { from_lane: 1, to_lane: 0, key: "ArrowLeft" } },
    score: { seq: 28, run, t: masterMs(20_000), t_sim_ms: 8000, src: "game", ev: "score", block: "B4", attempt: 1, d: { hits_total: 1, obstacles_passed: 4 } },
  },
  ui: {
    form_submitted: { seq: 8001, run, t: masterMs(195_000), src: "ui", ev: "form_submitted", block: "B4", attempt: 1, d: { form: "post_block", answers: { effort: 5, rhythm_feel: 3, nasa_mental: 12 } } },
    break_start: { seq: 8002, run, t: masterMs(196_000), src: "ui", ev: "break_start", block: null, attempt: null, d: {} },
    break_end: { seq: 8003, run, t: masterMs(256_000), src: "ui", ev: "break_end", block: null, attempt: null, d: {} },
    sync_clap: { seq: 11, run, t: masterMs(11_900), src: "ui", ev: "sync_clap", block: "B4", attempt: 1, d: { marker: 1 } },
    operator_note: { seq: 8004, run, t: masterMs(257_000), src: "ui", ev: "operator_note", block: "B4", attempt: 1, d: { text: "participant coughed at beat 60" } },
    operator_command: { seq: 4001, run, t: masterMs(90_000), src: "ui", ev: "operator_command", block: "B4", attempt: 1, d: { cmd: "abort" } },
  },
};

/** Every sample as a flat list, for tests that iterate. */
export const ALL_SAMPLE_EVENTS: LogEvent[] = Object.values(SAMPLE_EVENTS).flatMap((group) => Object.values(group)) as LogEvent[];
