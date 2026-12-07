/**
 * Logger protocol: app (browser tab) to server, over the WebSocket hub, JSON text frames plus the binary
 * PCM frame (pcm.ts). Crash-safe by queue, seq and ack: the client keeps every event until the server
 * acknowledges it, and resends after a dropped socket. The server writes append-only and only in order.
 *
 * Handshake: `open_session` (creates or resumes the folder) then `log_hello` (binds a run to this socket).
 * On resume (`resume: true`) the server picks the EXISTING folder for that participant and ignores `stamp`.
 * `session_opened` lists every (segment, attempt) already on disk (`segments_seen`), so the app starts a redo
 * after a reload at the next attempt number.
 *
 * No overwrite, ever: the first run to write a (segment, attempt) owns it. A `put_doc` (block_meta, beats) or
 * PCM chunk for a (segment, attempt) owned by ANOTHER run is refused with `log_error` code `attempt_exists`
 * and nothing is written. The owning run may rewrite its own block_meta (at start and at end).
 *
 * Server restart: `next_seq`, `next_roll_batch` and each `next_chunk` are derived from what is on disk, not
 * from memory. A partial last line in `events.ndjson` (a write cut off by the crash) is truncated before
 * appending, so the file is always whole lines. The client resends everything the new `log_welcome` says is
 * missing.
 *
 * Events: `events` carries contiguous seqs. The server keeps `next_seq` per run. A frame whose first seq is
 *   - equal to next_seq: appended, `ack` sent with the new next_seq;
 *   - below next_seq: duplicates are skipped, the rest appended, `ack` sent (a resend is harmless);
 *   - above next_seq: nothing written, `resend_request {from_seq: next_seq}` sent.
 * `ack.next_seq` means "everything below this is durably on disk". The client drops acked events.
 *
 * Roll rows, docs and PCM follow the same idea with their own counters (`batch`, `id`, `chunk_index`).
 */
import type { BeatRow, BlockMeta } from "../blocks";
import type { LogEvent } from "../events";
import type { FormKind } from "../forms";
import type { Attempt, RunId, SegmentId } from "../ids";
import type { MasterMs } from "../time";
import { parseMessage, type RequiredKeys } from "./common";

/** One row of `head_roll.csv`: `run_id, t_ms, roll_deg, face_found, frame_t_ms`. `roll_deg` is null when no face. */
export interface HeadRollRow {
  run_id: RunId;
  /** Master time when the sample was processed. */
  t_ms: MasterMs;
  roll_deg: number | null;
  face_found: boolean;
  /** The video frame's own timestamp from the tracker (ms), for jitter analysis. */
  frame_t_ms: number;
}
export const HEAD_ROLL_CSV_COLUMNS = ["run_id", "t_ms", "roll_deg", "face_found", "frame_t_ms"] as const;

/** Files the server writes on the client's behalf, as whole documents (atomic write, then `doc_ack`). */
export type DocPut =
  | { kind: "session_json"; body: Record<string, unknown> }
  | { kind: "calibration_json"; body: Record<string, unknown> }
  | { kind: "block_meta"; segment: SegmentId; attempt: Attempt; body: BlockMeta }
  | { kind: "beats"; segment: SegmentId; attempt: Attempt; rows: BeatRow[] }
  /**
   * One row appended to forms.csv. `form` says which form it is: `post_block` (after a measured block, B1 to B5 from contract v6 or B4 and B5 before it; `segment` and
   * `attempt` set), `end` (end of session, both null) or `demographics`. The server writes it as given and
   * refuses a `post_block` row without a segment. `answers` keys come from `forms.ts`.
   */
  | { kind: "form_row"; form: FormKind; segment: SegmentId | null; attempt: Attempt | null; answers: Record<string, number | string> };

/** A hole in the PCM stream, recorded by the server instead of padding the WAV. */
export interface PcmGap {
  expected_chunk_index: number;
  got_chunk_index: number;
  expected_first_frame: number;
  got_first_frame: number;
}

/** One (segment, attempt) found on disk when a session is opened, and whether its block meta says completed. */
export interface SegmentSeen {
  segment: SegmentId;
  attempt: Attempt;
  completed: boolean;
}

/**
 * What a `log_error` is about, when it is about one write the client is waiting on: a `put_doc` (by its `id`)
 * or the PCM stream of one (segment, attempt). The client rejects exactly that write and leaves the rest alone.
 */
export type LogErrorRef = { kind: "doc"; id: number } | { kind: "pcm"; segment: SegmentId; attempt: Attempt };

/* ---------- client to server ---------- */

export type LoggerClientMsg =
  | { type: "open_session"; participant_id: string; stamp: string; resume: boolean }
  | { type: "log_hello"; run: RunId; protocol_version: number; first_seq: number }
  | { type: "events"; run: RunId; events: LogEvent[] }
  | { type: "roll_batch"; run: RunId; batch: number; rows: HeadRollRow[] }
  | { type: "put_doc"; run: RunId; id: number; doc: DocPut }
  /** Last text message of a block's audio: the server writes the WAV header now and closes the file. */
  | { type: "pcm_end"; run: RunId; segment: SegmentId; attempt: Attempt; chunk_count: number; total_frames: number }
  | { type: "log_ping"; run: RunId; t_master_ms: MasterMs };

/* ---------- server to client ---------- */

export type LoggerServerMsg =
  | {
      type: "session_opened";
      session_folder: string;
      runs_seen: RunId[];
      next_run_number: number;
      /** Every (segment, attempt) already on disk and whether its block meta says completed. */
      segments_seen: SegmentSeen[];
    }
  | { type: "log_welcome"; run: RunId; next_seq: number; next_roll_batch: number; protocol_version: number }
  | { type: "ack"; run: RunId; next_seq: number }
  | { type: "resend_request"; run: RunId; from_seq: number }
  | { type: "roll_ack"; run: RunId; next_batch: number }
  | { type: "doc_ack"; run: RunId; id: number }
  /** Sent every few chunks, and after each reconnect, so the client can drop buffered chunks. */
  | { type: "pcm_ack"; run: RunId; segment: SegmentId; attempt: Attempt; next_chunk: number }
  | { type: "pcm_done"; run: RunId; segment: SegmentId; attempt: Attempt; ok: boolean; frames_written: number; gaps: PcmGap[] }
  /** `ref` is present when the error belongs to one doc or one PCM stream (never parsed out of `message`). */
  | { type: "log_error"; code: LoggerErrorCode; message: string; fatal: boolean; ref?: LogErrorRef }
  | { type: "log_pong"; run: RunId; t_master_ms: MasterMs };

export type LoggerErrorCode =
  | "bad_message"
  | "bad_run_id"
  | "bad_participant_id"
  | "path_rejected"
  | "protocol_mismatch"
  | "disk_error"
  | "no_session"
  /** A write to a (segment, attempt) another run already owns. Never overwritten. */
  | "attempt_exists";

export type LoggerMessage = LoggerClientMsg | LoggerServerMsg;

export const LOGGER_CLIENT_KEYS: RequiredKeys<LoggerClientMsg> = {
  open_session: ["participant_id", "stamp", "resume"],
  log_hello: ["run", "protocol_version", "first_seq"],
  events: ["run", "events"],
  roll_batch: ["run", "batch", "rows"],
  put_doc: ["run", "id", "doc"],
  pcm_end: ["run", "segment", "attempt", "chunk_count", "total_frames"],
  log_ping: ["run", "t_master_ms"],
};

export const LOGGER_SERVER_KEYS: RequiredKeys<LoggerServerMsg> = {
  session_opened: ["session_folder", "runs_seen", "next_run_number", "segments_seen"],
  log_welcome: ["run", "next_seq", "next_roll_batch", "protocol_version"],
  ack: ["run", "next_seq"],
  resend_request: ["run", "from_seq"],
  roll_ack: ["run", "next_batch"],
  doc_ack: ["run", "id"],
  pcm_ack: ["run", "segment", "attempt", "next_chunk"],
  pcm_done: ["run", "segment", "attempt", "ok", "frames_written", "gaps"],
  log_error: ["code", "message", "fatal"],
  log_pong: ["run", "t_master_ms"],
};

export const parseLoggerClientMsg = (input: unknown) => parseMessage<LoggerClientMsg>(LOGGER_CLIENT_KEYS, input);
export const parseLoggerServerMsg = (input: unknown) => parseMessage<LoggerServerMsg>(LOGGER_SERVER_KEYS, input);
