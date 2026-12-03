/**
 * Link status for the operator and the setup screen: one line per port, each saying where the port came from
 * (real, or a fake and why), plus the tab's view of the phone built from the phone events that pass through it.
 * Rule: a FAKE port is never green. It is at best amber, so a session never looks fully healthy on stand-ins.
 */
import type { EventDraft } from "../../shared/events";
import type { PhoneStatus } from "../../shared/protocols/operator";
import type { LinkState, LinkStatus, Ports } from "../../shared/ports";

export type PortKey = "clock" | "logger" | "audio" | "haptic" | "game" | "head";
export const PORT_KEYS: readonly PortKey[] = ["clock", "logger", "audio", "haptic", "game", "head"];

/** Words for the operator: the port keys are code names, these are what people say. */
export const PORT_LABELS: Record<PortKey, string> = {
  clock: "clock",
  logger: "logger",
  audio: "audio and mic",
  haptic: "phone",
  game: "game",
  head: "webcam and head tracker",
};

export interface LinkSource {
  kind: "real" | "fake";
  /** Why it is this one: "default", "asked for with ?fake=haptic", "no real implementation found", "real one failed: ...". */
  why: string;
}
export type LinkSources = Record<PortKey, LinkSource>;

const RANK: Record<LinkState, number> = { ok: 0, warn: 1, fail: 2 };
export const worst = (states: readonly LinkState[]): LinkState => states.reduce<LinkState>((w, s) => (RANK[s] > RANK[w] ? s : w), "ok");

/** One line for a port: its own status, a fake capped at amber, and the source spelled out for a fake. */
export function describeLink(key: PortKey, status: LinkStatus, source: LinkSource): LinkStatus {
  const detail = source.kind === "fake" ? `${status.detail} [FAKE: ${source.why}]` : status.detail;
  const state: LinkState = source.kind === "fake" && status.state === "ok" ? "warn" : status.state;
  return { name: status.name || PORT_LABELS[key], state, detail };
}

/** `status()` is documented as never throwing; a port that breaks the rule shows up as a red line, not a blank page. */
function safeStatus(key: PortKey, ports: Ports): LinkStatus {
  try {
    return ports[key].status();
  } catch (e) {
    return { name: PORT_LABELS[key], state: "fail", detail: `status() threw: ${e instanceof Error ? e.message : String(e)}` };
  }
}

export function linkRows(ports: Ports, sources: LinkSources): LinkStatus[] {
  return PORT_KEYS.map((k) => describeLink(k, safeStatus(k, ports), sources[k]));
}

/** The raw state of one port, for readiness checks (a fake that reports ok is ready, whatever its colour). */
export function rawState(ports: Ports, key: PortKey): LinkStatus {
  return safeStatus(key, ports);
}

/* ---------- the phone, as the tab sees it ---------- */

export class PhoneTracker {
  private connected = false;
  private armed = false;
  private model: string | null = null;
  private os: string | null = null;
  private rtt: number | null = null;
  private lostWhy: string | null = null;

  /** Feed every event the haptic port emits. */
  observe(d: EventDraft): void {
    if (d.src !== "phone") return;
    switch (d.ev) {
      case "phone_connected":
        this.connected = true;
        this.lostWhy = null;
        this.model = d.d.model;
        this.os = d.d.os;
        return;
      case "phone_armed":
        this.armed = d.d.armed;
        return;
      case "clock_sync":
        this.rtt = d.d.rtt_ms;
        return;
      case "engine_stopped":
        this.lostWhy = `engine stopped: ${d.d.reason}`;
        return;
      case "phone_lost":
        this.connected = false;
        this.armed = false;
        this.lostWhy = "phone lost";
        return;
      default:
        return;
    }
  }

  get modelName(): string | null {
    return this.model;
  }
  get osName(): string | null {
    return this.os;
  }
  get lostReason(): string | null {
    return this.lostWhy;
  }

  status(engineRunning: boolean): PhoneStatus {
    return {
      connected: this.connected,
      armed: this.armed,
      engine_running: engineRunning,
      model: this.model,
      last_heartbeat_age_ms: null,
      rtt_ms: this.rtt,
    };
  }
}
