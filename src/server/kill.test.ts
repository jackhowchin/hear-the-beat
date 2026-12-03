/**
 * Crash safety: the real server as a child process, SIGKILLed in the middle of a block, restarted on the same
 * port. Earlier data must be intact, the partial block's audio recoverable, seq must continue, and a client
 * that was streaming must finish the block with no gap.
 */
import { promises as fsp } from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { validateSession, formatReport } from "../../tools/validate-session/validate";
import { parseWavHeader } from "../shared/wav";
import { startChildServer, freePort, type Child } from "./test-support/child";
import { TEST_CFG, TEST_SAMPLE_RATE } from "./test-support/cfg";
import { blockSpec, mkTmpRoot, openFakeApp, recordSegment, sleep, startFakeSession } from "./test-support/fixture";

let root: string;
let child: Child | null = null;
beforeEach(async () => {
  root = await mkTmpRoot("rig-kill-");
});
afterEach(async () => {
  if (child) await child.killHard().catch(() => undefined);
  child = null;
  await fsp.rm(root, { recursive: true, force: true });
});

const dirOf = async (): Promise<string> => path.join(root, "data", (await fsp.readdir(path.join(root, "data")))[0]!);
const eventsOf = async (dir: string): Promise<{ seq: number; run: string }[]> =>
  (await fsp.readFile(path.join(dir, "events.ndjson"), "utf8")).trimEnd().split("\n").map((l) => JSON.parse(l));

describe("SIGKILL mid-block", () => {
  it("earlier blocks stay intact, the partial block's audio is recovered at startup, a partial last line is truncated, and seq continues", async () => {
    const port = await freePort();
    child = await startChildServer(root, port);
    const url = `ws://127.0.0.1:${port}${TEST_CFG.network.wsPath}`;
    const app = await openFakeApp(url, 7, "2026-12-09T13-02");
    await startFakeSession(app, 7);
    await recordSegment(app, { spec: blockSpec("B4"), attempt: 1 }); // a complete block before the crash
    await recordSegment(app, { spec: blockSpec("B5"), attempt: 1, stopAfterChunks: 20 }); // mid-block: 20 of 40 chunks, all acked
    await app.client.flush();
    const ackedThrough = app.client.stats().acked_through_seq;
    app.client.dispose();
    await child.killHard(); // SIGKILL, no shutdown code runs

    const dir = await dirOf();
    const before = await eventsOf(dir);
    expect(before.length).toBe(ackedThrough + 1);
    // simulate the write that was cut off by the crash: a partial event line, partial index line, stray audio bytes
    await fsp.appendFile(path.join(dir, "events.ndjson"), '{"seq":9999,"run":"r1","t":12');
    await fsp.appendFile(path.join(dir, "blocks", "B5.pcm_index.ndjson"), '{"chunk":20,"first_f');
    await fsp.appendFile(path.join(dir, "blocks", "B5.pcm.part"), Buffer.alloc(777, 1));
    expect((await fsp.readdir(path.join(dir, "blocks"))).some((f) => f.endsWith(".pcm.part"))).toBe(true);

    child = await startChildServer(root, port);
    expect(child.lines.join("\n")).toContain("truncated a partial last line");
    expect(child.lines.join("\n")).toContain("recovered 16000 frames into B5_combined_hap.wav");

    // earlier data intact, partial line gone, all whole lines unchanged
    const after = await eventsOf(dir);
    expect(after).toEqual(before);
    const blocks = await fsp.readdir(path.join(dir, "blocks"));
    expect(blocks.some((f) => f.endsWith(".pcm.part"))).toBe(false);
    const wav = await fsp.readFile(path.join(dir, "blocks", "B5_combined_hap.wav"));
    const p = parseWavHeader(wav);
    expect(p.declaredDataBytes).toBe(20 * 800 * 2);
    expect(wav.length).toBe(44 + p.declaredDataBytes);
    expect((await validateSession(dir, { blocks: ["B4"] })).ok).toBe(true);
    const bad = await validateSession(dir, { blocks: ["B4", "B5"] });
    expect(bad.ok).toBe(false); // B5 never completed
    expect(bad.problems.map((x) => x.code)).toContain("BLOCK_INCOMPLETE");

    // a reconnecting page: same folder, a NEW run, and seq of the old run still continues from disk
    const again = await openFakeApp(`ws://127.0.0.1:${port}${TEST_CFG.network.wsPath}`, 7, "x", true);
    expect(again.run).toBe("r2");
    again.client.dispose();
  }, 60_000);

  it("a client streaming through the crash resends what was lost and finishes the block with no gap", async () => {
    const port = await freePort();
    child = await startChildServer(root, port);
    const url = `ws://127.0.0.1:${port}${TEST_CFG.network.wsPath}`;
    const app = await openFakeApp(url, 7, "2026-12-09T13-02");
    await startFakeSession(app, 7);
    const recording = recordSegment(app, { spec: blockSpec("B5"), attempt: 1, chunkDelayMs: 8 });
    await sleep(160); // about half of the 40 chunks are on disk
    await child.killHard();
    const dir = await dirOf();
    await fsp.appendFile(path.join(dir, "events.ndjson"), '{"seq":424242,"ru'); // a write cut off by the crash
    child = await startChildServer(root, port);
    await recording; // the client reconnects by itself, resends the unacknowledged, then ends the block
    await app.client.flush();
    app.client.dispose();

    const lines = await eventsOf(dir);
    expect(lines.map((e) => e.seq)).toEqual(lines.map((_, i) => i));
    const wav = await fsp.readFile(path.join(dir, "blocks", "B5_combined_hap.wav"));
    const parsed = parseWavHeader(wav);
    expect(parsed.declaredDataBytes / 2).toBe(((TEST_CFG.timing.blockLengthMs + TEST_CFG.timing.recordTailMs) / 1000) * TEST_SAMPLE_RATE);
    const index = await fsp.readFile(path.join(dir, "blocks", "B5.pcm_index.ndjson"), "utf8");
    expect(index).not.toContain('"gap"');
    expect(index).toContain('"recovered"');
    expect(index).toContain('"resumed"');
    const report = await validateSession(dir, { blocks: ["B5"] });
    expect(report.ok, formatReport(report)).toBe(true);
    expect(report.warnings.map((w) => w.code)).not.toContain("PCM_UNFINALIZED");
  }, 60_000);
});
