/**
 * End to end over a real socket on an ephemeral port: a simulated app (the real LoggerClient) records a fake
 * two-block session with a redo and a PCM stream while haptic frames are relayed to a fake phone, then the
 * folder is checked against the contract and the validator must PASS.
 */
import { promises as fsp } from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { parseWavHeader } from "../shared/wav";
import { validateSession, formatReport } from "../../tools/validate-session/validate";
import { startRigServer, type RigServer } from "./server";
import { mkTmpRoot, openFakeApp, recordSegment, recordTwoBlockSession, sleep, startFakeSession, TEST_CFG, TEST_SAMPLE_RATE, blockSpec } from "./test-support/fixture";
import { rawConnect } from "./test-support/raw";

let root: string;
let server: RigServer;
let url: string;

beforeEach(async () => {
  root = await mkTmpRoot();
  server = await startRigServer({ cfg: TEST_CFG, rootDir: root, port: 0, host: "127.0.0.1", vite: false, log: () => undefined });
  url = `ws://127.0.0.1:${server.port}${TEST_CFG.network.wsPath}`;
});
afterEach(async () => {
  await server.close();
  await fsp.rm(root, { recursive: true, force: true });
});

const folderOf = async (): Promise<string> => path.join(root, "data", (await fsp.readdir(path.join(root, "data")))[0]!);

describe("fake two-block session", () => {
  it("writes the contract's folder, relays haptic frames to a fake phone, and the validator passes", async () => {
    const app = await openFakeApp(url, 7, "2026-12-09T13-02");
    const fromHub: string[] = [];
    app.rawSocket()!.addEventListener("message", (ev) => fromHub.push(String(ev.data)));
    const phone = await rawConnect(url);
    phone.send({ type: "hello", client: "ios-native", model: "iPhone15,4", os: "iOS 26.1", app_version: "0.1.0", protocol_version: 2 });
    await sleep(50);
    expect(fromHub.some((t) => JSON.parse(t).type === "phone_link" && JSON.parse(t).connected === true)).toBe(true);
    app.rawSocket()!.send(JSON.stringify({ type: "welcome", protocol_version: 2, ok: true, error: null }));
    expect((await phone.expectType("welcome")).ok).toBe(true);

    await recordTwoBlockSession(app);

    app.rawSocket()!.send(JSON.stringify({ type: "sync_ping", id: 1, t_send_ms: 5 }));
    await phone.expectType("sync_ping");
    phone.send({ type: "sync_pong", id: 1, t_ping_send_ms: 1, t_recv_ms: 2, t_send_ms: 3 });
    await sleep(50);
    expect(fromHub.some((t) => JSON.parse(t).type === "sync_pong")).toBe(true);
    expect(app.client.status().state).toBe("ok");
    app.client.dispose();
    phone.close();

    const dir = await folderOf();
    expect(path.basename(dir)).toBe("P07_2026-12-09T13-02");
    expect((await fsp.readdir(dir)).sort()).toEqual(["blocks", "calibration.json", "derived", "events.ndjson", "forms.csv", "head_roll.csv", "head_roll.index.ndjson", "session.json"]);
    const blocks = (await fsp.readdir(path.join(dir, "blocks"))).sort();
    for (const f of [
      "B4_combined_aud.json", "B4_combined_aud.wav", "B4_beats.csv",
      "B4_a2_combined_aud.json", "B4_a2_combined_aud.wav", "B4_a2_beats.csv",
      "B5_combined_hap.json", "B5_combined_hap.wav", "B5_beats.csv",
    ]) expect(blocks).toContain(f);
    expect(blocks.some((f) => f.endsWith(".part") || f.endsWith(".tmp"))).toBe(false);

    const wav = await fsp.readFile(path.join(dir, "blocks", "B4_a2_combined_aud.wav"));
    const parsed = parseWavHeader(wav);
    expect(parsed.sampleRate).toBe(TEST_SAMPLE_RATE);
    expect(wav.length).toBe(44 + parsed.declaredDataBytes);
    expect(parsed.declaredDataBytes / 2).toBe(((TEST_CFG.timing.blockLengthMs + TEST_CFG.timing.recordTailMs) / 1000) * TEST_SAMPLE_RATE);

    const meta1 = JSON.parse(await fsp.readFile(path.join(dir, "blocks", "B4_combined_aud.json"), "utf8"));
    expect(meta1.completed).toBe(false); // the aborted first attempt keeps its record
    const lines = (await fsp.readFile(path.join(dir, "events.ndjson"), "utf8")).trimEnd().split("\n").map((l) => JSON.parse(l));
    expect(lines.map((e) => e.seq)).toEqual(lines.map((_, i) => i));
    expect(lines.some((e) => e.ev === "block_abort" && e.attempt === 1)).toBe(true);
    expect(lines.filter((e) => e.ev === "block_end").map((e) => `${e.block}/${e.attempt}`)).toEqual(["B4/2", "B5/1"]);

    const report = await validateSession(dir, { blocks: ["B4", "B5"] });
    expect(report.ok, formatReport(report)).toBe(true);
    expect(report.blocks.map((b) => `${b.segment}/${b.attempt}`)).toEqual(["B4/2", "B5/1"]);
    expect(report.blocks[0]!.head_rate_hz).toBeGreaterThan(TEST_CFG.validation.headStreamMinRateHz);
    expect(report.blocks[0]!.face_lost_share).toBeGreaterThan(0);
  });

  it("resends after a dropped socket: nothing is lost and seq stays contiguous", async () => {
    const app = await openFakeApp(url, 7, "2026-12-09T13-02");
    const draft = (i: number) => ({ block: null, attempt: null, t: i + 1, src: "ui", ev: "break_start", d: {} }) as never;
    for (let i = 0; i < 40; i++) app.client.log(draft(i));
    await app.client.flush();
    app.rawSocket()!.close(); // the link drops
    await sleep(40);
    for (let i = 40; i < 90; i++) app.client.log(draft(i));
    expect(app.client.status().state).toBe("warn");
    await Promise.race([app.client.flush(), sleep(5000).then(() => Promise.reject(new Error("flush never resolved after reconnect")))]);
    expect(app.client.stats().pending_events).toBe(0);
    expect(app.client.stats().acked_through_seq).toBe(89);
    app.client.dispose();
    const lines = (await fsp.readFile(path.join(await folderOf(), "events.ndjson"), "utf8")).trimEnd().split("\n");
    expect(lines.map((l) => JSON.parse(l).seq)).toEqual(Array.from({ length: 90 }, (_, i) => i));
  });

  it("a page reload is a new run, resumes the folder, and the redo gets the next attempt number", async () => {
    const a = await openFakeApp(url, 7, "2026-12-09T13-02");
    await startFakeSession(a, 7);
    await recordSegment(a, { spec: blockSpec("B4"), attempt: 1 });
    await a.client.flush();
    a.client.dispose();
    const b = await openFakeApp(url, 7, "ignored-stamp", true);
    expect(b.run).toBe("r2");
    expect(await fsp.readdir(path.join(root, "data"))).toEqual(["P07_2026-12-09T13-02"]);
    // the new run may not write attempt 1 of B4 (owned by r1)
    await expect(recordSegment(b, { spec: blockSpec("B4"), attempt: 1 })).rejects.toThrow(/attempt_exists/);
    b.client.dispose();
    const c = await openFakeApp(url, 7, "ignored-stamp", true);
    await recordSegment(c, { spec: blockSpec("B4"), attempt: 2 });
    await c.client.flush();
    c.client.dispose();
    const dir = await folderOf();
    expect(JSON.parse(await fsp.readFile(path.join(dir, "blocks", "B4_combined_aud.json"), "utf8")).completed).toBe(true);
    expect(await fsp.readFile(path.join(dir, "blocks", "owners.ndjson"), "utf8")).toContain('"attempt":2,"run":"r3"');
  });
});
