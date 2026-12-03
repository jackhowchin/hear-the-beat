/**
 * The app side of the logger protocol: `LoggerPort` over one WebSocket to the server (protocols/logger.ts).
 *
 * Crash safety by queue and ack: every event, roll batch, document and PCM chunk stays in memory until the
 * server says it is on disk, and everything unacknowledged is resent after a dropped socket, after a
 * `resend_request`, or when no ack has arrived for `logging.resendAfterMs`. Nothing is ever dropped to make
 * room: backpressure only holds PCM back from the socket while the socket's own buffer holds more than one
 * second of audio, and the queue itself is unbounded (raw audio is never discarded).
 *
 * Browser safe: no Node imports. The socket is injected (`socketFactory`, default the browser `WebSocket`),
 * timers come from the `ClockPort`, so a test drives it with a fake socket and a fake clock.
 *
 * Notes for the session shell (lane M6):
 *  - Call `open()` before `log()`. The run id comes from the server's `next_run_number` unless `run` is given.
 *  - `open()` resolves with `segments_seen`: start a redo at the next attempt number.
 *  - Await `putDoc` of a block's `block_meta` before `endPcm` for that block (the server names the WAV from it).
 *    The client also holds a `pcm_end` back until every document queued before it is acknowledged.
 */
import { DEFAULT_CONFIG, type Config } from "../../shared/config";
import { createEventBuilder, type EventBuilder, type EventDraft, type LogEvent } from "../../shared/events";
import { makeRunId, type Attempt, type RunId, type SegmentId } from "../../shared/ids";
import { encodePcmChunk, BYTES_PER_SAMPLE, type PcmChunk } from "../../shared/protocols/pcm";
import {
  parseLoggerServerMsg, type DocPut, type HeadRollRow, type LoggerClientMsg, type LoggerServerMsg, type PcmGap, type SegmentSeen,
} from "../../shared/protocols/logger";
import type { ClockPort, LinkStatus, LoggerPort, LoggerStats, TimerHandle } from "../../shared/ports";

/** The slice of `WebSocket` the client uses, so a fake can stand in. */
export interface LoggerSocket {
  readyState: number;
  bufferedAmount: number;
  binaryType: string;
  send(data: string | Uint8Array): void;
  close(code?: number, reason?: string): void;
  onopen: ((ev: unknown) => void) | null;
  onmessage: ((ev: { data: unknown }) => void) | null;
  onclose: ((ev: unknown) => void) | null;
  onerror: ((ev: unknown) => void) | null;
}

const SOCKET_OPEN = 1;

export interface LoggerClientOptions {
  /** `ws://host:port/ws`. */
  url: string;
  clock: ClockPort;
  cfg?: Config;
  /** Default: `makeRunId(next_run_number)` from the server. */
  run?: RunId;
  socketFactory?: (url: string) => LoggerSocket;
}

export interface OpenResult {
  session_folder: string;
  run: RunId;
  segments_seen: SegmentSeen[];
}

type PcmItem =
  | { kind: "chunk"; key: string; index: number; bytes: Uint8Array; queuedAt: number; sent: boolean }
  | { kind: "end"; key: string; args: { segment: SegmentId; attempt: Attempt; chunk_count: number; total_frames: number }; docWatermark: number; sent: boolean;
      resolve: (r: { ok: boolean; gaps: PcmGap[]; frames_written?: number }) => void; reject: (e: Error) => void };

interface DocItem {
  id: number;
  doc: DocPut;
  sent: boolean;
  resolve: () => void;
  reject: (e: Error) => void;
}

const keyOf = (segment: SegmentId, attempt: Attempt): string => `${segment}/${attempt}`;

export class LoggerClient implements LoggerPort {
  private readonly cfg: Config;
  private readonly clock: ClockPort;
  private socket: LoggerSocket | null = null;
  private state: "idle" | "connecting" | "handshake" | "ready" = "idle";
  private disposed = false;
  private openArgs: { participant_id: string; stamp: string; resume: boolean } | null = null;
  private openPending: { resolve: (r: OpenResult) => void; reject: (e: Error) => void } | null = null;
  private openResult: OpenResult | null = null;
  private run: RunId | null;
  private builder: EventBuilder | null = null;

  private events: LogEvent[] = [];
  private ackedNext = 0;
  private sentNext = 0;

  private rollRows: HeadRollRow[] = [];
  private rollBatches: { batch: number; rows: HeadRollRow[]; sent: boolean }[] = [];
  private nextBatchNo = 0;
  private rollAckedNext = 0;

  private docs: DocItem[] = [];
  private nextDocId = 0;

  private pcm: PcmItem[] = [];
  private refused = new Set<string>();
  private bytesPerSecond = 0;

  private flushTimer: TimerHandle | null = null;
  private resendTimer: TimerHandle | null = null;
  private reconnectTimer: TimerHandle | null = null;
  private lastAckAt = 0;
  private fatal: string | null = null;
  private lastWarning: string | null = null;
  private drainWaiters: (() => void)[] = [];
  private everConnected = false;

  constructor(private readonly opts: LoggerClientOptions) {
    this.cfg = opts.cfg ?? DEFAULT_CONFIG;
    this.clock = opts.clock;
    this.run = opts.run ?? null;
  }

  /* ---------- LoggerPort ---------- */

  open(args: { participant_id: string; stamp: string; resume: boolean }): Promise<OpenResult> {
    if (this.openArgs) return Promise.reject(new Error("logger already opened"));
    this.openArgs = args;
    return new Promise<OpenResult>((resolve, reject) => {
      this.openPending = { resolve, reject };
      this.connect();
    });
  }

  log(draft: EventDraft): LogEvent {
    if (!this.builder) throw new Error("logger not opened: await open() before log()");
    const e = this.builder.build(draft);
    this.events.push(e);
    this.touch(this.events.length - this.firstUnsentIndex() >= this.cfg.logging.maxEventsPerBatch);
    return e;
  }

  logRoll(row: HeadRollRow): void {
    this.rollRows.push(row);
    this.touch(this.rollRows.length >= this.cfg.logging.maxRollRowsPerBatch);
  }

  putDoc(doc: DocPut): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      this.docs.push({ id: this.nextDocId++, doc, sent: false, resolve, reject });
      this.touch(true);
    });
  }

  sendChunk(chunk: PcmChunk): void {
    const bytes = encodePcmChunk(chunk); // throws on a malformed chunk: loud at the source
    const h = chunk.header;
    this.bytesPerSecond = h.sample_rate * h.channels * BYTES_PER_SAMPLE[h.sample_format];
    this.pcm.push({ kind: "chunk", key: keyOf(h.segment, h.attempt), index: h.chunk_index, bytes, queuedAt: this.clock.nowMs(), sent: false });
    this.touch(true);
  }

  endPcm(args: { segment: SegmentId; attempt: Attempt; chunk_count: number; total_frames: number }): Promise<{ ok: boolean; gaps: PcmGap[]; frames_written?: number }> {
    return new Promise((resolve, reject) => {
      this.pcm.push({ kind: "end", key: keyOf(args.segment, args.attempt), args, docWatermark: this.nextDocId, sent: false, resolve, reject });
      this.touch(true);
    });
  }

  flush(): Promise<void> {
    return new Promise<void>((resolve) => {
      this.cutRollBatches(true);
      if (this.isDrained()) return resolve();
      this.drainWaiters.push(resolve);
      this.touch(true);
    });
  }

  stats(): LoggerStats {
    return {
      pending_events: this.events.length,
      pending_chunks: this.pcm.filter((p) => p.kind === "chunk").length,
      acked_through_seq: this.ackedNext - 1,
      connected: this.state === "ready",
    };
  }

  status(): LinkStatus {
    const name = "logger";
    if (this.fatal) return { name, state: "fail", detail: `server refused or failed to write: ${this.fatal}` };
    if (this.refused.size > 0) return { name, state: "fail", detail: `audio for ${[...this.refused].join(", ")} was refused by the server` };
    const pend = `${this.events.length} events, ${this.pcm.filter((p) => p.kind === "chunk").length} audio chunks unsaved`;
    if (this.state !== "ready") {
      return { name, state: this.openArgs ? "warn" : "warn", detail: this.openArgs ? `not connected to the server, retrying (${pend})` : "not opened yet" };
    }
    const age = this.oldestPendingAgeMs();
    if (age > this.cfg.logging.resendAfterMs) return { name, state: "warn", detail: `server is slow to acknowledge (${pend}, oldest ${Math.round(age)} ms)` };
    if (this.lastWarning) return { name, state: "warn", detail: this.lastWarning };
    return { name, state: "ok", detail: `saving to the server (${pend})` };
  }

  dispose(): void {
    this.disposed = true;
    this.clearTimers();
    const s = this.socket;
    this.socket = null;
    if (s) {
      s.onopen = s.onmessage = s.onclose = s.onerror = null;
      try {
        s.close(1000, "disposed");
      } catch {
        /* already closed */
      }
    }
    this.state = "idle";
  }

  /* ---------- connection ---------- */

  private connect(): void {
    if (this.disposed || !this.openArgs) return;
    this.state = "connecting";
    let s: LoggerSocket;
    try {
      s = (this.opts.socketFactory ?? defaultSocketFactory)(this.opts.url);
    } catch (e) {
      this.scheduleReconnect();
      return;
    }
    this.socket = s;
    s.binaryType = "arraybuffer";
    s.onopen = () => {
      if (this.socket !== s) return;
      this.state = "handshake";
      this.sendMsg({ type: "open_session", participant_id: this.openArgs!.participant_id, stamp: this.openArgs!.stamp, resume: this.openArgs!.resume || this.everConnected });
    };
    s.onmessage = (ev) => {
      if (this.socket !== s || typeof ev.data !== "string") return;
      const parsed = parseLoggerServerMsg(ev.data);
      if (parsed.ok) this.onServerMsg(parsed.value);
      else if (!/unknown message type/.test(parsed.error)) this.lastWarning = `unreadable server message: ${parsed.error}`;
    };
    s.onclose = () => {
      if (this.socket !== s) return;
      this.socket = null;
      this.state = "idle";
      if (!this.disposed) this.scheduleReconnect();
    };
    s.onerror = () => {
      /* onclose follows */
    };
  }

  private scheduleReconnect(): void {
    if (this.disposed || this.reconnectTimer !== null || this.fatal) return;
    this.reconnectTimer = this.clock.setTimeout(() => {
      this.reconnectTimer = null;
      this.connect();
    }, this.cfg.logging.resendAfterMs);
  }

  private sendMsg(msg: LoggerClientMsg): void {
    const s = this.socket;
    if (s && s.readyState === SOCKET_OPEN) s.send(JSON.stringify(msg));
  }

  /* ---------- server messages ---------- */

  private onServerMsg(msg: LoggerServerMsg): void {
    switch (msg.type) {
      case "session_opened": {
        if (!this.run) this.run = makeRunId(msg.next_run_number);
        this.builder ??= createEventBuilder(this.run);
        this.openResult = { session_folder: msg.session_folder, run: this.run, segments_seen: msg.segments_seen };
        this.sendMsg({ type: "log_hello", run: this.run, protocol_version: this.cfg.network.protocolVersion, first_seq: this.ackedNext });
        return;
      }
      case "log_welcome": {
        this.everConnected = true;
        if (msg.next_seq > (this.builder?.nextSeq ?? 0)) {
          this.failFatal(`server is ahead of this page: it has events up to seq ${msg.next_seq - 1} for ${msg.run}`);
          return;
        }
        this.ackedNext = Math.max(this.ackedNext, msg.next_seq);
        this.events = this.events.filter((e) => e.seq >= this.ackedNext);
        this.sentNext = this.ackedNext;
        this.rollAckedNext = Math.max(this.rollAckedNext, msg.next_roll_batch);
        this.rollBatches = this.rollBatches.filter((b) => b.batch >= msg.next_roll_batch);
        for (const b of this.rollBatches) b.sent = false;
        for (const d of this.docs) d.sent = false;
        for (const p of this.pcm) p.sent = false;
        this.state = "ready";
        this.lastAckAt = this.clock.nowMs();
        this.lastWarning = null;
        this.startResendTimer();
        this.openPending?.resolve(this.openResult!);
        this.openPending = null;
        this.pump();
        this.checkDrained();
        return;
      }
      case "ack":
        this.lastAckAt = this.clock.nowMs();
        if (msg.next_seq > this.ackedNext) {
          this.ackedNext = msg.next_seq;
          this.events = this.events.filter((e) => e.seq >= this.ackedNext);
        }
        if (this.sentNext < this.ackedNext) this.sentNext = this.ackedNext;
        this.checkDrained();
        return;
      case "resend_request":
        this.sentNext = Math.max(this.ackedNext, msg.from_seq);
        this.pump();
        return;
      case "roll_ack": {
        this.lastAckAt = this.clock.nowMs();
        // An ack that does not advance while batches are in flight means the server saw a hole: resend from its next batch.
        const stalled = msg.next_batch <= this.rollAckedNext && this.rollBatches.some((b) => b.sent);
        this.rollAckedNext = Math.max(this.rollAckedNext, msg.next_batch);
        this.rollBatches = this.rollBatches.filter((b) => b.batch >= msg.next_batch);
        if (stalled) for (const b of this.rollBatches) b.sent = false;
        this.checkDrained();
        this.pump();
        return;
      }
      case "doc_ack": {
        this.lastAckAt = this.clock.nowMs();
        const d = this.docs.find((x) => x.id === msg.id);
        if (d) {
          this.docs = this.docs.filter((x) => x !== d);
          d.resolve();
        }
        this.checkDrained();
        this.pump();
        return;
      }
      case "pcm_ack": {
        this.lastAckAt = this.clock.nowMs();
        const key = keyOf(msg.segment, msg.attempt);
        this.pcm = this.pcm.filter((p) => !(p.kind === "chunk" && p.key === key && p.index < msg.next_chunk));
        this.checkDrained();
        return;
      }
      case "pcm_done": {
        this.lastAckAt = this.clock.nowMs();
        const key = keyOf(msg.segment, msg.attempt);
        const end = this.pcm.find((p) => p.kind === "end" && p.key === key);
        if (end && end.kind === "end") {
          this.pcm = this.pcm.filter((p) => p !== end);
          if (!msg.ok) this.lastWarning = `audio for ${key} was saved with problems (${msg.gaps.length} gaps, ${msg.frames_written} frames)`;
          end.resolve({ ok: msg.ok, gaps: msg.gaps, frames_written: msg.frames_written });
        }
        this.checkDrained();
        return;
      }
      case "log_error":
        this.onLogError(msg);
        return;
      case "log_pong":
        return;
    }
  }

  private onLogError(msg: Extract<LoggerServerMsg, { type: "log_error" }>): void {
    const ref = msg.ref;
    if (ref?.kind === "doc") {
      const d = this.docs.find((x) => x.id === ref.id);
      if (d) {
        this.docs = this.docs.filter((x) => x !== d);
        d.reject(new Error(`${msg.code}: ${msg.message}`));
        this.lastWarning = `document refused: ${msg.code}`;
      }
      return;
    }
    if (ref?.kind === "pcm" && msg.code === "attempt_exists") {
      const key = keyOf(ref.segment, ref.attempt);
      this.refused.add(key);
      const end = this.pcm.find((p) => p.kind === "end" && p.key === key);
      this.pcm = this.pcm.filter((p) => p.key !== key || p.kind === "chunk"); // keep the raw chunks in memory, never resend them
      if (end && end.kind === "end") end.reject(new Error(`${msg.code}: ${msg.message}`));
      return;
    }
    if (msg.fatal) {
      this.failFatal(`${msg.code}: ${msg.message}`);
      return;
    }
    this.lastWarning = `${msg.code}: ${msg.message}`;
  }

  private failFatal(detail: string): void {
    this.fatal = detail;
    this.openPending?.reject(new Error(detail));
    this.openPending = null;
    this.clearTimers();
  }

  /* ---------- sending ---------- */

  private firstUnsentIndex(): number {
    return this.events.findIndex((e) => e.seq >= this.sentNext) === -1 ? this.events.length : this.events.findIndex((e) => e.seq >= this.sentNext);
  }

  /** Something was queued: send now when `immediate`, else on the flush interval. */
  private touch(immediate: boolean): void {
    if (immediate) {
      this.pump();
      return;
    }
    if (this.flushTimer !== null) return;
    this.flushTimer = this.clock.setTimeout(() => {
      this.flushTimer = null;
      this.pump();
    }, this.cfg.logging.flushIntervalMs);
  }

  private cutRollBatches(all: boolean): void {
    const max = this.cfg.logging.maxRollRowsPerBatch;
    while (this.rollRows.length >= max || (all && this.rollRows.length > 0)) {
      this.rollBatches.push({ batch: this.nextBatchNo++, rows: this.rollRows.splice(0, max), sent: false });
    }
  }

  private pump(): void {
    const s = this.socket;
    if (this.state !== "ready" || !s || s.readyState !== SOCKET_OPEN || this.fatal || !this.run) return;
    const run = this.run;
    // events, in contiguous batches from the first unsent seq
    for (;;) {
      const i = this.events.findIndex((e) => e.seq >= this.sentNext);
      if (i < 0) break;
      const batch = this.events.slice(i, i + this.cfg.logging.maxEventsPerBatch);
      this.sendMsg({ type: "events", run, events: batch });
      this.sentNext = batch[batch.length - 1]!.seq + 1;
    }
    this.cutRollBatches(true);
    for (const b of this.rollBatches) {
      if (b.sent) continue;
      this.sendMsg({ type: "roll_batch", run, batch: b.batch, rows: b.rows });
      b.sent = true;
    }
    for (const d of this.docs) {
      if (d.sent) continue;
      this.sendMsg({ type: "put_doc", run, id: d.id, doc: d.doc });
      d.sent = true;
    }
    const minDoc = this.docs.length > 0 ? this.docs[0]!.id : Infinity;
    for (const p of this.pcm) {
      if (p.sent || this.refused.has(p.key)) continue;
      if (p.kind === "chunk") {
        if (this.bytesPerSecond > 0 && s.bufferedAmount > this.bytesPerSecond) {
          this.touch(false); // backpressure: try again on the next flush tick, keep everything queued
          break;
        }
        s.send(p.bytes);
      } else {
        if (minDoc < p.docWatermark) break; // a document queued before this end is not acknowledged yet
        this.sendMsg({ type: "pcm_end", run, ...p.args });
      }
      p.sent = true;
    }
  }

  private startResendTimer(): void {
    if (this.resendTimer !== null) return;
    const tick = (): void => {
      this.resendTimer = null;
      if (this.disposed || this.state !== "ready" || this.fatal) return;
      if (!this.isDrained() && this.clock.nowMs() - this.lastAckAt >= this.cfg.logging.resendAfterMs) {
        this.sentNext = this.ackedNext;
        for (const b of this.rollBatches) b.sent = false;
        for (const d of this.docs) d.sent = false;
        for (const p of this.pcm) p.sent = false;
        this.lastAckAt = this.clock.nowMs();
        this.pump();
      }
      this.resendTimer = this.clock.setTimeout(tick, this.cfg.logging.resendAfterMs);
    };
    this.resendTimer = this.clock.setTimeout(tick, this.cfg.logging.resendAfterMs);
  }

  private clearTimers(): void {
    for (const t of [this.flushTimer, this.resendTimer, this.reconnectTimer]) if (t !== null) this.clock.clearTimeout(t);
    this.flushTimer = this.resendTimer = this.reconnectTimer = null;
  }

  private oldestPendingAgeMs(): number {
    const first = this.pcm.find((p) => p.kind === "chunk");
    return first && first.kind === "chunk" ? this.clock.nowMs() - first.queuedAt : 0;
  }

  /* ---------- draining ---------- */

  private isDrained(): boolean {
    return this.events.length === 0 && this.rollRows.length === 0 && this.rollBatches.length === 0 && this.docs.length === 0 &&
      this.pcm.every((p) => this.refused.has(p.key));
  }

  private checkDrained(): void {
    if (this.drainWaiters.length === 0 || !this.isDrained()) return;
    const w = this.drainWaiters;
    this.drainWaiters = [];
    for (const f of w) f();
  }
}

/** The browser (and Node 22+) global `WebSocket`. */
function defaultSocketFactory(url: string): LoggerSocket {
  return new WebSocket(url) as unknown as LoggerSocket;
}
