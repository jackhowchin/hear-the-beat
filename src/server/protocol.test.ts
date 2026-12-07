/** Protocol tests over a real WebSocket on an ephemeral port: handshake, seq and ack, resume, attempt ownership, path safety, relay. */
import { promises as fsp } from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createConfig } from "../shared/config";
import { SAMPLE_BEAT_ROW, SAMPLE_HAPTIC_CLIENT, SAMPLE_HAPTIC_SERVER } from "../shared/samples/protocols";
import { ALL_SAMPLE_EVENTS } from "../shared/samples/events";
import type { LogEvent } from "../shared/events";
import { encodePcmChunk } from "../shared/protocols/pcm";
import { ctxFrame } from "../shared/time";
import { FORMS_CSV_COLUMNS } from "../shared/forms";
import { parseCsv } from "../../tools/validate-session/validate";
import { startRigServer, type RigServer } from "./server";
import { mkTmpRoot, TEST_CFG, blockSpec } from "./test-support/fixture";
import { rawConnect, type RawConn } from "./test-support/raw";

let root: string;
let server: RigServer;
let url: string;
const conns: RawConn[] = [];

beforeEach(async () => {
  root = await mkTmpRoot();
  server = await startRigServer({ cfg: TEST_CFG, rootDir: root, port: 0, host: "127.0.0.1", vite: false, log: () => undefined });
  url = `ws://127.0.0.1:${server.port}${TEST_CFG.network.wsPath}`;
});
afterEach(async () => {
  for (const c of conns.splice(0)) c.close();
  await server.close();
  await fsp.rm(root, { recursive: true, force: true });
});

const connect = async (): Promise<RawConn> => {
  const c = await rawConnect(url);
  conns.push(c);
  return c;
};
const ev = (run: string, seq: number): LogEvent => ({ ...ALL_SAMPLE_EVENTS.find((e) => e.ev === "run_start")!, run, seq, t: 1 + seq }) as unknown as LogEvent;

async function openApp(pid = "P07", stamp = "2026-12-09T13-02", resume = false, run = "r1") {
  const c = await connect();
  c.send({ type: "open_session", participant_id: pid, stamp, resume });
  const opened = await c.expectType("session_opened");
  c.send({ type: "log_hello", run, protocol_version: TEST_CFG.network.protocolVersion, first_seq: 0 });
  const welcome = await c.expectType("log_welcome");
  return { c, opened, welcome };
}

describe("handshake and folder", () => {
  it("creates P07_<stamp> under the data root and welcomes with next_seq 0", async () => {
    const { opened, welcome } = await openApp();
    expect(opened.session_folder).toBe("P07_2026-12-09T13-02");
    expect(opened.next_run_number).toBe(1);
    expect(welcome.next_seq).toBe(0);
    const stat = await fsp.stat(path.join(root, "data", "P07_2026-12-09T13-02", "blocks"));
    expect(stat.isDirectory()).toBe(true);
  });

  it("resume picks the existing folder and ignores the stamp; a plain open over an existing folder is refused", async () => {
    const first = await openApp();
    first.c.close();
    const again = await connect();
    again.send({ type: "open_session", participant_id: "P07", stamp: "2030-01-01T00-00", resume: true });
    expect((await again.expectType("session_opened")).session_folder).toBe("P07_2026-12-09T13-02");
    const dup = await connect();
    dup.send({ type: "open_session", participant_id: "P07", stamp: "2026-12-09T13-02", resume: false });
    const err = await dup.expectType("log_error");
    expect(err.code).toBe("path_rejected");
    expect((await fsp.readdir(path.join(root, "data"))).length).toBe(1);
  });

  it("rejects bad participant ids, bad run ids and a protocol mismatch", async () => {
    const c = await connect();
    c.send({ type: "open_session", participant_id: "../x", stamp: "2026-12-09T13-02", resume: false });
    expect((await c.expectType("log_error")).code).toBe("bad_participant_id");
    c.send({ type: "open_session", participant_id: "P07", stamp: "../../etc", resume: false });
    expect((await c.expectType("log_error")).code).toBe("path_rejected");
    c.send({ type: "open_session", participant_id: "P07", stamp: "2026-12-09T13-02", resume: false });
    await c.expectType("session_opened");
    c.send({ type: "log_hello", run: "r1/../x", protocol_version: 2, first_seq: 0 });
    expect((await c.expectType("log_error")).code).toBe("bad_run_id");
    c.send({ type: "log_hello", run: "r1", protocol_version: 99, first_seq: 0 });
    expect((await c.expectType("log_error")).code).toBe("protocol_mismatch");
    expect(await fsp.readdir(path.join(root, "data"))).toEqual(["P07_2026-12-09T13-02"]);
  });

  it("refuses a first message that does not name a role, and unknown garbage", async () => {
    const c = await connect();
    c.send({ type: "events", run: "r1", events: [] });
    expect((await c.expectType("log_error")).code).toBe("bad_message");
    expect(await c.closed).toBe(1008);
    const d = await connect();
    d.sendText("not json");
    expect((await d.expectType("log_error")).code).toBe("bad_message");
  });
});

describe("events: seq, ack, resend, duplicates", () => {
  it("appends equal seqs, skips duplicates, asks for a resend on a gap, and never writes the gap", async () => {
    const { c } = await openApp();
    c.send({ type: "events", run: "r1", events: [ev("r1", 0), ev("r1", 1), ev("r1", 2)] });
    expect((await c.expectType("ack")).next_seq).toBe(3);
    c.send({ type: "events", run: "r1", events: [ev("r1", 1), ev("r1", 2), ev("r1", 3)] });
    expect((await c.expectType("ack")).next_seq).toBe(4);
    c.send({ type: "events", run: "r1", events: [ev("r1", 7)] });
    expect((await c.expectType("ack")).next_seq).toBe(4);
    expect((await c.expectType("resend_request")).from_seq).toBe(4);
    const text = await fsp.readFile(path.join(root, "data", "P07_2026-12-09T13-02", "events.ndjson"), "utf8");
    expect(text.trimEnd().split("\n").map((l) => JSON.parse(l).seq)).toEqual([0, 1, 2, 3]);
  });

  it("rejects an event whose run is not the bound run, writing nothing", async () => {
    const { c } = await openApp();
    c.send({ type: "events", run: "r1", events: [ev("r9", 0)] });
    expect((await c.expectType("log_error")).code).toBe("bad_message");
    await expect(fsp.stat(path.join(root, "data", "P07_2026-12-09T13-02", "events.ndjson"))).rejects.toThrow();
  });

  it("keeps an event that fails the vocabulary check (never loses data) and says so loudly", async () => {
    const { c } = await openApp();
    const bad = { ...ev("r1", 0), d: {} };
    c.send({ type: "events", run: "r1", events: [bad] });
    expect((await c.expectType("log_error")).code).toBe("bad_message");
    expect((await c.expectType("ack")).next_seq).toBe(1);
  });

  it("a failed write is loud: fatal disk_error, no ack, and the data stays resendable once the fault is gone", async () => {
    const { c } = await openApp();
    const eventsPath = path.join(root, "data", "P07_2026-12-09T13-02", "events.ndjson");
    await fsp.mkdir(eventsPath); // the file cannot be opened for append
    c.send({ type: "events", run: "r1", events: [ev("r1", 0), ev("r1", 1)] });
    const err = await c.expectType("log_error");
    expect(err).toMatchObject({ code: "disk_error", fatal: true });
    expect(c.inbox.filter((m: any) => m.type === "ack")).toEqual([]);
    await fsp.rmdir(eventsPath); // the fault is fixed; the client resends the same events
    c.send({ type: "events", run: "r1", events: [ev("r1", 0), ev("r1", 1)] });
    expect((await c.expectType("ack")).next_seq).toBe(2);
    expect((await fsp.readFile(eventsPath, "utf8")).trimEnd().split("\n")).toHaveLength(2);
  });

  it("resume after a reconnect continues seq from disk", async () => {
    const a = await openApp();
    a.c.send({ type: "events", run: "r1", events: [ev("r1", 0), ev("r1", 1)] });
    await a.c.expectType("ack");
    a.c.close();
    const b = await openApp("P07", "x", true);
    expect(b.welcome.next_seq).toBe(2);
    expect(b.opened.runs_seen).toEqual(["r1"]);
    expect(b.opened.next_run_number).toBe(2);
  });
});

describe("documents, attempt ownership and path safety", () => {
  const meta = (segment: string, attempt: number) => ({
    block: segment, attempt, kind: "combined", modality: "aud", seed: 1, T0_master_ms: 1, ctxT0_frame: 1, sampleRate: 8000, wav_first_sample_ctx_frame: 1,
    ioi_ms: 750, n_beats: 4, lead_in_beats: 1, block_length_ms: 3000, commanded_unit: "ctx_frame", haptic_pre_advance_ms: 0, haptic_time_scale: 1,
    haptic_start_at_client_ms: null, haptic_sync_offset_ms: null, haptic_sync_rtt_ms: null, completed: false, wav_frames: null,
  });

  it("the first run to write a (segment, attempt) owns it; another run is refused and nothing is overwritten", async () => {
    const a = await openApp("P07", "2026-12-09T13-02", false, "r1");
    a.c.send({ type: "put_doc", run: "r1", id: 0, doc: { kind: "block_meta", segment: "B4", attempt: 1, body: meta("B4", 1) } });
    await a.c.expectType("doc_ack");
    const b = await connect();
    b.send({ type: "open_session", participant_id: "P07", stamp: "x", resume: true });
    const opened = await b.expectType("session_opened");
    expect(opened.segments_seen).toEqual([{ segment: "B4", attempt: 1, completed: false }]);
    b.send({ type: "log_hello", run: "r2", protocol_version: 2, first_seq: 0 });
    await b.expectType("log_welcome");
    const changed = { ...meta("B4", 1), seed: 999 };
    b.send({ type: "put_doc", run: "r2", id: 0, doc: { kind: "block_meta", segment: "B4", attempt: 1, body: changed } });
    const err = await b.expectType("log_error");
    expect(err.code).toBe("attempt_exists");
    expect(err.ref).toEqual({ kind: "doc", id: 0 });
    expect(err.message).not.toContain("[doc:");
    b.send({ type: "put_doc", run: "r2", id: 1, doc: { kind: "beats", segment: "B4", attempt: 1, rows: [SAMPLE_BEAT_ROW] } });
    expect((await b.expectType("log_error")).code).toBe("attempt_exists");
    const onDisk = JSON.parse(await fsp.readFile(path.join(root, "data", "P07_2026-12-09T13-02", "blocks", "B4_combined_aud.json"), "utf8"));
    expect(onDisk.seed).toBe(1);
    // a PCM chunk for the owned attempt is refused too, and attempt 2 is free for the new run
    const chunk = encodePcmChunk({ header: { segment: "B4", attempt: 1, sample_format: "pcm_s16le", chunk_index: 0, frame_count: 2, first_frame: ctxFrame(0), sample_rate: 8000, channels: 1 }, payload: new Uint8Array(4) });
    b.sendBytes(chunk);
    const pcmErr = await b.expectType("log_error");
    expect(pcmErr.code).toBe("attempt_exists");
    expect(pcmErr.ref).toEqual({ kind: "pcm", segment: "B4", attempt: 1 });
    b.send({ type: "put_doc", run: "r2", id: 2, doc: { kind: "block_meta", segment: "B4", attempt: 2, body: meta("B4", 2) } });
    await b.expectType("doc_ack");
    // the owner can rewrite its own meta (a new connection of the same run)
    const again = await openApp("P07", "x", true, "r1");
    again.c.send({ type: "put_doc", run: "r1", id: 1, doc: { kind: "block_meta", segment: "B4", attempt: 1, body: { ...meta("B4", 1), completed: true } } });
    await again.c.expectType("doc_ack");
    expect(JSON.parse(await fsp.readFile(path.join(root, "data", "P07_2026-12-09T13-02", "blocks", "B4_combined_aud.json"), "utf8")).completed).toBe(true);
  });

  it("refuses an unsafe or unknown segment and a mismatched body, writing nothing", async () => {
    const { c } = await openApp();
    for (const [segment, code] of [["../../x", "path_rejected"], ["B9", "bad_message"]] as const) {
      c.send({ type: "put_doc", run: "r1", id: 0, doc: { kind: "block_meta", segment, attempt: 1, body: meta(segment, 1) } });
      expect((await c.expectType("log_error")).code).toBe(code);
    }
    c.send({ type: "put_doc", run: "r1", id: 0, doc: { kind: "block_meta", segment: "B2", attempt: 1, body: meta("B3", 1) } });
    expect((await c.expectType("log_error")).code).toBe("bad_message");
    c.send({ type: "put_doc", run: "r1", id: 0, doc: { kind: "block_meta", segment: "B2", attempt: 0, body: meta("B2", 0) } });
    expect((await c.expectType("log_error")).code).toBe("bad_message");
    expect(await fsp.readdir(path.join(root, "data", "P07_2026-12-09T13-02", "blocks"))).toEqual([]);
    expect(blockSpec("B2").id).toBe("B2");
  });

  it("a form row carries its kind explicitly: the end form needs no segment, a post-block row without one is refused", async () => {
    const { c } = await openApp();
    c.send({ type: "put_doc", run: "r1", id: 0, doc: { kind: "form_row", form: "end", segment: null, attempt: null, answers: { preferred_modality: "hap", preference_reason: "felt it" } } });
    await c.expectType("doc_ack");
    c.send({ type: "put_doc", run: "r1", id: 1, doc: { kind: "form_row", form: "post_block", segment: null, attempt: null, answers: { rating_follow_beat: 5 } } });
    const err = await c.expectType("log_error");
    expect(err.code).toBe("bad_message");
    expect(err.ref).toEqual({ kind: "doc", id: 1 });
    const lines = (await fsp.readFile(path.join(root, "data", "P07_2026-12-09T13-02", "forms.csv"), "utf8")).trimEnd().split("\n");
    expect(lines).toHaveLength(2);
    expect(lines[1]).toContain(",end,");
  });

  it("forms.csv quotes text, ignores an exact resend, and keeps unknown answer keys in answers_json", async () => {
    const { c } = await openApp();
    const answers = { rating_follow_beat: 5, rating_cue_intuitive: 6, rating_distraction: 2, tlx_mental: 1, tlx_physical: 2, tlx_temporal: 3, tlx_performance: 4, tlx_effort: 5, tlx_frustration: 6, note: 'said "hi", then left' };
    for (let i = 0; i < 2; i++) {
      c.send({ type: "put_doc", run: "r1", id: i, doc: { kind: "form_row", form: "post_block", segment: "B4", attempt: 1, answers } });
      await c.expectType("doc_ack");
    }
    const lines = (await fsp.readFile(path.join(root, "data", "P07_2026-12-09T13-02", "forms.csv"), "utf8")).trimEnd().split("\n");
    expect(lines).toHaveLength(2);
    expect(lines[0]).toMatch(/^segment,attempt,form,rating_follow_beat/);
    expect(lines[1]).toContain('\\""hi\\""');
  });

  it("forms.csv puts the optional end items in their own appended columns, and leaves the cells empty when they are skipped", async () => {
    const { c } = await openApp();
    const extras = { rating_vibration_felt: 6, rating_belt_comfort: 5, rating_click_volume: 4, age_band: "25_34", handedness: "left", music_training: "over_5y", gaming_frequency: "daily", vision: "contacts", comment: 'felt "ok",\nslipped once' };
    c.send({ type: "put_doc", run: "r1", id: 0, doc: { kind: "form_row", form: "end", segment: null, attempt: null, answers: { preferred_modality: "hap", preference_reason: "felt it", ...extras } } });
    await c.expectType("doc_ack");
    const rows = parseCsv(await fsp.readFile(path.join(root, "data", "P07_2026-12-09T13-02", "forms.csv"), "utf8"));
    expect(rows[0]).toEqual([...FORMS_CSV_COLUMNS, "answers_json"]);
    const filled = Object.fromEntries(rows[0]!.map((h, i) => [h, rows[1]![i]]));
    expect(filled).toMatchObject({ form: "end", preferred_modality: "hap", preference_reason: "felt it", ...Object.fromEntries(Object.entries(extras).map(([k, v]) => [k, String(v)])) });
    expect(filled.tlx_mental).toBe("");

    const second = await openApp("P08", "2026-12-09T13-03", false, "r2");
    second.c.send({ type: "put_doc", run: "r2", id: 0, doc: { kind: "form_row", form: "end", segment: null, attempt: null, answers: { preferred_modality: "aud", preference_reason: "clearer" } } });
    await second.c.expectType("doc_ack");
    const skipped = parseCsv(await fsp.readFile(path.join(root, "data", "P08_2026-12-09T13-03", "forms.csv"), "utf8"));
    expect(skipped[1]).toHaveLength(FORMS_CSV_COLUMNS.length + 1);
    const cells = Object.fromEntries(skipped[0]!.map((h, i) => [h, skipped[1]![i]]));
    expect(cells).toMatchObject({ preferred_modality: "aud", preference_reason: "clearer", rating_vibration_felt: "", age_band: "", comment: "" });
  });
});

describe("hub relay", () => {
  it("relays haptic frames verbatim in both directions, announces phone_link, replays hello, and replaces old connections", async () => {
    const { c: app } = await openApp();
    expect((await app.expectType("phone_link")).connected).toBe(false);
    const phone = await connect();
    const helloText = JSON.stringify(SAMPLE_HAPTIC_CLIENT.hello, null, 3); // odd spacing proves it is not re-serialized
    phone.sendText(helloText);
    expect((await app.expectType("phone_link")).connected).toBe(true);
    const got = await app.expect((m) => m.type === "hello");
    expect(got).toEqual(SAMPLE_HAPTIC_CLIENT.hello);
    phone.send(SAMPLE_HAPTIC_CLIENT.arm);
    expect((await app.expectType("arm")).armed).toBe(SAMPLE_HAPTIC_CLIENT.arm.armed);
    app.send(SAMPLE_HAPTIC_SERVER.welcome);
    expect(await phone.expectType("welcome")).toEqual(SAMPLE_HAPTIC_SERVER.welcome);
    app.send(SAMPLE_HAPTIC_SERVER.block_pattern);
    expect(await phone.expectType("block_pattern")).toEqual(SAMPLE_HAPTIC_SERVER.block_pattern);
    phone.send(SAMPLE_HAPTIC_CLIENT.pattern_ready);
    await app.expectType("pattern_ready");
    // the hub's only own message to the app is phone_link, and it never answers a sync ping itself
    app.send(SAMPLE_HAPTIC_SERVER.sync_ping);
    await phone.expectType("sync_ping");
    expect(app.inbox).toEqual([]);

    // a tab that attaches later gets the phone's last hello and arm replayed
    const app2 = await rawConnect(url);
    conns.push(app2);
    app2.send({ type: "open_session", participant_id: "P07", stamp: "x", resume: true });
    expect((await app2.expectType("phone_link")).connected).toBe(true);
    expect((await app2.expectType("hello")).model).toBe(SAMPLE_HAPTIC_CLIENT.hello.model);
    expect((await app2.expectType("arm")).armed).toBe(true);
    expect(await app.closed).toBe(4000); // the old app connection was replaced

    // phone close becomes phone_link false; logger messages from the phone are refused
    phone.send({ type: "events", run: "r1", events: [] });
    expect((await phone.expectType("log_error")).code).toBe("bad_message");
    phone.close();
    expect((await app2.expect((m) => m.type === "phone_link" && m.connected === false)).connected).toBe(false);
  });

  it("feeds operators the last app status and relays operator commands to the app only", async () => {
    const { c: app } = await openApp();
    await app.expectType("phone_link");
    const op = await connect();
    op.send({ type: "operator_hello", protocol_version: 2 });
    expect((await op.expectType("operator_status")).app).toBeNull();
    app.send({ type: "app_status", status: { phase: "setup", block: { segment: null, attempt: null, state: "idle", elapsed_ms: null }, mic: null, participant_id: "P07", phone: { connected: false, armed: false, engine_running: false, model: null, last_heartbeat_age_ms: null, rtt_ms: null }, links: [], preflight_pending: null, notice: null } });
    expect((await op.expectType("operator_status")).app.participant_id).toBe("P07");
    op.send({ type: "operator_cmd", cmd: "next" });
    expect((await app.expectType("operator_cmd")).cmd).toBe("next");
    op.send({ type: "events", run: "r1", events: [] });
    expect((await op.expectType("log_error")).code).toBe("bad_message");
  });

  it("serves a healthz page and drops websocket upgrades on other paths", async () => {
    const res = await fetch(`http://127.0.0.1:${server.port}/healthz`);
    expect(await res.json()).toEqual({ ok: true });
    await expect(rawConnect(`ws://127.0.0.1:${server.port}/other`)).rejects.toThrow();
  });
});

describe("config", () => {
  it("uses one port for http and websocket (the config may name two)", () => {
    expect(createConfig().network.wsPath).toBe("/ws");
  });
});
