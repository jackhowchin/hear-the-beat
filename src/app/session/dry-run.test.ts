import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { describe, expect, it } from "vitest";
import { parseLogEvent, serializeEvent, type LogEvent } from "../../shared/events";
import { FORMS_CSV_COLUMNS, NEW_RATING_ITEMS, OPTIONAL_END_ITEMS, POST_BLOCK_ITEMS_BY_KIND, FORM_ITEMS, blockFormKind } from "../../shared/forms";
import { makeRunId } from "../../shared/ids";
import { parseLoggerClientMsg, type DocPut } from "../../shared/protocols/logger";
import { createEventBuilder } from "../../shared/events";
import { writeSessionFolder } from "./dry-run-folder";
import { answersFor, autopilot, runDryRun, segmentList, startDryRun } from "./dry-run";
import { shortConfig, driveUntil } from "./test-rig";

function validatorEntryForExtras(): string | undefined {
  return ["main.ts", "index.ts", "cli.ts"].map((f) => join(process.cwd(), "tools", "validate-session", f)).find((p) => existsSync(p));
}

const ndjsonLines = (text: string): string[] => text.split("\n").filter((l) => l.length > 0);

describe("scripted fake session, all blocks, every contract parser accepts it", () => {
  it("runs setup, practice, B1 to B5, both forms and ends, for a sound-first participant", async () => {
    const { rig, started, conductor } = await runDryRun({ participantNo: 7 });
    expect(segmentList(started)).toEqual(["CO_aud", "CO_hap", "PR1", "PR2", "B1", "B2", "B3", "B4", "B5"]);
    expect(started.every((s) => s.endsWith("#1"))).toBe(true);
    expect(conductor.snapshot().state).toBe("done");
    expect(conductor.snapshot().endedAs).toBe("completed");

    const events = rig.logger.events;
    // run_start first, then the config, then the session
    expect(events.slice(0, 3).map((e) => e.ev)).toEqual(["run_start", "config_snapshot", "session_start"]);
    expect(events.at(-1)!.ev).toBe("session_end");
    expect(events.map((e) => e.seq)).toEqual(events.map((_, i) => i));
    // every event passes the shared parser, as an NDJSON line
    for (const e of events) expect(parseLogEvent(serializeEvent(e)), `${e.src}/${e.ev}`).toMatchObject({ ok: true });
    // master time never runs backwards within the run
    for (let i = 1; i < events.length; i++) expect(events[i]!.t, `event ${i} ${events[i]!.ev}`).toBeGreaterThanOrEqual(events[i - 1]!.t);
  });

  it("starts every block with block_start and ends it with block_end, once per segment attempt", async () => {
    const { rig } = await runDryRun({ participantNo: 8 });
    const starts = rig.logger.events.filter((e) => e.ev === "block_start").map((e) => e.block);
    const ends = rig.logger.events.filter((e) => e.ev === "block_end").map((e) => e.block);
    expect(starts).toEqual(["CO_aud", "CO_hap", "PR1", "PR2", "B1", "B2", "B3", "B4", "B5"]);
    expect(ends).toEqual(starts);
    expect(rig.logger.events.filter((e) => e.ev === "block_abort")).toHaveLength(0);
  });

  it("uses the counterbalanced order: P08 starts with vibration, P07 with sound", async () => {
    const odd = await runDryRun({ participantNo: 7 });
    const even = await runDryRun({ participantNo: 8 });
    const modalities = (r: typeof odd) => r.rig.logger.events.filter((e) => e.ev === "block_start" && ["B2", "B3", "B4", "B5"].includes(e.block ?? "")).map((e) => (e.d as { modality: string }).modality);
    expect(modalities(odd)).toEqual(["aud", "hap", "aud", "hap"]);
    expect(modalities(even)).toEqual(["hap", "aud", "hap", "aud"]);
  });

  it("every document is accepted by the logger protocol parser, as the message that would carry it", async () => {
    const { rig } = await runDryRun({ participantNo: 7 });
    const run = makeRunId(1);
    let id = 0;
    for (const doc of rig.logger.docs as DocPut[]) {
      const r = parseLoggerClientMsg({ type: "put_doc", run, id: id++, doc });
      expect(r.ok, `put_doc ${doc.kind}`).toBe(true);
    }
    const builder = createEventBuilder(run);
    const batch = rig.logger.events.map((e) => ({ ...e, seq: builder.nextSeq, run }) as LogEvent);
    expect(parseLoggerClientMsg({ type: "events", run, events: batch.slice(0, 50) }).ok).toBe(true);
    expect(parseLoggerClientMsg({ type: "roll_batch", run, batch: 0, rows: rig.logger.rolls.slice(0, 10) }).ok).toBe(true);
    expect(parseLoggerClientMsg({ type: "pcm_end", run, segment: "B2", attempt: 1, chunk_count: 1, total_frames: 1 }).ok).toBe(true);
  });

  it("writes block meta and beats for every segment, session.json with the hardware, and a form for every block B1 to B5 and the end", async () => {
    const { rig } = await runDryRun({ participantNo: 7 });
    const docs = rig.logger.docs;
    const finalMeta = new Map<string, Extract<DocPut, { kind: "block_meta" }>>();
    for (const d of docs) if (d.kind === "block_meta") finalMeta.set(`${d.segment}#${d.attempt}`, d);
    expect([...finalMeta.keys()].sort()).toEqual(["B1#1", "B2#1", "B3#1", "B4#1", "B5#1", "CO_aud#1", "CO_hap#1", "PR1#1", "PR2#1"].sort());
    for (const d of finalMeta.values()) expect(d.body.completed, `${d.segment} completed`).toBe(true);
    const beats = docs.flatMap((d) => (d.kind === "beats" ? [`${d.segment}#${d.attempt}`] : []));
    expect(beats.sort()).toEqual(["B2#1", "B3#1", "B4#1", "B5#1", "CO_aud#1", "CO_hap#1", "PR1#1", "PR2#1"].sort()); // B1 has no cue, so no beats file

    const session = [...docs].reverse().find((d) => d.kind === "session_json");
    expect(session?.kind === "session_json" && session.body).toMatchObject({
      participant_id: "P07",
      order_group: "aud_first",
      group_source: "derived",
      audio_sample_rate: 48_000,
      chrome_version: "146.0.0.0",
      hardware: { mic: "FAKE mic", phone_model: expect.any(String), laptop: "dry-run laptop" },
    });

    const forms = docs.flatMap((d) => (d.kind === "form_row" ? [d] : []));
    expect(forms.map((f) => `${f.segment}#${f.attempt}`)).toEqual(["B1#1", "B2#1", "B3#1", "B4#1", "B5#1", "null#null"]);
    const submitted = rig.logger.events.filter((e) => e.ev === "form_submitted");
    expect(submitted.map((e) => (e.d as { form: string }).form)).toEqual(["post_block", "post_block", "post_block", "post_block", "post_block", "end"]);
    expect(submitted.map((e) => e.block)).toEqual(["B1", "B2", "B3", "B4", "B5", null]);
    for (const f of forms) for (const k of Object.keys(f.answers)) expect(FORMS_CSV_COLUMNS).toContain(k);
    // Each block's form holds exactly the items of its block kind.
    const kindOf: Record<string, string> = { B1: "game_alone", B2: "clap_alone", B3: "clap_alone", B4: "combined", B5: "combined" };
    for (const f of forms.filter((x) => x.segment !== null)) {
      expect(Object.keys(f.answers).sort(), String(f.segment)).toEqual([...POST_BLOCK_ITEMS_BY_KIND[blockFormKind(kindOf[f.segment!]!)!]].sort());
    }
    expect(Object.keys(forms[0]!.answers)).toHaveLength(6);
    expect(Object.keys(forms[1]!.answers)).toHaveLength(10);
    expect(Object.keys(forms[3]!.answers)).toHaveLength(13);
  });

  it("with questionnaire.afterEveryBlock false the session is the original one: forms for B4, B5 and the end, nine items each", async () => {
    const { rig } = await runDryRun({ participantNo: 7, cfg: shortConfig({ questionnaire: { afterEveryBlock: false } }) });
    const forms = rig.logger.docs.flatMap((d) => (d.kind === "form_row" ? [d] : []));
    expect(forms.map((f) => `${f.segment}#${f.attempt}`)).toEqual(["B4#1", "B5#1", "null#null"]);
    for (const f of forms.slice(0, 2)) expect(Object.keys(f.answers)).toEqual([...FORM_ITEMS.post_block]);
    const session = [...rig.logger.docs].reverse().find((d) => d.kind === "session_json");
    expect(session?.kind === "session_json" && (session.body as { config: { questionnaire: { afterEveryBlock: boolean } } }).config.questionnaire.afterEveryBlock).toBe(false);
  });

  it("the end form event and forms.csv carry the optional items when they are filled in, and only the required ones when skipped", async () => {
    const full = await runDryRun({ participantNo: 7 });
    const endAnswers = (r: typeof full) => (r.rig.logger.events.filter((e) => e.ev === "form_submitted").at(-1)!.d as { answers: Record<string, unknown> }).answers;
    expect(Object.keys(endAnswers(full))).toEqual(["preferred_modality", "preference_reason", ...OPTIONAL_END_ITEMS]);
    const skipped = await runDryRun({ participantNo: 8, extras: false });
    expect(Object.keys(endAnswers(skipped))).toEqual(["preferred_modality", "preference_reason"]);
    expect(skipped.conductor.snapshot().state).toBe("done");

    const root = mkdtempSync(join(tmpdir(), "hear-the-beat-extras-"));
    try {
      for (const [r, name, filled] of [[full, "P07_2026-12-09T13-02", true], [skipped, "P08_2026-12-09T13-02", false]] as const) {
        const csv = readFileSync(join(writeSessionFolder(r.rig, root, name), "forms.csv"), "utf8").split("\n");
        const head = csv[0]!.split(",");
        expect(head.slice(-NEW_RATING_ITEMS.length)).toEqual([...NEW_RATING_ITEMS]);
        expect(head.slice(-NEW_RATING_ITEMS.length - OPTIONAL_END_ITEMS.length, -NEW_RATING_ITEMS.length)).toEqual([...OPTIONAL_END_ITEMS]);
        const last = csv.filter((l) => l !== "").at(-1)!;
        expect(last.split(",").length >= head.length).toBe(true);
        expect(last.includes("2_to_5y")).toBe(filled);
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("the vibration check is logged twice: the pulse and the operator's answer", async () => {
    const { rig } = await runDryRun({ participantNo: 7 });
    const pf = rig.logger.events.filter((e) => e.ev === "phone_preflight").map((e) => (e.d as { felt: boolean | null }).felt);
    expect(pf).toEqual([null, true]);
  });

  it("uses one run, the fixed seeds, and records the phone start of every haptic block before its T0", async () => {
    const { rig } = await runDryRun({ participantNo: 7 });
    for (const e of rig.logger.events) expect(e.run).toBe(makeRunId(1));
    const hapticStarts = rig.logger.events.filter((e) => e.ev === "haptic_pattern_started");
    const hapticBlocks = rig.logger.events.filter((e) => e.ev === "block_start" && ["hap", "both"].includes((e.d as { modality: string }).modality));
    expect(hapticStarts).toHaveLength(hapticBlocks.length);
    hapticBlocks.forEach((b, i) => expect(hapticStarts[i]!.t).toBeLessThan((b.d as { T0_master_ms: number }).T0_master_ms - rig.cfg.haptic.minStartLeadMs));
    expect(rig.logger.chunks.length).toBeGreaterThan(300);
  });

  it("is deterministic: two runs give the same event lines", async () => {
    const a = await runDryRun({ participantNo: 7 });
    const b = await runDryRun({ participantNo: 7 });
    expect(a.rig.logger.ndjson()).toBe(b.rig.logger.ndjson());
  });
});

describe("redo and resume produce attempt 2, nothing is overwritten", () => {
  it("a pause inside B3 aborts it, and the redo is attempt 2 with attempt 1 left as an aborted record", async () => {
    let paused = false;
    const { rig, started } = await runDryRun({
      participantNo: 7,
      hook: ({ conductor, rig: r, snap }) => {
        if (!paused && snap.current?.spec.id === "B3" && snap.flow?.state === "running" && snap.flow.t0 !== null && r.clock.nowMs() > snap.flow.t0 + 3000) {
          paused = true;
          expect(conductor.command("pause").rejected).toBeNull();
          return true;
        }
        if (snap.state === "break" && snap.lastEnded && !snap.lastEnded.completed && !snap.current) {
          const redo = conductor.command("redo");
          expect(redo.rejected).toBeNull();
          return true;
        }
        return false;
      },
    });
    expect(segmentList(started)).toEqual(["CO_aud", "CO_hap", "PR1", "PR2", "B1", "B2", "B3", "B3", "B4", "B5"]);
    expect(started.filter((s) => s.startsWith("B3"))).toEqual(["B3#1", "B3#2"]);
    const ev = rig.logger.events;
    const abort = ev.filter((e) => e.ev === "block_abort");
    expect(abort).toHaveLength(1);
    expect(abort[0]).toMatchObject({ block: "B3", attempt: 1, d: { reason: "pause" } });
    const ends = ev.filter((e) => e.ev === "block_end" && e.block === "B3");
    expect(ends).toHaveLength(1);
    expect(ends[0]!.attempt).toBe(2);
    // both attempts have a meta, only the second is complete, and they have separate recordings
    const metas = rig.logger.docs.flatMap((d) => (d.kind === "block_meta" && d.segment === "B3" ? [d] : []));
    const last = (a: number) => metas.filter((m) => m.attempt === a).at(-1)!;
    expect(last(1).body.completed).toBe(false);
    expect(last(2).body.completed).toBe(true);
    const chunkAttempts = new Set(rig.logger.chunks.filter((c) => c.header.segment === "B3").map((c) => c.header.attempt));
    expect([...chunkAttempts].sort()).toEqual([1, 2]);
    // the operator's pause and redo are in the log as commands
    expect(ev.filter((e) => e.ev === "operator_command").map((e) => (e.d as { cmd: string }).cmd)).toContain("redo");
    // the second attempt got a fresh T0 later than the first
    const t0s = ev.filter((e) => e.ev === "block_start" && e.block === "B3").map((e) => (e.d as { T0_master_ms: number }).T0_master_ms);
    expect(t0s[1]!).toBeGreaterThan(t0s[0]!);
  });

  it("resume P07 at B3 after a reload: setup repeats the head and vibration checks, the cue-only segments stay, B3 is attempt 2", async () => {
    // The first run died during B3 (attempt 1 on disk, incomplete). A new page load (new run) resumes.
    const { rig, conductor } = await startDryRun({ participantNo: 7 });
    const open = rig.logger.open.bind(rig.logger);
    rig.logger.open = async (args) => ({
      ...(await open(args)),
      segments_seen: [
        { segment: "CO_aud", attempt: 1, completed: true },
        { segment: "CO_hap", attempt: 1, completed: true },
        { segment: "PR1", attempt: 1, completed: true },
        { segment: "PR2", attempt: 1, completed: true },
        { segment: "B1", attempt: 1, completed: true },
        { segment: "B2", attempt: 1, completed: true },
        { segment: "B3", attempt: 1, completed: false },
      ],
    });
    const login = await conductor.login({ participant_id: "P07", resume: true, resume_at: "B3" });
    expect(login).toEqual({ ok: true });
    const started = await autopilot(rig, conductor);
    expect(started).toEqual(["B3#2", "B4#1", "B5#1"]);
    expect(rig.logger.opened).toMatchObject({ participant_id: "P07", resume: true });
    const notes = rig.logger.events.filter((e) => e.ev === "operator_note").map((e) => (e.d as { text: string }).text);
    expect(notes.some((t) => t.includes("resumed P07 at B3"))).toBe(true);
    // no block meta was written for an attempt that is already on disk
    const written = rig.logger.docs.flatMap((d) => (d.kind === "block_meta" ? [`${d.segment}#${d.attempt}`] : []));
    expect(written).not.toContain("B3#1");
    expect(written).not.toContain("B2#1");
  });

  it("logs a group override as a note and in session.json", async () => {
    const { rig } = await runDryRun({
      participantNo: 18,
      login: { override: { inherits_from_participant_no: 5, order_group: "aud_first", reason: "replaces P05, excluded: tracker failed" } },
    });
    const note = rig.logger.events.find((e) => e.ev === "operator_note");
    expect((note!.d as { text: string }).text).toContain("replaces P05");
    const session = [...rig.logger.docs].reverse().find((d) => d.kind === "session_json");
    expect(session?.kind === "session_json" && session.body).toMatchObject({ participant_id: "P18", order_group: "aud_first", group_source: "override" });
    const first = rig.logger.events.find((e) => e.ev === "block_start" && e.block === "B2")!;
    expect((first.d as { modality: string }).modality).toBe("aud");
  });
});

describe("a session folder on disk", () => {
  it("writes the files in the contract layout", async () => {
    const { rig } = await runDryRun({ participantNo: 7 });
    const root = mkdtempSync(join(tmpdir(), "hear-the-beat-dry-"));
    try {
      const dir = writeSessionFolder(rig, root, "P07_2026-12-09T13-02");
      const top = readdirSync(dir).sort();
      expect(top).toEqual(["blocks", "calibration.json", "events.ndjson", "forms.csv", "head_roll.csv", "session.json"]);
      const blocks = readdirSync(join(dir, "blocks")).sort();
      expect(blocks).toContain("B2_clap_alone_aud.json");
      expect(blocks).toContain("B2_beats.csv");
      expect(blocks).toContain("B2_clap_alone_aud.wav");
      expect(blocks).toContain("B1_game_alone.json");
      expect(blocks).not.toContain("B1_beats.csv");
      expect(blocks).toContain("CO_aud.json");
      expect(blocks).toContain("PR1_practice_hap.json".replace("hap", "aud"));
      const lines = ndjsonLines(readFileSync(join(dir, "events.ndjson"), "utf8"));
      expect(lines.length).toBe(rig.logger.events.length);
      for (const l of lines) expect(parseLogEvent(l).ok).toBe(true);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  // Lane M1 owns the validator. This test runs it as soon as `tools/validate-session` exists and says why it is skipped until then.
  const validatorDir = join(process.cwd(), "tools", "validate-session");
  const validatorEntry = ["main.ts", "index.ts", "cli.ts"].map((f) => join(validatorDir, f)).find((p) => existsSync(p));
  const skipNote = "SKIPPED: tools/validate-session does not exist yet (lane M1). This test runs the validator on the dry-run folder once it lands.";
  (validatorEntry ? it : it.skip)(`passes the validator (${validatorEntry ? "found" : skipNote})`, async () => {
    // Short blocks keep the folder small. The validator judges the folder against the config recorded in session.json.
    const { rig } = await runDryRun({ participantNo: 7 });
    const root = mkdtempSync(join(tmpdir(), "hear-the-beat-validate-"));
    try {
      const dir = writeSessionFolder(rig, root, "P07_2026-12-09T13-02");
      const r = spawnSync("npx", ["tsx", validatorEntry!, dir, "--no-write", "--json"], { encoding: "utf8", cwd: process.cwd() });
      const report = JSON.parse(r.stdout) as { ok: boolean; problems: { code: string; where: string; message: string }[] };
      // The fake phone only syncs the clock before a block, the real port also probes every second inside it, so
      // CLOCK_SYNC_GAP on the haptic blocks is the one finding the fakes cannot avoid. Anything else is a real problem.
      const unexpected = report.problems.filter((p) => p.code !== "CLOCK_SYNC_GAP");
      expect(unexpected, JSON.stringify(unexpected, null, 2)).toEqual([]);
      const gaps = report.problems.filter((p) => p.code === "CLOCK_SYNC_GAP");
      for (const g of gaps) expect(["B3 attempt 1", "B5 attempt 1", "CO_hap attempt 1"].some((w) => g.where.startsWith(w)), g.where).toBe(true);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }, 120_000);
});

(validatorEntryForExtras() ? it : it.skip)("passes the validator when the participant skipped every optional end item", async () => {
  const { rig } = await runDryRun({ participantNo: 7, extras: false });
  const root = mkdtempSync(join(tmpdir(), "hear-the-beat-validate-skip-"));
  try {
    const dir = writeSessionFolder(rig, root, "P07_2026-12-09T13-02");
    const r = spawnSync("npx", ["tsx", validatorEntryForExtras()!, dir, "--no-write", "--json"], { encoding: "utf8", cwd: process.cwd() });
    const report = JSON.parse(r.stdout) as { ok: boolean; problems: { code: string; where: string; message: string }[] };
    const unexpected = report.problems.filter((p) => p.code !== "CLOCK_SYNC_GAP");
    expect(unexpected, JSON.stringify(unexpected, null, 2)).toEqual([]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 120_000);

describe("form answers used by the script", () => {
  it("are complete for both forms", () => {
    expect(Object.keys(answersFor("post_block"))).toHaveLength(9);
    expect(Object.keys(answersFor("end"))).toEqual(["preferred_modality", "preference_reason", ...OPTIONAL_END_ITEMS]);
    expect(Object.keys(answersFor("end", { extras: false }))).toEqual(["preferred_modality", "preference_reason"]);
  });
  it("a short config keeps the whole session fast", () => {
    expect(shortConfig().timing.blockLengthMs).toBe(12_000);
    void driveUntil;
  });
});
