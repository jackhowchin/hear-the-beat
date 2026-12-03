/** One typed sample of every protocol message, as JSON-able objects. Fixtures for any lane. */
import type { BeatRow } from "../blocks";
import { ctxFrame, masterMs } from "../time";
import { makeRunId } from "../ids";
import type { HapticClientMsg, HapticServerMsg, AhapPattern } from "../protocols/haptic";
import type { LoggerClientMsg, LoggerServerMsg } from "../protocols/logger";
import type { AppStatusMsg, OperatorClientMsg, OperatorServerMsg } from "../protocols/operator";
import type { HubToAppMsg } from "../protocols/hub";
import { SAMPLE_EVENTS } from "./events";

const run = makeRunId(2);

export const SAMPLE_AHAP: AhapPattern = {
  Version: 1,
  Pattern: [
    { Event: { Time: 0, EventType: "HapticTransient", EventParameters: [{ ParameterID: "HapticIntensity", ParameterValue: 1 }, { ParameterID: "HapticSharpness", ParameterValue: 0.5 }] } },
    { Event: { Time: 0.75, EventType: "HapticTransient", EventParameters: [{ ParameterID: "HapticIntensity", ParameterValue: 1 }, { ParameterID: "HapticSharpness", ParameterValue: 0.5 }] } },
    { Event: { Time: 1.5, EventType: "HapticContinuous", EventDuration: 0.06, EventParameters: [{ ParameterID: "HapticIntensity", ParameterValue: 1 }] } },
  ],
};

export const SAMPLE_BEAT_ROW: BeatRow = {
  k: 3,
  ctx_frame_nominal: ctxFrame(684_000),
  t_master_nominal_ms: masterMs(14_250),
  commanded: 684_000,
  in_analysis: false,
};

export const SAMPLE_LOGGER_CLIENT: { [T in LoggerClientMsg["type"]]: Extract<LoggerClientMsg, { type: T }> } = {
  open_session: { type: "open_session", participant_id: "P07", stamp: "2026-12-09T13-02", resume: false },
  log_hello: { type: "log_hello", run, protocol_version: 2, first_seq: 0 },
  events: { type: "events", run, events: [SAMPLE_EVENTS.sys.run_start, SAMPLE_EVENTS.sys.session_start] },
  roll_batch: { type: "roll_batch", run, batch: 0, rows: [{ run_id: run, t_ms: masterMs(12_001.2), roll_deg: 1.5, face_found: true, frame_t_ms: 123_456 }, { run_id: run, t_ms: masterMs(12_034.5), roll_deg: null, face_found: false, frame_t_ms: 123_489 }] },
  put_doc: { type: "put_doc", run, id: 4, doc: { kind: "beats", segment: "B4", attempt: 1, rows: [SAMPLE_BEAT_ROW] } },
  pcm_end: { type: "pcm_end", run, segment: "B4", attempt: 1, chunk_count: 2110, total_frames: 8_642_560 },
  log_ping: { type: "log_ping", run, t_master_ms: masterMs(99.5) },
};

export const SAMPLE_LOGGER_SERVER: { [T in LoggerServerMsg["type"]]: Extract<LoggerServerMsg, { type: T }> } = {
  session_opened: { type: "session_opened", session_folder: "P07_2026-12-09T13-02", runs_seen: [], next_run_number: 1, segments_seen: [{ segment: "B1", attempt: 1, completed: true }, { segment: "B2", attempt: 1, completed: false }] },
  log_welcome: { type: "log_welcome", run, next_seq: 0, next_roll_batch: 0, protocol_version: 2 },
  ack: { type: "ack", run, next_seq: 120 },
  resend_request: { type: "resend_request", run, from_seq: 118 },
  roll_ack: { type: "roll_ack", run, next_batch: 1 },
  doc_ack: { type: "doc_ack", run, id: 4 },
  pcm_ack: { type: "pcm_ack", run, segment: "B4", attempt: 1, next_chunk: 50 },
  pcm_done: { type: "pcm_done", run, segment: "B4", attempt: 1, ok: false, frames_written: 8_642_560, gaps: [{ expected_chunk_index: 7, got_chunk_index: 9, expected_first_frame: 28_672, got_first_frame: 36_864 }] },
  log_error: { type: "log_error", code: "attempt_exists", message: "B2 attempt 1 already exists; use attempt 2", fatal: false, ref: { kind: "doc", id: 4 } },
  log_pong: { type: "log_pong", run, t_master_ms: masterMs(99.5) },
};

export const SAMPLE_HAPTIC_CLIENT: { [T in HapticClientMsg["type"]]: Extract<HapticClientMsg, { type: T }> } = {
  hello: { type: "hello", client: "ios-native", model: "iPhone15,4", os: "iOS 26.1", app_version: "0.1.0", protocol_version: 2 },
  arm: { type: "arm", armed: true, engine_running: true },
  sync_ping: { type: "sync_ping", id: 7, t_send_ms: 53_100.25 },
  sync_pong: { type: "sync_pong", id: 7, t_ping_send_ms: 12_000.5, t_recv_ms: 53_100.1, t_send_ms: 53_100.2 },
  pattern_ready: { type: "pattern_ready", block: "B4", attempt: 1, ok: true, error: null },
  pattern_started: { type: "pattern_started", block: "B4", attempt: 1, engine_time_s: 810.442, engine_start_at_s: 812.442, uptime_ms: 51_201.2, requested_start_ms: 53_200 },
  engine_stopped: { type: "engine_stopped", reason: "audioSessionInterrupted", block: "B4", attempt: 1 },
  heartbeat: { type: "heartbeat", n: 31, t_client_ms: 53_900, armed: true, engine_running: true },
  preflight_result: { type: "preflight_result", id: 1, played: true, engine_running: true, error: null },
  fired: { type: "fired", block: "B4", attempt: 1, k: 5, t_client_ms: 56_950.4 },
};

export const SAMPLE_HAPTIC_SERVER: { [T in HapticServerMsg["type"]]: Extract<HapticServerMsg, { type: T }> } = {
  welcome: { type: "welcome", protocol_version: 2, ok: true, error: null },
  sync_ping: { type: "sync_ping", id: 7, t_send_ms: 12_000.5 },
  sync_pong: { type: "sync_pong", id: 3, t_ping_send_ms: 53_000, t_recv_ms: 12_000.1, t_send_ms: 12_000.2 },
  block_pattern: { type: "block_pattern", block: "B4", attempt: 1, ahap: SAMPLE_AHAP, start_at_client_ms: 53_200, event_count: 3 },
  stop_pattern: { type: "stop_pattern", block: "B4", attempt: 1 },
  preflight_pulse: { type: "preflight_pulse", id: 1, count: 3, spacing_ms: 750 },
  schedule: { type: "schedule", block: "B4", attempt: 1, beats: [{ k: 0, at_client_ms: 53_200 }, { k: 1, at_client_ms: 53_950 }] },
};

export const SAMPLE_OPERATOR_CLIENT: { [T in OperatorClientMsg["type"]]: Extract<OperatorClientMsg, { type: T }> } = {
  operator_hello: { type: "operator_hello", protocol_version: 2 },
  operator_cmd: { type: "operator_cmd", cmd: "redo" },
  operator_note: { type: "operator_note", text: "belt loosened" },
  operator_preflight_answer: { type: "operator_preflight_answer", preflight_id: 1, felt: true },
};

export const SAMPLE_APP_STATUS: AppStatusMsg = {
  type: "app_status",
  status: {
    phase: "blocks",
    block: { segment: "B4", attempt: 1, state: "running", elapsed_ms: 42_500 },
    mic: { t_master_ms: masterMs(54_500), peak_dbfs: -18.5, rms_dbfs: -41, clipping: false },
    participant_id: "P07",
    phone: { connected: true, armed: true, engine_running: true, model: "iPhone15,4", last_heartbeat_age_ms: 400, rtt_ms: 3.4 },
    links: [
      { name: "phone", state: "ok", detail: "armed, heartbeat 0.4 s ago" },
      { name: "mic", state: "warn", detail: "peak -18 dBFS, check gain" },
    ],
    preflight_pending: { preflight_id: 2 },
    notice: "next refused: vibration check not confirmed",
  },
};

export const SAMPLE_OPERATOR_SERVER: OperatorServerMsg = {
  type: "operator_status",
  app: SAMPLE_APP_STATUS.status,
};

export const SAMPLE_HUB_TO_APP: HubToAppMsg = { type: "phone_link", connected: false };
