/**
 * The compact operator console, as pure functions of the app status the hub relays (and of what the page has
 * seen so far). Nothing here needs a new field in `AppStatus`: the order group is derived from the participant
 * number by the shared rule and corrected by the modality the "next" line named, and the progress strip is the
 * fixed agenda position plus the segments this page watched end. Pure so it is tested without a browser.
 */
import {
  blocksForOrderGroup,
  calibrationSpec,
  cueOnlySpec,
  firstModality,
  otherModality,
  practiceForOrderGroup,
  type BlockKind,
  type BlockSpec,
  type Modality,
  type OrderGroup,
} from "../shared/blocks";
import type { SegmentId } from "../shared/ids";
import { derivedOrderGroup } from "../shared/plan";
import type { LinkState, LinkStatus } from "../shared/ports";
import type { AppStatus } from "../shared/protocols/operator";
import type { OperatorView } from "./operator-model";

/** Warnings and notes shown under the chips: at most this many lines, the rest are counted. */
export const ALERT_LINES_MAX = 3;

/* ---------- order group and the segment in words ---------- */

/** What this page has seen of the session so far: what it learns from watching the status stream. */
export interface ProgressMemory {
  readonly ended: readonly SegmentId[];
  readonly attempts: Readonly<Partial<Record<SegmentId, number>>>;
  /** The cue modality of the first practice or clap segment, read from the "next" line, else null. */
  readonly first: Modality | null;
  /** The segment that was running in the last status, so a hand-over to something else means it finished. */
  readonly running: SegmentId | null;
}

export const EMPTY_PROGRESS: ProgressMemory = { ended: [], attempts: {}, first: null, running: null };

/** The "next" line names the segment it would start: `start B2 (clap alone, aud)`. */
const NEXT_SEGMENT = /start (PR1|PR2|B2|B3|B4|B5) \([^,)]*, (aud|hap)\)/;
/** In these segments the cue is the participant's FIRST modality; in the others it is the second. */
const FIRST_MODALITY_SEGMENTS: readonly string[] = ["PR1", "B2", "B4"];

export function recordProgress(mem: ProgressMemory, app: AppStatus): ProgressMemory {
  let ended = mem.ended;
  let attempts = mem.attempts;
  let first = mem.first;
  const { segment, attempt, state } = app.block;
  const isRunning = segment !== null && (state === "running" || state === "countdown");
  // A segment that stops running without an "aborted" status for it completed. A failed or stopped one stays on
  // the status as "aborted", so a different segment (or none) showing up means it finished.
  if (mem.running !== null && mem.running !== segment && !ended.includes(mem.running)) ended = [...ended, mem.running];
  const running = isRunning ? segment : null;
  if (segment !== null) {
    if (state === "ended" && !ended.includes(segment)) ended = [...ended, segment];
    if (attempt !== null && attempt > (attempts[segment] ?? 0)) attempts = { ...attempts, [segment]: attempt };
  }
  const nextLine = app.links.find((l) => l.name === "next");
  const m = nextLine ? NEXT_SEGMENT.exec(nextLine.detail) : null;
  if (m) {
    const seen = m[2] as Modality;
    first = FIRST_MODALITY_SEGMENTS.includes(m[1]!) ? seen : otherModality(seen);
  }
  return ended === mem.ended && attempts === mem.attempts && first === mem.first && running === mem.running ? mem : { ended, attempts, first, running };
}

export interface GroupGuess {
  group: OrderGroup;
  /** `rule`: from the participant number. `observed`: from the modality the next line named. */
  source: "rule" | "observed";
}

export function orderGroupFor(participantId: string | null, mem: ProgressMemory): GroupGuess | null {
  if (mem.first !== null) return { group: mem.first === "aud" ? "aud_first" : "hap_first", source: "observed" };
  const m = participantId ? /^P(\d+)$/.exec(participantId) : null;
  const n = m ? Number(m[1]) : 0;
  return n >= 1 ? { group: derivedOrderGroup(n), source: "rule" } : null;
}

const GROUP_WORDS: Record<OrderGroup, string> = { aud_first: "sound first", hap_first: "vibration first" };
const KIND_WORDS: Record<BlockKind, string> = {
  game_alone: "game alone",
  clap_alone: "clap alone",
  combined: "game and clap",
  practice: "practice",
  cue_only: "cue only",
  calibration: "calibration",
};
const MODALITY_WORDS = { aud: "sound", hap: "vibration", both: "sound and vibration" } as const;

function specFor(id: SegmentId, group: OrderGroup | null): BlockSpec | null {
  if (id === "CO_aud") return cueOnlySpec("aud");
  if (id === "CO_hap") return cueOnlySpec("hap");
  if (id === "CAL") return calibrationSpec();
  if (group === null) return null;
  return [...practiceForOrderGroup(group), ...blocksForOrderGroup(group)].find((s) => s.id === id) ?? null;
}

/** "B3, clap alone, vibration": the segment id, what it is and its cue. Just the id when the group is unknown. */
export function segmentWords(id: SegmentId, group: OrderGroup | null): string {
  const spec = specFor(id, group);
  if (!spec) return id;
  return [id, KIND_WORDS[spec.kind], spec.modality && spec.kind !== "calibration" ? MODALITY_WORDS[spec.modality] : null].filter(Boolean).join(", ");
}

export interface Headline {
  participant: string;
  group: string | null;
  groupSource: GroupGuess["source"] | null;
  /** The current segment in words with its attempt, else the phase. */
  segment: string;
  /** The block state and elapsed time, "" when there is nothing to say. */
  state: string;
  stateKind: LinkState;
}

export function deriveHeadline(app: AppStatus | null, view: OperatorView, mem: ProgressMemory): Headline {
  if (!app) return { participant: "no participant yet", group: null, groupSource: null, segment: "No participant yet", state: "", stateKind: "warn" };
  const guess = orderGroupFor(app.participant_id, mem);
  const seg = app.block.segment;
  const idle = app.block.state === "idle";
  return {
    participant: view.participant,
    group: guess ? GROUP_WORDS[guess.group] : null,
    groupSource: guess ? guess.source : null,
    segment: seg ? `${segmentWords(seg, guess?.group ?? null)}${app.block.attempt !== null ? `, attempt ${app.block.attempt}` : ""}` : view.phase,
    state: seg || !idle ? `${view.block.state}${view.block.elapsed ? ` ${view.block.elapsed}` : ""}` : "",
    stateKind: view.block.stateKind,
  };
}

/* ---------- status chips ---------- */

interface ChipRow {
  key: string;
  label: string;
  match: RegExp;
}

/** The rows of the status panel the operator reads at a glance, in the order shown. Names match loosely. */
const CHIP_ROWS: readonly ChipRow[] = [
  { key: "clock", label: "clock", match: /clock/i },
  { key: "logger", label: "logger", match: /logger/i },
  { key: "audio", label: "audio", match: /audio|mic/i },
  { key: "phone", label: "phone", match: /phone|haptic/i },
  { key: "game", label: "game", match: /game/i },
  { key: "webcam", label: "webcam", match: /webcam|head|camera/i },
  { key: "tab", label: "tab", match: /^tab$/i },
  { key: "operator", label: "operator", match: /operator/i },
  { key: "vibration", label: "vibration", match: /vibration/i },
];

export interface Chip {
  key: string;
  label: string;
  state: LinkState;
  detail: string;
}

export function deriveChips(links: readonly LinkStatus[]): Chip[] {
  const out: Chip[] = [];
  for (const row of CHIP_ROWS) {
    const l = links.find((x) => row.match.test(x.name));
    if (l) out.push({ key: row.key, label: row.label, state: l.state, detail: l.detail });
  }
  return out;
}

const hasChip = (name: string): boolean => CHIP_ROWS.some((r) => r.match.test(name));

/* ---------- warnings and notes ---------- */

const RANK: Record<LinkState, number> = { fail: 0, warn: 1, ok: 2 };

export interface Alerts {
  lines: LinkStatus[];
  /** How many more there were than fit. */
  more: number;
}

/** Non-ok lines that have no chip of their own (next, message, notes, the hub link, a stale status), worst first. */
export function deriveAlerts(app: AppStatus | null, view: OperatorView): Alerts {
  const all: LinkStatus[] = [];
  if (view.stale) all.push({ name: "status", state: "warn", detail: "stale: the participant tab stopped sending" });
  if (view.connection.state !== "ok") all.push({ name: view.connection.name, state: view.connection.state, detail: view.connection.detail });
  // A next line in the warn state only says what the app is waiting for: it is the Next button's caption, not a warning.
  for (const l of view.lines) if (l.state !== "ok" && !hasChip(l.name) && !(l.name === "next" && l.state === "warn")) all.push(l);
  if (app && view.notice !== null && !view.lines.some((l) => l.detail === view.notice)) all.push({ name: "message", state: "warn", detail: view.notice });
  const sorted = all.map((l, i) => ({ l, i })).sort((a, b) => RANK[a.l.state] - RANK[b.l.state] || a.i - b.i).map((x) => x.l);
  return { lines: sorted.slice(0, ALERT_LINES_MAX), more: Math.max(0, sorted.length - ALERT_LINES_MAX) };
}

/* ---------- commands ---------- */

export interface NextCommand {
  label: string;
  /** The conductor says next is not ready: the press would be refused. The button stays pressable. */
  blocked: boolean;
}

/** The button text from the existing "next" line: "press next to start B4 (...)" becomes "Next: start B4 (...)". */
export function nextCommand(links: readonly LinkStatus[]): NextCommand {
  const l = links.find((x) => x.name === "next");
  if (!l) return { label: "Next", blocked: false };
  if (l.state === "ok") {
    const m = /^press next to (.+)$/.exec(l.detail);
    return { label: m ? `Next: ${m[1]}` : "Next", blocked: false };
  }
  const m = l.state === "fail" ? /^cannot (.+?): /.exec(l.detail) : null;
  return { label: m ? `Next: ${m[1]}` : "Next", blocked: l.state === "fail" };
}

/** What the app is waiting for when Next has nothing to do yet (a form to answer), else null. */
export function nextWaiting(links: readonly LinkStatus[]): string | null {
  const l = links.find((x) => x.name === "next");
  return l && l.state === "warn" ? l.detail : null;
}

export interface Commands {
  next: boolean;
  nextEnabled: boolean;
  pause: "pause" | "resume" | null;
  redo: boolean;
  pulse: boolean;
  /** "Felt it" and "Did not feel it": a pulse is waiting for the answer. */
  felt: boolean;
  /** The abort button's label (two taps), null when there is nothing to abort. */
  abort: "Abort block" | "End session" | null;
}

/** Which commands apply to the current state. Every command stays reachable in some state. */
export function deriveCommands(app: AppStatus | null, view: OperatorView): Commands {
  if (!app || !view.connected) return { next: true, nextEnabled: false, pause: null, redo: false, pulse: false, felt: false, abort: null };
  const running = view.block.running;
  const s = app.block.state;
  if (app.phase === "done") return { next: false, nextEnabled: false, pause: null, redo: false, pulse: false, felt: false, abort: null };
  return {
    next: !running,
    nextEnabled: true,
    pause: view.block.paused ? "resume" : "pause",
    redo: !running && (s === "ended" || s === "aborted" || app.phase === "preflight"),
    pulse: !running && (app.phase === "setup" || app.phase === "preflight"),
    felt: view.pulsePending !== null,
    abort: running ? "Abort block" : "End session",
  };
}

/* ---------- progress strip ---------- */

/** Setup comes first (the cue-only segments), then practice and the five blocks. */
export const PROGRESS_IDS: readonly SegmentId[] = ["CO_aud", "CO_hap", "PR1", "PR2", "B1", "B2", "B3", "B4", "B5"];
/** The measured part of the session, in agenda order. */
const AGENDA_IDS: readonly SegmentId[] = ["PR1", "PR2", "B1", "B2", "B3", "B4", "B5"];

/** `next`: the segment the app has lined up (state ready) but not started. */
export type ProgressState = "done" | "current" | "next" | "stopped" | "pending";

export interface ProgressChip {
  id: SegmentId;
  state: ProgressState;
  /** Attempts the page has seen for this segment, 0 when it did not watch it. */
  attempts: number;
}

export function deriveProgress(app: AppStatus | null, mem: ProgressMemory): ProgressChip[] {
  const seg = app?.block.segment ?? null;
  const state = app?.block.state ?? "idle";
  const phase = app?.phase ?? null;
  const curIdx = seg ? AGENDA_IDS.indexOf(seg) : -1;
  const inAgenda = phase !== null && phase !== "setup" && phase !== "preflight";
  return PROGRESS_IDS.map((id): ProgressChip => {
    const attempts = Math.max(mem.attempts[id] ?? 0, seg === id ? (app?.block.attempt ?? 0) : 0);
    let st: ProgressState = "pending";
    if (seg === id) st = state === "ended" ? "done" : state === "aborted" ? "stopped" : state === "running" || state === "countdown" ? "current" : "next";
    else if (mem.ended.includes(id)) st = "done";
    else if (AGENDA_IDS.includes(id)) {
      if (phase === "end_form" || phase === "done") st = "done";
      else if (inAgenda && curIdx > AGENDA_IDS.indexOf(id)) st = "done";
    }
    return { id, state: st, attempts };
  });
}
