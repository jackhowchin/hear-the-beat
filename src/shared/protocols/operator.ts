/**
 * Operator page protocol. The operator page runs on a SEPARATE device (phone or second laptop) and talks to
 * the server hub. It never runs on the participant's laptop screen: the mic level meter would be visual clap
 * feedback, which the pre-study forbids. Controls are not arrow keys and are not typed during blocks.
 *
 * Flow: operator -> hub (commands, notes), hub -> app (relayed as is), app -> hub (`app_status`, throttled,
 * carrying the phone status and port links because only the tab knows them), hub -> operator (`operator_status`,
 * the last app status or null when the app is not connected). Routing is in hub.ts.
 *
 * `pause` is only valid BETWEEN segments. During a running block it is treated as an abort: the block ends with
 * a `block_abort` (reason "pause") and the operator redoes it as a new attempt. A block never freezes mid-run,
 * because the beat, the recording and the game cannot be paused coherently.
 */
import type { Attempt, SegmentId } from "../ids";
import type { LinkStatus } from "../ports";
import type { MasterMs } from "../time";
import { parseMessage, type RequiredKeys } from "./common";

/**
 * `preflight` pulses the phone ("can you feel this?"). It is valid in setup and in the preflight check, not
 * during a block; the answer comes back as `operator_preflight_answer` for the pulse in `AppStatus.preflight_pending`.
 */
export type OperatorCommand = "next" | "pause" | "resume" | "abort" | "redo" | "preflight";

export type BlockState = "idle" | "ready" | "countdown" | "running" | "paused" | "ended" | "aborted";

/** Plan section 7: setup, preflight, instructions, practice, B1..B5, end form, done. */
export type SessionPhase = "setup" | "preflight" | "instructions" | "practice" | "blocks" | "end_form" | "done";

export interface MicLevel {
  t_master_ms: MasterMs;
  peak_dbfs: number;
  rms_dbfs: number;
  clipping: boolean;
}

export interface PhoneStatus {
  connected: boolean;
  armed: boolean;
  engine_running: boolean;
  model: string | null;
  last_heartbeat_age_ms: number | null;
  rtt_ms: number | null;
}

export interface BlockStatus {
  segment: SegmentId | null;
  attempt: Attempt | null;
  state: BlockState;
  /** Master ms since T0, null before the block starts. */
  elapsed_ms: number | null;
}

/** What the app knows. Sent by the app, relayed by the server. */
export interface AppStatus {
  phase: SessionPhase;
  block: BlockStatus;
  mic: MicLevel | null;
  participant_id: string | null;
  /** The tab's view of the phone (it runs the haptic protocol), updated from heartbeats. */
  phone: PhoneStatus;
  /** One line per port for the preflight screen (see ports.ts). */
  links: LinkStatus[];
  /** The vibration pulse waiting for the operator's "can you feel this?" answer, else null. */
  preflight_pending: { preflight_id: number } | null;
  /**
   * The last refusal in plain words ("next refused: phone: not armed ..."), shown for a few seconds
   * (`refusalVisibleMs`), else null. It is not a link line: it is about the operator's last press.
   */
  notice: string | null;
}

/** Operator to server. */
export type OperatorClientMsg =
  | { type: "operator_hello"; protocol_version: number }
  | { type: "operator_cmd"; cmd: OperatorCommand }
  | { type: "operator_note"; text: string }
  /** The operator's answer to "can you feel this?" after a preflight pulse. */
  | { type: "operator_preflight_answer"; preflight_id: number; felt: boolean };

/** App to server. */
export type AppStatusMsg = { type: "app_status"; status: AppStatus };

/** Hub to operator. `app` is null while no app tab is connected. */
export type OperatorServerMsg = {
  type: "operator_status";
  app: AppStatus | null;
};

/** Hub to app: an operator message relayed as is, so the session shell can act on it and log it. */
export type RelayedOperatorMsg = Exclude<OperatorClientMsg, { type: "operator_hello" }>;

export type OperatorMessage = OperatorClientMsg | AppStatusMsg | OperatorServerMsg;

export const OPERATOR_CLIENT_KEYS: RequiredKeys<OperatorClientMsg> = {
  operator_hello: ["protocol_version"],
  operator_cmd: ["cmd"],
  operator_note: ["text"],
  operator_preflight_answer: ["preflight_id", "felt"],
};
export const APP_STATUS_KEYS: RequiredKeys<AppStatusMsg> = { app_status: ["status"] };
export const OPERATOR_SERVER_KEYS: RequiredKeys<OperatorServerMsg> = { operator_status: ["app"] };

export const parseOperatorClientMsg = (input: unknown) => parseMessage<OperatorClientMsg>(OPERATOR_CLIENT_KEYS, input);
export const parseAppStatusMsg = (input: unknown) => parseMessage<AppStatusMsg>(APP_STATUS_KEYS, input);
export const parseOperatorServerMsg = (input: unknown) => parseMessage<OperatorServerMsg>(OPERATOR_SERVER_KEYS, input);
