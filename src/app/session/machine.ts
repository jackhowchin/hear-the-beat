/**
 * The session state machine. PURE: `step(state, action)` returns the next state and a list of effects for the
 * conductor to carry out, or a rejection with a reason in plain words. No clock, no ports, no I/O.
 *
 *   login -> setup -> preflight -> instructions -> [break -> segment]... -> forms -> done
 *
 * Setup holds head neutral calibration, the vibration check ("can you feel this?") and the setup-time segments
 * (optional CAL, then CO_aud and CO_hap). The measured part is the agenda from `buildAgenda`: PR1, PR2, B1 to B5,
 * a form after each combined block and the end form.
 *
 * Rules from docs/contracts.md that live here:
 *  - `pause` between segments holds; inside a block it ends the block (`block_abort`, reason "pause").
 *  - `redo` starts the last ended segment again as attempt + 1. A segment never overwrites an earlier attempt.
 *  - Resume ("resume P07 at block N") reads `segments_seen`, never overwrites, and continues at attempt + 1.
 *  - A haptic segment cannot start until the operator confirmed "can you feel this?".
 */
import { DEFAULT_CONFIG, type Config } from "../../shared/config";
import type { BlockSpec } from "../../shared/blocks";
import type { Attempt, SegmentId } from "../../shared/ids";
import type { SegmentSeen } from "../../shared/protocols/logger";
import type { OperatorCommand, SessionPhase } from "../../shared/protocols/operator";
import type { FormKind } from "../../shared/forms";
import type { PlanOverrideRequest, SessionPlan } from "../../shared/plan";
import {
  buildAgenda,
  isPracticeSegment,
  isSetupSegment,
  needsHaptic,
  setupSegmentSpec,
  setupSteps,
  type AgendaStep,
  type SetupStepId,
} from "./agenda";
import { checkForm, cleanAnswers, type Answers } from "./form-model";
import { PlanError, overrideNoteText, planSession } from "./planner";

export type StateName =
  | "login"
  | "setup"
  | "preflight"
  | "instructions"
  | "break"
  | "block_running"
  | "post_block_form"
  | "end_form"
  | "done";

export type { SegmentSeen };

export interface AttemptRecord {
  attempt: Attempt;
  completed: boolean;
}
export type Ledger = Readonly<Partial<Record<SegmentId, readonly AttemptRecord[]>>>;

export interface RunningSegment {
  spec: BlockSpec;
  attempt: Attempt;
  /** An abort or pause was requested; waiting for the conductor to report `segment_ended`. */
  aborting: boolean;
  /** Where the session goes when it ends: back to setup (CAL, CO_*) or on along the agenda. */
  returnTo: "setup" | "agenda";
}

export interface EndedSegment {
  spec: BlockSpec;
  attempt: Attempt;
  completed: boolean;
  reason: string | null;
}

export interface SessionState {
  name: StateName;
  /** Held between segments by the operator's `pause`. */
  paused: boolean;
  plan: SessionPlan | null;
  includeCalibration: boolean;
  agenda: readonly AgendaStep[];
  /** Index of the current agenda step. In `break` after an abort it points at the segment to retry. */
  cursor: number;
  setupDone: readonly SetupStepId[];
  /** A setup action in flight (head neutral, the vibration pulse). */
  busy: "head_neutral" | "vibration" | null;
  vibration: { confirmed: boolean; pending: number | null };
  ledger: Ledger;
  current: RunningSegment | null;
  lastEnded: EndedSegment | null;
  /** Agenda index of the `break` step to resume at, set by a resume login. */
  resumeCursor: number | null;
  endedAs: "completed" | "aborted" | null;
}

export type Action =
  | {
      type: "open_participant";
      participant_no: number;
      override?: PlanOverrideRequest;
      include_calibration?: boolean;
      /** From `session_opened` on a resume login (empty or absent on a fresh one). */
      segments_seen?: readonly SegmentSeen[];
      /** Resume at this segment (e.g. "B3"). Absent means a fresh session unless `resume` is true. */
      resume?: boolean;
      resume_at?: SegmentId;
      force_resume?: boolean;
    }
  | { type: "cmd"; cmd: OperatorCommand; blockers?: readonly string[] }
  | { type: "step_done"; step: "head_neutral" }
  | { type: "step_failed"; step: "head_neutral" | "vibration"; reason: string }
  | { type: "pulse_sent"; preflight_id: number }
  | { type: "vibration_answer"; preflight_id: number; felt: boolean }
  | { type: "segment_ended"; completed: boolean; reason: string | null }
  | { type: "form_submitted"; form: Exclude<FormKind, "demographics">; answers: Record<string, unknown> };

export type Effect =
  | { type: "plan_ready"; plan: SessionPlan }
  | { type: "start_segment"; spec: BlockSpec; attempt: Attempt; seed: number | null }
  | { type: "abort_segment"; reason: string }
  | { type: "run_setup_step"; step: "head_neutral" | "vibration_pulse" }
  | { type: "log_command"; cmd: OperatorCommand }
  | { type: "log_ui"; ev: "break_start" | "break_end" }
  | { type: "log_note"; text: string }
  | { type: "log_preflight_answer"; preflight_id: number; felt: boolean }
  | { type: "save_form"; form: Exclude<FormKind, "demographics">; segment: SegmentId | null; attempt: Attempt | null; answers: Answers }
  | { type: "session_end"; reason: "completed" | "aborted" };

export interface StepResult {
  state: SessionState;
  effects: Effect[];
  /** Set when the action was refused. The state is then unchanged and `effects` is empty. */
  rejected: string | null;
}

export function initialState(): SessionState {
  return {
    name: "login",
    paused: false,
    plan: null,
    includeCalibration: false,
    agenda: [],
    cursor: 0,
    setupDone: [],
    busy: null,
    vibration: { confirmed: false, pending: null },
    ledger: {},
    current: null,
    lastEnded: null,
    resumeCursor: null,
    endedAs: null,
  };
}

/* ---------- ledger helpers ---------- */

export function ledgerFromSeen(seen: readonly SegmentSeen[] | undefined): Ledger {
  const out: Partial<Record<SegmentId, AttemptRecord[]>> = {};
  for (const s of seen ?? []) (out[s.segment] ??= []).push({ attempt: s.attempt, completed: s.completed });
  return out;
}

/** The attempt a new start of `segment` gets: one above the highest on record, so nothing is overwritten. */
export function nextAttempt(ledger: Ledger, segment: SegmentId): Attempt {
  const rows = ledger[segment] ?? [];
  return rows.reduce((m, r) => Math.max(m, r.attempt), 0) + 1;
}

export const hasCompleted = (ledger: Ledger, segment: SegmentId): boolean => (ledger[segment] ?? []).some((r) => r.completed);

function withAttempt(ledger: Ledger, segment: SegmentId, attempt: Attempt): Ledger {
  return { ...ledger, [segment]: [...(ledger[segment] ?? []), { attempt, completed: false }] };
}

function withCompleted(ledger: Ledger, segment: SegmentId, attempt: Attempt, completed: boolean): Ledger {
  return { ...ledger, [segment]: (ledger[segment] ?? []).map((r) => (r.attempt === attempt ? { ...r, completed } : r)) };
}

/* ---------- derived views ---------- */

export function phaseOf(s: SessionState): SessionPhase {
  switch (s.name) {
    case "login":
    case "setup":
      return "setup";
    case "preflight":
      return "preflight";
    case "instructions":
      return "instructions";
    case "end_form":
      return "end_form";
    case "done":
      return "done";
    case "break":
    case "block_running":
    case "post_block_form": {
      if (s.current && s.current.returnTo === "setup") return "setup";
      const seg = s.current?.spec.id ?? s.lastEnded?.spec.id ?? segmentAtCursor(s)?.id ?? null;
      return seg !== null && isPracticeSegment(seg) ? "practice" : "blocks";
    }
  }
}

function segmentAtCursor(s: SessionState): BlockSpec | null {
  const step = s.agenda[s.cursor];
  return step?.kind === "segment" ? step.spec : null;
}

/** The segment that `next` would start from `break`, or null. */
function breakTarget(s: SessionState): { index: number; spec: BlockSpec } | null {
  const step = s.agenda[s.cursor];
  if (!step) return null;
  if (step.kind === "segment") return { index: s.cursor, spec: step.spec };
  if (step.kind === "break") {
    const nxt = s.agenda[s.cursor + 1];
    if (nxt?.kind === "segment") return { index: s.cursor + 1, spec: nxt.spec };
  }
  return null;
}

/** The segment that `next` would start from the instructions or a break, or null. For the "up next" screen. */
export function upcomingSegment(s: SessionState): BlockSpec | null {
  if (s.name === "instructions") {
    const step = s.agenda[s.cursor + 1];
    return step?.kind === "segment" ? step.spec : null;
  }
  if (s.name === "break") return breakTarget(s)?.spec ?? null;
  return null;
}

function firstPendingSetup(s: SessionState): SetupStepId | null {
  return setupSteps(s.includeCalibration).find((id) => !s.setupDone.includes(id)) ?? null;
}

export type Target =
  | { kind: "setup_step"; step: SetupStepId }
  | { kind: "segment"; spec: BlockSpec }
  | { kind: "state"; to: StateName }
  | { kind: "none"; why: string };

/**
 * What the operator command `next` or `redo` would act on, so the conductor can check readiness (links, phone)
 * BEFORE dispatching and pass the blockers in. The machine still decides whether the command is allowed.
 */
export function peekCmd(s: SessionState, cmd: "next" | "redo" | "preflight"): Target {
  if (s.paused) return { kind: "none", why: "paused: press resume" };
  if (s.busy) return { kind: "none", why: `working on ${s.busy === "head_neutral" ? "head calibration" : "the vibration pulse"}` };
  if (cmd === "preflight") {
    return s.name === "setup" || s.name === "preflight" ? { kind: "setup_step", step: "vibration" } : { kind: "none", why: "the vibration pulse is only for setup and the preflight check" };
  }
  switch (s.name) {
    case "login":
      return { kind: "none", why: "enter a participant on the participant screen first" };
    case "setup": {
      if (cmd === "redo") {
        if (s.vibration.pending !== null) return { kind: "setup_step", step: "vibration" };
        if (s.lastEnded && isSetupSegment(s.lastEnded.spec.id)) return { kind: "segment", spec: s.lastEnded.spec };
        return { kind: "none", why: "nothing to redo in setup" };
      }
      const pending = firstPendingSetup(s);
      if (pending === null) return { kind: "state", to: "preflight" };
      const spec = setupSegmentSpec(pending);
      return spec ? { kind: "segment", spec } : { kind: "setup_step", step: pending };
    }
    case "preflight":
      return cmd === "redo" ? { kind: "setup_step", step: "vibration" } : { kind: "state", to: s.resumeCursor !== null ? "break" : "instructions" };
    case "instructions": {
      if (cmd === "redo") return { kind: "none", why: "nothing to redo yet" };
      const step = s.agenda[s.cursor + 1];
      return step?.kind === "segment" ? { kind: "segment", spec: step.spec } : { kind: "none", why: "no segment after the instructions" };
    }
    case "break": {
      if (cmd === "redo") {
        const le = s.lastEnded;
        return le && !isSetupSegment(le.spec.id) ? { kind: "segment", spec: le.spec } : { kind: "none", why: "no segment to redo" };
      }
      const t = breakTarget(s);
      return t ? { kind: "segment", spec: t.spec } : { kind: "none", why: "no segment is waiting" };
    }
    case "block_running":
      return { kind: "none", why: "a block is running: abort it to stop" };
    case "post_block_form":
    case "end_form":
      return { kind: "none", why: "waiting for the participant's answers" };
    case "done":
      return { kind: "none", why: "the session is finished" };
  }
}

/** Plain-words label for a target, for the operator's "next:" line. */
export function describeTarget(t: Target): string {
  switch (t.kind) {
    case "setup_step":
      return t.step === "head_neutral" ? "calibrate the head neutral" : t.step === "vibration" ? "pulse the phone (can you feel this?)" : t.step;
    case "segment":
      return `start ${t.spec.id}${t.spec.modality ? ` (${t.spec.kind.replace("_", " ")}, ${t.spec.modality})` : ` (${t.spec.kind.replace("_", " ")})`}`;
    case "state":
      return t.to === "preflight" ? "go to the preflight check" : t.to === "instructions" ? "show the instructions" : t.to === "break" ? "resume at the chosen block" : t.to;
    case "none":
      return t.why;
  }
}

/* ---------- the transition function ---------- */

const reject = (state: SessionState, reason: string): StepResult => ({ state, effects: [], rejected: reason });
const ok = (state: SessionState, effects: Effect[] = []): StepResult => ({ state, effects, rejected: null });

function seedFor(plan: SessionPlan, spec: BlockSpec): number | null {
  if (!spec.hasGame) return null;
  return isPracticeSegment(spec.id) ? plan.seeds.practice : plan.seeds.main;
}

function begin(s: SessionState, spec: BlockSpec, returnTo: "setup" | "agenda", cursor: number, effects: Effect[]): StepResult {
  if (needsHaptic(spec) && !s.vibration.confirmed) return reject(s, 'the vibration check is not confirmed: pulse the phone and answer "can you feel this?"');
  const attempt = nextAttempt(s.ledger, spec.id);
  const next: SessionState = {
    ...s,
    name: "block_running",
    cursor,
    ledger: withAttempt(s.ledger, spec.id, attempt),
    current: { spec, attempt, aborting: false, returnTo },
  };
  return ok(next, [...effects, { type: "start_segment", spec, attempt, seed: seedFor(s.plan!, spec) }]);
}

function openParticipant(s: SessionState, a: Extract<Action, { type: "open_participant" }>, cfg: Config): StepResult {
  if (s.name !== "login") return reject(s, "a participant is already open");
  let plan: SessionPlan;
  try {
    plan = planSession({ participant_no: a.participant_no, override: a.override }, cfg);
  } catch (e) {
    if (e instanceof PlanError || e instanceof RangeError) return reject(s, e.message);
    throw e;
  }
  const includeCalibration = a.include_calibration === true;
  const ledger = ledgerFromSeen(a.segments_seen);
  const agenda = buildAgenda(plan, cfg);
  const setupDone: SetupStepId[] = [];
  for (const id of ["CAL", "CO_aud", "CO_hap"] as const) {
    if ((id !== "CAL" || includeCalibration) && hasCompleted(ledger, id)) setupDone.push(id);
  }
  const effects: Effect[] = [{ type: "plan_ready", plan }];
  if (plan.override) effects.push({ type: "log_note", text: overrideNoteText(plan.override) });

  let resumeCursor: number | null = null;
  if (a.resume) {
    const segmentIdx = agenda.flatMap((st, i) => (st.kind === "segment" ? [{ i, id: st.spec.id }] : []));
    const lastForm = agenda.length - 1;
    let targetIdx: number;
    let label: string;
    if (a.resume_at !== undefined) {
      const hit = segmentIdx.find((x) => x.id === a.resume_at);
      if (!hit) return reject(s, `cannot resume at ${String(a.resume_at)}: it is not a block of this session`);
      targetIdx = hit.i;
      label = hit.id;
    } else {
      const firstOpen = segmentIdx.find((x) => !hasCompleted(ledger, x.id));
      targetIdx = firstOpen ? firstOpen.i : lastForm;
      label = firstOpen ? firstOpen.id : "the end form";
    }
    const earlier = segmentIdx.filter((x) => x.i < targetIdx && !hasCompleted(ledger, x.id));
    if (earlier.length > 0 && !a.force_resume) {
      return reject(s, `cannot resume at ${label}: ${earlier.map((x) => x.id).join(", ")} has no completed attempt on disk (force the resume to override)`);
    }
    if (targetIdx > 0) {
      // `break` step before the target; for the end form the cursor goes straight to it.
      resumeCursor = agenda[targetIdx]?.kind === "form" ? targetIdx : targetIdx - 1;
      effects.push({
        type: "log_note",
        text: `resumed ${plan.participant_id} at ${label}${earlier.length > 0 ? ` (forced, ${earlier.map((x) => x.id).join(", ")} not complete on disk)` : ""}`,
      });
    }
  }

  return ok(
    {
      ...s,
      name: "setup",
      plan,
      includeCalibration,
      agenda,
      cursor: 0,
      setupDone,
      ledger,
      resumeCursor,
    },
    effects,
  );
}

function enterStep(s: SessionState, index: number, effects: Effect[]): StepResult {
  const step = s.agenda[index];
  if (!step) {
    return ok({ ...s, name: "done", cursor: index, endedAs: "completed", current: null }, [...effects, { type: "session_end", reason: "completed" }]);
  }
  switch (step.kind) {
    case "break":
      return ok({ ...s, name: "break", cursor: index, current: null }, [...effects, { type: "log_ui", ev: "break_start" }]);
    case "form":
      return ok({ ...s, name: step.form === "end" ? "end_form" : "post_block_form", cursor: index, current: null }, effects);
    case "instructions":
      return ok({ ...s, name: "instructions", cursor: index, current: null }, effects);
    case "segment":
      return begin(s, step.spec, "agenda", index, effects);
  }
}

function onCommand(s: SessionState, cmd: OperatorCommand, blockers: readonly string[]): StepResult {
  const logged: Effect = { type: "log_command", cmd };
  const withLog = (r: StepResult): StepResult => (r.rejected ? r : { ...r, effects: [logged, ...r.effects] });

  if (cmd === "pause") {
    if (s.name === "block_running") {
      if (!s.current || s.current.aborting) return reject(s, "the block is already stopping");
      return withLog(ok({ ...s, current: { ...s.current, aborting: true } }, [{ type: "abort_segment", reason: "pause" }]));
    }
    if (s.paused) return reject(s, "already paused");
    if (s.name === "login" || s.name === "done" || s.name === "post_block_form" || s.name === "end_form") return reject(s, "pause is only for between segments");
    return withLog(ok({ ...s, paused: true }));
  }
  if (cmd === "resume") {
    if (!s.paused) return reject(s, "nothing is paused");
    return withLog(ok({ ...s, paused: false }));
  }
  if (cmd === "abort") {
    if (s.name === "block_running") {
      if (!s.current || s.current.aborting) return reject(s, "the block is already stopping");
      return withLog(ok({ ...s, current: { ...s.current, aborting: true } }, [{ type: "abort_segment", reason: "abort" }]));
    }
    if (s.name === "login" || s.name === "done") return reject(s, "no session to abort");
    return withLog(ok({ ...s, name: "done", endedAs: "aborted", paused: false }, [{ type: "session_end", reason: "aborted" }]));
  }

  // next, redo and preflight (the pulse on demand: setup and the preflight check only)
  if (s.name === "block_running") return reject(s, s.current?.aborting ? "the block is stopping" : "a block is running: abort it to stop");
  if (s.paused) return reject(s, "paused: press resume first");
  if (s.busy) return reject(s, `still working on ${s.busy === "head_neutral" ? "head calibration" : "the vibration pulse"}`);
  const target = peekCmd(s, cmd);
  if (target.kind === "none") return reject(s, target.why);
  if (blockers.length > 0) return reject(s, blockers.join("; "));
  if (cmd === "preflight") return withLog(ok({ ...s, busy: "vibration", vibration: { confirmed: false, pending: null } }, [{ type: "run_setup_step", step: "vibration_pulse" }]));

  switch (s.name) {
    case "setup": {
      if (target.kind === "setup_step") {
        if (target.step === "head_neutral") return withLog(ok({ ...s, busy: "head_neutral" }, [{ type: "run_setup_step", step: "head_neutral" }]));
        // vibration: a new pulse needs a new answer
        if (s.vibration.pending !== null && cmd === "next") return reject(s, 'answer "can you feel this?" for the last pulse (or redo to pulse again)');
        return withLog(ok({ ...s, busy: "vibration", vibration: { confirmed: false, pending: null } }, [{ type: "run_setup_step", step: "vibration_pulse" }]));
      }
      if (target.kind === "segment") {
        const started = begin(s, target.spec, "setup", s.cursor, []);
        return withLog(started.rejected ? started : { ...started, state: { ...started.state, lastEnded: null } });
      }
      return withLog(ok({ ...s, name: "preflight", lastEnded: null }));
    }
    case "preflight": {
      if (cmd === "redo") return withLog(ok({ ...s, busy: "vibration", vibration: { confirmed: false, pending: null } }, [{ type: "run_setup_step", step: "vibration_pulse" }]));
      if (!s.vibration.confirmed) return reject(s, 'the vibration check is not confirmed: pulse the phone (redo) and answer "can you feel this?"');
      if (s.resumeCursor !== null) return withLog(enterStep(s, s.resumeCursor, []));
      return withLog(ok({ ...s, name: "instructions", cursor: 0 }));
    }
    case "instructions":
      return withLog(enterStep(s, s.cursor + 1, []));
    case "break": {
      if (target.kind !== "segment") return reject(s, "no segment is waiting");
      const index = s.agenda.findIndex((st) => st.kind === "segment" && st.spec.id === target.spec.id);
      return withLog(begin(s, target.spec, "agenda", index, [{ type: "log_ui", ev: "break_end" }]));
    }
    default:
      return reject(s, "not available now");
  }
}

function onSegmentEnded(s: SessionState, completed: boolean, reason: string | null): StepResult {
  const cur = s.current;
  if (s.name !== "block_running" || !cur) return reject(s, "no segment is running");
  const ledger = withCompleted(s.ledger, cur.spec.id, cur.attempt, completed);
  const lastEnded: EndedSegment = { spec: cur.spec, attempt: cur.attempt, completed, reason };
  const base: SessionState = { ...s, ledger, lastEnded, current: null };
  if (cur.returnTo === "setup") {
    const setupDone = completed && !s.setupDone.includes(cur.spec.id as SetupStepId) ? [...s.setupDone, cur.spec.id as SetupStepId] : s.setupDone;
    return ok({ ...base, name: "setup", setupDone });
  }
  if (!completed) return ok({ ...base, name: "break" }, [{ type: "log_ui", ev: "break_start" }]);
  return enterStep(base, s.cursor + 1, []);
}

function onForm(s: SessionState, a: Extract<Action, { type: "form_submitted" }>): StepResult {
  const wanted = s.name === "post_block_form" ? "post_block" : s.name === "end_form" ? "end" : null;
  if (wanted === null) return reject(s, "no form is open");
  if (a.form !== wanted) return reject(s, `the open form is ${wanted}, not ${a.form}`);
  const open = s.agenda[s.cursor];
  const blockKind = open?.kind === "form" ? open.blockKind : undefined;
  const check = checkForm(a.form, a.answers, blockKind);
  if (!check.ok) {
    const parts = [...check.missing.map((k) => `${k} is missing`), ...check.invalid.map((k) => `${k} is out of range`)];
    return reject(s, parts.join("; "));
  }
  const step = s.agenda[s.cursor];
  const segment = step?.kind === "form" ? step.after : null;
  const attempt = a.form === "post_block" ? (s.lastEnded?.attempt ?? null) : null;
  const save: Effect = { type: "save_form", form: a.form, segment, attempt, answers: cleanAnswers(a.form, a.answers, blockKind) };
  return enterStep(s, s.cursor + 1, [save]);
}

/** The transition function. Pure: same state and action, same result. */
export function step(state: SessionState, action: Action, cfg: Config = DEFAULT_CONFIG): StepResult {
  switch (action.type) {
    case "open_participant":
      return openParticipant(state, action, cfg);
    case "cmd":
      return onCommand(state, action.cmd, action.blockers ?? []);
    case "step_done": {
      if (state.busy !== "head_neutral") return reject(state, "no head calibration is running");
      return ok({ ...state, busy: null, setupDone: state.setupDone.includes("head_neutral") ? state.setupDone : [...state.setupDone, "head_neutral"] });
    }
    case "step_failed": {
      const key = action.step === "head_neutral" ? "head_neutral" : "vibration";
      if (state.busy !== key) return reject(state, `${action.step} was not running`);
      return ok({ ...state, busy: null }, [{ type: "log_note", text: `setup step ${action.step} failed: ${action.reason}` }]);
    }
    case "pulse_sent": {
      if (state.busy !== "vibration") return reject(state, "no vibration pulse was requested");
      return ok({ ...state, busy: null, vibration: { confirmed: false, pending: action.preflight_id } });
    }
    case "vibration_answer": {
      if (state.vibration.pending === null) return reject(state, "no vibration pulse is waiting for an answer");
      if (action.preflight_id !== 0 && action.preflight_id !== state.vibration.pending) return reject(state, "that answer belongs to an older pulse");
      const id = state.vibration.pending;
      const log: Effect = { type: "log_preflight_answer", preflight_id: id, felt: action.felt };
      if (!action.felt) return ok({ ...state, vibration: { confirmed: false, pending: null } }, [log]);
      const setupDone = state.setupDone.includes("vibration") ? state.setupDone : [...state.setupDone, "vibration" as const];
      return ok({ ...state, vibration: { confirmed: true, pending: null }, setupDone }, [log]);
    }
    case "segment_ended":
      return onSegmentEnded(state, action.completed, action.reason);
    case "form_submitted":
      return onForm(state, action);
  }
}

/** Replay a list of actions, for tests and the dry run. Stops nowhere: rejections are collected, not thrown. */
export function replay(actions: readonly Action[], cfg: Config = DEFAULT_CONFIG, from: SessionState = initialState()): { state: SessionState; effects: Effect[]; rejections: string[] } {
  let state = from;
  const effects: Effect[] = [];
  const rejections: string[] = [];
  for (const a of actions) {
    const r = step(state, a, cfg);
    if (r.rejected) rejections.push(r.rejected);
    else {
      state = r.state;
      effects.push(...r.effects);
    }
  }
  return { state, effects, rejections };
}
