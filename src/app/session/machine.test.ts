import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { DEFAULT_CONFIG, createConfig } from "../../shared/config";
import { FORM_ITEMS, POST_BLOCK_ITEMS_BY_KIND, RATING_ITEMS, TLX_ITEMS } from "../../shared/forms";
import { itemsOf } from "./form-model";
import type { OperatorCommand } from "../../shared/protocols/operator";
import {
  hasCompleted,
  initialState,
  nextAttempt,
  peekCmd,
  phaseOf,
  step,
  type Action,
  type Effect,
  type SegmentSeen,
  type SessionState,
  type StateName,
} from "./machine";

// The original flow (a form after the combined blocks only, the original nine items). The per-block flow (contract v6) is tested in the last describe block.
const cfgLegacy = createConfig({ questionnaire: { afterEveryBlock: false } });
let cfg = cfgLegacy;
const cfgEvery = DEFAULT_CONFIG;

/** Apply one action, expecting it to be accepted. */
function must(s: SessionState, a: Action): { state: SessionState; effects: Effect[] } {
  const r = step(s, a, cfg);
  expect(r.rejected, `${a.type} ${a.type === "cmd" ? a.cmd : ""} should be accepted in ${s.name}`).toBeNull();
  return { state: r.state, effects: r.effects };
}
const cmd = (c: OperatorCommand, blockers: string[] = []): Action => ({ type: "cmd", cmd: c, blockers });
const started = (effects: Effect[]) => effects.flatMap((e) => (e.type === "start_segment" ? [`${e.spec.id}#${e.attempt}`] : []));

const goodPostBlock = (): Record<string, number> => ({
  ...Object.fromEntries(RATING_ITEMS.map((k) => [k, 5])),
  ...Object.fromEntries(TLX_ITEMS.map((k) => [k, 40])),
});
const goodEnd = { preferred_modality: "hap", preference_reason: "stronger feel" };

function open(no = 7, extra: Partial<Extract<Action, { type: "open_participant" }>> = {}): SessionState {
  return must(initialState(), { type: "open_participant", participant_no: no, ...extra }).state;
}

/** Run the whole setup with the given answers; returns the state in `preflight` and every effect on the way. */
function runSetup(s0: SessionState): { state: SessionState; effects: Effect[]; started: string[] } {
  let s = s0;
  const effects: Effect[] = [];
  const go = (a: Action) => {
    const r = must(s, a);
    s = r.state;
    effects.push(...r.effects);
  };
  for (let guard = 0; guard < 20 && s.name === "setup"; guard++) {
    const t = peekCmd(s, "next");
    if (t.kind === "state") {
      go(cmd("next"));
      break;
    }
    if (t.kind === "setup_step" && t.step === "head_neutral") {
      go(cmd("next"));
      go({ type: "step_done", step: "head_neutral" });
    } else if (t.kind === "setup_step" && t.step === "vibration") {
      go(cmd("next"));
      go({ type: "pulse_sent", preflight_id: 1 });
      go({ type: "vibration_answer", preflight_id: 1, felt: true });
    } else if (t.kind === "segment") {
      go(cmd("next"));
      go({ type: "segment_ended", completed: true, reason: null });
    } else throw new Error(`stuck in setup: ${JSON.stringify(t)}`);
  }
  return { state: s, effects, started: started(effects) };
}

/** From a fresh participant to the instructions screen. */
function toInstructions(no = 7): SessionState {
  const s = runSetup(open(no)).state;
  expect(s.name).toBe("preflight");
  return must(s, cmd("next")).state;
}

/** Walk the agenda to the end, completing every segment and submitting every form. */
function runAgenda(s0: SessionState): { state: SessionState; effects: Effect[]; started: string[] } {
  let s = s0;
  const effects: Effect[] = [];
  for (let guard = 0; guard < 60 && s.name !== "done"; guard++) {
    let r;
    if (s.name === "instructions" || s.name === "break") r = must(s, cmd("next"));
    else if (s.name === "block_running") r = must(s, { type: "segment_ended", completed: true, reason: null });
    else if (s.name === "post_block_form") r = must(s, { type: "form_submitted", form: "post_block", answers: goodPostBlock() });
    else if (s.name === "end_form") r = must(s, { type: "form_submitted", form: "end", answers: goodEnd });
    else throw new Error(`unexpected state ${s.name}`);
    s = r.state;
    effects.push(...r.effects);
  }
  return { state: s, effects, started: started(effects) };
}

describe("login and setup", () => {
  it("starts at login and refuses everything but a participant", () => {
    const s = initialState();
    expect(s.name).toBe("login");
    for (const c of ["next", "pause", "resume", "abort", "redo"] as const) expect(step(s, cmd(c), cfg).rejected, c).not.toBeNull();
    expect(step(s, { type: "segment_ended", completed: true, reason: null }, cfg).rejected).not.toBeNull();
  });

  it("plans the participant and moves to setup", () => {
    const r = must(initialState(), { type: "open_participant", participant_no: 7 });
    expect(r.state.name).toBe("setup");
    expect(r.state.plan?.participant_id).toBe("P07");
    expect(r.effects[0]).toMatchObject({ type: "plan_ready" });
  });

  it("refuses a bad participant number and a bad override with a reason, staying in login", () => {
    const s = initialState();
    const bad = step(s, { type: "open_participant", participant_no: 0 }, cfg);
    expect(bad.rejected).toMatch(/1\.\.99/);
    expect(bad.state).toBe(s);
    const noReason = step(s, { type: "open_participant", participant_no: 18, override: { inherits_from_participant_no: 5, order_group: "aud_first", reason: "" } }, cfg);
    expect(noReason.rejected).toMatch(/reason/);
    expect(noReason.state).toBe(s);
  });

  it("logs a group override as a note", () => {
    const r = must(initialState(), {
      type: "open_participant",
      participant_no: 18,
      override: { inherits_from_participant_no: 5, order_group: "aud_first", reason: "replaces P05, excluded" },
    });
    expect(r.state.plan?.group_source).toBe("override");
    const note = r.effects.find((e) => e.type === "log_note");
    expect(note).toMatchObject({ type: "log_note" });
    expect((note as { text: string }).text).toContain("replaces P05, excluded");
  });

  it("will not open a second participant", () => {
    expect(step(open(), { type: "open_participant", participant_no: 8 }, cfg).rejected).toMatch(/already open/);
  });

  it("runs setup in order: head neutral, vibration, cue-only aud, cue-only hap, then preflight", () => {
    const { state, started: segs } = runSetup(open());
    expect(state.name).toBe("preflight");
    expect(segs).toEqual(["CO_aud#1", "CO_hap#1"]);
    expect(state.setupDone).toEqual(["head_neutral", "vibration", "CO_aud", "CO_hap"]);
  });

  it("puts the optional calibration between the vibration check and the cue-only segments", () => {
    const { started: segs } = runSetup(open(7, { include_calibration: true }));
    expect(segs).toEqual(["CAL#1", "CO_aud#1", "CO_hap#1"]);
  });

  it("refuses `next` while the conductor reports blockers, and says why", () => {
    const s = open();
    const r = step(s, cmd("next", ["phone is not armed", "webcam: no camera found"]), cfg);
    expect(r.rejected).toBe("phone is not armed; webcam: no camera found");
    expect(r.state).toBe(s);
    expect(r.effects).toEqual([]);
  });

  it("does not run two setup actions at once", () => {
    const busy = must(open(), cmd("next")).state;
    expect(busy.busy).toBe("head_neutral");
    expect(step(busy, cmd("next"), cfg).rejected).toMatch(/head calibration/);
    expect(step(busy, cmd("redo"), cfg).rejected).toMatch(/head calibration/);
  });

  it("a failed setup action frees the machine and leaves a note", () => {
    const busy = must(open(), cmd("next")).state;
    const r = must(busy, { type: "step_failed", step: "head_neutral", reason: "no face found" });
    expect(r.state.busy).toBeNull();
    expect(r.state.setupDone).not.toContain("head_neutral");
    expect(r.effects).toEqual([{ type: "log_note", text: "setup step head_neutral failed: no face found" }]);
    expect(peekCmd(r.state, "next")).toEqual({ kind: "setup_step", step: "head_neutral" });
  });
});

describe("the vibration check (can you feel this?)", () => {
  const atVibration = (): SessionState => {
    let s = open();
    s = must(s, cmd("next")).state;
    s = must(s, { type: "step_done", step: "head_neutral" }).state;
    return s;
  };

  it("pulses on next, then waits for the answer", () => {
    const r = must(atVibration(), cmd("next"));
    expect(r.effects).toContainEqual({ type: "run_setup_step", step: "vibration_pulse" });
    const s = must(r.state, { type: "pulse_sent", preflight_id: 4 }).state;
    expect(s.vibration).toEqual({ confirmed: false, pending: 4 });
    expect(step(s, cmd("next"), cfg).rejected).toMatch(/can you feel this/);
  });

  it("an answer of yes confirms, an answer of no asks for another pulse", () => {
    let s = must(must(atVibration(), cmd("next")).state, { type: "pulse_sent", preflight_id: 1 }).state;
    const no = must(s, { type: "vibration_answer", preflight_id: 1, felt: false });
    expect(no.state.vibration).toEqual({ confirmed: false, pending: null });
    expect(no.state.setupDone).not.toContain("vibration");
    expect(no.effects).toEqual([{ type: "log_preflight_answer", preflight_id: 1, felt: false }]);
    s = must(no.state, cmd("next")).state; // pulse again
    s = must(s, { type: "pulse_sent", preflight_id: 2 }).state;
    const yes = must(s, { type: "vibration_answer", preflight_id: 2, felt: true });
    expect(yes.state.vibration.confirmed).toBe(true);
    expect(yes.state.setupDone).toContain("vibration");
  });

  it("redo pulses again while an answer is pending", () => {
    const s = must(must(atVibration(), cmd("next")).state, { type: "pulse_sent", preflight_id: 1 }).state;
    const r = must(s, cmd("redo"));
    expect(r.effects).toContainEqual({ type: "run_setup_step", step: "vibration_pulse" });
  });

  it("refuses an answer to an older pulse, accepts 0 as the latest, refuses an answer with no pulse", () => {
    const s = must(must(atVibration(), cmd("next")).state, { type: "pulse_sent", preflight_id: 3 }).state;
    expect(step(s, { type: "vibration_answer", preflight_id: 2, felt: true }, cfg).rejected).toMatch(/older pulse/);
    expect(must(s, { type: "vibration_answer", preflight_id: 0, felt: true }).state.vibration.confirmed).toBe(true);
    expect(step(atVibration(), { type: "vibration_answer", preflight_id: 1, felt: true }, cfg).rejected).toMatch(/no vibration pulse/);
  });

  it("no haptic segment starts without a confirmed vibration check", () => {
    // Preflight redo clears the confirmation; the next command is then refused until it is confirmed again.
    const pre = runSetup(open()).state;
    const redo = must(pre, cmd("redo"));
    expect(redo.state.vibration.confirmed).toBe(false);
    const afterPulse = must(redo.state, { type: "pulse_sent", preflight_id: 9 }).state;
    expect(step(afterPulse, cmd("next"), cfg).rejected).toMatch(/not confirmed/);
    const confirmed = must(afterPulse, { type: "vibration_answer", preflight_id: 9, felt: true }).state;
    expect(must(confirmed, cmd("next")).state.name).toBe("instructions");
  });
});

describe("the measured session", () => {
  it("runs practice, B1 to B5, both forms and ends for both order groups", () => {
    for (const no of [7, 8]) {
      const s0 = toInstructions(no);
      expect(s0.name).toBe("instructions");
      const { state, started: segs, effects } = runAgenda(s0);
      expect(segs).toEqual(["PR1#1", "PR2#1", "B1#1", "B2#1", "B3#1", "B4#1", "B5#1"]);
      expect(state.name).toBe("done");
      expect(state.endedAs).toBe("completed");
      expect(effects.filter((e) => e.type === "session_end")).toEqual([{ type: "session_end", reason: "completed" }]);
      const forms = effects.filter((e) => e.type === "save_form");
      expect(forms.map((f) => (f as { segment: string | null }).segment)).toEqual(["B4", "B5", null]);
      expect(forms.map((f) => (f as { attempt: number | null }).attempt)).toEqual([1, 1, null]);
    }
  });

  it("goes instructions, PR1 directly, then a break before every later segment", () => {
    let s = toInstructions();
    const names: string[] = [s.name];
    for (let i = 0; i < 12 && s.name !== "post_block_form"; i++) {
      const r = s.name === "block_running" ? must(s, { type: "segment_ended", completed: true, reason: null }) : must(s, cmd("next"));
      s = r.state;
      names.push(s.name === "block_running" ? `run:${s.current!.spec.id}` : s.name);
    }
    expect(names).toEqual(["instructions", "run:PR1", "break", "run:PR2", "break", "run:B1", "break", "run:B2", "break", "run:B3", "break", "run:B4", "post_block_form"]);
  });

  it("logs break_start on entering a break and break_end on leaving it", () => {
    const { effects } = runAgenda(toInstructions());
    const ui = effects.flatMap((e) => (e.type === "log_ui" ? [e.ev] : []));
    expect(ui.filter((x) => x === "break_start")).toHaveLength(ui.filter((x) => x === "break_end").length);
    expect(ui.length).toBe(12); // six breaks before PR2, B1 to B5 less the one after B5
  });

  it("uses the practice seed for practice and the main seed for game blocks, and none without a game", () => {
    const { effects } = runAgenda(toInstructions());
    const seeds = Object.fromEntries(effects.flatMap((e) => (e.type === "start_segment" ? [[e.spec.id, e.seed]] : [])));
    expect(seeds).toMatchObject({
      PR1: cfg.game.practiceSeed,
      PR2: cfg.game.practiceSeed,
      B1: cfg.game.mainSeed,
      B2: null,
      B3: null,
      B4: cfg.game.mainSeed,
      B5: cfg.game.mainSeed,
    });
  });

  it("does not let next skip a form or a running block", () => {
    const s = toInstructions();
    const running = must(s, cmd("next")).state;
    expect(step(running, cmd("next"), cfg).rejected).toMatch(/running/);
    expect(step(running, cmd("redo"), cfg).rejected).toMatch(/running/);
  });

  it("maps the state to the operator protocol phase", () => {
    expect(phaseOf(initialState())).toBe("setup");
    expect(phaseOf(open())).toBe("setup");
    const pre = runSetup(open()).state;
    expect(phaseOf(pre)).toBe("preflight");
    const ins = must(pre, cmd("next")).state;
    expect(phaseOf(ins)).toBe("instructions");
    const pr1 = must(ins, cmd("next")).state;
    expect(phaseOf(pr1)).toBe("practice");
    const brk = must(pr1, { type: "segment_ended", completed: true, reason: null }).state;
    expect(phaseOf(brk)).toBe("practice");
    const pr2 = must(brk, cmd("next")).state;
    const brk2 = must(pr2, { type: "segment_ended", completed: true, reason: null }).state;
    const b1 = must(brk2, cmd("next")).state;
    expect(b1.current?.spec.id).toBe("B1");
    expect(phaseOf(b1)).toBe("blocks");
    expect(phaseOf(runAgenda(ins).state)).toBe("done");
  });
});

describe("forms", () => {
  const atFormAfterB4 = (): SessionState => {
    let s = toInstructions();
    for (let guard = 0; guard < 30 && s.name !== "post_block_form"; guard++) {
      s = s.name === "block_running" ? must(s, { type: "segment_ended", completed: true, reason: null }).state : must(s, cmd("next")).state;
    }
    return s;
  };

  it("keeps the participant on the form until it is complete and in range", () => {
    const s = atFormAfterB4();
    const empty = step(s, { type: "form_submitted", form: "post_block", answers: {} }, cfg);
    expect(empty.rejected).toContain("rating_follow_beat is missing");
    expect(empty.state).toBe(s);
    const out = step(s, { type: "form_submitted", form: "post_block", answers: { ...goodPostBlock(), tlx_mental: 120 } }, cfg);
    expect(out.rejected).toBe("tlx_mental is out of range");
  });

  it("saves the answers with the block and attempt, using only the shared item keys", () => {
    const s = atFormAfterB4();
    const r = must(s, { type: "form_submitted", form: "post_block", answers: { ...goodPostBlock(), extra: 1 } });
    const save = r.effects.find((e) => e.type === "save_form")!;
    expect(save).toMatchObject({ form: "post_block", segment: "B4", attempt: 1 });
    expect(Object.keys((save as { answers: object }).answers)).toEqual([...FORM_ITEMS.post_block]);
    expect(r.state.name).toBe("break");
  });

  it("refuses the wrong kind of form, and a form with none open", () => {
    expect(step(atFormAfterB4(), { type: "form_submitted", form: "end", answers: goodEnd }, cfg).rejected).toMatch(/open form is post_block/);
    expect(step(toInstructions(), { type: "form_submitted", form: "post_block", answers: goodPostBlock() }, cfg).rejected).toMatch(/no form is open/);
  });

  it("goes from the B5 form straight to the end form, whose answers close the session", () => {
    let s = atFormAfterB4();
    s = must(s, { type: "form_submitted", form: "post_block", answers: goodPostBlock() }).state;
    s = must(s, cmd("next")).state; // B5
    s = must(s, { type: "segment_ended", completed: true, reason: null }).state;
    expect(s.name).toBe("post_block_form");
    s = must(s, { type: "form_submitted", form: "post_block", answers: goodPostBlock() }).state;
    expect(s.name).toBe("end_form");
    expect(step(s, { type: "form_submitted", form: "end", answers: { preferred_modality: "aud" } }, cfg).rejected).toMatch(/preference_reason is missing/);
    const done = must(s, { type: "form_submitted", form: "end", answers: goodEnd });
    expect(done.state.name).toBe("done");
    expect(done.effects.at(-1)).toEqual({ type: "session_end", reason: "completed" });
  });

  it("the optional end items are saved when answered, never required, and an out-of-range one is refused", () => {
    let s = atFormAfterB4();
    s = must(s, { type: "form_submitted", form: "post_block", answers: goodPostBlock() }).state;
    s = must(s, cmd("next")).state;
    s = must(s, { type: "segment_ended", completed: true, reason: null }).state;
    s = must(s, { type: "form_submitted", form: "post_block", answers: goodPostBlock() }).state;
    expect(step(s, { type: "form_submitted", form: "end", answers: { ...goodEnd, rating_belt_comfort: 9 } }, cfg).rejected).toMatch(/rating_belt_comfort is out of range/);
    expect(step(s, { type: "form_submitted", form: "end", answers: { ...goodEnd, age_band: "forty" } }, cfg).rejected).toMatch(/age_band is out of range/);
    const extras = { rating_vibration_felt: 6, age_band: "18_24", vision: "glasses", comment: "  fine  " };
    const done = must(s, { type: "form_submitted", form: "end", answers: { ...goodEnd, ...extras, stray: 1 } });
    expect(done.state.name).toBe("done");
    const save = done.effects.find((e) => e.type === "save_form") as { answers: object };
    expect(save.answers).toEqual({ ...goodEnd, rating_vibration_felt: 6, age_band: "18_24", vision: "glasses", comment: "fine" });
  });
});

describe("pause means abort inside a block", () => {
  const runningB2 = (): SessionState => {
    let s = toInstructions();
    while (!(s.name === "block_running" && s.current!.spec.id === "B2")) {
      s = s.name === "block_running" ? must(s, { type: "segment_ended", completed: true, reason: null }).state : must(s, cmd("next")).state;
    }
    return s;
  };

  it("pause during a block aborts it with reason pause, then waits for the conductor", () => {
    const s = runningB2();
    const r = must(s, cmd("pause"));
    expect(r.effects).toContainEqual({ type: "abort_segment", reason: "pause" });
    expect(r.state.name).toBe("block_running");
    expect(r.state.current?.aborting).toBe(true);
    expect(r.state.paused).toBe(false);
    expect(step(r.state, cmd("next"), cfg).rejected).toMatch(/stopping/);
    expect(step(r.state, cmd("pause"), cfg).rejected).toMatch(/already stopping/);
    expect(step(r.state, cmd("abort"), cfg).rejected).toMatch(/already stopping/);
  });

  it("the aborted block ends in a break where redo (or next) makes attempt 2", () => {
    const aborting = must(runningB2(), cmd("pause")).state;
    const ended = must(aborting, { type: "segment_ended", completed: false, reason: "pause" });
    expect(ended.state.name).toBe("break");
    expect(ended.state.lastEnded).toMatchObject({ completed: false, reason: "pause" });
    expect(ended.effects).toContainEqual({ type: "log_ui", ev: "break_start" });
    expect(hasCompleted(ended.state.ledger, "B2")).toBe(false);
    for (const c of ["redo", "next"] as const) {
      const again = must(ended.state, cmd(c));
      expect(started(again.effects)).toEqual(["B2#2"]);
      expect(again.effects).toContainEqual({ type: "log_ui", ev: "break_end" });
    }
  });

  it("an abort of the block works the same way, with reason abort", () => {
    const r = must(runningB2(), cmd("abort"));
    expect(r.effects).toContainEqual({ type: "abort_segment", reason: "abort" });
    expect(r.state.name).toBe("block_running");
  });

  it("pause between segments holds the session until resume", () => {
    let s = toInstructions();
    s = must(s, cmd("next")).state;
    s = must(s, { type: "segment_ended", completed: true, reason: null }).state;
    expect(s.name).toBe("break");
    const held = must(s, cmd("pause")).state;
    expect(held.paused).toBe(true);
    expect(step(held, cmd("next"), cfg).rejected).toMatch(/paused/);
    expect(step(held, cmd("redo"), cfg).rejected).toMatch(/paused/);
    expect(step(held, cmd("pause"), cfg).rejected).toMatch(/already paused/);
    const resumed = must(held, cmd("resume")).state;
    expect(resumed.paused).toBe(false);
    expect(started(must(resumed, cmd("next")).effects)).toEqual(["PR2#1"]);
    expect(step(resumed, cmd("resume"), cfg).rejected).toMatch(/nothing is paused/);
  });

  it("pause is refused on a form and at login, where nothing can be held", () => {
    expect(step(initialState(), cmd("pause"), cfg).rejected).not.toBeNull();
    const formState = { ...toInstructions(), name: "post_block_form" as StateName };
    expect(step(formState, cmd("pause"), cfg).rejected).toMatch(/between segments/);
  });
});

describe("redo creates attempt + 1 and never overwrites", () => {
  it("redoing a completed block gives the next attempt and the flow continues correctly after it", () => {
    let s = toInstructions();
    // run to the break before B3, with B2 just completed
    while (!(s.name === "break" && s.lastEnded?.spec.id === "B2")) {
      s = s.name === "block_running" ? must(s, { type: "segment_ended", completed: true, reason: null }).state : must(s, cmd("next")).state;
    }
    const r = must(s, cmd("redo"));
    expect(started(r.effects)).toEqual(["B2#2"]);
    expect(nextAttempt(r.state.ledger, "B2")).toBe(3);
    const after = must(r.state, { type: "segment_ended", completed: true, reason: null }).state;
    expect(after.name).toBe("break");
    expect(started(must(after, cmd("next")).effects)).toEqual(["B3#1"]);
  });

  it("redoing a combined block asks for its form again, with the new attempt", () => {
    let s = toInstructions();
    while (s.name !== "post_block_form") s = s.name === "block_running" ? must(s, { type: "segment_ended", completed: true, reason: null }).state : must(s, cmd("next")).state;
    s = must(s, { type: "form_submitted", form: "post_block", answers: goodPostBlock() }).state;
    expect(s.name).toBe("break");
    s = must(s, cmd("redo")).state;
    expect(s.current).toMatchObject({ attempt: 2 });
    s = must(s, { type: "segment_ended", completed: true, reason: null }).state;
    expect(s.name).toBe("post_block_form");
    const save = must(s, { type: "form_submitted", form: "post_block", answers: goodPostBlock() }).effects.find((e) => e.type === "save_form");
    expect(save).toMatchObject({ segment: "B4", attempt: 2 });
  });

  it("repeated aborts count up: attempt 1, 2, 3", () => {
    let s = toInstructions();
    s = must(s, cmd("next")).state; // PR1#1
    const attempts: number[] = [s.current!.attempt];
    for (let i = 0; i < 2; i++) {
      s = must(s, cmd("abort")).state;
      s = must(s, { type: "segment_ended", completed: false, reason: "abort" }).state;
      s = must(s, cmd("redo")).state;
      attempts.push(s.current!.attempt);
    }
    expect(attempts).toEqual([1, 2, 3]);
  });

  it("redo is refused at login, in the instructions and in a form", () => {
    expect(step(initialState(), cmd("redo"), cfg).rejected).not.toBeNull();
    expect(step(toInstructions(), cmd("redo"), cfg).rejected).toMatch(/nothing to redo/);
  });

  it("redo in setup repeats the last cue-only segment as attempt 2", () => {
    let s = open();
    s = must(s, cmd("next")).state;
    s = must(s, { type: "step_done", step: "head_neutral" }).state;
    s = must(s, cmd("next")).state;
    s = must(s, { type: "pulse_sent", preflight_id: 1 }).state;
    s = must(s, { type: "vibration_answer", preflight_id: 1, felt: true }).state;
    s = must(s, cmd("next")).state; // CO_aud#1
    s = must(s, { type: "segment_ended", completed: true, reason: null }).state;
    const r = must(s, cmd("redo"));
    expect(started(r.effects)).toEqual(["CO_aud#2"]);
  });
});

describe("resume reads segments_seen and never overwrites", () => {
  const seen = (...rows: [string, number, boolean][]): SegmentSeen[] => rows.map(([segment, attempt, completed]) => ({ segment: segment as SegmentSeen["segment"], attempt, completed }));
  const fullThroughB1: SegmentSeen[] = seen(["CO_aud", 1, true], ["CO_hap", 1, true], ["PR1", 1, true], ["PR2", 1, true], ["B1", 1, true], ["B2", 1, false]);

  it("resumes at the chosen block with the next attempt number", () => {
    const s0 = open(7, { resume: true, resume_at: "B2", segments_seen: fullThroughB1 });
    expect(s0.setupDone).toEqual(["CO_aud", "CO_hap"]); // already on disk, not repeated
    const { state: pre } = runSetup(s0);
    expect(pre.name).toBe("preflight");
    const brk = must(pre, cmd("next"));
    expect(brk.state.name).toBe("break");
    expect(brk.effects).toContainEqual({ type: "log_ui", ev: "break_start" });
    const go = must(brk.state, cmd("next"));
    expect(started(go.effects)).toEqual(["B2#2"]); // B2 attempt 1 is on disk, incomplete: never overwritten
  });

  it("re-checks head neutral and the vibration on a resumed run, because the page was reloaded", () => {
    const s0 = open(7, { resume: true, resume_at: "B2", segments_seen: fullThroughB1 });
    expect(peekCmd(s0, "next")).toEqual({ kind: "setup_step", step: "head_neutral" });
    expect(s0.vibration.confirmed).toBe(false);
  });

  it("defaults to the first segment without a completed attempt", () => {
    const s0 = open(7, { resume: true, segments_seen: fullThroughB1 });
    const pre = runSetup(s0).state;
    const brk = must(pre, cmd("next")).state;
    expect(started(must(brk, cmd("next")).effects)).toEqual(["B2#2"]);
  });

  it("refuses to skip a block that is not complete on disk, unless forced, and notes the force", () => {
    const partial = seen(["PR1", 1, true], ["PR2", 1, true], ["B1", 1, false]);
    const bad = step(initialState(), { type: "open_participant", participant_no: 7, resume: true, resume_at: "B3", segments_seen: partial }, cfg);
    expect(bad.rejected).toMatch(/B1, B2 has no completed attempt/);
    const forced = must(initialState(), { type: "open_participant", participant_no: 7, resume: true, resume_at: "B3", segments_seen: partial, force_resume: true });
    expect(forced.effects.some((e) => e.type === "log_note" && /forced/.test(e.text))).toBe(true);
  });

  it("refuses a resume point that is not a block, and resumes at the end form when everything is done", () => {
    expect(step(initialState(), { type: "open_participant", participant_no: 7, resume: true, resume_at: "CO_aud" }, cfg).rejected).toMatch(/not a block/);
    const all = seen(["CO_aud", 1, true], ["CO_hap", 1, true], ["PR1", 1, true], ["PR2", 1, true], ["B1", 1, true], ["B2", 1, true], ["B3", 1, true], ["B4", 1, true], ["B5", 1, true]);
    const pre = runSetup(open(7, { resume: true, segments_seen: all })).state;
    expect(must(pre, cmd("next")).state.name).toBe("end_form");
  });

  it("a fresh login ignores nothing: with no resume flag the first start is attempt 1", () => {
    const { state } = runSetup(open(7, { segments_seen: [] }));
    expect(nextAttempt(state.ledger, "PR1")).toBe(1);
  });

  it("a ledger with a higher attempt on disk gives attempt + 1 even for a redo after a reload", () => {
    const s0 = open(7, { resume: true, resume_at: "B1", segments_seen: seen(["PR1", 1, true], ["PR2", 1, true], ["B1", 1, false], ["B1", 2, false], ["B1", 3, false]) });
    const pre = runSetup(s0).state;
    const brk = must(pre, cmd("next")).state;
    expect(started(must(brk, cmd("next")).effects)).toEqual(["B1#4"]);
  });
});

describe("aborting the whole session", () => {
  it("abort outside a block ends the session as aborted", () => {
    const s = toInstructions();
    const r = must(s, cmd("abort"));
    expect(r.state.name).toBe("done");
    expect(r.state.endedAs).toBe("aborted");
    expect(r.effects).toContainEqual({ type: "session_end", reason: "aborted" });
    expect(step(r.state, cmd("abort"), cfg).rejected).toMatch(/no session/);
  });

  it("abort in a block stops only the block", () => {
    const s = must(toInstructions(), cmd("next")).state;
    const r = must(s, cmd("abort"));
    expect(r.state.name).toBe("block_running");
    expect(r.effects.some((e) => e.type === "session_end")).toBe(false);
  });
});

describe("guards", () => {
  it("segment_ended, step_done and answers are refused when nothing is waiting for them", () => {
    const s = open();
    expect(step(s, { type: "segment_ended", completed: true, reason: null }, cfg).rejected).toMatch(/no segment is running/);
    expect(step(s, { type: "step_done", step: "head_neutral" }, cfg).rejected).toMatch(/no head calibration/);
    expect(step(s, { type: "pulse_sent", preflight_id: 1 }, cfg).rejected).toMatch(/no vibration pulse was requested/);
    expect(step(s, { type: "step_failed", step: "vibration", reason: "x" }, cfg).rejected).toMatch(/was not running/);
  });

  it("is pure: it never changes the state it is given", () => {
    const s = toInstructions();
    const frozen = JSON.stringify(s);
    for (const c of ["next", "pause", "resume", "abort", "redo"] as const) step(s, cmd(c), cfg);
    step(s, { type: "form_submitted", form: "end", answers: goodEnd }, cfg);
    expect(JSON.stringify(s)).toBe(frozen);
  });
});

describe("transition table: every state against every operator command", () => {
  /** Build one state of each name. */
  function statesByName(): Record<StateName, SessionState> {
    const login = initialState();
    const setup = open();
    const preflight = runSetup(open()).state;
    const instructions = must(preflight, cmd("next")).state;
    const running = must(instructions, cmd("next")).state; // PR1
    const brk = must(running, { type: "segment_ended", completed: true, reason: null }).state;
    let f = brk;
    while (f.name !== "post_block_form") f = f.name === "block_running" ? must(f, { type: "segment_ended", completed: true, reason: null }).state : must(f, cmd("next")).state;
    const postBlock = f;
    let e = f;
    while (e.name !== "end_form") {
      e =
        e.name === "block_running"
          ? must(e, { type: "segment_ended", completed: true, reason: null }).state
          : e.name === "post_block_form"
            ? must(e, { type: "form_submitted", form: "post_block", answers: goodPostBlock() }).state
            : must(e, cmd("next")).state;
    }
    const done = must(e, { type: "form_submitted", form: "end", answers: goodEnd }).state;
    return { login, setup, preflight, instructions, break: brk, block_running: running, post_block_form: postBlock, end_form: e, done };
  }

  // "ok" means accepted, "no" means refused. Written out so a change to the machine shows up here.
  const table: Record<StateName, Record<OperatorCommand, "ok" | "no">> = {
    login: { next: "no", pause: "no", resume: "no", abort: "no", redo: "no", preflight: "no" },
    setup: { next: "ok", pause: "ok", resume: "no", abort: "ok", redo: "no", preflight: "ok" },
    preflight: { next: "ok", pause: "ok", resume: "no", abort: "ok", redo: "ok", preflight: "ok" },
    instructions: { next: "ok", pause: "ok", resume: "no", abort: "ok", redo: "no", preflight: "no" },
    break: { next: "ok", pause: "ok", resume: "no", abort: "ok", redo: "ok", preflight: "no" },
    block_running: { next: "no", pause: "ok", resume: "no", abort: "ok", redo: "no", preflight: "no" },
    post_block_form: { next: "no", pause: "no", resume: "no", abort: "ok", redo: "no", preflight: "no" },
    end_form: { next: "no", pause: "no", resume: "no", abort: "ok", redo: "no", preflight: "no" },
    done: { next: "no", pause: "no", resume: "no", abort: "no", redo: "no", preflight: "no" },
  };

  const states = statesByName();
  for (const name of Object.keys(table) as StateName[]) {
    for (const c of ["next", "pause", "resume", "abort", "redo", "preflight"] as const) {
      it(`${name} + ${c} is ${table[name][c] === "ok" ? "accepted" : "refused"}`, () => {
        const s = states[name];
        expect(s.name).toBe(name);
        const r = step(s, cmd(c), cfg);
        if (table[name][c] === "ok") {
          expect(r.rejected).toBeNull();
          expect(r.state.name).toBeTruthy();
        } else {
          expect(r.rejected).toEqual(expect.any(String));
          expect(r.state).toBe(s);
          expect(r.effects).toEqual([]);
        }
      });
    }
  }

  it("every accepted command is logged as an operator_command effect, a refused one is not", () => {
    for (const [name, s] of Object.entries(states)) {
      for (const c of ["next", "pause", "resume", "abort", "redo", "preflight"] as const) {
        const r = step(s, cmd(c), cfg);
        const logged = r.effects.filter((e) => e.type === "log_command");
        expect(logged.length, `${name}+${c}`).toBe(r.rejected ? 0 : 1);
      }
    }
  });
});

describe("a questionnaire after every measured block (questionnaire.afterEveryBlock true, contract v6)", () => {
  beforeEach(() => {
    cfg = cfgEvery;
  });
  afterEach(() => {
    cfg = cfgLegacy;
  });
  const KIND_OF: Record<string, string> = { B1: "game_alone", B2: "clap_alone", B3: "clap_alone", B4: "combined", B5: "combined" };

  /** Walk to the end, submitting for each form exactly the items its block kind asks. */
  function runEvery(s0: SessionState): { state: SessionState; effects: Effect[]; started: string[]; formAgenda: string[] } {
    let s = s0;
    const effects: Effect[] = [];
    const formAgenda: string[] = [];
    for (let guard = 0; guard < 80 && s.name !== "done"; guard++) {
      let r;
      if (s.name === "instructions" || s.name === "break") r = must(s, cmd("next"));
      else if (s.name === "block_running") r = must(s, { type: "segment_ended", completed: true, reason: null });
      else if (s.name === "post_block_form") {
        const st = s.agenda[s.cursor]!;
        if (st.kind !== "form") throw new Error("not a form step");
        formAgenda.push(`${st.after}:${st.blockKind}`);
        const answers = Object.fromEntries(itemsOf("post_block", st.blockKind).map((k) => [k, k.startsWith("tlx_") ? 40 : 5]));
        r = must(s, { type: "form_submitted", form: "post_block", answers });
      } else if (s.name === "end_form") r = must(s, { type: "form_submitted", form: "end", answers: goodEnd });
      else throw new Error(`unexpected state ${s.name}`);
      s = r.state;
      effects.push(...r.effects);
    }
    return { state: s, effects, started: started(effects), formAgenda };
  }

  it("the agenda has a form after each of B1 to B5 (never after practice) and the end form, each with its block kind", () => {
    for (const no of [7, 8]) {
      const { state, formAgenda, effects, started: segs } = runEvery(toInstructions(no));
      expect(segs).toEqual(["PR1#1", "PR2#1", "B1#1", "B2#1", "B3#1", "B4#1", "B5#1"]);
      expect(formAgenda).toEqual(["B1:game_alone", "B2:clap_alone", "B3:clap_alone", "B4:combined", "B5:combined"]);
      const forms = effects.filter((e) => e.type === "save_form") as { segment: string | null; attempt: number | null; answers: Record<string, unknown> }[];
      expect(forms.map((f) => f.segment)).toEqual(["B1", "B2", "B3", "B4", "B5", null]);
      expect(forms.map((f) => f.attempt)).toEqual([1, 1, 1, 1, 1, null]);
      for (const f of forms.slice(0, 5)) expect(Object.keys(f.answers), String(f.segment)).toEqual([...POST_BLOCK_ITEMS_BY_KIND[KIND_OF[f.segment!] as keyof typeof POST_BLOCK_ITEMS_BY_KIND]]);
      expect(state.endedAs).toBe("completed");
    }
  });

  it("after B1 the participant gets a form before the break, then B2 follows as before", () => {
    let s = toInstructions();
    for (let i = 0; i < 12 && s.name !== "post_block_form"; i++) s = s.name === "block_running" ? must(s, { type: "segment_ended", completed: true, reason: null }).state : must(s, cmd("next")).state;
    expect(s.current).toBeNull();
    expect(s.lastEnded?.spec.id).toBe("B1");
    expect(must(s, { type: "form_submitted", form: "post_block", answers: Object.fromEntries(TLX_ITEMS.map((k) => [k, 10])) }).state.name).toBe("break");
  });

  it("refuses a form that lacks an item of its block kind, and the original nine are not enough after B4", () => {
    let s = toInstructions();
    let guard = 0;
    while (!(s.name === "post_block_form" && s.lastEnded?.spec.id === "B2") && guard++ < 40) {
      s = s.name === "block_running" ? must(s, { type: "segment_ended", completed: true, reason: null }).state : s.name === "post_block_form" ? must(s, { type: "form_submitted", form: "post_block", answers: goodPostBlock() }).state : must(s, cmd("next")).state;
    }
    expect(s.lastEnded?.spec.id).toBe("B2");
    const tlxOnly = Object.fromEntries(TLX_ITEMS.map((k) => [k, 10]));
    expect(step(s, { type: "form_submitted", form: "post_block", answers: tlxOnly }, cfg).rejected).toMatch(/rating_claps_match is missing/);
    const clap = Object.fromEntries(itemsOf("post_block", "clap_alone").map((k) => [k, 4]));
    expect(must(s, { type: "form_submitted", form: "post_block", answers: clap }).effects.find((e) => e.type === "save_form")).toMatchObject({ segment: "B2", attempt: 1 });
  });

  it("with the flag false the same participant gets forms after B4 and B5 only (identical to before)", () => {
    cfg = cfgLegacy;
    const { formAgenda, effects } = runEvery(toInstructions());
    expect(formAgenda).toEqual(["B4:undefined", "B5:undefined"]);
    expect(effects.filter((e) => e.type === "save_form").map((f) => (f as { segment: string | null }).segment)).toEqual(["B4", "B5", null]);
  });
});
