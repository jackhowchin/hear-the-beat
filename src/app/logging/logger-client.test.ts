/** The logger client against a fake socket and a fake clock: queue, ack, resend, backpressure, status. No network. */
import { beforeEach, describe, expect, it } from "vitest";
import { FakeClock } from "../../fakes/fake-clock";
import { createConfig } from "../../shared/config";
import type { EventDraft } from "../../shared/events";
import type { LoggerServerMsg } from "../../shared/protocols/logger";
import { decodePcmChunk, encodePcmChunk } from "../../shared/protocols/pcm";
import { ctxFrame, masterMs } from "../../shared/time";
import { LoggerClient, type LoggerSocket } from "./logger-client";

class FakeSocket implements LoggerSocket {
  readyState = 0;
  bufferedAmount = 0;
  binaryType = "blob";
  sent: (string | Uint8Array)[] = [];
  onopen: ((ev: unknown) => void) | null = null;
  onmessage: ((ev: { data: unknown }) => void) | null = null;
  onclose: ((ev: unknown) => void) | null = null;
  onerror: ((ev: unknown) => void) | null = null;
  send(d: string | Uint8Array): void {
    this.sent.push(d);
  }
  close(): void {
    this.readyState = 3;
    this.onclose?.({});
  }
  /** The network connects. */
  connect(): void {
    this.readyState = 1;
    this.onopen?.({});
  }
  /** The server says something. */
  say(msg: LoggerServerMsg): void {
    this.onmessage?.({ data: JSON.stringify(msg) });
  }
  /** The link drops without a close handshake from the client. */
  drop(): void {
    this.readyState = 3;
    this.onclose?.({});
  }
  texts(type?: string): any[] {
    return this.sent.filter((s): s is string => typeof s === "string").map((s) => JSON.parse(s)).filter((m) => !type || m.type === type);
  }
  binaries(): Uint8Array[] {
    return this.sent.filter((s): s is Uint8Array => typeof s !== "string");
  }
}

const cfg = createConfig({ logging: { flushIntervalMs: 10, maxEventsPerBatch: 3, maxRollRowsPerBatch: 2, resendAfterMs: 1000 } });
const draft = (i: number): EventDraft => ({ block: null, attempt: null, t: masterMs(i), src: "ui", ev: "break_start", d: {} }) as EventDraft;

let clock: FakeClock;
let sockets: FakeSocket[];
let client: LoggerClient;
const current = (): FakeSocket => sockets[sockets.length - 1]!;

beforeEach(() => {
  clock = new FakeClock();
  sockets = [];
  client = new LoggerClient({ url: "ws://x/ws", clock, cfg, socketFactory: () => (sockets.push(new FakeSocket()), current()) });
});

/** Walk the handshake: connect, session_opened, welcome. */
async function handshake(opts: { next_seq?: number; next_roll_batch?: number; next_run_number?: number } = {}) {
  const opened = client.open({ participant_id: "P07", stamp: "s", resume: false }).catch((e) => e);
  const s = current();
  s.connect();
  expect(s.texts("open_session")[0]).toMatchObject({ participant_id: "P07", resume: sockets.length > 1 });
  s.say({ type: "session_opened", session_folder: "P07_s", runs_seen: [], next_run_number: opts.next_run_number ?? 1, segments_seen: [{ segment: "B2", attempt: 1, completed: true }] });
  const hello = s.texts("log_hello")[0];
  s.say({ type: "log_welcome", run: hello.run, next_seq: opts.next_seq ?? 0, next_roll_batch: opts.next_roll_batch ?? 0, protocol_version: 2 });
  return { s, result: await opened };
}

describe("handshake", () => {
  it("opens, takes the run from the server, reports segments_seen, and is ok", async () => {
    const { s, result } = await handshake({ next_run_number: 3 });
    expect(result).toMatchObject({ session_folder: "P07_s", run: "r3", segments_seen: [{ segment: "B2", attempt: 1, completed: true }] });
    expect(s.texts("log_hello")[0]).toMatchObject({ run: "r3", protocol_version: 2, first_seq: 0 });
    expect(client.status().state).toBe("ok");
    expect(client.log(draft(1)).run).toBe("r3");
  });

  it("log() before open() is loud", () => {
    expect(() => client.log(draft(1))).toThrow(/not opened/);
  });

  it("a fatal server error rejects open and shows as fail", async () => {
    const opened = client.open({ participant_id: "P07", stamp: "s", resume: false }).catch((e: Error) => e);
    const s = current();
    s.connect();
    s.say({ type: "log_error", code: "protocol_mismatch", message: "client speaks 1", fatal: true });
    expect(((await opened) as Error).message).toContain("protocol_mismatch");
    expect(client.status()).toMatchObject({ name: "logger", state: "fail" });
  });
});

describe("events: queue, ack, resend", () => {
  it("batches by maxEventsPerBatch, keeps events until acked, and drops them on ack", async () => {
    const { s } = await handshake();
    for (let i = 0; i < 7; i++) client.log(draft(i));
    clock.advance(10);
    const batches = s.texts("events");
    expect(batches.map((b) => b.events.map((e: any) => e.seq))).toEqual([[0, 1, 2], [3, 4, 5], [6]]);
    expect(client.stats()).toMatchObject({ pending_events: 7, acked_through_seq: -1, connected: true });
    s.say({ type: "ack", run: "r1" as never, next_seq: 5 });
    expect(client.stats()).toMatchObject({ pending_events: 2, acked_through_seq: 4 });
  });

  it("resends everything unacknowledged after a dropped socket and reconnect", async () => {
    const { s } = await handshake();
    for (let i = 0; i < 5; i++) client.log(draft(i));
    clock.advance(10);
    s.say({ type: "ack", run: "r1" as never, next_seq: 2 });
    s.drop();
    expect(client.status().state).toBe("warn");
    client.log(draft(5));
    clock.advance(cfg.logging.resendAfterMs); // reconnect timer
    const s2 = current();
    expect(s2).not.toBe(s);
    s2.connect();
    expect(s2.texts("open_session")[0].resume).toBe(true);
    s2.say({ type: "session_opened", session_folder: "P07_s", runs_seen: ["r1" as never], next_run_number: 2, segments_seen: [] });
    expect(s2.texts("log_hello")[0]).toMatchObject({ run: "r1", first_seq: 2 });
    s2.say({ type: "log_welcome", run: "r1" as never, next_seq: 3, next_roll_batch: 0, protocol_version: 2 }); // seq 2 reached the disk after all
    const resent = s2.texts("events").flatMap((b) => b.events.map((e: any) => e.seq));
    expect(resent).toEqual([3, 4, 5]);
    expect(client.stats().pending_events).toBe(3);
  });

  it("answers a resend_request from the requested seq, and resends on its own when no ack comes", async () => {
    const { s } = await handshake();
    for (let i = 0; i < 4; i++) client.log(draft(i));
    clock.advance(10);
    const before = s.texts("events").length;
    s.say({ type: "resend_request", run: "r1" as never, from_seq: 2 });
    expect(s.texts("events").slice(before).flatMap((b) => b.events.map((e: any) => e.seq))).toEqual([2, 3]);
    const n = s.texts("events").length;
    clock.advance(cfg.logging.resendAfterMs * 2 + 10); // no ack for too long
    expect(s.texts("events").length).toBeGreaterThan(n);
    expect(s.texts("events").slice(n)[0].events[0].seq).toBe(0);
  });

  it("a server that is ahead of this page is fatal, not silently accepted", async () => {
    const opened = client.open({ participant_id: "P07", stamp: "s", resume: false }).catch((e: Error) => e);
    const s = current();
    s.connect();
    s.say({ type: "session_opened", session_folder: "f", runs_seen: [], next_run_number: 1, segments_seen: [] });
    s.say({ type: "log_welcome", run: "r1" as never, next_seq: 50, next_roll_batch: 0, protocol_version: 2 });
    expect(((await opened) as Error).message).toContain("ahead");
    expect(client.status().state).toBe("fail");
  });

  it("flush resolves only when everything queued is acknowledged", async () => {
    const { s } = await handshake();
    client.log(draft(0));
    let done = false;
    void client.flush().then(() => (done = true));
    await Promise.resolve();
    expect(done).toBe(false);
    s.say({ type: "ack", run: "r1" as never, next_seq: 1 });
    await Promise.resolve();
    expect(done).toBe(true);
  });
});

describe("rolls and documents", () => {
  it("cuts roll batches, numbers them, and resends unacked batches from roll_ack", async () => {
    const { s } = await handshake();
    const row = (i: number) => ({ run_id: "r1" as never, t_ms: masterMs(i), roll_deg: i, face_found: true, frame_t_ms: i });
    for (let i = 0; i < 5; i++) client.logRoll(row(i));
    clock.advance(10);
    expect(s.texts("roll_batch").map((b) => [b.batch, b.rows.length])).toEqual([[0, 2], [1, 2], [2, 1]]);
    const n = s.texts("roll_batch").length;
    s.say({ type: "roll_ack", run: "r1" as never, next_batch: 1 }); // normal progress: nothing is resent
    expect(s.texts("roll_batch").length).toBe(n);
    s.say({ type: "roll_ack", run: "r1" as never, next_batch: 1 }); // no progress with batches in flight: the server saw a hole
    expect(s.texts("roll_batch").slice(n).map((b) => b.batch)).toEqual([1, 2]);
  });

  it("putDoc resolves on doc_ack and rejects when the server refuses it by id", async () => {
    const { s } = await handshake();
    const a = client.putDoc({ kind: "session_json", body: {} });
    const b = client.putDoc({ kind: "calibration_json", body: {} });
    const bResult = b.catch((e: Error) => e);
    expect(s.texts("put_doc").map((m) => m.id)).toEqual([0, 1]);
    s.say({ type: "doc_ack", run: "r1" as never, id: 0 });
    await expect(a).resolves.toBeUndefined();
    s.say({ type: "log_error", code: "attempt_exists", message: "B4 attempt 1 is owned by run r2", fatal: false, ref: { kind: "doc", id: 1 } });
    expect(((await bResult) as Error).message).toContain("attempt_exists");
  });
});

describe("PCM", () => {
  const chunk = (i: number, frames = 100) =>
    ({ header: { segment: "B2", attempt: 1, sample_format: "pcm_s16le", chunk_index: i, frame_count: frames, first_frame: ctxFrame(i * frames), sample_rate: 8000, channels: 1 }, payload: new Uint8Array(frames * 2) }) as const;

  it("sends encoded frames, keeps them until pcm_ack, and holds back (never drops) under backpressure", async () => {
    const { s } = await handshake();
    client.sendChunk(chunk(0));
    expect(s.binaries()).toHaveLength(1);
    expect(decodePcmChunk(s.binaries()[0]!).header.chunk_index).toBe(0);
    s.bufferedAmount = 8000 * 2 + 1; // more than one second of audio is waiting in the socket
    client.sendChunk(chunk(1));
    client.sendChunk(chunk(2));
    expect(s.binaries()).toHaveLength(1);
    expect(client.stats().pending_chunks).toBe(3);
    s.bufferedAmount = 0;
    clock.advance(10);
    expect(s.binaries().map((b) => decodePcmChunk(b).header.chunk_index)).toEqual([0, 1, 2]);
    s.say({ type: "pcm_ack", run: "r1" as never, segment: "B2", attempt: 1, next_chunk: 2 });
    expect(client.stats().pending_chunks).toBe(1);
  });

  it("resends unacked chunks after reconnect, and holds pcm_end until earlier documents are acknowledged", async () => {
    const { s } = await handshake();
    client.sendChunk(chunk(0));
    client.sendChunk(chunk(1));
    const meta = client.putDoc({ kind: "session_json", body: {} }); // stands in for the block_meta that must land first
    void meta;
    const done = client.endPcm({ segment: "B2", attempt: 1, chunk_count: 2, total_frames: 200 });
    expect(s.texts("pcm_end")).toHaveLength(0);
    s.say({ type: "doc_ack", run: "r1" as never, id: 0 });
    expect(s.texts("pcm_end")).toHaveLength(1);
    s.drop();
    clock.advance(cfg.logging.resendAfterMs);
    const s2 = current();
    s2.connect();
    s2.say({ type: "session_opened", session_folder: "f", runs_seen: ["r1" as never], next_run_number: 2, segments_seen: [] });
    s2.say({ type: "log_welcome", run: "r1" as never, next_seq: 0, next_roll_batch: 0, protocol_version: 2 });
    expect(s2.binaries().map((b) => decodePcmChunk(b).header.chunk_index)).toEqual([0, 1]);
    expect(s2.texts("pcm_end")).toHaveLength(1);
    s2.say({ type: "pcm_done", run: "r1" as never, segment: "B2", attempt: 1, ok: true, frames_written: 200, gaps: [] });
    await expect(done).resolves.toEqual({ ok: true, gaps: [], frames_written: 200 });
  });

  it("a refused attempt turns the status to fail and rejects the end, keeping the chunks in memory", async () => {
    const { s } = await handshake();
    client.sendChunk(chunk(0));
    const done = client.endPcm({ segment: "B2", attempt: 1, chunk_count: 1, total_frames: 100 }).catch((e: Error) => e);
    s.say({ type: "log_error", code: "attempt_exists", message: "B2 attempt 1 is owned by run r2", fatal: false, ref: { kind: "pcm", segment: "B2", attempt: 1 } });
    expect(((await done) as Error).message).toContain("attempt_exists");
    expect(client.status().state).toBe("fail");
    expect(client.stats().pending_chunks).toBe(1);
  });

  it("encodes loudly: a chunk whose payload does not match its header throws at the source", async () => {
    await handshake();
    const bad = { ...chunk(0), payload: new Uint8Array(3) };
    expect(() => client.sendChunk(bad)).toThrow(RangeError);
    expect(encodePcmChunk(chunk(0)).length).toBe(32 + 200);
  });
});

describe("status and dispose", () => {
  it("a fatal disk_error after the session is open turns the status to fail with the reason", async () => {
    const { s } = await handshake();
    s.say({ type: "log_error", code: "disk_error", message: "write failed: ENOSPC", fatal: true });
    expect(client.status()).toMatchObject({ state: "fail" });
    expect(client.status().detail).toContain("ENOSPC");
  });

  it("warns when the server is slow to acknowledge audio, and dispose stops all timers", async () => {
    const { s } = await handshake();
    client.sendChunk({ header: { segment: "B2", attempt: 1, sample_format: "pcm_s16le", chunk_index: 0, frame_count: 1, first_frame: ctxFrame(0), sample_rate: 8000, channels: 1 }, payload: new Uint8Array(2) });
    s.bufferedAmount = 0;
    clock.advance(cfg.logging.resendAfterMs + 1);
    expect(client.status().state).toBe("warn");
    client.dispose();
    const count = s.sent.length;
    clock.advance(10 * cfg.logging.resendAfterMs);
    expect(s.sent.length).toBe(count);
    expect(sockets).toHaveLength(1);
  });
});
