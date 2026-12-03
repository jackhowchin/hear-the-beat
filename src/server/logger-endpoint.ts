/**
 * The logger protocol for ONE app connection (protocols/logger.ts), independent of the transport so it can be
 * tested without a socket. Every handler runs in order (a per-connection chain) and every disk operation runs
 * inside the session's exclusive queue. A failed write is never swallowed: it becomes a `log_error` (fatal for
 * `disk_error`), a console line, and no ack, so the client keeps the data and resends.
 */
import type { Config } from "../shared/config";
import type { RunId } from "../shared/ids";
import { sanitizeRunId } from "../shared/paths";
import type { LogErrorRef, LoggerClientMsg, LoggerErrorCode, LoggerServerMsg } from "../shared/protocols/logger";
import { decodePcmChunk } from "../shared/protocols/pcm";
import { LogFault, type SessionDisk } from "./session-disk";
import type { SessionStore } from "./session-store";

export class LoggerEndpoint {
  private session: SessionDisk | null = null;
  private run: RunId | null = null;
  private chain: Promise<void> = Promise.resolve();

  constructor(
    private readonly store: SessionStore,
    private readonly cfg: Config,
    private readonly send: (msg: LoggerServerMsg) => void,
    private readonly log: (line: string) => void = (l) => console.error(l),
  ) {}

  /** Queue one parsed client message (already shape-checked by `parseLoggerClientMsg`). */
  handleMessage(msg: LoggerClientMsg): Promise<void> {
    return this.enqueue(() => this.dispatch(msg));
  }

  /** Queue one binary PCM frame. */
  handleBinary(bytes: Uint8Array): Promise<void> {
    return this.enqueue(async () => {
      const { session, run } = this.bound();
      let chunk;
      try {
        chunk = decodePcmChunk(bytes);
      } catch (e) {
        throw new LogFault("bad_message", `bad PCM frame: ${(e as Error).message}`);
      }
      let nextChunk: number;
      try {
        ({ nextChunk } = await session.exclusive(() => session.pcmChunk(run, chunk)));
      } catch (e) {
        if (e instanceof LogFault) throw new LogFault(e.code, e.message, e.fatal, { kind: "pcm", segment: chunk.header.segment, attempt: chunk.header.attempt });
        throw e;
      }
      this.send({ type: "pcm_ack", run, segment: chunk.header.segment, attempt: chunk.header.attempt, next_chunk: nextChunk });
    });
  }

  /** Resolves when everything queued so far has been handled (for tests and a clean shutdown). */
  idle(): Promise<void> {
    return this.chain;
  }

  private enqueue(fn: () => Promise<void>): Promise<void> {
    const next = this.chain.then(async () => {
      try {
        await fn();
      } catch (err) {
        await this.fail(err);
      }
    });
    this.chain = next;
    return next;
  }

  private async fail(err: unknown): Promise<void> {
    if (err instanceof LogFault) {
      this.error(err.code, err.message, err.fatal, err.ref);
      return;
    }
    this.log(`[logger] DISK OR INTERNAL ERROR, data not acknowledged: ${(err as Error)?.stack ?? String(err)}`);
    await this.session?.close().catch(() => undefined);
    this.error("disk_error", `write failed: ${(err as Error)?.message ?? String(err)}`, true);
  }

  private error(code: LoggerErrorCode, message: string, fatal: boolean, ref?: LogErrorRef): void {
    this.log(`[logger] ${code}${fatal ? " (fatal)" : ""}: ${message}`);
    this.send(ref ? { type: "log_error", code, message, fatal, ref } : { type: "log_error", code, message, fatal });
  }

  private bound(): { session: SessionDisk; run: RunId } {
    if (!this.session) throw new LogFault("no_session", "open_session first");
    if (!this.run) throw new LogFault("no_session", "log_hello first");
    return { session: this.session, run: this.run };
  }

  private async dispatch(msg: LoggerClientMsg): Promise<void> {
    switch (msg.type) {
      case "open_session": {
        const session = await this.store.openSession(msg.participant_id, msg.stamp, msg.resume === true);
        this.session = session;
        this.run = null;
        const segments_seen = await session.exclusive(() => session.segmentsSeen());
        for (const n of session.notes) this.log(`[logger] ${session.folder}: ${n}`);
        this.send({ type: "session_opened", session_folder: session.folder, runs_seen: session.runsSeen, next_run_number: session.nextRunNumber, segments_seen });
        return;
      }
      case "log_hello": {
        if (!this.session) throw new LogFault("no_session", "open_session first");
        const run = sanitizeRunId(msg.run);
        if (!run) throw new LogFault("bad_run_id", `run id ${JSON.stringify(msg.run)} is not r<number>`, true);
        if (msg.protocol_version !== this.cfg.network.protocolVersion) {
          throw new LogFault("protocol_mismatch", `client speaks ${msg.protocol_version}, server ${this.cfg.network.protocolVersion}`, true);
        }
        const session = this.session;
        session.bindRun(run);
        this.run = run;
        const { next_seq, next_roll_batch, open } = await session.exclusive(async () => ({
          next_seq: await session.nextSeq(run),
          next_roll_batch: await session.nextRollBatch(run),
          open: await session.openPcmOf(run),
        }));
        this.send({ type: "log_welcome", run, next_seq, next_roll_batch, protocol_version: this.cfg.network.protocolVersion });
        for (const o of open) this.send({ type: "pcm_ack", run, segment: o.segment, attempt: o.attempt, next_chunk: o.next_chunk });
        return;
      }
      case "events": {
        const { session, run } = this.bound();
        this.checkRun(msg.run, run);
        if (!Array.isArray(msg.events)) throw new LogFault("bad_message", "events must be an array");
        const r = await session.exclusive(() => session.appendEvents(run, msg.events));
        if (r.warnings.length > 0) this.error("bad_message", `events were written but do not match the vocabulary: ${r.warnings.slice(0, 3).join("; ")}`, false);
        this.send({ type: "ack", run, next_seq: r.nextSeq });
        if (r.resendFrom !== null) this.send({ type: "resend_request", run, from_seq: r.resendFrom });
        return;
      }
      case "roll_batch": {
        const { session, run } = this.bound();
        this.checkRun(msg.run, run);
        if (!Array.isArray(msg.rows)) throw new LogFault("bad_message", "rows must be an array");
        const r = await session.exclusive(() => session.appendRolls(run, msg.batch, msg.rows));
        this.send({ type: "roll_ack", run, next_batch: r.nextBatch });
        return;
      }
      case "put_doc": {
        const { session, run } = this.bound();
        this.checkRun(msg.run, run);
        try {
          await session.exclusive(() => session.putDoc(run, msg.doc));
        } catch (e) {
          if (e instanceof LogFault) throw new LogFault(e.code, e.message, e.fatal, { kind: "doc", id: msg.id });
          throw e;
        }
        this.send({ type: "doc_ack", run, id: msg.id });
        return;
      }
      case "pcm_end": {
        const { session, run } = this.bound();
        this.checkRun(msg.run, run);
        const d = await session.exclusive(() => session.pcmEnd(run, msg.segment, msg.attempt, msg.chunk_count, msg.total_frames));
        if (d.incomplete) this.send({ type: "pcm_ack", run, segment: msg.segment, attempt: msg.attempt, next_chunk: d.next_chunk });
        this.send({ type: "pcm_done", run, segment: msg.segment, attempt: msg.attempt, ok: d.ok, frames_written: d.frames_written, gaps: d.gaps });
        return;
      }
      case "log_ping": {
        const { run } = this.bound();
        this.send({ type: "log_pong", run, t_master_ms: msg.t_master_ms });
        return;
      }
    }
  }

  private checkRun(claimed: unknown, bound: RunId): void {
    if (claimed !== bound) throw new LogFault("bad_run_id", `message run ${JSON.stringify(claimed)} does not match the run bound by log_hello (${bound})`);
  }
}
