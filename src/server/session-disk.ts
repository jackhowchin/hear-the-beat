/**
 * One session folder on disk and every rule about writing to it. Everything is append-only or atomic, every
 * write is fsynced before it is acknowledged, every failure throws (the endpoint turns it into a loud
 * `log_error`), and all state a restart needs (next seq, next roll batch, next PCM chunk, who owns an
 * attempt) is DERIVED FROM DISK when the folder is opened, never trusted from memory.
 *
 * Files besides the contract's (docs/contracts.md, plan section 6):
 *   head_roll.index.ndjson          {run, batch, rows, end}: one line per roll batch, `end` is the csv size after it
 *   blocks/owners.ndjson            {segment, attempt, run}: the first run to write an attempt owns it
 *   blocks/<prefix>.pcm.part        provisional WAV (header sizes 0) while a block records; renamed to the final
 *                                   `.wav` only when the header is rewritten with real sizes (header written last)
 *   blocks/<prefix>.pcm_index.ndjson one line per chunk, gap, recovery and finalize: the audit trail of the audio
 *
 * All methods of one `SessionDisk` must run through `exclusive()` so writes never interleave.
 */
import { promises as fsp } from "node:fs";
import type { FileHandle } from "node:fs/promises";
import path from "node:path";
import { type BlockMeta, type BlockSpec } from "../shared/blocks";
import type { Config } from "../shared/config";
import { parseLogEvent, type LogEvent } from "../shared/events";
import { FORMS_CSV_COLUMNS } from "../shared/forms";
import { isSegmentId, type Attempt, type RunId, type SegmentId } from "../shared/ids";
import { blockFileNames, blockFilePrefix, isSafeSegment, safeJoin, SESSION_DIRS, SESSION_FILES } from "../shared/paths";
import { beatsToCsv } from "../shared/schedule";
import { BYTES_PER_SAMPLE, type PcmChunk } from "../shared/protocols/pcm";
import { HEAD_ROLL_CSV_COLUMNS, type DocPut, type HeadRollRow, type LoggerErrorCode, type LogErrorRef, type PcmGap, type SegmentSeen } from "../shared/protocols/logger";
import { buildWavHeader, WAV_HEADER_BYTES, type WavFormat } from "../shared/wav";
import {
  assertInsideRoot, atomicWriteFile, exists, fsyncDir, openAppend, openReadWrite, readOrNull, splitWholeLines, statOrNull, writeAllDurable,
} from "./fs-util";

export class LogFault extends Error {
  constructor(readonly code: LoggerErrorCode, message: string, readonly fatal = false, readonly ref?: LogErrorRef) {
    super(message);
    this.name = "LogFault";
  }
}

export type { SegmentSeen };

interface PcmState {
  segment: SegmentId;
  attempt: Attempt;
  partPath: string;
  idxPath: string;
  fh: FileHandle | null;
  idxFh: FileHandle | null;
  fmt: WavFormat | null;
  chunks: number;
  nextChunk: number;
  nextFirst: number | null;
  frames: number;
  endOffset: number;
  gaps: PcmGap[];
  finalizedBy: "end" | "recovery" | null;
  wavName: string | null;
}

export interface PcmDone {
  ok: boolean;
  frames_written: number;
  gaps: PcmGap[];
  /** True when the end could not finalize because chunks are still missing; the client should resend from `next_chunk`. */
  incomplete: boolean;
  next_chunk: number;
}

const PART_RE = /^(B[1-5]|PR[12]|CO_aud|CO_hap|CAL)(?:_a([0-9]+))?\.pcm\.part$/;
const csvCell = (v: unknown): string => {
  const s = v === null || v === undefined ? "" : String(v);
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
const csvLine = (cells: readonly unknown[]): string => cells.map(csvCell).join(",") + "\n";
const keyOf = (segment: SegmentId, attempt: Attempt): string => `${segment}/${attempt}`;

/** Only `id`, `kind` and `modality` of a spec decide file names; the rest is filler. */
const specOfMeta = (m: Pick<BlockMeta, "block" | "kind" | "modality">): BlockSpec => ({
  id: m.block, kind: m.kind, modality: m.modality, hasGame: false, hasCue: m.modality !== null, hasClaps: false, recordsMic: true, formAfter: false,
});

export class SessionDisk {
  private chain: Promise<unknown> = Promise.resolve();
  private eventsFh: FileHandle | null = null;
  private nextSeqByRun = new Map<RunId, number>();
  private eventsLoaded = false;
  private rollFh: FileHandle | null = null;
  private rollIdxFh: FileHandle | null = null;
  private nextRollByRun = new Map<RunId, number>();
  private rollEnd = 0;
  private rollLoaded = false;
  private owners = new Map<string, RunId>();
  private ownersFh: FileHandle | null = null;
  private ownersLoaded = false;
  private metas = new Map<string, { name: string; meta: BlockMeta }>();
  private pcm = new Map<string, PcmState>();
  private knownRuns = new Set<RunId>();
  /** Human readable notes from opening and recovering this folder (truncated lines, recovered audio). */
  readonly notes: string[] = [];

  private constructor(readonly dir: string, readonly folder: string, private readonly cfg: Config, private readonly rootReal: string) {}

  static async open(cfg: Config, dataRootAbs: string, folder: string, rootReal: string): Promise<SessionDisk> {
    const dir = safeJoin(dataRootAbs, folder);
    await fsp.mkdir(path.join(dir, SESSION_DIRS.blocks), { recursive: true, mode: 0o700 });
    await fsp.mkdir(path.join(dir, SESSION_DIRS.derived), { recursive: true, mode: 0o700 });
    await assertInsideRoot(rootReal, dir);
    const s = new SessionDisk(dir, folder, cfg, rootReal);
    await s.exclusive(() => s.recoverAll());
    return s;
  }

  /** Run `fn` after everything queued before it. A failure is returned to the caller and does not poison the queue. */
  exclusive<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.chain.then(fn);
    this.chain = run.catch(() => undefined);
    return run;
  }

  private p(...segs: string[]): string {
    return safeJoin(this.dir, ...segs);
  }
  private get blocksDir(): string {
    return this.p(SESSION_DIRS.blocks);
  }

  /* ---------- opening and recovery ---------- */

  private async recoverAll(): Promise<void> {
    await this.loadOwners();
    await this.loadMetas();
    await this.loadEvents();
    await this.loadRolls();
    await this.recoverPcmParts();
  }

  /** Drop every handle and every cached counter. The next access reloads from disk (used after any write error). */
  async invalidate(): Promise<void> {
    const handles = [this.eventsFh, this.rollFh, this.rollIdxFh, this.ownersFh, ...[...this.pcm.values()].flatMap((s) => [s.fh, s.idxFh])];
    this.eventsFh = this.rollFh = this.rollIdxFh = this.ownersFh = null;
    this.eventsLoaded = this.rollLoaded = this.ownersLoaded = false;
    this.pcm.clear();
    this.nextSeqByRun.clear();
    this.nextRollByRun.clear();
    for (const h of handles) await h?.close().catch(() => undefined);
  }

  async close(): Promise<void> {
    await this.exclusive(() => this.invalidate());
  }

  private async loadEvents(): Promise<void> {
    if (this.eventsLoaded) return;
    this.nextSeqByRun.clear();
    const file = this.p(SESSION_FILES.eventsNdjson);
    const buf = await readOrNull(file);
    if (buf && buf.length > 0) {
      const { lines, consumed } = splitWholeLines(buf);
      if (consumed < buf.length) {
        await fsp.truncate(file, consumed);
        this.notes.push(`events.ndjson: truncated a partial last line (${buf.length - consumed} bytes)`);
      }
      for (const line of lines) {
        if (line === "") continue;
        try {
          const o = JSON.parse(line) as { run?: unknown; seq?: unknown };
          if (typeof o.run === "string" && Number.isInteger(o.seq)) {
            const next = (o.seq as number) + 1;
            if (next > (this.nextSeqByRun.get(o.run as RunId) ?? 0)) this.nextSeqByRun.set(o.run as RunId, next);
            this.knownRuns.add(o.run as RunId);
          }
        } catch {
          this.notes.push("events.ndjson: a line in the middle is not valid JSON (kept, the validator will flag it)");
        }
      }
    }
    this.eventsLoaded = true;
  }

  private async loadRolls(): Promise<void> {
    if (this.rollLoaded) return;
    this.nextRollByRun.clear();
    const csv = this.p(SESSION_FILES.headRollCsv);
    const idx = this.p("head_roll.index.ndjson");
    const headerLen = Buffer.byteLength(csvLine(HEAD_ROLL_CSV_COLUMNS));
    let lastEnd = headerLen;
    const raw = await readOrNull(idx);
    if (raw) {
      const { lines, consumed } = splitWholeLines(raw);
      if (consumed < raw.length) await fsp.truncate(idx, consumed);
      for (const line of lines) {
        if (line === "") continue;
        const o = JSON.parse(line) as { run: RunId; batch: number; end: number };
        this.nextRollByRun.set(o.run, o.batch + 1);
        this.knownRuns.add(o.run);
        lastEnd = o.end;
      }
    }
    let st = await statOrNull(csv);
    if (st && st.size < headerLen) {
      await fsp.truncate(csv, 0);
      st = await statOrNull(csv);
    }
    if (st && st.size > lastEnd && st.size >= headerLen) {
      await fsp.truncate(csv, lastEnd);
      this.notes.push(`head_roll.csv: truncated ${st.size - lastEnd} bytes of an unacknowledged batch`);
    }
    this.rollEnd = st ? Math.min(st.size, lastEnd) : 0;
    this.rollLoaded = true;
  }

  private async loadOwners(): Promise<void> {
    if (this.ownersLoaded) return;
    this.owners.clear();
    const file = this.p(SESSION_DIRS.blocks, "owners.ndjson");
    const raw = await readOrNull(file);
    if (raw) {
      const { lines, consumed } = splitWholeLines(raw);
      if (consumed < raw.length) await fsp.truncate(file, consumed);
      for (const line of lines) {
        if (line === "") continue;
        const o = JSON.parse(line) as { segment: SegmentId; attempt: Attempt; run: RunId };
        if (!this.owners.has(keyOf(o.segment, o.attempt))) this.owners.set(keyOf(o.segment, o.attempt), o.run);
        this.knownRuns.add(o.run);
      }
    }
    this.ownersLoaded = true;
  }

  private async loadMetas(): Promise<void> {
    this.metas.clear();
    for (const name of await fsp.readdir(this.blocksDir)) {
      if (!name.endsWith(".json")) continue;
      try {
        const meta = JSON.parse(await fsp.readFile(this.p(SESSION_DIRS.blocks, name), "utf8")) as BlockMeta;
        if (isSegmentId(meta.block) && Number.isInteger(meta.attempt)) this.metas.set(keyOf(meta.block, meta.attempt), { name, meta });
      } catch {
        this.notes.push(`blocks/${name}: unreadable block meta (kept, the validator will flag it)`);
      }
    }
  }

  /** Finalize every audio file a crash left half-written. Run at server start and when a folder is opened. */
  private async recoverPcmParts(): Promise<void> {
    for (const name of await fsp.readdir(this.blocksDir)) {
      const m = PART_RE.exec(name);
      if (!m) continue;
      const segment = m[1] as SegmentId;
      const attempt = m[2] ? Number(m[2]) : 1;
      const st = await this.loadPcm(segment, attempt);
      if (st.finalizedBy !== null || st.chunks === 0) continue;
      const meta = this.metas.get(keyOf(segment, attempt));
      if (!meta) {
        this.notes.push(`blocks/${name}: audio left unfinalized, no block meta to name the wav (kept as is)`);
        continue;
      }
      await this.finalizePcm(st, meta.meta, "recovery");
      this.notes.push(`blocks/${name}: recovered ${st.frames} frames into ${st.wavName}`);
    }
  }

  /* ---------- identity ---------- */

  bindRun(run: RunId): void {
    this.knownRuns.add(run);
  }
  get runsSeen(): RunId[] {
    return [...this.knownRuns].sort((a, b) => Number(a.slice(1)) - Number(b.slice(1)));
  }
  get nextRunNumber(): number {
    return this.runsSeen.reduce((mx, r) => Math.max(mx, Number(r.slice(1))), 0) + 1;
  }
  async nextSeq(run: RunId): Promise<number> {
    await this.loadEvents();
    return this.nextSeqByRun.get(run) ?? 0;
  }
  async nextRollBatch(run: RunId): Promise<number> {
    await this.loadRolls();
    return this.nextRollByRun.get(run) ?? 0;
  }

  async segmentsSeen(): Promise<SegmentSeen[]> {
    await this.loadOwners();
    await this.loadMetas();
    const keys = new Set<string>([...this.owners.keys(), ...this.metas.keys()]);
    const out: SegmentSeen[] = [];
    for (const k of keys) {
      const [segment, attempt] = k.split("/") as [SegmentId, string];
      out.push({ segment, attempt: Number(attempt), completed: this.metas.get(k)?.meta.completed === true });
    }
    return out.sort((a, b) => a.segment.localeCompare(b.segment) || a.attempt - b.attempt);
  }

  /** Open parts owned by `run`, so a reconnecting client learns which chunks to resend. */
  async openPcmOf(run: RunId): Promise<{ segment: SegmentId; attempt: Attempt; next_chunk: number }[]> {
    await this.loadOwners();
    const out: { segment: SegmentId; attempt: Attempt; next_chunk: number }[] = [];
    for (const [k, owner] of this.owners) {
      if (owner !== run) continue;
      const [segment, a] = k.split("/") as [SegmentId, string];
      const st = await this.loadPcm(segment, Number(a));
      if (st.chunks > 0 && st.finalizedBy !== "end") out.push({ segment, attempt: st.attempt, next_chunk: st.nextChunk });
    }
    return out;
  }

  /* ---------- events ---------- */

  async appendEvents(run: RunId, events: LogEvent[]): Promise<{ nextSeq: number; resendFrom: number | null; warnings: string[] }> {
    await this.loadEvents();
    for (const e of events) {
      if (typeof e !== "object" || e === null || e.run !== run) throw new LogFault("bad_message", `event run does not match the bound run ${run}`);
      if (!Number.isInteger(e.seq) || e.seq < 0) throw new LogFault("bad_message", "event seq must be a non-negative integer");
    }
    let next = this.nextSeqByRun.get(run) ?? 0;
    let resendFrom: number | null = null;
    const warnings: string[] = [];
    const lines: string[] = [];
    for (const e of events) {
      if (e.seq < next) continue;
      if (e.seq > next) {
        resendFrom = next;
        break;
      }
      const parsed = parseLogEvent(e);
      if (!parsed.ok) warnings.push(`seq ${e.seq} written but invalid: ${parsed.error}`);
      lines.push(JSON.stringify(e));
      next += 1;
    }
    if (lines.length > 0) {
      try {
        this.eventsFh ??= await openAppend(this.p(SESSION_FILES.eventsNdjson));
        await writeAllDurable(this.eventsFh, Buffer.from(lines.join("\n") + "\n", "utf8"));
      } catch (err) {
        await this.invalidate();
        throw err;
      }
      this.nextSeqByRun.set(run, next);
    }
    return { nextSeq: next, resendFrom, warnings };
  }

  /* ---------- head roll rows ---------- */

  async appendRolls(run: RunId, batch: number, rows: HeadRollRow[]): Promise<{ nextBatch: number }> {
    await this.loadRolls();
    const next = this.nextRollByRun.get(run) ?? 0;
    if (!Number.isInteger(batch) || batch < 0) throw new LogFault("bad_message", "roll batch must be a non-negative integer");
    if (batch < next) return { nextBatch: next };
    if (batch > next) return { nextBatch: next }; // the client resends from the batch we ack as next
    for (const r of rows) {
      if (r.run_id !== run || !Number.isFinite(r.t_ms) || !Number.isFinite(r.frame_t_ms) || typeof r.face_found !== "boolean") {
        throw new LogFault("bad_message", "roll row has the wrong run_id or a non-finite number");
      }
    }
    try {
      this.rollFh ??= await openAppend(this.p(SESSION_FILES.headRollCsv));
      this.rollIdxFh ??= await openAppend(this.p("head_roll.index.ndjson"));
      let size = this.rollEnd;
      let text = "";
      if (size === 0) {
        text = csvLine(HEAD_ROLL_CSV_COLUMNS);
      }
      text += rows.map((r) => csvLine([r.run_id, r.t_ms, r.roll_deg, r.face_found, r.frame_t_ms])).join("");
      const buf = Buffer.from(text, "utf8");
      await writeAllDurable(this.rollFh, buf);
      size += buf.length;
      await writeAllDurable(this.rollIdxFh, Buffer.from(JSON.stringify({ run, batch, rows: rows.length, end: size }) + "\n"));
      this.rollEnd = size;
    } catch (err) {
      await this.invalidate();
      throw err;
    }
    this.nextRollByRun.set(run, next + 1);
    return { nextBatch: next + 1 };
  }

  /* ---------- documents ---------- */

  private async claim(run: RunId, segment: SegmentId, attempt: Attempt): Promise<void> {
    await this.loadOwners();
    const owner = this.owners.get(keyOf(segment, attempt));
    if (owner !== undefined) {
      if (owner !== run) throw new LogFault("attempt_exists", `${segment} attempt ${attempt} is owned by run ${owner}; nothing was written`);
      return;
    }
    try {
      this.ownersFh ??= await openAppend(this.p(SESSION_DIRS.blocks, "owners.ndjson"));
      await writeAllDurable(this.ownersFh, Buffer.from(JSON.stringify({ segment, attempt, run }) + "\n"));
    } catch (err) {
      await this.invalidate();
      throw err;
    }
    this.owners.set(keyOf(segment, attempt), run);
  }

  private checkSegment(segment: unknown, attempt: unknown): asserts segment is SegmentId {
    if (!isSafeSegment(segment)) throw new LogFault("path_rejected", `unsafe segment ${JSON.stringify(segment)}`);
    if (!isSegmentId(segment)) throw new LogFault("bad_message", `unknown segment ${JSON.stringify(segment)}`);
    if (!Number.isInteger(attempt) || (attempt as number) < 1) throw new LogFault("bad_message", "attempt must be an integer of 1 or more");
  }

  async putDoc(run: RunId, doc: DocPut): Promise<void> {
    try {
      switch (doc.kind) {
        case "session_json":
          return await atomicWriteFile(this.dir, SESSION_FILES.sessionJson, JSON.stringify(doc.body, null, 2) + "\n");
        case "calibration_json":
          return await atomicWriteFile(this.dir, SESSION_FILES.calibrationJson, JSON.stringify(doc.body, null, 2) + "\n");
        case "block_meta": {
          this.checkSegment(doc.segment, doc.attempt);
          if (doc.body.block !== doc.segment || doc.body.attempt !== doc.attempt) {
            throw new LogFault("bad_message", "block_meta body.block and body.attempt must match the doc's segment and attempt");
          }
          await this.claim(run, doc.segment, doc.attempt);
          const name = blockFileNames(specOfMeta(doc.body), doc.attempt).meta;
          await atomicWriteFile(this.blocksDir, safeName(name), JSON.stringify(doc.body, null, 2) + "\n");
          this.metas.set(keyOf(doc.segment, doc.attempt), { name, meta: doc.body });
          return;
        }
        case "beats": {
          this.checkSegment(doc.segment, doc.attempt);
          await this.claim(run, doc.segment, doc.attempt);
          const name = `${blockFilePrefix(doc.segment, doc.attempt)}_beats.csv`;
          await atomicWriteFile(this.blocksDir, safeName(name), beatsToCsv(doc.rows)); // the shared CSV form (in_analysis as 1 or 0)
          return;
        }
        case "form_row":
          return await this.appendFormRow(doc);
        default:
          throw new LogFault("bad_message", `unknown doc kind ${JSON.stringify((doc as { kind?: unknown }).kind)}`);
      }
    } catch (err) {
      if (!(err instanceof LogFault)) await this.invalidate();
      throw err;
    }
  }

  private async appendFormRow(doc: Extract<DocPut, { kind: "form_row" }>): Promise<void> {
    if (doc.segment !== null) this.checkSegment(doc.segment, doc.attempt);
    const form = doc.form;
    if (form !== "post_block" && form !== "end" && form !== "demographics") throw new LogFault("bad_message", `unknown form kind ${String(form)}`);
    if (form === "post_block" && doc.segment === null) throw new LogFault("bad_message", "a post_block form row needs the segment it follows");
    const itemCols = FORMS_CSV_COLUMNS.slice(3);
    const line = csvLine([doc.segment, doc.attempt, form, ...itemCols.map((k) => doc.answers[k]), JSON.stringify(doc.answers)]);
    const file = this.p(SESSION_FILES.formsCsv);
    const existing = (await readOrNull(file))?.toString("utf8") ?? "";
    if (existing.split("\n").includes(line.trimEnd())) return; // an exact resend of a row already on disk
    const fh = await openAppend(file);
    try {
      const header = existing === "" ? csvLine([...FORMS_CSV_COLUMNS, "answers_json"]) : "";
      await writeAllDurable(fh, Buffer.from(header + line, "utf8"));
    } finally {
      await fh.close();
    }
  }

  /* ---------- PCM ---------- */

  private async loadPcm(segment: SegmentId, attempt: Attempt): Promise<PcmState> {
    const key = keyOf(segment, attempt);
    const cached = this.pcm.get(key);
    if (cached) return cached;
    const prefix = blockFilePrefix(segment, attempt);
    const st: PcmState = {
      segment, attempt, partPath: this.p(SESSION_DIRS.blocks, `${prefix}.pcm.part`), idxPath: this.p(SESSION_DIRS.blocks, `${prefix}.pcm_index.ndjson`),
      fh: null, idxFh: null, fmt: null, chunks: 0, nextChunk: 0, nextFirst: null, frames: 0, endOffset: 0, gaps: [], finalizedBy: null, wavName: null,
    };
    const raw = await readOrNull(st.idxPath);
    if (raw) {
      const { lines, consumed } = splitWholeLines(raw);
      if (consumed < raw.length) await fsp.truncate(st.idxPath, consumed);
      for (const line of lines) {
        if (line === "") continue;
        const o = JSON.parse(line) as Record<string, any>;
        if (o.format) st.fmt = o.format as WavFormat;
        else if (o.chunk !== undefined) {
          st.chunks += 1;
          st.nextChunk = o.chunk + 1;
          st.nextFirst = o.first_frame + o.frame_count;
          st.frames += o.frame_count;
          st.endOffset = o.end;
        } else if (o.gap) st.gaps.push(o.gap as PcmGap);
        else if (o.recovered) {
          st.finalizedBy = "recovery";
          st.wavName = o.wav;
        } else if (o.resumed) st.finalizedBy = null;
        else if (o.final) {
          st.finalizedBy = "end";
          st.wavName = o.wav;
        }
      }
    }
    if (st.finalizedBy === null) {
      const part = await statOrNull(st.partPath);
      if (part && part.size > st.endOffset) {
        await fsp.truncate(st.partPath, st.endOffset);
        this.notes.push(`${path.basename(st.partPath)}: dropped ${part.size - st.endOffset} bytes after the last indexed chunk`);
      }
    }
    this.pcm.set(key, st);
    return st;
  }

  async pcmChunk(run: RunId, chunk: PcmChunk): Promise<{ nextChunk: number }> {
    const h = chunk.header;
    this.checkSegment(h.segment, h.attempt);
    await this.claim(run, h.segment, h.attempt);
    const st = await this.loadPcm(h.segment, h.attempt);
    const fmt: WavFormat = { sampleRate: h.sample_rate, channels: h.channels, sampleFormat: h.sample_format };
    if (st.fmt && (st.fmt.sampleRate !== fmt.sampleRate || st.fmt.channels !== fmt.channels || st.fmt.sampleFormat !== fmt.sampleFormat)) {
      throw new LogFault("bad_message", "PCM chunk format differs from the first chunk of this block");
    }
    if (st.finalizedBy === "end") {
      if (h.chunk_index < st.nextChunk) return { nextChunk: st.nextChunk };
      throw new LogFault("bad_message", `${h.segment} attempt ${h.attempt} audio is already finalized`);
    }
    if (h.chunk_index < st.nextChunk) return { nextChunk: st.nextChunk }; // a resend of a chunk already on disk
    try {
      if (st.finalizedBy === "recovery") await this.reopenRecovered(st);
      st.fh ??= await openReadWrite(st.partPath);
      st.idxFh ??= await openAppend(st.idxPath);
      const first = st.chunks === 0 && st.endOffset === 0;
      const base = first ? WAV_HEADER_BYTES : st.endOffset;
      const index: string[] = [];
      if (first) {
        await writeAllDurable(st.fh, buildWavHeader(fmt, 0), 0); // provisional: sizes stay 0 until the end
        index.push(JSON.stringify({ format: fmt }));
      }
      let gap: PcmGap | null = null;
      if (h.chunk_index !== st.nextChunk || (st.nextFirst !== null && h.first_frame !== st.nextFirst)) {
        gap = { expected_chunk_index: st.nextChunk, got_chunk_index: h.chunk_index, expected_first_frame: st.nextFirst ?? h.first_frame, got_first_frame: h.first_frame };
        index.push(JSON.stringify({ gap }));
      }
      await writeAllDurable(st.fh, chunk.payload, base);
      const end = base + chunk.payload.byteLength;
      index.push(JSON.stringify({ chunk: h.chunk_index, first_frame: h.first_frame, frame_count: h.frame_count, end }));
      await writeAllDurable(st.idxFh, Buffer.from(index.join("\n") + "\n"));
      st.fmt = fmt;
      st.chunks += 1;
      st.nextChunk = h.chunk_index + 1;
      st.nextFirst = h.first_frame + h.frame_count;
      st.frames += h.frame_count;
      st.endOffset = end;
      if (gap) st.gaps.push(gap);
    } catch (err) {
      await this.invalidate();
      throw err;
    }
    return { nextChunk: st.nextChunk };
  }

  /** A block the startup step finalized is still recording (the client reconnected): turn the wav back into a part. */
  private async reopenRecovered(st: PcmState): Promise<void> {
    if (!st.wavName || !st.fmt) throw new LogFault("bad_message", "cannot resume audio: no recovery record");
    const wav = this.p(SESSION_DIRS.blocks, st.wavName);
    await fsp.rename(wav, st.partPath);
    st.fh = await openReadWrite(st.partPath);
    await writeAllDurable(st.fh, buildWavHeader(st.fmt, 0), 0);
    st.idxFh ??= await openAppend(st.idxPath);
    await writeAllDurable(st.idxFh, Buffer.from(JSON.stringify({ resumed: true }) + "\n"));
    await fsyncDir(this.blocksDir);
    st.finalizedBy = null;
  }

  private async finalizePcm(st: PcmState, meta: BlockMeta, by: "end" | "recovery"): Promise<void> {
    if (!st.fmt) throw new LogFault("bad_message", "no audio format known for this block");
    const wavName = blockFileNames(specOfMeta(meta), st.attempt).wav;
    const wavPath = this.p(SESSION_DIRS.blocks, wavName);
    if (await exists(wavPath)) throw new LogFault("attempt_exists", `${wavName} already exists; not overwritten`);
    const dataBytes = st.endOffset - WAV_HEADER_BYTES;
    if (dataBytes < 0 || dataBytes % (st.fmt.channels * BYTES_PER_SAMPLE[st.fmt.sampleFormat]) !== 0) {
      throw new LogFault("disk_error", "audio data is not a whole number of frames", true);
    }
    try {
      st.fh ??= await openReadWrite(st.partPath);
      await writeAllDurable(st.fh, buildWavHeader(st.fmt, dataBytes), 0); // the header goes in LAST
      await st.fh.close();
      st.fh = null;
      await fsp.rename(st.partPath, wavPath);
      await fsyncDir(this.blocksDir);
      st.idxFh ??= await openAppend(st.idxPath);
      const marker = by === "end" ? { final: true, wav: wavName, frames: st.frames } : { recovered: true, wav: wavName, frames: st.frames };
      await writeAllDurable(st.idxFh, Buffer.from(JSON.stringify(marker) + "\n"));
    } catch (err) {
      await this.invalidate();
      throw err;
    }
    st.finalizedBy = by;
    st.wavName = wavName;
  }

  async pcmEnd(run: RunId, segment: SegmentId, attempt: Attempt, chunkCount: number, totalFrames: number): Promise<PcmDone> {
    this.checkSegment(segment, attempt);
    await this.claim(run, segment, attempt);
    const st = await this.loadPcm(segment, attempt);
    if (st.chunks === 0) throw new LogFault("bad_message", `pcm_end for ${segment} attempt ${attempt} but no chunk was received`);
    if (st.finalizedBy !== "end") {
      if (st.nextChunk < chunkCount) {
        return { ok: false, frames_written: st.frames, gaps: st.gaps, incomplete: true, next_chunk: st.nextChunk };
      }
      const meta = this.metas.get(keyOf(segment, attempt));
      if (!meta) throw new LogFault("bad_message", `pcm_end before block_meta for ${segment} attempt ${attempt}: the audio stays recoverable but is not named yet`);
      if (st.finalizedBy === "recovery") {
        // Recovery already wrote the wav; the real end confirms it.
        st.idxFh ??= await openAppend(st.idxPath);
        await writeAllDurable(st.idxFh, Buffer.from(JSON.stringify({ final: true, wav: st.wavName, frames: st.frames }) + "\n"));
        st.finalizedBy = "end";
      } else {
        await this.finalizePcm(st, meta.meta, "end");
      }
    }
    const ok = st.gaps.length === 0 && st.chunks === chunkCount && st.frames === totalFrames;
    return { ok, frames_written: st.frames, gaps: st.gaps, incomplete: false, next_chunk: st.nextChunk };
  }
}

/** `safeJoin` already guards the full path; this guards the one name we build ourselves. */
function safeName(name: string): string {
  if (!isSafeSegment(name)) throw new LogFault("path_rejected", `unsafe file name ${JSON.stringify(name)}`);
  return name;
}
