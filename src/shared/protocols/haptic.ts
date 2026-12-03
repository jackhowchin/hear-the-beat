/**
 * Haptic client protocol (engineering plan section 5b), JSON text frames over the WebSocket hub. The client
 * is the iPhone app BeatPulse (`client: "ios-native"`); the Android web page (`"android-web"`) is a backup built
 * only if spike S1-iOS fails. A client is swappable without touching the rest because it speaks only these
 * messages.
 *
 * WHO IS THE "SERVER" HERE: the APP TAB, not the Node process. Master time is the tab's `performance.now()`
 * and only the tab can stamp it, so the tab's `HapticPort` is the protocol server: it runs the clock sync
 * (t0 and t3 come from `ClockPort.nowMs()`), builds and sends `block_pattern`, receives every phone message
 * and emits every phone event itself (including `phone_lost`). The Node hub RELAYS haptic frames verbatim
 * between phone and tab, by connection role (see hub.ts), and never parses them for meaning and never writes
 * events. The `t` of a relayed phone event is the moment the tab received the frame. The names
 * `HapticServerMsg` and "server" below mean "the tab's HapticPort".
 *
 * Clocks: every `*_ms` field named `t_client_ms`, `uptime_ms`, `start_at_client_ms` or `requested_start_ms` is
 * on the CLIENT's monotonic clock (iOS: `ProcessInfo.systemUptime` times 1000). Master times never go to the
 * phone.
 *
 * Clock sync (NTP style, the tab runs it, min-RTT filter on the tab). The tab sends `sync_ping`
 * (t0 = master ms at send). The phone answers `sync_pong` with t1 (client ms when received) and t2 (client ms
 * when answering). The tab notes t3 (master ms when the pong arrives). Then
 *   rtt    = (t3 - t0) - (t2 - t1)
 *   offset = ((t1 - t0) + (t2 - t3)) / 2        // client minus master
 * A phone may also ping the tab with the same two messages in the other direction.
 *
 * Block flow (the session shell's order is syncClock, THEN pickT0, then start audio and haptic):
 *  1. tab sends `block_pattern` with `start_at_client_ms = masterToClientMs(est, T0) - hapticPreAdvanceMs`
 *     (see `hapticStartAtClientMs`: a late motor is started earlier).
 *  2. phone builds the player. If `start_at_client_ms` is less than `minStartLeadMs` ahead of its clock now, it
 *     replies `pattern_ready {ok: false, error: "late"}` and does not start.
 *  3. otherwise it calls `start(atTime:)` ONCE right away, replies `pattern_ready {ok: true}` and sends
 *     `pattern_started` immediately (a record of the call, not of the first beat).
 *  4. the tab aborts the block if `pattern_ready` ok is not in by T0 minus `minStartLeadMs`.
 */
import type { Attempt, SegmentId } from "../ids";
import { parseMessage, type RequiredKeys } from "./common";

/* ---------- AHAP-style pattern (Core Haptics' own JSON format, only the parts we use) ---------- */

export type AhapEventType = "HapticTransient" | "HapticContinuous";

export interface AhapEventParameter {
  ParameterID: "HapticIntensity" | "HapticSharpness";
  /** 0 to 1. */
  ParameterValue: number;
}

export interface AhapEvent {
  Event: {
    /** Seconds from pattern start. Never negative. */
    Time: number;
    EventType: AhapEventType;
    /** Seconds. Only for HapticContinuous, and never above `haptic.maxContinuousEventMs` (30 s Core Haptics cap). */
    EventDuration?: number;
    EventParameters: AhapEventParameter[];
  };
}

/** No `Metadata` key: it is never sent (build patterns with `buildAhapPattern`). */
export interface AhapPattern {
  Version: 1;
  Pattern: AhapEvent[];
}

/* ---------- client to server ---------- */

export type HapticClientKind = "ios-native" | "android-web";

export type HapticClientMsg =
  | { type: "hello"; client: HapticClientKind; model: string; os: string; app_version: string; protocol_version: number }
  /** iOS: engine running and app in the foreground. Android: tap-to-arm done. */
  | { type: "arm"; armed: boolean; engine_running: boolean }
  | { type: "sync_ping"; id: number; t_send_ms: number }
  | { type: "sync_pong"; id: number; t_ping_send_ms: number; t_recv_ms: number; t_send_ms: number }
  /** ok false with error "late" means the start lead was below `minStartLeadMs`; nothing was started. */
  | { type: "pattern_ready"; block: SegmentId; attempt: Attempt; ok: boolean; error: string | null }
  | {
      type: "pattern_started";
      block: SegmentId;
      attempt: Attempt;
      /** `engine.currentTime` sampled with `uptime_ms`, at the moment of the start call. */
      engine_time_s: number;
      /** The `atTime` argument passed to `start(atTime:)`, in engine time. */
      engine_start_at_s: number;
      uptime_ms: number;
      /** Echo of the requested start, so the server can log the start error. */
      requested_start_ms: number;
    }
  | { type: "engine_stopped"; reason: string; block: SegmentId | null; attempt: Attempt | null }
  | { type: "heartbeat"; n: number; t_client_ms: number; armed: boolean; engine_running: boolean }
  | { type: "preflight_result"; id: number; played: boolean; engine_running: boolean; error: string | null }
  /** Android backup only. */
  | { type: "fired"; block: SegmentId; attempt: Attempt; k: number; t_client_ms: number };

/* ---------- server to client ---------- */

export type HapticServerMsg =
  | { type: "welcome"; protocol_version: number; ok: boolean; error: string | null }
  | { type: "sync_ping"; id: number; t_send_ms: number }
  | { type: "sync_pong"; id: number; t_ping_send_ms: number; t_recv_ms: number; t_send_ms: number }
  | {
      type: "block_pattern";
      block: SegmentId;
      attempt: Attempt;
      ahap: AhapPattern;
      /** Client clock. Pre-advance already subtracted. The client starts the pattern exactly once, for this time. */
      start_at_client_ms: number;
      /** Number of pattern events, a cheap integrity check on the client. */
      event_count: number;
    }
  | { type: "stop_pattern"; block: SegmentId; attempt: Attempt }
  | { type: "preflight_pulse"; id: number; count: number; spacing_ms: number }
  /** Android backup only: a rolling chunk of beat times, client clock. */
  | { type: "schedule"; block: SegmentId; attempt: Attempt; beats: { k: number; at_client_ms: number }[] };

export type HapticMessage = HapticClientMsg | HapticServerMsg;

export const HAPTIC_CLIENT_KEYS: RequiredKeys<HapticClientMsg> = {
  hello: ["client", "model", "os", "app_version", "protocol_version"],
  arm: ["armed", "engine_running"],
  sync_ping: ["id", "t_send_ms"],
  sync_pong: ["id", "t_ping_send_ms", "t_recv_ms", "t_send_ms"],
  pattern_ready: ["block", "attempt", "ok", "error"],
  pattern_started: ["block", "attempt", "engine_time_s", "engine_start_at_s", "uptime_ms", "requested_start_ms"],
  engine_stopped: ["reason", "block", "attempt"],
  heartbeat: ["n", "t_client_ms", "armed", "engine_running"],
  preflight_result: ["id", "played", "engine_running", "error"],
  fired: ["block", "attempt", "k", "t_client_ms"],
};

export const HAPTIC_SERVER_KEYS: RequiredKeys<HapticServerMsg> = {
  welcome: ["protocol_version", "ok", "error"],
  sync_ping: ["id", "t_send_ms"],
  sync_pong: ["id", "t_ping_send_ms", "t_recv_ms", "t_send_ms"],
  block_pattern: ["block", "attempt", "ahap", "start_at_client_ms", "event_count"],
  stop_pattern: ["block", "attempt"],
  preflight_pulse: ["id", "count", "spacing_ms"],
  schedule: ["block", "attempt", "beats"],
};

export const parseHapticClientMsg = (input: unknown) => parseMessage<HapticClientMsg>(HAPTIC_CLIENT_KEYS, input);
export const parseHapticServerMsg = (input: unknown) => parseMessage<HapticServerMsg>(HAPTIC_SERVER_KEYS, input);

/** NTP-style numbers from one ping-pong. t0 and t3 are master ms, t1 and t2 are client ms. */
export function syncSample(t0: number, t1: number, t2: number, t3: number): { rtt_ms: number; offset_ms: number } {
  return { rtt_ms: t3 - t0 - (t2 - t1), offset_ms: (t1 - t0 + (t2 - t3)) / 2 };
}
