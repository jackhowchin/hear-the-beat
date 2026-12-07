/**
 * The session conductor: carries out what the pure state machine decides. It owns no rules of its own. It takes
 * the `Ports`, wires their events to the logger, turns machine effects into port calls (start a segment, run
 * head calibration, pulse the phone, save a form), checks readiness BEFORE a command so a refusal says which
 * link is not ready and why, and builds the status the operator page and the setup screen show.
 *
 * Nothing here constructs a real or fake port: the composition root (`compose.ts`) hands them in.
 */
import { DEFAULT_CONFIG, type Config } from "../../shared/config";
import type { BlockSpec } from "../../shared/blocks";
import type { EventDraft } from "../../shared/events";
import type { Attempt, RunId, SegmentId } from "../../shared/ids";
import { formatSessionStamp, isParticipantId } from "../../shared/paths";
import type { BlockFormKind, FormKind } from "../../shared/forms";
import type { PlanOverrideRequest, SessionPlan } from "../../shared/plan";
import type { AppStatus, BlockState, BlockStatus, OperatorCommand, RelayedOperatorMsg } from "../../shared/protocols/operator";
import type { AudioInfo, LinkStatus, Ports, TimerHandle, Unsubscribe } from "../../shared/ports";
import type { MasterMs } from "../../shared/time";
import { isSetupSegment, needsHaptic, setupSteps, type SetupStepId } from "./agenda";
import { runSegment, type FlowHandle, type FlowResult, type FlowSnapshot } from "./block-flow";
import {
  describeTarget,
  initialState,
  nextAttempt,
  peekCmd,
  phaseOf,
  step,
  upcomingSegment,
  type Action,
  type Effect,
  type SegmentSeen,
  type SessionState,
  type StateName,
  type StepResult,
  type Target,
} from "./machine";
import type { AppOperatorTransport } from "./operator-transport";
import { planSession } from "./planner";
import { CalibrationBook } from "./calibration-book";
import { buildSessionRecord, type SessionEnv } from "./session-record";
import { runSetupSegment } from "./setup-segments";
import { PORT_LABELS, PhoneTracker, linkRows, rawState, type LinkSources, type PortKey } from "./status";

export interface LoginRequest {
  participant_id: string;
  resume?: boolean;
  resume_at?: SegmentId;
  force_resume?: boolean;
  include_calibration?: boolean;
  override?: PlanOverrideRequest;
}

export type LoginResult = { ok: true } | { ok: false; error: string };

export interface ConductorOptions {
  ports: Ports;
  sources: LinkSources;
  env: SessionEnv;
  cfg?: Config;
  operator?: AppOperatorTransport;
  /** Extra link lines owned by the page (for example whether this tab is visible). A line in `fail` blocks the next segment. */
  extraLinks?: () => LinkStatus[];
  /** Called once after login wired the port events (the fake phone connects here, like a real phone attaching to the hub). */
  afterLogin?: () => void;
  /** Wire head tilt keys to `game.input`. True unless both are real (a real tracker already dispatches a real keydown). */
  wireHeadToGame?: boolean;
  /** Folder stamp, injectable for tests. */
  stamp?: () => string;
  iso?: () => string;
}

/** Everything the participant screens and the setup screen are built from. Never carries the mic level. */
export interface ConductorSnapshot {
  state: StateName;
  paused: boolean;
  busy: "head_neutral" | "vibration" | null;
  participantId: string | null;
  setup: { required: readonly SetupStepId[]; done: readonly SetupStepId[]; nextStep: SetupStepId | null };
  current: { spec: BlockSpec; attempt: Attempt; aborting: boolean } | null;
  /** The segment the participant is about to do (instructions and break screens). */
  upcoming: BlockSpec | null;
  /** The last segment ended, and whether it completed. */
  lastEnded: { spec: BlockSpec; attempt: Attempt; completed: boolean } | null;
  flow: FlowSnapshot | null;
  /** `blockKind` picks the items of a post-block form (null: the original nine items, `questionnaire.afterEveryBlock` false). */
  form: { kind: Exclude<FormKind, "demographics">; after: SegmentId | null; blockKind: BlockFormKind | null } | null;
  endedAs: "completed" | "aborted" | null;
  /** One line per port and the operator link. For the setup screen only. */
  links: LinkStatus[];
  loginError: string | null;
  now: MasterMs;
  /** The session's config, for the participant screens' timings (prompts and the countdown). */
  cfg: Config;
}

const msg =(e: unknown): string => (e instanceof Error ? e.message : String(e));

/** The number in a participant id such as `P07`, or null when the id does not match the configured format. */
export function participantNoFromId(raw: string, cfg: Config): number | null {
  if (!isParticipantId(raw, cfg)) return null;
  const n = Number(raw.replace(/\D/g, ""));
  return Number.isInteger(n) && n >= 1 ? n : null;
}

export class SessionConductor {
  readonly cfg: Config;
  private readonly ports: Ports;
  private readonly sources: LinkSources;
  private readonly env: SessionEnv;
  private readonly operator: AppOperatorTransport | null;
  private readonly afterLogin: () => void;
  private readonly extraLinks: () => LinkStatus[];
  private readonly wireHeadToGame: boolean;
  private readonly stamp: () => string;
  private readonly iso: () => string;

  private machine: SessionState = initialState();
  private flow: FlowHandle | null = null;
  private flowSnap: FlowSnapshot | null = null;
  private readonly listeners = new Set<() => void>();
  private readonly unsubs: Unsubscribe[] = [];
  private readonly phone = new PhoneTracker();
  private audioInfo: AudioInfo | null = null;
  private folder: string | null = null;
  private startedIso = "";
  private logging = false;
  private loginError: string | null = null;
  private refusal: { text: string; at: number } | null = null;
  private notices: string[] = [];
  private runId: RunId | null = null;
  private phoneState: { connected?: EventDraft; armed?: EventDraft } = {};
  private pulseId = 0;
  private ownPulseId = 0;
  private publishTimer: TimerHandle | null = null;
  private beat: TimerHandle | null = null;
  private disposed = false;
  /** `calibration.json` for this page load: runs, cue-only peaks, the pre-advance in force. */
  private readonly calibration: CalibrationBook;

  constructor(opts: ConductorOptions) {
    this.ports = opts.ports;
    this.sources = opts.sources;
    this.env = opts.env;
    this.cfg = opts.cfg ?? DEFAULT_CONFIG;
    this.operator = opts.operator ?? null;
    this.afterLogin = opts.afterLogin ?? (() => {});
    this.extraLinks = opts.extraLinks ?? (() => []);
    this.wireHeadToGame = opts.wireHeadToGame ?? true;
    this.stamp = opts.stamp ?? (() => formatSessionStamp(new Date()));
    this.iso = opts.iso ?? (() => new Date().toISOString());
    this.calibration = new CalibrationBook(this.cfg, this.ports.haptic.preAdvanceMs());

    this.unsubs.push(this.ports.haptic.onEvent((d) => this.onHapticEvent(d)));
    this.unsubs.push(this.ports.audio.onEvent((d) => this.forward(d)));
    this.unsubs.push(this.ports.game.onEvent((d) => this.forward(d)));
    this.unsubs.push(this.ports.head.onEvent((d) => this.forward(d)));
    this.unsubs.push(this.ports.audio.onChunk((c) => (this.logging ? this.ports.logger.sendChunk(c) : undefined)));
    // The tracker does not know the run id (the server assigns it), so the rows are stamped with the logger's run.
    this.unsubs.push(this.ports.head.onRoll((r) => (this.logging ? this.ports.logger.logRoll(this.runId ? { ...r, run_id: this.runId } : r) : undefined)));
    if (this.wireHeadToGame) this.unsubs.push(this.ports.head.onKey((k) => this.ports.game.input(k === this.cfg.tilt.leftKey ? "left" : "right")));
    if (this.operator) {
      this.unsubs.push(this.operator.onMessage((m) => this.handleOperator(m)));
      this.unsubs.push(this.operator.onHello(() => this.publishNow()));
    }
  }

  /* ---------- plumbing ---------- */

  private now(): MasterMs {
    return this.ports.clock.nowMs();
  }

  /** Log an event. Before login there is no folder, so nothing is logged (and nothing should be emitted). */
  private log(draft: EventDraft): void {
    if (!this.logging) return;
    try {
      this.runId = this.ports.logger.log(draft).run;
    } catch (e) {
      this.notice(`could not log ${draft.src}/${draft.ev}: ${msg(e)}`);
    }
  }

  private forward(d: EventDraft): void {
    this.log(d);
  }

  private onHapticEvent(d: EventDraft): void {
    this.phone.observe(d);
    // A phone that attached before login has its hello and arm replayed by the hub while the folder is still
    // opening, when there is no log to write them to. Keep the current ones and log them when logging starts.
    if (d.src === "phone") {
      if (d.ev === "phone_connected") this.phoneState.connected = d;
      else if (d.ev === "phone_armed") this.phoneState.armed = d;
      else if (d.ev === "phone_lost") this.phoneState = {};
    }
    if (d.src === "phone" && d.ev === "phone_preflight" && d.d.felt === null) this.pulseId = d.d.preflight_id;
    this.forward(d);
    // A phone that drops out or an engine that stops invalidates a running haptic block: stop it now, redo is one press away.
    if (d.src === "phone" && (d.ev === "engine_stopped" || d.ev === "phone_lost")) {
      const cur = this.machine.current;
      if (this.flow && cur && needsHaptic(cur.spec) && this.flowSnap && (this.flowSnap.state === "countdown" || this.flowSnap.state === "running")) {
        this.flow.abort(d.ev);
      }
    }
    this.changed();
  }

  private notice(text: string): void {
    this.notices = [...this.notices.slice(-2), text];
    this.changed();
  }

  private ctx(): { block: SegmentId | null; attempt: Attempt | null } {
    const c = this.machine.current;
    return c ? { block: c.spec.id, attempt: c.attempt } : { block: null, attempt: null };
  }

  /** The page changed something the status shows (tab visibility, say): tell the views and the operator. */
  refresh(): void {
    this.changed();
  }

  subscribe(listener: () => void): Unsubscribe {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private changed(): void {
    for (const l of this.listeners) l();
    this.requestPublish();
  }

  /* ---------- status for the operator ---------- */

  private requestPublish(): void {
    if (!this.operator || this.publishTimer !== null || this.disposed) return;
    this.publishTimer = this.ports.clock.setTimeout(() => {
      this.publishTimer = null;
      this.publishNow();
    }, this.cfg.session.statusPublishIntervalMs);
  }

  publishNow(): void {
    if (!this.operator || this.disposed) return;
    try {
      this.operator.publish(this.appStatus());
    } catch (e) {
      this.notice(`could not send the status to the operator: ${msg(e)}`);
    }
  }

  /** Re-publish every interval, so the mic level and the elapsed time move. Call once from the app. */
  startPublishing(): void {
    if (this.beat !== null || this.disposed) return;
    const tick = (): void => {
      this.publishNow();
      this.beat = this.ports.clock.setTimeout(tick, this.cfg.session.statusPublishIntervalMs);
    };
    this.beat = this.ports.clock.setTimeout(tick, 0);
  }

  private visibleRefusal(): string | null {
    if (!this.refusal) return null;
    return this.now() - this.refusal.at < this.cfg.session.refusalVisibleMs ? this.refusal.text : null;
  }

  /** One line per port (a fake is never green) and the operator link. */
  portLinks(): LinkStatus[] {
    const rows = linkRows(this.ports, this.sources);
    if (this.operator) rows.push(this.operator.link());
    rows.push(...this.extraLinks());
    return rows;
  }

  private vibrationLine(): LinkStatus {
    const v = this.machine.vibration;
    if (v.confirmed) return { name: "vibration", state: "ok", detail: "confirmed: the participant felt the pulse" };
    if (v.pending !== null) return { name: "vibration", state: "warn", detail: `pulse #${v.pending} sent: ask "can you feel this?" and answer on this page` };
    return { name: "vibration", state: "warn", detail: "not checked yet: needed before any vibration block" };
  }

  private nextLine(): LinkStatus {
    const target = peekCmd(this.machine, "next");
    if (target.kind === "none") return { name: "next", state: "warn", detail: target.why };
    const blockers = this.blockersFor(target);
    return blockers.length > 0
      ? { name: "next", state: "fail", detail: `cannot ${describeTarget(target)}: ${blockers.join("; ")}` }
      : { name: "next", state: "ok", detail: `press next to ${describeTarget(target)}` };
  }

  /** Every line the operator sees: the ports, the operator link, the vibration check, what next does, the last refusal. */
  statusLines(): LinkStatus[] {
    const lines = [...this.portLinks(), this.vibrationLine(), this.nextLine()];
    const refusal = this.visibleRefusal();
    if (refusal) lines.push({ name: "message", state: "warn", detail: refusal });
    for (const n of this.notices.slice(-2)) lines.push({ name: "note", state: "warn", detail: n });
    return lines;
  }

  appStatus(): AppStatus {
    const m = this.machine;
    let mic: AppStatus["mic"] = null;
    try {
      mic = this.ports.audio.micLevel();
    } catch {
      mic = null;
    }
    return {
      phase: phaseOf(m),
      block: this.blockStatus(),
      mic,
      participant_id: m.plan?.participant_id ?? null,
      phone: this.phone.status(this.ports.haptic.isReady()),
      // The refusal travels as `notice`, not as a link line (it is about the last press, not about a link).
      links: this.statusLines().filter((l) => l.name !== "message"),
      preflight_pending: m.vibration.pending !== null ? { preflight_id: m.vibration.pending } : null,
      notice: this.visibleRefusal(),
    };
  }

  private blockStatus(): BlockStatus {
    const m = this.machine;
    if (m.current) {
      const snap = this.flowSnap;
      const state: BlockState = m.current.aborting ? "aborted" : (snap?.state ?? "ready");
      const elapsed = snap?.t0 != null && snap.state === "running" ? Math.max(0, this.now() - snap.t0) : null;
      return { segment: m.current.spec.id, attempt: m.current.attempt, state, elapsed_ms: elapsed };
    }
    if (m.name === "break" || m.name === "setup" || m.name === "instructions") {
      const le = m.lastEnded;
      if (le && !le.completed) return { segment: le.spec.id, attempt: le.attempt, state: "aborted", elapsed_ms: null };
      const up = upcomingSegment(m);
      if (up) return { segment: up.id, attempt: nextAttempt(m.ledger, up.id), state: m.paused ? "paused" : "ready", elapsed_ms: null };
    }
    if (m.lastEnded?.completed && (m.name === "post_block_form" || m.name === "end_form")) {
      return { segment: m.lastEnded.spec.id, attempt: m.lastEnded.attempt, state: "ended", elapsed_ms: null };
    }
    return { segment: null, attempt: null, state: m.paused ? "paused" : "idle", elapsed_ms: null };
  }

  /* ---------- the snapshot for the participant side ---------- */

  snapshot(): ConductorSnapshot {
    const m = this.machine;
    const step = m.agenda[m.cursor];
    const required = setupSteps(m.includeCalibration);
    return {
      state: m.name,
      paused: m.paused,
      busy: m.busy,
      participantId: m.plan?.participant_id ?? null,
      setup: { required, done: m.setupDone, nextStep: required.find((s) => !m.setupDone.includes(s)) ?? null },
      current: m.current ? { spec: m.current.spec, attempt: m.current.attempt, aborting: m.current.aborting } : null,
      upcoming: upcomingSegment(m),
      lastEnded: m.lastEnded ? { spec: m.lastEnded.spec, attempt: m.lastEnded.attempt, completed: m.lastEnded.completed } : null,
      flow: m.name === "block_running" ? this.flowSnap : null,
      form: (m.name === "post_block_form" || m.name === "end_form") && step?.kind === "form" ? { kind: step.form, after: step.after, blockKind: step.blockKind ?? null } : null,
      endedAs: m.endedAs,
      links: this.portLinks(),
      loginError: this.loginError,
      now: this.now(),
      cfg: this.cfg,
    };
  }

  /* ---------- readiness: which link blocks the next step, and why ---------- */

  private blockerFor(key: PortKey): string | null {
    const s = rawState(this.ports, key);
    return s.state === "fail" ? `${PORT_LABELS[key]}: ${s.detail}` : null;
  }

  /** Reasons the target cannot run now, in plain words. Empty means go. */
  blockersFor(target: Target): string[] {
    const out: string[] = [];
    const need = (...keys: PortKey[]): void => {
      for (const k of keys) {
        const b = this.blockerFor(k);
        if (b) out.push(b);
      }
    };
    const phoneReady = (): void => {
      if (!this.ports.haptic.isReady()) out.push(`phone: not armed or its engine is not running (${rawState(this.ports, "haptic").detail})`);
    };
    switch (target.kind) {
      case "setup_step":
        if (target.step === "head_neutral") need("head");
        else {
          need("haptic");
          if (out.length === 0) phoneReady();
        }
        break;
      case "segment": {
        for (const l of this.extraLinks()) if (l.state === "fail") out.push(`${l.name}: ${l.detail}`);
        need("logger", "audio");
        if (target.spec.hasGame) {
          need("game", "head");
          if (!this.machine.setupDone.includes("head_neutral")) out.push("head: neutral not calibrated yet this run");
        }
        if (needsHaptic(target.spec)) {
          need("haptic");
          if (!out.some((x) => x.startsWith("phone"))) phoneReady();
        }
        break;
      }
      case "state":
        if (target.to === "instructions" || target.to === "break") {
          need("logger", "audio", "game", "head", "haptic");
          phoneReady();
        }
        break;
      case "none":
        break;
    }
    return out;
  }

  /* ---------- the machine, and what its effects do ---------- */

  private dispatch(action: Action): StepResult {
    const r = step(this.machine, action, this.cfg);
    if (r.rejected) return r;
    const was = this.machine.name;
    this.machine = r.state;
    this.refusal = null;
    this.apply(r.effects);
    // By the preflight the phone and the audio device are known: rewrite session.json with the hardware.
    if (was !== "preflight" && r.state.name === "preflight" && r.state.plan) this.writeSessionRecord(r.state.plan);
    this.changed();
    return r;
  }

  private apply(effects: readonly Effect[]): void {
    for (const e of effects) {
      switch (e.type) {
        case "plan_ready":
          this.onPlan(e.plan);
          break;
        case "start_segment":
          this.startFlow(e.spec, e.attempt, e.seed);
          break;
        case "abort_segment":
          this.flow?.abort(e.reason);
          break;
        case "run_setup_step":
          if (e.step === "head_neutral") void this.runHeadNeutral();
          else void this.runPulse();
          break;
        case "log_command":
          this.log({ t: this.now(), src: "ui", ev: "operator_command", ...this.ctx(), d: { cmd: e.cmd } });
          break;
        case "log_ui":
          this.log({ t: this.now(), src: "ui", ev: e.ev, block: null, attempt: null, d: {} });
          break;
        case "log_note":
          this.log({ t: this.now(), src: "ui", ev: "operator_note", block: null, attempt: null, d: { text: e.text } });
          break;
        case "log_preflight_answer":
          this.log({ t: this.now(), src: "phone", ev: "phone_preflight", block: null, attempt: null, d: { preflight_id: e.preflight_id, played: true, felt: e.felt } });
          break;
        case "save_form":
          this.log({ t: this.now(), src: "ui", ev: "form_submitted", block: e.segment, attempt: e.attempt, d: { form: e.form, answers: e.answers } });
          void this.ports.logger.putDoc({ kind: "form_row", form: e.form, segment: e.segment, attempt: e.attempt, answers: e.answers }).catch((err: unknown) => this.notice(`could not save the form: ${msg(err)}`));
          break;
        case "session_end":
          this.log({ t: this.now(), src: "sys", ev: "session_end", block: null, attempt: null, d: { reason: e.reason } });
          void this.ports.logger.flush().catch((err: unknown) => this.notice(`could not flush the log: ${msg(err)}`));
          break;
      }
    }
  }

  private onPlan(plan: SessionPlan): void {
    this.log({
      t: this.now(),
      src: "sys",
      ev: "session_start",
      block: null,
      attempt: null,
      d: { participant_id: plan.participant_id, participant_no: plan.participant_no, order_group: plan.order_group, group_source: plan.group_source, session_folder: this.folder ?? "" },
    });
    this.writeSessionRecord(plan);
  }

  private writeSessionRecord(plan: SessionPlan): void {
    const record = buildSessionRecord({ plan, cfg: this.cfg, env: this.env, startedIso: this.startedIso, audio: this.audioInfo, phone: { model: this.phone.modelName, os: this.phone.osName } });
    void this.ports.logger.putDoc({ kind: "session_json", body: record as unknown as Record<string, unknown> }).catch((err: unknown) => this.notice(`could not write session.json: ${msg(err)}`));
  }

  /* ---------- segments ---------- */

  private startFlow(spec: BlockSpec, attempt: Attempt, seed: number | null): void {
    this.flowSnap = { state: "ready", t0: null, lengthMs: 0, syncClap: false };
    const deps = {
      ports: this.ports,
      cfg: this.cfg,
      log: (d: EventDraft) => this.log(d),
      enforceWavLength: this.sources.audio.kind === "real",
      onSnapshot: (s: FlowSnapshot) => {
        this.flowSnap = s;
        this.changed();
      },
    };
    // CAL and the cue-only segments run the same T0 flow, then the audio lane's analysis on their recording.
    const handle = isSetupSegment(spec.id)
      ? runSetupSegment({ ...deps, book: this.calibration, writeCalibration: () => this.ports.logger.putDoc({ kind: "calibration_json", body: this.calibration.record() as unknown as Record<string, unknown> }) }, { spec, attempt, seed })
      : runSegment(deps, { spec, attempt, seed });
    this.flow = handle;
    void handle.done.then((result) => this.onFlowDone(spec, attempt, result));
  }

  private onFlowDone(spec: BlockSpec, attempt: Attempt, result: FlowResult): void {
    this.flow = null;
    for (const w of result.warnings) this.notice(`${spec.id} attempt ${attempt}: ${w}`);
    if (!result.completed && result.reason && result.reason !== "pause" && result.reason !== "abort") {
      this.notice(`${spec.id} attempt ${attempt} did not complete: ${result.reason}`);
    }
    this.dispatch({ type: "segment_ended", completed: result.completed, reason: result.reason });
    void this.ports.logger.flush().catch((e: unknown) => this.notice(`could not flush the log: ${msg(e)}`));
  }

  private withTimeout<T>(p: Promise<T>, what: string): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      const h = this.ports.clock.setTimeout(() => reject(new Error(`${what} did not answer within ${this.cfg.session.setupStepTimeoutMs / 1000} s`)), this.cfg.session.setupStepTimeoutMs);
      p.then(
        (v) => {
          this.ports.clock.clearTimeout(h);
          resolve(v);
        },
        (e: unknown) => {
          this.ports.clock.clearTimeout(h);
          reject(e instanceof Error ? e : new Error(String(e)));
        },
      );
    });
  }

  private async runHeadNeutral(): Promise<void> {
    try {
      await this.withTimeout(this.ports.head.calibrateNeutral(), "head calibration");
      this.dispatch({ type: "step_done", step: "head_neutral" });
    } catch (e) {
      this.notice(`head calibration failed: ${msg(e)}`);
      this.dispatch({ type: "step_failed", step: "head_neutral", reason: msg(e) });
    }
  }

  private async runPulse(): Promise<void> {
    this.pulseId = 0;
    try {
      const r = await this.withTimeout(this.ports.haptic.preflight(), "the phone");
      if (!r.played) throw new Error(r.error ?? "the phone did not play the pulse (engine stopped, or Settings > Accessibility > Touch > Vibration is off)");
      this.dispatch({ type: "pulse_sent", preflight_id: this.pulseId || ++this.ownPulseId });
    } catch (e) {
      this.notice(`vibration pulse failed: ${msg(e)}`);
      this.dispatch({ type: "step_failed", step: "vibration", reason: msg(e) });
    }
  }

  /* ---------- inputs: the participant screen and the operator ---------- */

  /**
   * Log in a participant (a click on the participant laptop, which is also the user gesture the audio context
   * needs). Plans the session, opens or resumes the folder, writes `session.json`, wires the events.
   */
  async login(req: LoginRequest): Promise<LoginResult> {
    if (this.machine.name !== "login") return { ok: false, error: "a participant is already open" };
    const fail = (error: string): LoginResult => {
      this.loginError = error;
      this.changed();
      return { ok: false, error };
    };
    const no = participantNoFromId(req.participant_id, this.cfg);
    if (no === null) return fail(`participant id must look like P07 (pattern ${this.cfg.session.participantIdPattern})`);
    let plan: SessionPlan;
    try {
      plan = planSession({ participant_no: no, override: req.override }, this.cfg);
    } catch (e) {
      return fail(msg(e));
    }
    this.loginError = null;

    // The audio context needs a user gesture: start it first, synchronously inside the click.
    const audioReady = this.ports.audio.init().then(
      (info) => {
        this.audioInfo = info;
        return null;
      },
      (e: unknown) => msg(e),
    );

    let opened: Awaited<ReturnType<Ports["logger"]["open"]>>;
    try {
      this.startedIso = this.iso();
      opened = await this.ports.logger.open({ participant_id: plan.participant_id, stamp: this.stamp(), resume: req.resume === true });
    } catch (e) {
      return fail(`logger: could not open the session folder: ${msg(e)}`);
    }
    // The contract says `segments_seen` is always there; a logger that breaks it must not get a resume through.
    if (req.resume && !Array.isArray(opened.segments_seen)) {
      return fail("logger: it did not report which segments are already on disk, so attempt numbers are unknown. Resume refused so nothing is overwritten.");
    }
    this.folder = opened.session_folder;

    const opening = step(this.machine, {
      type: "open_participant",
      participant_no: no,
      override: req.override,
      include_calibration: req.include_calibration,
      segments_seen: opened.segments_seen,
      resume: req.resume,
      resume_at: req.resume_at,
      force_resume: req.force_resume,
    }, this.cfg);
    if (opening.rejected) return fail(opening.rejected);

    // run_start is the first event of the run, then the config, then the session (the machine's effects).
    this.logging = true;
    this.log({ t: this.now(), src: "sys", ev: "run_start", block: null, attempt: null, d: { page_load_iso: this.env.pageLoadIso, user_agent: this.env.userAgent, protocol_version: this.cfg.network.protocolVersion, git_hash: this.env.gitHash } });
    this.log({ t: this.now(), src: "sys", ev: "config_snapshot", block: null, attempt: null, d: { config: this.cfg } });
    // The phone's state as of now, so the validator can see it was armed before the first block.
    for (const d of [this.phoneState.connected, this.phoneState.armed]) if (d) this.log({ ...d, t: this.now(), block: null, attempt: null } as EventDraft);
    this.machine = opening.state;
    this.apply(opening.effects);
    this.afterLogin();
    this.changed();

    const audioError = await audioReady;
    if (audioError) this.notice(`audio could not start: ${audioError}`);
    else this.writeSessionRecord(plan);
    this.changed();
    return { ok: true };
  }

  /** An operator command (`next`, `pause`, `resume`, `abort`, `redo`). A refusal is kept for the operator to read. */
  command(cmd: OperatorCommand): StepResult {
    let blockers: string[] = [];
    if (cmd === "next" || cmd === "redo" || cmd === "preflight") {
      const target = peekCmd(this.machine, cmd);
      if (target.kind !== "none") blockers = this.blockersFor(target);
    }
    const r = this.dispatch({ type: "cmd", cmd, blockers });
    if (r.rejected) {
      this.refusal = { text: `${cmd} refused: ${r.rejected}`, at: this.now() };
      this.changed();
    }
    return r;
  }

  /** The participant submitted a form. Returns the reason when it is incomplete (the view keeps the button gated). */
  submitForm(form: Exclude<FormKind, "demographics">, answers: Record<string, unknown>): { ok: true } | { ok: false; error: string } {
    const r = this.dispatch({ type: "form_submitted", form, answers });
    return r.rejected ? { ok: false, error: r.rejected } : { ok: true };
  }

  handleOperator(m: RelayedOperatorMsg): void {
    switch (m.type) {
      case "operator_cmd":
        this.command(m.cmd);
        return;
      case "operator_note":
        this.log({ t: this.now(), src: "ui", ev: "operator_note", ...this.ctx(), d: { text: m.text } });
        this.changed();
        return;
      case "operator_preflight_answer": {
        const r = this.dispatch({ type: "vibration_answer", preflight_id: m.preflight_id, felt: m.felt });
        if (r.rejected) {
          this.refusal = { text: `answer refused: ${r.rejected}`, at: this.now() };
          this.changed();
        }
        return;
      }
    }
  }

  /** The id of the vibration pulse waiting for the operator's "can you feel this?" answer, or null. */
  pendingPulseId(): number | null {
    return this.machine.vibration.pending;
  }

  isSetupSegmentRunning(): boolean {
    const c = this.machine.current;
    return c !== null && isSetupSegment(c.spec.id);
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.flow?.abort("dispose");
    if (this.publishTimer !== null) this.ports.clock.clearTimeout(this.publishTimer);
    if (this.beat !== null) this.ports.clock.clearTimeout(this.beat);
    for (const u of this.unsubs) u();
    this.listeners.clear();
  }
}
