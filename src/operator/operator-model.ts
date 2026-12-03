/**
 * What the operator page shows, as a pure function of the app status the hub relays. The mic level lives only
 * here (the operator page), never on the participant screen. Pure so it is tested without a browser.
 */
import type { LinkState, LinkStatus } from "../shared/ports";
import type { AppStatus, BlockState, SessionPhase } from "../shared/protocols/operator";

/** Meter scale: this level and below reads as an empty bar. A display choice, not a study value. */
export const METER_FLOOR_DBFS = -60;
/** The app status is stale after this long without an update (it publishes several times a second). */
export const STALE_AFTER_MS = 3000;

export const PHASE_LABEL: Record<SessionPhase, string> = {
  setup: "Setup",
  preflight: "Preflight",
  instructions: "Instructions",
  practice: "Practice",
  blocks: "Blocks",
  end_form: "End form",
  done: "Done",
};

export const BLOCK_STATE_LABEL: Record<BlockState, string> = {
  idle: "idle",
  ready: "ready",
  countdown: "starting",
  running: "running",
  paused: "paused",
  ended: "ended",
  aborted: "stopped",
};

export const dbfsToFraction = (db: number): number => Math.max(0, Math.min(1, (db - METER_FLOOR_DBFS) / -METER_FLOOR_DBFS));

export interface OperatorView {
  connected: boolean;
  /** The app tab is not sending status: it is closed, or the link is down. */
  stale: boolean;
  connection: LinkStatus;
  phase: string;
  participant: string;
  block: { label: string; state: string; stateKind: LinkState; elapsed: string | null; running: boolean; paused: boolean };
  phone: { label: string; state: LinkState };
  mic: { peak: number; rms: number; clipping: boolean; text: string } | null;
  lines: LinkStatus[];
  /** The pulse waiting for "can you feel this?" (`AppStatus.preflight_pending`), else null. */
  pulsePending: number | null;
  /** The app's last refusal in plain words, else null. */
  notice: string | null;
}

const mmss = (ms: number): string => {
  const s = Math.floor(ms / 1000);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
};

export function deriveOperatorView(app: AppStatus | null, connection: LinkStatus, now: number, lastStatusAt: number | null): OperatorView {
  const stale = app !== null && lastStatusAt !== null && now - lastStatusAt > STALE_AFTER_MS;
  if (!app) {
    return {
      connected: false,
      stale: false,
      connection,
      phase: "no app",
      participant: "no participant yet",
      block: { label: "no block", state: "idle", stateKind: "warn", elapsed: null, running: false, paused: false },
      phone: { label: "unknown", state: "warn" },
      mic: null,
      lines: [{ name: "app", state: "fail", detail: connection.state === "ok" ? "the participant tab is not connected to the rig server (open the app, log a participant in)" : connection.detail }],
      pulsePending: null,
      notice: null,
    };
  }
  const b = app.block;
  const running = b.state === "running" || b.state === "countdown";
  const phoneOk = app.phone.connected && app.phone.armed && app.phone.engine_running;
  const phoneLabel = !app.phone.connected ? "NOT CONNECTED" : !app.phone.armed ? "NOT ARMED" : !app.phone.engine_running ? "ENGINE STOPPED" : "ARMED";
  const phoneDetail = app.phone.model ? `${phoneLabel} · ${app.phone.model}${app.phone.rtt_ms !== null ? ` · ${app.phone.rtt_ms.toFixed(1)} ms` : ""}` : phoneLabel;
  return {
    connected: true,
    stale,
    connection,
    phase: PHASE_LABEL[app.phase],
    participant: app.participant_id ?? "no participant yet",
    block: {
      label: b.segment ? `${b.segment}${b.attempt && b.attempt > 1 ? ` (attempt ${b.attempt})` : ""}` : "no block",
      state: BLOCK_STATE_LABEL[b.state],
      stateKind: b.state === "aborted" ? "fail" : b.state === "running" ? "ok" : "warn",
      elapsed: b.elapsed_ms !== null ? mmss(b.elapsed_ms) : null,
      running,
      paused: b.state === "paused",
    },
    phone: { label: phoneDetail, state: phoneOk ? "ok" : "fail" },
    mic: app.mic
      ? { peak: dbfsToFraction(app.mic.peak_dbfs), rms: dbfsToFraction(app.mic.rms_dbfs), clipping: app.mic.clipping, text: `peak ${app.mic.peak_dbfs.toFixed(0)} dBFS, rms ${app.mic.rms_dbfs.toFixed(0)} dBFS${app.mic.clipping ? ", CLIPPING" : ""}` }
      : null,
    lines: app.links,
    pulsePending: app.preflight_pending?.preflight_id ?? null,
    notice: app.notice ?? null,
  };
}
