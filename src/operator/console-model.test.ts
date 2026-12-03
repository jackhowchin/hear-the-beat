import { describe, expect, it } from "vitest";
import type { AppStatus } from "../shared/protocols/operator";
import { masterMs } from "../shared/time";
import {
  ALERT_LINES_MAX,
  EMPTY_PROGRESS,
  deriveAlerts,
  deriveChips,
  deriveCommands,
  deriveHeadline,
  deriveProgress,
  nextCommand,
  nextWaiting,
  orderGroupFor,
  recordProgress,
  segmentWords,
} from "./console-model";
import { deriveOperatorView } from "./operator-model";

const hub = { name: "hub", state: "ok", detail: "connected" } as const;

const app = (over: Partial<AppStatus> = {}): AppStatus => ({
  phase: "blocks",
  block: { segment: "B3", attempt: 1, state: "running", elapsed_ms: 65_000 },
  mic: { t_master_ms: masterMs(1), peak_dbfs: -12, rms_dbfs: -30, clipping: false },
  participant_id: "P07",
  phone: { connected: true, armed: true, engine_running: true, model: "iPhone 13", last_heartbeat_age_ms: null, rtt_ms: 4.25 },
  links: [
    { name: "clock", state: "ok", detail: "performance.now() of this tab" },
    { name: "logger", state: "ok", detail: "connected" },
    { name: "audio and mic", state: "ok", detail: "mic open" },
    { name: "phone", state: "ok", detail: "armed" },
    { name: "game", state: "ok", detail: "ready" },
    { name: "webcam and head tracker", state: "ok", detail: "tracking" },
    { name: "tab", state: "ok", detail: "visible and in front" },
    { name: "operator", state: "ok", detail: "relayed" },
    { name: "vibration", state: "ok", detail: "confirmed" },
    { name: "next", state: "ok", detail: "press next to start B4 (combined, aud)" },
  ],
  preflight_pending: null,
  notice: null,
  ...over,
});

describe("order group and segment words", () => {
  it("derives the group from the participant number by the rule", () => {
    expect(orderGroupFor("P07", EMPTY_PROGRESS)).toEqual({ group: "aud_first", source: "rule" });
    expect(orderGroupFor("P08", EMPTY_PROGRESS)).toEqual({ group: "hap_first", source: "rule" });
    expect(orderGroupFor(null, EMPTY_PROGRESS)).toBeNull();
    expect(orderGroupFor("guest", EMPTY_PROGRESS)).toBeNull();
  });

  it("lets a modality the next line showed override the rule (a group override at login)", () => {
    const seen = recordProgress(EMPTY_PROGRESS, app({ block: { segment: null, attempt: null, state: "idle", elapsed_ms: null }, links: [{ name: "next", state: "ok", detail: "press next to start B2 (clap alone, hap)" }] }));
    expect(orderGroupFor("P07", seen)).toEqual({ group: "hap_first", source: "observed" });
  });

  it("says what a segment is in words", () => {
    expect(segmentWords("B3", "aud_first")).toBe("B3, clap alone, vibration");
    expect(segmentWords("B3", "hap_first")).toBe("B3, clap alone, sound");
    expect(segmentWords("B1", "aud_first")).toBe("B1, game alone");
    expect(segmentWords("B4", "hap_first")).toBe("B4, game and clap, vibration");
    expect(segmentWords("PR2", "aud_first")).toBe("PR2, practice, vibration");
    expect(segmentWords("CO_aud", null)).toBe("CO_aud, cue only, sound");
    expect(segmentWords("CAL", null)).toBe("CAL, calibration");
    expect(segmentWords("B3", null)).toBe("B3");
  });
});

describe("headline", () => {
  it("names the participant, the group and the segment with its attempt and state", () => {
    const a = app({ block: { segment: "B3", attempt: 2, state: "running", elapsed_ms: 65_000 } });
    const v = deriveOperatorView(a, hub, 0, 0);
    const hl = deriveHeadline(a, v, recordProgress(EMPTY_PROGRESS, a));
    expect(hl).toMatchObject({ participant: "P07", group: "sound first", segment: "B3, clap alone, vibration, attempt 2", state: "running 1:05", stateKind: "ok" });
  });

  it("falls back to the phase when no segment is active, and says when there is no participant", () => {
    const a = app({ phase: "setup", block: { segment: null, attempt: null, state: "idle", elapsed_ms: null } });
    const hl = deriveHeadline(a, deriveOperatorView(a, hub, 0, 0), EMPTY_PROGRESS);
    expect(hl.segment).toBe("Setup");
    const none = deriveHeadline(null, deriveOperatorView(null, hub, 0, null), EMPTY_PROGRESS);
    expect(none).toMatchObject({ participant: "no participant yet", group: null, segment: "No participant yet" });
  });
});

describe("chips", () => {
  it("gives one short chip per known row, in a fixed order, ok ones without detail text", () => {
    const chips = deriveChips(app().links);
    expect(chips.map((c) => c.label)).toEqual(["clock", "logger", "audio", "phone", "game", "webcam", "tab", "operator", "vibration"]);
    expect(chips.every((c) => c.state === "ok")).toBe(true);
  });

  it("keeps the detail of a row for the chip, so warn and fail chips can show it", () => {
    const links = app().links.map((l) => (l.name === "phone" ? { ...l, state: "fail" as const, detail: "not armed" } : l));
    expect(deriveChips(links).find((c) => c.label === "phone")).toMatchObject({ state: "fail", detail: "not armed" });
  });

  it("matches real port names loosely and skips rows the app did not send", () => {
    const chips = deriveChips([{ name: "haptic", state: "warn", detail: "x" }, { name: "camera", state: "ok", detail: "y" }]);
    expect(chips.map((c) => c.label)).toEqual(["phone", "webcam"]);
  });
});

describe("alerts", () => {
  it("lists only non-ok lines that have no chip, worst first, at most three, and counts the rest", () => {
    const links = [
      ...app().links.filter((l) => l.name !== "next"),
      { name: "next", state: "fail" as const, detail: "cannot start B4: phone: not armed" },
      { name: "message", state: "warn" as const, detail: "next refused: phone: not armed" },
      { name: "note", state: "warn" as const, detail: "one" },
      { name: "note", state: "warn" as const, detail: "two" },
    ];
    const a = app({ links });
    const out = deriveAlerts(a, deriveOperatorView(a, hub, 0, 0));
    expect(out.lines).toHaveLength(ALERT_LINES_MAX);
    expect(out.lines[0]).toMatchObject({ name: "next", state: "fail" });
    expect(out.more).toBe(1);
  });

  it("shows a stale status and a broken hub link", () => {
    const a = app();
    const v = deriveOperatorView(a, { name: "hub", state: "fail", detail: "closed" }, 10_000, 0);
    const names = deriveAlerts(a, v).lines.map((l) => l.name);
    expect(names).toContain("hub");
    expect(names).toContain("status");
  });

  it("does not repeat the notice when a message line already says it", () => {
    const a = app({ notice: "next refused: x", links: [{ name: "message", state: "warn", detail: "next refused: x" }] });
    expect(deriveAlerts(a, deriveOperatorView(a, hub, 0, 0)).lines).toHaveLength(1);
  });

  it("is empty when everything is ok", () => {
    const a = app();
    expect(deriveAlerts(a, deriveOperatorView(a, hub, 0, 0))).toEqual({ lines: [], more: 0 });
  });

  it("shows the app line when no app is connected", () => {
    const v = deriveOperatorView(null, hub, 0, null);
    expect(deriveAlerts(null, v).lines[0]).toMatchObject({ name: "app", state: "fail" });
  });
});

describe("next command", () => {
  it("reads what next does from the next line", () => {
    expect(nextCommand(app().links)).toEqual({ label: "Next: start B4 (combined, aud)", blocked: false });
    expect(nextCommand([{ name: "next", state: "fail", detail: "cannot start B4 (combined, aud): phone: not armed" }])).toEqual({ label: "Next: start B4 (combined, aud)", blocked: true });
    expect(nextCommand([{ name: "next", state: "warn", detail: "nothing to redo yet" }])).toEqual({ label: "Next", blocked: false });
    expect(nextCommand([])).toEqual({ label: "Next", blocked: false });
  });
});

describe("commands that apply", () => {
  const cmds = (a: AppStatus | null) => deriveCommands(a, deriveOperatorView(a, hub, 0, 0));

  it("shows only abort and pause while a block runs", () => {
    expect(cmds(app())).toMatchObject({ next: false, pause: "pause", redo: false, pulse: false, felt: false, abort: "Abort block" });
  });

  it("offers redo after a block ended or was stopped, and next when idle", () => {
    const ended = cmds(app({ block: { segment: "B3", attempt: 1, state: "ended", elapsed_ms: 1 } }));
    expect(ended).toMatchObject({ next: true, redo: true, pulse: false, abort: "End session" });
    expect(cmds(app({ block: { segment: "B3", attempt: 1, state: "aborted", elapsed_ms: 1 } })).redo).toBe(true);
  });

  it("offers the phone pulse in setup and the preflight check only", () => {
    const idle = { segment: null, attempt: null, state: "idle" as const, elapsed_ms: null };
    expect(cmds(app({ phase: "setup", block: idle })).pulse).toBe(true);
    expect(cmds(app({ phase: "preflight", block: idle })).pulse).toBe(true);
    expect(cmds(app({ phase: "blocks", block: idle })).pulse).toBe(false);
  });

  it("shows felt it and did not feel it only while a pulse waits, and resume when paused", () => {
    expect(cmds(app({ phase: "setup", preflight_pending: { preflight_id: 3 } })).felt).toBe(true);
    expect(cmds(app({ block: { segment: "B3", attempt: 1, state: "paused", elapsed_ms: 1 } })).pause).toBe("resume");
  });

  it("shows nothing but next without an app, disabled", () => {
    expect(cmds(null)).toMatchObject({ next: true, nextEnabled: false, pause: null, redo: false, pulse: false, felt: false, abort: null });
  });
});

describe("progress strip", () => {
  const states = (a: AppStatus, mem = recordProgress(EMPTY_PROGRESS, a)) => Object.fromEntries(deriveProgress(a, mem).map((c) => [c.id, c.state]));

  it("lists the nine segments in session order", () => {
    expect(deriveProgress(app(), EMPTY_PROGRESS).map((c) => c.id)).toEqual(["CO_aud", "CO_hap", "PR1", "PR2", "B1", "B2", "B3", "B4", "B5"]);
  });

  it("marks agenda segments before the current one as done, the current one as current, the rest as pending", () => {
    expect(states(app())).toMatchObject({ PR1: "done", PR2: "done", B1: "done", B2: "done", B3: "current", B4: "pending", B5: "pending" });
  });

  it("shows a lined-up segment as next, not current", () => {
    expect(states(app({ phase: "instructions", block: { segment: "PR1", attempt: 1, state: "ready", elapsed_ms: null } })).PR1).toBe("next");
    expect(states(app({ phase: "blocks", block: { segment: "B3", attempt: 1, state: "ready", elapsed_ms: null } }))).toMatchObject({ B2: "done", B3: "next", B4: "pending" });
  });

  it("marks a segment done when it stops running and something else (or nothing) is shown, but not when it aborted", () => {
    const running = app({ phase: "setup", block: { segment: "CO_aud", attempt: 1, state: "running", elapsed_ms: 5 } });
    const gone = app({ phase: "setup", block: { segment: null, attempt: null, state: "idle", elapsed_ms: null } });
    expect(states(gone, recordProgress(recordProgress(EMPTY_PROGRESS, running), gone)).CO_aud).toBe("done");
    const aborted = app({ phase: "setup", block: { segment: "CO_aud", attempt: 1, state: "aborted", elapsed_ms: null } });
    const mem = recordProgress(recordProgress(EMPTY_PROGRESS, running), aborted);
    expect(states(aborted, mem).CO_aud).toBe("stopped");
    expect(mem.ended).toEqual([]);
  });

  it("marks an ended current segment as done and an aborted one as stopped", () => {
    expect(states(app({ block: { segment: "B3", attempt: 1, state: "ended", elapsed_ms: 9 } })).B3).toBe("done");
    expect(states(app({ block: { segment: "B3", attempt: 1, state: "aborted", elapsed_ms: 9 } })).B3).toBe("stopped");
  });

  it("marks everything in the agenda done at the end form and when done", () => {
    const s = states(app({ phase: "end_form", block: { segment: "B5", attempt: 1, state: "ended", elapsed_ms: 1 } }));
    expect(["PR1", "PR2", "B1", "B2", "B3", "B4", "B5"].every((id) => s[id] === "done")).toBe(true);
  });

  it("keeps the agenda pending in setup, and learns the cue-only segments from what it saw end", () => {
    const setupApp = (segment: "CO_aud" | null, state: "running" | "ended" | "idle") => app({ phase: "setup", block: { segment, attempt: segment ? 1 : null, state, elapsed_ms: null } });
    let mem = recordProgress(EMPTY_PROGRESS, setupApp("CO_aud", "running"));
    expect(states(setupApp("CO_aud", "running"), mem)).toMatchObject({ CO_aud: "current", CO_hap: "pending", PR1: "pending", B1: "pending" });
    mem = recordProgress(mem, setupApp("CO_aud", "ended"));
    mem = recordProgress(mem, setupApp(null, "idle"));
    expect(states(setupApp(null, "idle"), mem)).toMatchObject({ CO_aud: "done", CO_hap: "pending" });
  });

  it("counts attempts from what it saw, never less than the current attempt", () => {
    let mem = recordProgress(EMPTY_PROGRESS, app({ block: { segment: "B3", attempt: 1, state: "aborted", elapsed_ms: 1 } }));
    const second = app({ block: { segment: "B3", attempt: 2, state: "running", elapsed_ms: 1 } });
    mem = recordProgress(mem, second);
    expect(deriveProgress(second, mem).find((c) => c.id === "B3")).toMatchObject({ state: "current", attempts: 2 });
    expect(deriveProgress(second, mem).find((c) => c.id === "B2")?.attempts).toBe(0);
  });
});

describe("waiting and the end", () => {
  const idle = { segment: null, attempt: null, state: "idle" as const, elapsed_ms: null };
  const withNext = (state: "ok" | "warn" | "fail", detail: string) => [...app().links.filter((l) => l.name !== "next"), { name: "next", state, detail }];
  const cmds = (a: AppStatus) => deriveCommands(a, deriveOperatorView(a, hub, 0, 0));

  it("does not list a next line that only says what the app is waiting for as a warning", () => {
    const running = app({ links: withNext("warn", "a block is running: abort it to stop") });
    expect(deriveAlerts(running, deriveOperatorView(running, hub, 0, 0)).lines).toEqual([]);
    const form = app({ block: { segment: "B3", attempt: 1, state: "ended", elapsed_ms: 1 }, links: withNext("warn", "waiting for the participant's answers") });
    expect(deriveAlerts(form, deriveOperatorView(form, hub, 0, 0)).lines).toEqual([]);
  });

  it("gives the waiting reason only for a next line in the warn state", () => {
    expect(nextWaiting([{ name: "next", state: "warn", detail: "waiting for the participant's answers" }])).toBe("waiting for the participant's answers");
    expect(nextWaiting([{ name: "next", state: "ok", detail: "press next to start B4 (combined, aud)" }])).toBeNull();
    expect(nextWaiting([{ name: "next", state: "fail", detail: "cannot start B4: phone: not armed" }])).toBeNull();
    expect(nextWaiting([])).toBeNull();
  });

  it("offers nothing to press once the session is done except notes", () => {
    const done = app({ phase: "done", block: { segment: "B5", attempt: 1, state: "ended", elapsed_ms: 1 }, links: withNext("warn", "the session is finished") });
    expect(cmds(done)).toMatchObject({ next: false, pause: null, abort: null, redo: false, pulse: false });
  });

  it("keeps next shown, enabled and unblocked at every setup step the app allows, including after the cue-only segments", () => {
    const steps = ["calibrate the head neutral", "pulse the phone (can you feel this?)", "start CO_aud (cue only, aud)", "start CO_hap (cue only, hap)", "go to the preflight check", "show the instructions"];
    for (const step of steps) {
      const a = app({ phase: "setup", block: idle, links: withNext("ok", `press next to ${step}`) });
      expect(cmds(a)).toMatchObject({ next: true, nextEnabled: true });
      expect(nextCommand(a.links)).toEqual({ label: `Next: ${step}`, blocked: false });
    }
  });
});
