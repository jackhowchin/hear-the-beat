/**
 * The validator must PASS a good session and FAIL deliberately broken ones with the named problem. The good
 * folder is recorded once through the real server and client, then copied and damaged per test.
 */
import { spawnSync } from "node:child_process";
import { promises as fsp } from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startRigServer, type RigServer } from "../../src/server/server";
import { TEST_CFG, TEST_SAMPLE_RATE } from "../../src/server/test-support/cfg";
import { blockSpec, cueOnlySpec, mkTmpRoot, openFakeApp, recordSegment, startFakeSession } from "../../src/server/test-support/fixture";
import { encodeWav, parseWavHeader } from "../../src/shared/wav";
import { formatReport, parseCsv, validateSession, type ValidationReport } from "./validate";

let root: string;
let server: RigServer;
let good: string;
let work: string;
let n = 0;

const repoRoot = path.resolve(import.meta.dirname, "../..");
const answers = { rating_follow_beat: 5, rating_cue_intuitive: 6, rating_distraction: 2, tlx_mental: 40, tlx_physical: 20, tlx_temporal: 30, tlx_performance: 70, tlx_effort: 45, tlx_frustration: 15 };

beforeAll(async () => {
  root = await mkTmpRoot("rig-validate-");
  work = path.join(root, "work");
  await fsp.mkdir(work);
  server = await startRigServer({ cfg: TEST_CFG, rootDir: root, port: 0, host: "127.0.0.1", vite: false, log: () => undefined });
  const app = await openFakeApp(`ws://127.0.0.1:${server.port}${TEST_CFG.network.wsPath}`, 7, "2026-12-09T13-02");
  await startFakeSession(app, 7);
  for (const id of ["B1", "B2", "B3", "B4", "B5"] as const) await recordSegment(app, { spec: blockSpec(id), attempt: 1 });
  await recordSegment(app, { spec: cueOnlySpec("aud"), attempt: 1 });
  await recordSegment(app, { spec: cueOnlySpec("hap"), attempt: 1 });
  await app.client.putDoc({ kind: "form_row", form: "end", segment: null, attempt: null, answers: { preferred_modality: "aud", preference_reason: "the click was clearer, but I liked the buzz" } });
  await app.client.flush();
  app.client.dispose();
  good = path.join(root, "data", (await fsp.readdir(path.join(root, "data")))[0]!);
}, 60_000);

afterAll(async () => {
  await server.close();
  await fsp.rm(root, { recursive: true, force: true });
});

async function copyGood(): Promise<string> {
  const dest = path.join(work, `s${n++}`);
  await fsp.cp(good, dest, { recursive: true });
  return dest;
}
async function editEvents(dir: string, fn: (lines: any[]) => any[]): Promise<void> {
  const p = path.join(dir, "events.ndjson");
  const lines = (await fsp.readFile(p, "utf8")).trimEnd().split("\n").map((l) => JSON.parse(l));
  await fsp.writeFile(p, fn(lines).map((l) => JSON.stringify(l)).join("\n") + "\n");
}
const codes = (r: ValidationReport): string[] => r.problems.map((p) => `${p.cls}:${p.code}`);
const expectFails = (r: ValidationReport, code: string): void => expect(codes(r), formatReport(r)).toContain(code);
const blockFile = (dir: string, name: string): string => path.join(dir, "blocks", name);

describe("a good session", () => {
  it("passes in full mode and reports every segment", async () => {
    const r = await validateSession(good);
    expect(r.ok, formatReport(r)).toBe(true);
    expect(r.blocks.map((b) => b.segment)).toEqual(["B1", "B2", "B3", "B4", "B5", "CO_aud", "CO_hap"]);
    expect(r.blocks.find((b) => b.segment === "B1")!.face_lost_share).toBeGreaterThan(0);
    expect(r.blocks.find((b) => b.segment === "CO_aud")!.cue_only_flagged_share).toBe(0);
    expect(r.warnings).toEqual([]);
  });

  it("the CLI exits 0, names the result, and writes derived/validation.json", async () => {
    const dir = await copyGood();
    const run = spawnSync(process.execPath, ["--import", "tsx", "tools/validate-session/cli.ts", dir], { cwd: repoRoot, encoding: "utf8" });
    expect(run.status).toBe(0);
    expect(run.stdout).toContain("PASS");
    expect(JSON.parse(await fsp.readFile(path.join(dir, "derived", "validation.json"), "utf8")).ok).toBe(true);
  });

  it("uses the last COMPLETE attempt: a later aborted redo does not replace a complete block", async () => {
    const root2 = await mkTmpRoot("rig-validate2-");
    const s2 = await startRigServer({ cfg: TEST_CFG, rootDir: root2, port: 0, host: "127.0.0.1", vite: false, log: () => undefined });
    try {
      const app = await openFakeApp(`ws://127.0.0.1:${s2.port}${TEST_CFG.network.wsPath}`, 7, "2026-12-09T13-02");
      await startFakeSession(app, 7);
      await recordSegment(app, { spec: blockSpec("B2"), attempt: 1 });
      await recordSegment(app, { spec: blockSpec("B2"), attempt: 2, abortAfterChunks: 5 });
      await app.client.flush();
      app.client.dispose();
      const dir = path.join(root2, "data", (await fsp.readdir(path.join(root2, "data")))[0]!);
      const r = await validateSession(dir, { blocks: ["B2"] });
      expect(r.ok, formatReport(r)).toBe(true);
      expect(r.blocks[0]).toMatchObject({ segment: "B2", attempt: 1, attempts_seen: [1, 2] });
    } finally {
      await s2.close();
      await fsp.rm(root2, { recursive: true, force: true });
    }
  });
});

describe("optional end items in forms.csv", () => {
  const writeForms = async (dir: string, edit: (head: string[], rows: string[][]) => string[][]): Promise<void> => {
    const [head, ...rows] = parseCsv(await fsp.readFile(path.join(dir, "forms.csv"), "utf8"));
    const out = edit(head!, rows.filter((r) => r.length > 1));
    const csv = [head!, ...out].map((r) => r.map((c) => (/[",\n]/.test(c) ? `"${c.replace(/"/g, '""')}"` : c)).join(",")).join("\n") + "\n";
    await fsp.writeFile(path.join(dir, "forms.csv"), csv);
  };
  const extras = { rating_vibration_felt: 6, rating_belt_comfort: 5, rating_click_volume: 4, age_band: "25_34", handedness: "right", music_training: "none", gaming_frequency: "weekly", vision: "glasses", comment: "the phone felt fine, thanks" };

  it("an old-style folder (the header before the optional columns existed) still passes", async () => {
    const dir = await copyGood();
    const oldCols = 3 + 9 + 2;
    // rebuild the file as the old code wrote it: segment, attempt, form, the 11 item columns, then answers_json
    const raw = parseCsv(await fsp.readFile(path.join(good, "forms.csv"), "utf8"));
    const keep = (r: string[]): string[] => [...r.slice(0, oldCols), r[r.length - 1]!];
    const csv = raw.filter((r) => r.length > 1).map((r) => keep(r).map((c) => (/[",\n]/.test(c) ? `"${c.replace(/"/g, '""')}"` : c)).join(",")).join("\n") + "\n";
    await fsp.writeFile(path.join(dir, "forms.csv"), csv);
    expect(csv.split("\n")[0]!.endsWith("preference_reason,answers_json")).toBe(true);
    const r = await validateSession(dir);
    expect(r.ok, formatReport(r)).toBe(true);
  });

  it("a session whose end form has every optional item filled in passes", async () => {
    const dir = await copyGood();
    await writeForms(dir, (head, rows) =>
      rows.map((row) => {
        if (row[head.indexOf("form")] !== "end") return row;
        const next = [...row];
        for (const [k, v] of Object.entries(extras)) next[head.indexOf(k)] = String(v);
        const aj = head.indexOf("answers_json");
        next[aj] = JSON.stringify({ ...JSON.parse(row[aj]!), ...extras });
        return next;
      }),
    );
    const forms = parseCsv(await fsp.readFile(path.join(dir, "forms.csv"), "utf8"));
    expect(forms.find((r) => r[forms[0]!.indexOf("form")] === "end")![forms[0]!.indexOf("age_band")]).toBe("25_34");
    const r = await validateSession(dir);
    expect(r.ok, formatReport(r)).toBe(true);
  });

  it("filled-in optional items do not excuse a missing required end item", async () => {
    const dir = await copyGood();
    await writeForms(dir, (head, rows) =>
      rows.map((row) => {
        if (row[head.indexOf("form")] !== "end") return row;
        const next = [...row];
        next[head.indexOf("preference_reason")] = "";
        const aj = head.indexOf("answers_json");
        const o = { ...JSON.parse(row[aj]!), ...extras };
        delete o.preference_reason;
        next[aj] = JSON.stringify(o);
        return next;
      }),
    );
    expectFails(await validateSession(dir), "INVALID:FORM_INCOMPLETE");
  });
});

describe("deliberately broken folders fail with the named problem", () => {
  it("MISSING: a missing block (and the CLI exits 1)", async () => {
    const dir = await copyGood();
    for (const f of await fsp.readdir(path.join(dir, "blocks"))) if (f.startsWith("B3_")) await fsp.rm(blockFile(dir, f));
    expectFails(await validateSession(dir), "MISSING:BLOCK_MISSING");
    const run = spawnSync(process.execPath, ["--import", "tsx", "tools/validate-session/cli.ts", dir, "--no-write"], { cwd: repoRoot, encoding: "utf8" });
    expect(run.status).toBe(1);
    expect(run.stdout).toContain("FAIL");
    expect(run.stdout).toContain("MISSING BLOCK_MISSING");
  });

  it("MISSING: a missing wav, beats file, calibration.json, forms.csv, config snapshot and hardware name", async () => {
    const dir = await copyGood();
    await fsp.rm(blockFile(dir, "B2_clap_alone_aud.wav"));
    await fsp.rm(blockFile(dir, "B3_beats.csv"));
    await fsp.rm(path.join(dir, "calibration.json"));
    await fsp.rm(path.join(dir, "forms.csv"));
    const s = JSON.parse(await fsp.readFile(path.join(dir, "session.json"), "utf8"));
    delete s.config;
    s.hardware.mic = "";
    await fsp.writeFile(path.join(dir, "session.json"), JSON.stringify(s));
    const r = await validateSession(dir);
    for (const c of ["MISSING:WAV_MISSING", "MISSING:BEATS_MISSING", "MISSING:FILE_MISSING", "MISSING:CONFIG_SNAPSHOT", "MISSING:HARDWARE_NAME"]) expectFails(r, c);
  });

  it("INTEGRITY: time that goes backwards inside one run", async () => {
    const dir = await copyGood();
    await editEvents(dir, (l) => l.map((e, i) => (i === 30 ? { ...e, t: e.t - 100_000 } : e)));
    expectFails(await validateSession(dir), "INTEGRITY:NON_MONOTONIC_TIME");
  });

  it("time may be a little back-dated across sources (a game event is logged a frame late), but not within one source and not by much", async () => {
    // find two neighbours from different sources and put the later one 10 ms before the earlier one: allowed
    const dirOk = await copyGood();
    await editEvents(dirOk, (l) => {
      const i = l.findIndex((e, k) => k > 0 && e.src !== l[k - 1].src && e.t - l[k - 1].t >= 0);
      l[i] = { ...l[i], t: l[i - 1].t - 10 };
      return l;
    });
    expect(codes(await validateSession(dirOk))).not.toContain("INTEGRITY:NON_MONOTONIC_TIME");
    // the same step back inside one source is refused
    const dirSame = await copyGood();
    await editEvents(dirSame, (l) => {
      const i = l.findIndex((e, k) => k > 0 && l.slice(0, k).some((p) => p.src === e.src && p.t > 0) && e.src === "audio");
      const prev = [...l.slice(0, i)].reverse().find((p) => p.src === l[i].src)!;
      l[i] = { ...l[i], t: prev.t - 10 };
      return l;
    });
    expectFails(await validateSession(dirSame), "INTEGRITY:NON_MONOTONIC_TIME");
    // a back-date beyond validation.eventBackdateMaxMs in another source is refused too
    const dirFar = await copyGood();
    await editEvents(dirFar, (l) => {
      const i = l.findIndex((e, k) => k > 0 && e.src !== l[k - 1].src && e.t - l[k - 1].t >= 0 && !l.slice(0, k).some((p) => p.src === e.src));
      l[i] = { ...l[i], t: l[i - 1].t - 5000 };
      return l;
    });
    expectFails(await validateSession(dirFar), "INTEGRITY:NON_MONOTONIC_TIME");
  });

  it("INVALID: a short wav with a correct header, INTEGRITY: a cut-off wav, an unfinalized header", async () => {
    const dir = await copyGood();
    const orig = await fsp.readFile(blockFile(dir, "B2_clap_alone_aud.wav"));
    const p = parseWavHeader(orig);
    await fsp.writeFile(blockFile(dir, "B2_clap_alone_aud.wav"), encodeWav(p, orig.subarray(44, 44 + p.declaredDataBytes / 2)));
    const short = await validateSession(dir);
    expectFails(short, "INVALID:WAV_LENGTH");
    expect(short.problems.find((x) => x.code === "WAV_LENGTH")!.message).toMatch(/short/);
    await fsp.writeFile(blockFile(dir, "B3_clap_alone_hap.wav"), orig.subarray(0, 44 + 1000)); // header still claims the full length
    await fsp.writeFile(blockFile(dir, "B4_combined_aud.wav"), Buffer.concat([orig.subarray(0, 40), Buffer.alloc(4), orig.subarray(44)])); // data size 0
    const r = await validateSession(dir);
    expectFails(r, "INTEGRITY:WAV_SIZE_MISMATCH");
    expectFails(r, "INTEGRITY:WAV_UNFINALIZED");
  });

  it("LINK: phone_lost, engine_stopped and NOT ARMED in a haptic block", async () => {
    const dir = await copyGood();
    let hit = 0;
    await editEvents(dir, (l) =>
      l.map((e) => {
        if (e.ev === "clock_sync" && e.block === "B5" && hit === 1) {
          hit++;
          return { ...e, ev: "phone_lost", d: { last_heartbeat_age_ms: 3400 } };
        }
        if (e.ev === "clock_sync" && e.block === "B5" && hit === 2) {
          hit++;
          return { ...e, ev: "engine_stopped", d: { reason: "audioSessionInterrupted" } };
        }
        if (e.ev === "clock_sync" && e.block === "B5" && hit === 3) {
          hit++;
          return { ...e, ev: "phone_armed", d: { armed: false } };
        }
        if (e.ev === "clock_sync" && e.block === "B5") hit++;
        return e;
      }),
    );
    const r = await validateSession(dir, { blocks: ["B5"] });
    for (const c of ["LINK:PHONE_LOST", "LINK:ENGINE_STOPPED", "LINK:NOT_ARMED"]) expectFails(r, c);
  });

  it("LINK: not armed before the block, and a sync RTT above the limit", async () => {
    const dir = await copyGood();
    await editEvents(dir, (l) => l.map((e) => (e.ev === "phone_armed" ? { ...e, d: { armed: false } } : e)));
    const meta = JSON.parse(await fsp.readFile(blockFile(dir, "B5_combined_hap.json"), "utf8"));
    meta.haptic_sync_rtt_ms = TEST_CFG.validation.hapticSyncRttMaxMs + 5;
    await fsp.writeFile(blockFile(dir, "B5_combined_hap.json"), JSON.stringify(meta));
    const r = await validateSession(dir, { blocks: ["B5"] });
    expectFails(r, "LINK:NOT_ARMED");
    expectFails(r, "LINK:SYNC_RTT_HIGH");
  });

  it("GAP: a clock sync gap above the threshold, a missing event, a short head stream, an audio gap", async () => {
    const dir = await copyGood();
    let seen = 0;
    await editEvents(dir, (l) => {
      const out = l.map((e) => {
        if (e.ev === "clock_sync" && e.block === "B5") return seen++ === 0 ? e : { ...e, src: "ui", ev: "break_start", d: {} };
        return e;
      });
      out.splice(40, 1); // an event is gone
      return out;
    });
    const head = (await fsp.readFile(path.join(dir, "head_roll.csv"), "utf8")).split("\n");
    await fsp.writeFile(path.join(dir, "head_roll.csv"), head.filter((_, i) => i < 1 || i % 4 === 0).join("\n")); // keep a quarter of the rows
    await fsp.appendFile(blockFile(dir, "B2.pcm_index.ndjson"), JSON.stringify({ gap: { expected_chunk_index: 5, got_chunk_index: 6, expected_first_frame: 4000, got_first_frame: 4800 } }) + "\n");
    const r = await validateSession(dir);
    for (const c of ["GAP:CLOCK_SYNC_GAP", "GAP:SEQ_GAP", "GAP:HEAD_RATE", "GAP:PCM_GAP"]) expectFails(r, c);
  });

  it("INTEGRITY: an events file cut off mid-line", async () => {
    const dir = await copyGood();
    await fsp.appendFile(path.join(dir, "events.ndjson"), '{"seq":99999,"run');
    const r = await validateSession(dir);
    expectFails(r, "INTEGRITY:PARTIAL_LINE");
    expectFails(r, "INVALID:BAD_LINE");
  });

  it("INVALID: a wrong beat count, a wrong beat event count and an incomplete form", async () => {
    const dir = await copyGood();
    const beats = (await fsp.readFile(blockFile(dir, "B2_beats.csv"), "utf8")).trimEnd().split("\n");
    beats.pop();
    await fsp.writeFile(blockFile(dir, "B2_beats.csv"), beats.join("\n") + "\n");
    let dropped = 0;
    await editEvents(dir, (l) => l.map((e) => (e.ev === "beat_scheduled" && e.block === "B4" && dropped++ === 0 ? { ...e, src: "ui", ev: "break_start", d: {} } : e)));
    const forms = parseCsv(await fsp.readFile(path.join(dir, "forms.csv"), "utf8"));
    const col = forms[0]!.indexOf("tlx_effort");
    const aj = forms[0]!.indexOf("answers_json");
    forms[1]![col] = "";
    const o = JSON.parse(forms[1]![aj]!);
    delete o.tlx_effort;
    forms[1]![aj] = JSON.stringify(o);
    const csv = forms.map((r) => r.map((c) => (/[",\n]/.test(c) ? `"${c.replace(/"/g, '""')}"` : c)).join(",")).join("\n") + "\n";
    await fsp.writeFile(path.join(dir, "forms.csv"), csv);
    const r = await validateSession(dir);
    for (const c of ["INVALID:BEAT_COUNT", "INVALID:BEAT_COUNT_EVENTS", "INVALID:FORM_INCOMPLETE"]) expectFails(r, c);
  });

  it("INTEGRITY: beat-locked energy in a cue-only no-clap segment", async () => {
    const root2 = await mkTmpRoot("rig-validate3-");
    const s2 = await startRigServer({ cfg: TEST_CFG, rootDir: root2, port: 0, host: "127.0.0.1", vite: false, log: () => undefined });
    try {
      const app = await openFakeApp(`ws://127.0.0.1:${s2.port}${TEST_CFG.network.wsPath}`, 7, "2026-12-09T13-02");
      await startFakeSession(app, 7);
      await recordSegment(app, { spec: cueOnlySpec("aud"), attempt: 1, burstOnBeats: true });
      await app.client.flush();
      app.client.dispose();
      const dir = path.join(root2, "data", (await fsp.readdir(path.join(root2, "data")))[0]!);
      const r = await validateSession(dir, { blocks: ["CO_aud"] });
      expectFails(r, "INTEGRITY:CUE_ONLY_BEAT_LOCKED");
      expect(r.blocks[0]!.cue_only_flagged_share).toBeGreaterThan(0.9);
    } finally {
      await s2.close();
      await fsp.rm(root2, { recursive: true, force: true });
    }
  });

  it("MISSING: the folder itself, and INVALID: a block meta that disagrees with the plan", async () => {
    expectFails(await validateSession(path.join(work, "does-not-exist")), "MISSING:FOLDER_MISSING");
    const dir = await copyGood();
    const meta = JSON.parse(await fsp.readFile(blockFile(dir, "B2_clap_alone_aud.json"), "utf8"));
    meta.modality = "hap";
    await fsp.writeFile(blockFile(dir, "B2_clap_alone_aud.json"), JSON.stringify(meta));
    expectFails(await validateSession(dir), "INVALID:META_MISMATCH");
    expect(TEST_SAMPLE_RATE).toBe(8000);
  });
});

describe("audio clock mapping and tolerated PCM gaps (warnings, never errors)", () => {
  const warnCodes = (r: ValidationReport): string[] => r.warnings.map((p) => `${p.cls}:${p.code}`);
  const metaName = async (dir: string, seg: string): Promise<string> => (await fsp.readdir(path.join(dir, "blocks"))).find((f) => f.startsWith(`${seg}_`) && f.endsWith(".json"))!;

  /**
   * Insert clock_audio samples next to `seg`'s block_start: `before` go just before it, `after` just after, each
   * given as the context lag behind the block's own T0 mapping (ms) at a master time relative to T0. Seqs are renumbered.
   */
  async function withSamples(dir: string, seg: string, before: { atMs: number; lagMs: number }[], after: { atMs: number; lagMs: number }[]): Promise<void> {
    await editEvents(dir, (l) => {
      const i = l.findIndex((e) => e.ev === "block_start" && e.block === seg);
      const s = l[i];
      const T0 = s.d.T0_master_ms as number;
      const f0 = s.d.ctxT0_frame as number;
      const sr = TEST_SAMPLE_RATE;
      const sample = (p: { atMs: number; lagMs: number }, block: string | null) => ({
        seq: 0, run: s.run, t: s.t, src: "audio", ev: "clock_audio", block, attempt: block ? s.attempt : null,
        d: { ctx_frame: Math.round(f0 + ((p.atMs - p.lagMs) / 1000) * sr), master_ms: T0 + p.atMs, sample_rate: sr },
      });
      const out = [...l.slice(0, i), ...before.map((p) => sample(p, null)), s, ...after.map((p) => sample(p, seg)), ...l.slice(i + 1)];
      return out.map((e, k) => ({ ...e, seq: k }));
    });
  }

  it("MAPPING_JUMP: an 84 ms step after the last sample before block_start warns, and the session still passes", async () => {
    const dir = await copyGood();
    await withSamples(dir, "B2", [{ atMs: -3200, lagMs: 0 }], [{ atMs: -2100, lagMs: 84 }, { atMs: -1100, lagMs: 84 }]);
    const r = await validateSession(dir);
    expect(r.ok, formatReport(r)).toBe(true);
    expect(warnCodes(r)).toEqual(["INTEGRITY:MAPPING_JUMP"]);
    expect(r.warnings[0]!.where).toBe("B2 attempt 1");
    expect(r.warnings[0]!.message).toMatch(/\+84\.0 ms .*before T0/);
  });

  it("MAPPING_JUMP: a step inside the block says how long after T0", async () => {
    const dir = await copyGood();
    await withSamples(dir, "B2", [{ atMs: -3000, lagMs: 0 }], [{ atMs: 1000, lagMs: 0 }, { atMs: 2000, lagMs: -12 }]);
    const r = await validateSession(dir);
    expect(r.ok, formatReport(r)).toBe(true);
    expect(r.warnings.map((w) => w.message).join("\n")).toMatch(/-12\.0 ms .*2\.0 s after T0/);
  });

  it("no MAPPING_JUMP for a steady mapping, jitter within the limit, or a step that ended before the last pre-block sample", async () => {
    const dir = await copyGood();
    const lim = TEST_CFG.validation.clockAudioStepWarnMs;
    // the 84 ms step is between the first two samples, both before block_start: T0 was read after it
    await withSamples(dir, "B2", [{ atMs: -4000, lagMs: 0 }, { atMs: -3000, lagMs: 84 }], [{ atMs: -2000, lagMs: 84 + lim }, { atMs: -1000, lagMs: 84 }]);
    const r = await validateSession(dir);
    expect(r.ok, formatReport(r)).toBe(true);
    expect(r.warnings).toEqual([]);
  });

  it("PCM_GAP_TOLERATED: a gap within the tolerance that the block meta records and the chunk index confirms is a warning, not PCM_GAP", async () => {
    const dir = await copyGood();
    const lost = 64; // the test rig runs at 8 kHz: 10 ms is 80 frames
    expect(lost).toBeLessThanOrEqual((TEST_CFG.audio.pcmGapToleratedMs / 1000) * TEST_SAMPLE_RATE);
    const name = await metaName(dir, "B2");
    const meta = JSON.parse(await fsp.readFile(blockFile(dir, name), "utf8"));
    meta.pcm_gap_frames = lost;
    await fsp.writeFile(blockFile(dir, name), JSON.stringify(meta));
    await fsp.appendFile(blockFile(dir, "B2.pcm_index.ndjson"), JSON.stringify({ gap: { expected_chunk_index: 5, got_chunk_index: 5, expected_first_frame: 4000, got_first_frame: 4000 + lost } }) + "\n");
    const r = await validateSession(dir);
    expect(r.ok, formatReport(r)).toBe(true);
    expect(warnCodes(r)).toEqual(["GAP:PCM_GAP_TOLERATED"]);
    expect(r.warnings[0]!.message).toMatch(/lost 64 frames \(8\.0 ms\)/);
  });

  it("the same gap without the meta record, or with a count the index does not confirm, stays a PCM_GAP error", async () => {
    for (const claim of [undefined, 32]) {
      const dir = await copyGood();
      if (claim !== undefined) {
        const name = await metaName(dir, "B2");
        const meta = JSON.parse(await fsp.readFile(blockFile(dir, name), "utf8"));
        meta.pcm_gap_frames = claim;
        await fsp.writeFile(blockFile(dir, name), JSON.stringify(meta));
      }
      await fsp.appendFile(blockFile(dir, "B2.pcm_index.ndjson"), JSON.stringify({ gap: { expected_chunk_index: 5, got_chunk_index: 5, expected_first_frame: 4000, got_first_frame: 4064 } }) + "\n");
      const r = await validateSession(dir);
      expectFails(r, "GAP:PCM_GAP");
      expect(warnCodes(r)).not.toContain("GAP:PCM_GAP_TOLERATED");
    }
  });

  it("a recorded tolerance does not excuse a missing chunk", async () => {
    const dir = await copyGood();
    const name = await metaName(dir, "B2");
    const meta = JSON.parse(await fsp.readFile(blockFile(dir, name), "utf8"));
    meta.pcm_gap_frames = 128;
    await fsp.writeFile(blockFile(dir, name), JSON.stringify(meta));
    await fsp.appendFile(blockFile(dir, "B2.pcm_index.ndjson"), JSON.stringify({ gap: { expected_chunk_index: 5, got_chunk_index: 6, expected_first_frame: 4000, got_first_frame: 4128 } }) + "\n");
    const r = await validateSession(dir);
    expectFails(r, "GAP:PCM_GAP");
  });
});

describe("questionnaire per block kind (contract v6) and the old rules for older sessions", () => {
  const LEGACY_KEYS = ["rating_follow_beat", "rating_cue_intuitive", "rating_distraction", "tlx_mental", "tlx_physical", "tlx_temporal", "tlx_performance", "tlx_effort", "tlx_frustration"];
  const enc = (rows: string[][]): string => rows.map((r) => r.map((c) => (/[",\n]/.test(c) ? `"${c.replace(/"/g, '""')}"` : c)).join(",")).join("\n") + "\n";

  /** Rewrite the post-block rows of forms.csv: `edit` gets the segment and its answers and returns the new answers, or null to drop the row. Both the columns and answers_json are rewritten. */
  async function rewriteForms(dir: string, edit: (segment: string, answers: Record<string, unknown>) => Record<string, unknown> | null): Promise<void> {
    const [head, ...rows] = parseCsv(await fsp.readFile(path.join(dir, "forms.csv"), "utf8"));
    const seg = head!.indexOf("segment");
    const form = head!.indexOf("form");
    const aj = head!.indexOf("answers_json");
    const out: string[][] = [];
    for (const r of rows.filter((x) => x.length > 1)) {
      if (r[form] !== "post_block") {
        out.push(r);
        continue;
      }
      const next = edit(r[seg]!, JSON.parse(r[aj]!));
      if (next === null) continue;
      const cells = head!.map((h) => (h === "answers_json" ? JSON.stringify(next) : h in next ? String(next[h]) : ["segment", "attempt", "form"].includes(h) ? r[head!.indexOf(h)]! : ""));
      out.push(cells);
    }
    await fsp.writeFile(path.join(dir, "forms.csv"), enc([head!, ...out]));
  }
  async function setFlag(dir: string, value: boolean | "absent"): Promise<void> {
    const p = path.join(dir, "session.json");
    const s = JSON.parse(await fsp.readFile(p, "utf8"));
    if (value === "absent") delete s.config.questionnaire;
    else s.config.questionnaire = { afterEveryBlock: value };
    await fsp.writeFile(p, JSON.stringify(s, null, 2));
  }
  const without = (a: Record<string, unknown>, ...keys: string[]): Record<string, unknown> => Object.fromEntries(Object.entries(a).filter(([k]) => !keys.includes(k)));
  const messages = (r: ValidationReport): string => r.problems.map((p) => `${p.code} ${p.where} ${p.message}`).join("\n");

  it("the good session (flag true) has the per-kind forms and passes: TLX only after B1, nine and thirteen items elsewhere", async () => {
    const forms = parseCsv(await fsp.readFile(path.join(good, "forms.csv"), "utf8"));
    const aj = forms[0]!.indexOf("answers_json");
    const seg = forms[0]!.indexOf("segment");
    const counts = Object.fromEntries(forms.slice(1).filter((r) => r.length > 1 && r[forms[0]!.indexOf("form")] === "post_block").map((r) => [r[seg], Object.keys(JSON.parse(r[aj]!)).length]));
    expect(counts).toEqual({ B1: 6, B2: 10, B3: 10, B4: 13, B5: 13 });
    expect(JSON.parse(await fsp.readFile(path.join(good, "session.json"), "utf8")).config.questionnaire.afterEveryBlock).toBe(true);
    const r = await validateSession(good);
    expect(r.ok, formatReport(r)).toBe(true);
  });

  it("flag true: a missing form after B1, B2 or B3 fails (before v6 only B4 and B5 had one)", async () => {
    for (const gone of ["B1", "B2", "B3"]) {
      const dir = await copyGood();
      await rewriteForms(dir, (s, a) => (s === gone ? null : a));
      const r = await validateSession(dir);
      expectFails(r, "MISSING:FORM_MISSING");
      expect(messages(r)).toContain(gone);
    }
  });

  it("flag true: each new key is required exactly where its block kind needs it", async () => {
    const cases: [string, string][] = [
      ["B2", "rating_claps_match"],
      ["B3", "rating_concentration"],
      ["B4", "rating_attention_split"],
      ["B5", "rating_steering_affected"],
      ["B4", "rating_distraction"],
      ["B1", "tlx_frustration"],
    ];
    for (const [segment, key] of cases) {
      const dir = await copyGood();
      await rewriteForms(dir, (s, a) => (s === segment ? without(a, key) : a));
      const r = await validateSession(dir);
      expectFails(r, "INVALID:FORM_INCOMPLETE");
      expect(messages(r), `${segment} lacks ${key}`).toContain(`form for ${segment} lacks ${key}`);
    }
  });

  it("flag true: keys that belong to another block kind are not required (B1 and B2 need no distraction items)", async () => {
    const dir = await copyGood();
    await rewriteForms(dir, (s, a) => (s === "B1" ? without(a, "rating_follow_beat") : s === "B2" ? without(a, "rating_distraction", "rating_attention_split", "rating_steering_affected") : a));
    const r = await validateSession(dir);
    expect(r.ok, formatReport(r)).toBe(true);
  });

  it("an older session (flag absent): forms only after B4 and B5 with the nine original keys pass, and B1 to B3 need none", async () => {
    const dir = await copyGood();
    await setFlag(dir, "absent");
    await rewriteForms(dir, (s, a) => (["B4", "B5"].includes(s) ? Object.fromEntries(LEGACY_KEYS.map((k) => [k, a[k]])) : null));
    const r = await validateSession(dir);
    expect(r.ok, formatReport(r)).toBe(true);
    expect(r.problems).toEqual([]);
  });

  it("an older session: the original nine keys are still enforced after B4 and B5, and a missing B4 form still fails", async () => {
    const a = await copyGood();
    await setFlag(a, "absent");
    await rewriteForms(a, (s, ans) => (["B4", "B5"].includes(s) ? without(Object.fromEntries(LEGACY_KEYS.map((k) => [k, ans[k]])), s === "B4" ? "tlx_effort" : "none") : null));
    expectFails(await validateSession(a), "INVALID:FORM_INCOMPLETE");
    const b = await copyGood();
    await setFlag(b, "absent");
    await rewriteForms(b, (s, ans) => (s === "B5" ? Object.fromEntries(LEGACY_KEYS.map((k) => [k, ans[k]])) : null));
    expectFails(await validateSession(b), "MISSING:FORM_MISSING");
  });

  it("flag false is the original rule too: only B4 and B5 forms, the new keys tolerated if present", async () => {
    const dir = await copyGood();
    await setFlag(dir, false);
    await rewriteForms(dir, (s, a) => (["B4", "B5"].includes(s) ? a : null));
    const r = await validateSession(dir);
    expect(r.ok, formatReport(r)).toBe(true);
  });

  it("a session without the flag does not need the new keys: the per-block forms with extra keys are tolerated", async () => {
    const dir = await copyGood();
    await setFlag(dir, "absent");
    const r = await validateSession(dir);
    expect(r.ok, formatReport(r)).toBe(true);
  });

  it("the forms.csv header of the good session has the four new columns appended after the optional end items", async () => {
    const head = parseCsv(await fsp.readFile(path.join(good, "forms.csv"), "utf8"))[0]!;
    expect(head.slice(-5)).toEqual(["rating_claps_match", "rating_concentration", "rating_attention_split", "rating_steering_affected", "answers_json"]);
    expect(head.indexOf("comment")).toBe(head.indexOf("rating_claps_match") - 1);
  });
});
