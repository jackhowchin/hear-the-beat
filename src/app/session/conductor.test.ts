import { describe, expect, it } from "vitest";
import type { AppStatus, RelayedOperatorMsg } from "../../shared/protocols/operator";
import type { Unsubscribe } from "../../shared/ports";
import { SessionConductor, participantNoFromId } from "./conductor";
import { DEFAULT_CONFIG } from "../../shared/config";
import { FAKE_SOURCES, answersFor, autopilot, startDryRun } from "./dry-run";
import type { AppOperatorTransport } from "./operator-transport";
import { shortConfig, tick } from "./test-rig";

class StubOperator implements AppOperatorTransport {
  published: AppStatus[] = [];
  private msgs = new Set<(m: RelayedOperatorMsg) => void>();
  private hellos = new Set<() => void>();
  publish(s: AppStatus): void {
    this.published.push(s);
  }
  onMessage(l: (m: RelayedOperatorMsg) => void): Unsubscribe {
    this.msgs.add(l);
    return () => this.msgs.delete(l);
  }
  onHello(l: () => void): Unsubscribe {
    this.hellos.add(l);
    return () => this.hellos.delete(l);
  }
  link() {
    return { name: "operator", state: "ok" as const, detail: "stub" };
  }
  dispose(): void {}
  send(m: RelayedOperatorMsg): void {
    for (const l of this.msgs) l(m);
  }
  hello(): void {
    for (const l of this.hellos) l();
  }
}

describe("participant ids", () => {
  it("reads the number out of a well-formed id and refuses the rest", () => {
    expect(participantNoFromId("P07", DEFAULT_CONFIG)).toBe(7);
    expect(participantNoFromId("P16", DEFAULT_CONFIG)).toBe(16);
    for (const bad of ["P7", "p07", "07", "P007", "P00", "", "P07 ", "P0a"]) expect(participantNoFromId(bad, DEFAULT_CONFIG), bad).toBeNull();
  });
});

describe("login", () => {
  it("refuses a malformed id and does not touch the logger", async () => {
    const { rig, conductor } = await startDryRun();
    const r = await conductor.login({ participant_id: "P7" });
    expect(r.ok).toBe(false);
    expect(conductor.snapshot().loginError).toMatch(/must look like P07/);
    expect(rig.logger.opened).toBeNull();
    expect(conductor.snapshot().state).toBe("login");
  });

  it("refuses an override with no reason before opening any folder", async () => {
    const { rig, conductor } = await startDryRun();
    const r = await conductor.login({ participant_id: "P18", override: { inherits_from_participant_no: 5, order_group: "aud_first", reason: " " } });
    expect(r).toMatchObject({ ok: false });
    expect(rig.logger.opened).toBeNull();
  });

  it("stays at login with the reason when the logger cannot open the folder, then works on the next try", async () => {
    const { rig, conductor } = await startDryRun();
    const open = rig.logger.open.bind(rig.logger);
    rig.logger.open = async () => {
      throw new Error("the server is not running");
    };
    const r = await conductor.login({ participant_id: "P07" });
    expect(r).toEqual({ ok: false, error: "logger: could not open the session folder: the server is not running" });
    expect(conductor.snapshot().state).toBe("login");
    rig.logger.open = open;
    expect(await conductor.login({ participant_id: "P07" })).toEqual({ ok: true });
    expect(conductor.snapshot().state).toBe("setup");
  });

  it("refuses a resume when the logger reports nothing on disk to resume from", async () => {
    const { conductor } = await startDryRun();
    const r = await conductor.login({ participant_id: "P07", resume: true, resume_at: "B3" });
    expect(r.ok).toBe(false);
    expect((r as { error: string }).error).toMatch(/cannot resume at B3/);
    expect(conductor.snapshot().state).toBe("login");
  });

  it("refuses a resume when a logger breaks the contract and omits segments_seen, so nothing can be overwritten", async () => {
    const { rig, conductor } = await startDryRun();
    rig.logger.open = (async () => ({ session_folder: "f" })) as unknown as typeof rig.logger.open;
    const r = await conductor.login({ participant_id: "P07", resume: true, resume_at: "B3" });
    expect(r.ok).toBe(false);
    expect((r as { error: string }).error).toMatch(/did not report which segments are already on disk/);
    expect(conductor.snapshot().state).toBe("login");
  });

  it("will not open a second participant, and wires the events only once", async () => {
    const { rig, conductor } = await startDryRun();
    await conductor.login({ participant_id: "P07" });
    const again = await conductor.login({ participant_id: "P08" });
    expect(again).toEqual({ ok: false, error: "a participant is already open" });
    expect(rig.logger.events.filter((e) => e.ev === "run_start")).toHaveLength(1);
  });

  it("starts the audio in the click that logs in, and carries the hardware into session.json", async () => {
    const { rig, conductor } = await startDryRun();
    await conductor.login({ participant_id: "P07" });
    await tick();
    const session = [...rig.logger.docs].reverse().find((d) => d.kind === "session_json");
    expect(session?.kind === "session_json" && session.body).toMatchObject({ audio_sample_rate: 48_000, hardware: { mic: "FAKE mic", headphones: "FAKE output" } });
  });
});

describe("status: which link, and why", () => {
  it("lists every port, the vibration check and what next would do, and a fake is never green", async () => {
    const { conductor } = await startDryRun();
    await conductor.login({ participant_id: "P07" });
    const lines = conductor.statusLines();
    const names = lines.map((l) => l.name);
    for (const n of ["clock", "logger", "audio", "phone", "game", "webcam", "vibration", "next"]) expect(names, n).toContain(n);
    for (const l of lines.filter((x) => ["logger", "audio", "phone", "game", "webcam"].includes(x.name))) {
      expect(l.state, l.name).toBe("warn");
      expect(l.detail).toContain("[FAKE: dry run]");
    }
    expect(lines.find((l) => l.name === "next")).toMatchObject({ state: "ok", detail: "press next to calibrate the head neutral" });
    expect(lines.find((l) => l.name === "vibration")!.state).toBe("warn");
  });

  it("a refused command names the link and the reason, on the operator's status, and clears with time", async () => {
    const { rig, conductor } = await startDryRun();
    await conductor.login({ participant_id: "P07" });
    rig.haptic.phone.stopEngine("audioSessionInterrupted");
    let r = conductor.command("next"); // head neutral: fine
    expect(r.rejected).toBeNull();
    await tick();
    expect(conductor.snapshot().busy).toBeNull();
    r = conductor.command("next"); // vibration: the phone is not ready
    expect(r.rejected).toMatch(/^phone: .*not armed/);
    const lines = conductor.statusLines();
    expect(lines.find((l) => l.name === "message")!.detail).toMatch(/^next refused: phone: .*not armed/);
    expect(lines.find((l) => l.name === "next")).toMatchObject({ state: "fail" });
    expect(conductor.snapshot().state).toBe("setup");
    rig.clock.advance(DEFAULT_CONFIG.session.refusalVisibleMs + 1);
    expect(conductor.statusLines().some((l) => l.name === "message")).toBe(false);
  });

  it("a failing port blocks the segment that needs it, and says which", async () => {
    const { rig, conductor } = await startDryRun();
    await conductor.login({ participant_id: "P07" });
    await autopilot(rig, conductor, { until: (s) => s.state === "instructions" });
    rig.audio.status = () => ({ name: "audio", state: "fail", detail: "no microphone found" });
    const r = conductor.command("next");
    expect(r.rejected).toBe("audio and mic: no microphone found");
    expect(conductor.snapshot().state).toBe("instructions");
  });

  it("the game and head tracker block a game segment until the head neutral is calibrated this run", async () => {
    const { rig, conductor } = await startDryRun();
    await conductor.login({ participant_id: "P07" });
    await autopilot(rig, conductor, { until: (s) => s.state === "instructions" });
    rig.head.status = () => ({ name: "webcam", state: "fail", detail: "no camera found" });
    expect(conductor.command("next").rejected).toBe("webcam and head tracker: no camera found");
  });

  it("never puts the mic level on the participant side; it goes to the operator status only", async () => {
    const { rig, conductor } = await startDryRun();
    await conductor.login({ participant_id: "P07" });
    const participant = JSON.stringify(conductor.snapshot());
    expect(participant).not.toMatch(/dbfs|peak|rms|mic_level|clipping/);
    expect(participant).not.toMatch(/mic"/);
    expect(conductor.appStatus().mic).toMatchObject({ peak_dbfs: expect.any(Number), rms_dbfs: expect.any(Number) });
    void rig;
  });

  it("reports the phone from its events: connected, armed, model, the clock-sync round trip", async () => {
    const { rig, conductor } = await startDryRun();
    await conductor.login({ participant_id: "P07" });
    await rig.haptic.syncClock(5);
    const phone = conductor.appStatus().phone;
    expect(phone).toMatchObject({ connected: true, armed: true, engine_running: true });
    expect(phone.model).not.toBeNull();
    expect(phone.rtt_ms).not.toBeNull();
    rig.haptic.phone.stopEngine("x");
    expect(conductor.appStatus().phone.engine_running).toBe(false);
  });

  it("reports the block status of a running segment, with elapsed time once it runs", async () => {
    const { rig, conductor } = await startDryRun();
    await conductor.login({ participant_id: "P07" });
    const seen: AppStatus["block"][] = [];
    await autopilot(rig, conductor, {
      until: (s) => s.setup.done.includes("CO_aud"),
      hook: ({ conductor: c, snap }) => {
        if (snap.current) seen.push(c.appStatus().block);
        return false;
      },
    });
    const states = [...new Set(seen.map((b) => b.state))];
    expect(states).toEqual(expect.arrayContaining(["countdown", "running"]));
    expect(seen.filter((b) => b.state === "running").every((b) => b.segment === "CO_aud" && b.attempt === 1 && (b.elapsed_ms ?? -1) >= 0)).toBe(true);
    expect(seen.filter((b) => b.state === "countdown").every((b) => b.elapsed_ms === null)).toBe(true);
  });
});

describe("the operator", () => {
  async function withOperator() {
    const { rig } = await startDryRun();
    const operator = new StubOperator();
    const conductor = new SessionConductor({
      ports: rig.ports,
      sources: FAKE_SOURCES,
      cfg: rig.cfg,
      operator,
      env: { userAgent: "test", gitHash: null, laptop: null, pageLoadIso: "2026-12-09T13:00:00.000Z" },
      stamp: () => "2026-12-09T13-02",
      afterLogin: () => rig.haptic.connect(),
    });
    await conductor.login({ participant_id: "P07" });
    return { rig, conductor, operator };
  }

  it("runs the session from relayed commands, logs each as operator_command, and answers the vibration check", async () => {
    const { rig, conductor, operator } = await withOperator();
    operator.send({ type: "operator_cmd", cmd: "next" }); // head neutral
    await tick();
    operator.send({ type: "operator_cmd", cmd: "next" }); // pulse
    await tick();
    const pulse = conductor.pendingPulseId();
    expect(pulse).not.toBeNull();
    operator.send({ type: "operator_preflight_answer", preflight_id: pulse!, felt: true });
    expect(conductor.snapshot().setup.done).toEqual(["head_neutral", "vibration"]);
    const cmds = rig.logger.events.filter((e) => e.ev === "operator_command");
    expect(cmds).toHaveLength(2);
    const answers = rig.logger.events.filter((e) => e.ev === "phone_preflight").map((e) => (e.d as { felt: boolean | null }).felt);
    expect(answers).toEqual([null, true]);
  });

  it("a wrong answer id is refused and shown, not applied", async () => {
    const { conductor, operator } = await withOperator();
    operator.send({ type: "operator_cmd", cmd: "next" });
    await tick();
    operator.send({ type: "operator_cmd", cmd: "next" });
    await tick();
    operator.send({ type: "operator_preflight_answer", preflight_id: 999, felt: true });
    expect(conductor.snapshot().setup.done).toEqual(["head_neutral"]);
    expect(conductor.statusLines().find((l) => l.name === "message")!.detail).toMatch(/answer refused: that answer belongs to an older pulse/);
  });

  it("a phone that attached before login is logged at login (the validator needs phone_armed before a haptic block)", async () => {
    const { rig, conductor } = await startDryRun({ phoneConnected: false });
    rig.haptic.connect(); // the hub replays hello and arm to the tab while the session folder is still opening
    await tick();
    expect(rig.logger.events.filter((e) => e.src === "phone")).toEqual([]); // nothing can be logged before login
    await conductor.login({ participant_id: "P07" });
    const evs = rig.logger.events;
    const at = (name: string) => evs.findIndex((e) => e.ev === name);
    expect(at("phone_connected")).toBeGreaterThan(at("config_snapshot"));
    expect(at("phone_armed")).toBeGreaterThan(at("phone_connected") - 1);
    expect(evs.filter((e) => e.ev === "phone_armed").length).toBeGreaterThanOrEqual(1);
  });

  it("the preflight command pulses the phone on demand and the status carries the pending pulse and the refusal as fields", async () => {
    const { rig, conductor, operator } = await withOperator();
    expect(conductor.appStatus()).toMatchObject({ preflight_pending: null, notice: null });
    operator.send({ type: "operator_cmd", cmd: "preflight" }); // before head neutral: allowed, it is a pulse on demand
    await tick();
    const pulse = conductor.pendingPulseId();
    expect(pulse).not.toBeNull();
    expect(conductor.appStatus().preflight_pending).toEqual({ preflight_id: pulse });
    // a second press makes a new pulse, and the old id is then refused
    operator.send({ type: "operator_cmd", cmd: "preflight" });
    await tick();
    expect(conductor.pendingPulseId()).not.toBe(pulse);
    operator.send({ type: "operator_preflight_answer", preflight_id: pulse!, felt: true });
    expect(conductor.appStatus().notice).toMatch(/answer refused: that answer belongs to an older pulse/);
    expect(conductor.appStatus().links.some((l) => l.name === "message")).toBe(false);
    operator.send({ type: "operator_preflight_answer", preflight_id: conductor.pendingPulseId()!, felt: true });
    expect(conductor.appStatus().preflight_pending).toBeNull();
    expect(rig.logger.events.filter((e) => e.ev === "operator_command").map((e) => (e.d as { cmd: string }).cmd)).toEqual(["preflight", "preflight"]);
  });

  it("logs a note with the block and attempt it was made in", async () => {
    const { rig, conductor, operator } = await withOperator();
    operator.send({ type: "operator_note", text: "belt slipped" });
    expect(rig.logger.events.at(-1)).toMatchObject({ ev: "operator_note", block: null, d: { text: "belt slipped" } });
    await autopilot(rig, conductor, {
      until: (s) => s.current?.spec.id === "CO_aud" && s.flow?.state === "running",
    });
    operator.send({ type: "operator_note", text: "participant coughed" });
    expect(rig.logger.events.at(-1)).toMatchObject({ ev: "operator_note", block: "CO_aud", attempt: 1, d: { text: "participant coughed" } });
  });

  it("publishes the status on change (throttled), at hello, and on demand", async () => {
    const { rig, conductor, operator } = await withOperator();
    operator.published = [];
    conductor.command("next");
    expect(operator.published).toHaveLength(0); // throttled
    rig.clock.advance(DEFAULT_CONFIG.session.statusPublishIntervalMs);
    expect(operator.published).toHaveLength(1);
    operator.hello();
    expect(operator.published).toHaveLength(2);
    expect(operator.published.at(-1)).toMatchObject({ phase: "setup", participant_id: "P07" });
    expect(operator.published.at(-1)!.links.map((l) => l.name)).toEqual(expect.arrayContaining(["operator", "vibration", "next"]));
  });
});

describe("a phone that drops out during a haptic block", () => {
  it("aborts the block at once with the reason, ready for a redo", async () => {
    const { rig, conductor } = await startDryRun();
    await conductor.login({ participant_id: "P08" }); // vibration first: B2 is a haptic block
    let tripped = false;
    await autopilot(rig, conductor, {
      until: (s) => s.state === "break" && s.lastEnded?.spec.id === "B2" && !s.lastEnded.completed,
      hook: ({ rig: r, snap }) => {
        if (!tripped && snap.current?.spec.id === "B2" && snap.flow?.state === "running" && r.clock.nowMs() > snap.flow.t0! + 2000) {
          tripped = true;
          r.haptic.phone.stopEngine("audioSessionInterrupted");
        }
        return false;
      },
    });
    const abort = rig.logger.events.find((e) => e.ev === "block_abort")!;
    expect(abort).toMatchObject({ block: "B2", attempt: 1, d: { reason: "engine_stopped" } });
    expect(conductor.snapshot().lastEnded).toMatchObject({ completed: false });
    expect(conductor.statusLines().some((l) => l.name === "note" && /B2 attempt 1 did not complete: engine_stopped/.test(l.detail))).toBe(true);
    // redo is refused until the phone is ready again, and says so
    expect(conductor.command("redo").rejected).toMatch(/^phone: .*not armed/);
  });
});

describe("forms through the conductor", () => {
  it("keeps the first form (after B1, TLX only) open on an incomplete answer and closes it on a complete one", async () => {
    const { rig, conductor } = await startDryRun();
    await conductor.login({ participant_id: "P07" });
    await autopilot(rig, conductor, { until: (s) => s.state === "post_block_form" });
    const snap = conductor.snapshot();
    expect(snap.form).toEqual({ kind: "post_block", after: "B1", blockKind: "game_alone" });
    expect(conductor.submitForm("post_block", { tlx_mental: 40 }).ok).toBe(false);
    expect(conductor.snapshot().state).toBe("post_block_form");
    expect(conductor.submitForm("post_block", answersFor("post_block", { blockKind: "game_alone" })).ok).toBe(true);
    expect(conductor.snapshot().state).toBe("break");
  });

  it("with questionnaire.afterEveryBlock false the first form is the original one after B4", async () => {
    const { rig, conductor } = await startDryRun({ cfg: shortConfig({ questionnaire: { afterEveryBlock: false } }) });
    await conductor.login({ participant_id: "P07" });
    await autopilot(rig, conductor, { until: (s) => s.state === "post_block_form" });
    const snap = conductor.snapshot();
    expect(snap.form).toEqual({ kind: "post_block", after: "B4", blockKind: null });
    const bad = conductor.submitForm("post_block", { rating_follow_beat: 4 });
    expect(bad.ok).toBe(false);
    expect(conductor.snapshot().state).toBe("post_block_form");
    expect(conductor.submitForm("post_block", answersFor("post_block")).ok).toBe(true);
    expect(conductor.snapshot().state).toBe("break");
  });
});

describe("dispose", () => {
  it("stops the running block, the publishing and every subscription", async () => {
    const { rig, conductor } = await startDryRun();
    await conductor.login({ participant_id: "P07" });
    conductor.startPublishing();
    conductor.dispose();
    const n = rig.logger.events.length;
    rig.clock.advance(5000);
    expect(rig.logger.events.length).toBe(n);
  });
});

describe("page links", () => {
  it("a page link in fail (a hidden tab) shows on the status and blocks a segment, with its reason", async () => {
    const { rig } = await startDryRun();
    let visible = true;
    const conductor = new SessionConductor({
      ports: rig.ports,
      sources: FAKE_SOURCES,
      cfg: rig.cfg,
      env: { userAgent: "test", gitHash: null, laptop: null, pageLoadIso: "2026-12-09T13:00:00.000Z" },
      stamp: () => "2026-12-09T13-02",
      afterLogin: () => rig.haptic.connect(),
      extraLinks: () => [visible ? { name: "tab", state: "ok", detail: "visible and in front" } : { name: "tab", state: "fail", detail: "this tab is hidden" }],
    });
    await conductor.login({ participant_id: "P07" });
    await autopilot(rig, conductor, { until: (s) => s.setup.done.includes("vibration") });
    visible = false;
    expect(conductor.statusLines().find((l) => l.name === "tab")).toMatchObject({ state: "fail" });
    expect(conductor.command("next").rejected).toBe("tab: this tab is hidden");
    visible = true;
    expect(conductor.command("next").rejected).toBeNull();
  });
});

describe("recording length is enforced for a real audio port only", () => {
  async function runCoAud(audioKind: "real" | "fake") {
    const { rig } = await startDryRun();
    const orig = rig.audio.stopBlock.bind(rig.audio);
    rig.audio.stopBlock = async () => ({ ...(await orig()), total_frames: 1000 });
    const conductor = new SessionConductor({
      ports: rig.ports,
      sources: { ...FAKE_SOURCES, audio: { kind: audioKind, why: "test" } },
      cfg: rig.cfg,
      env: { userAgent: "test", gitHash: null, laptop: null, pageLoadIso: "2026-12-09T13:00:00.000Z" },
      stamp: () => "2026-12-09T13-02",
      afterLogin: () => rig.haptic.connect(),
    });
    await conductor.login({ participant_id: "P07" });
    await autopilot(rig, conductor, { until: (s) => s.lastEnded?.spec.id === "CO_aud" });
    return conductor;
  }

  it("a real audio port that records the wrong length makes the segment not complete", async () => {
    const c = await runCoAud("real");
    expect(c.snapshot().lastEnded).toMatchObject({ completed: false });
    expect(c.statusLines().some((l) => /wav_length/.test(l.detail))).toBe(true);
  });

  it("a fake audio port only produces a warning, so a demo with fake audio can finish a block", async () => {
    const c = await runCoAud("fake");
    expect(c.snapshot().lastEnded).toMatchObject({ completed: true });
    expect(c.statusLines().some((l) => /not enforced with a fake audio port/.test(l.detail))).toBe(true);
  });
});
