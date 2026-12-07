/**
 * Session validator (plan section 6, docs/contracts.md). Reads one session folder and returns named problems.
 * Classes follow the thesis validator: MISSING (something that must exist does not), INVALID (it exists but is
 * wrong), GAP (data is missing inside a stream), LINK (a device failed during a block), INTEGRITY (the record
 * contradicts itself or was cut off). Every problem has a stable `code`. Errors fail the session; warnings do not.
 *
 * It judges the folder against the config snapshot recorded in `session.json`, never against today's config.
 */
import { promises as fsp } from "node:fs";
import path from "node:path";
import { blocksForOrderGroup, cueOnlySpec, type BlockMeta, type BlockSpec, type OrderGroup } from "../../src/shared/blocks";
import { DEFAULT_CONFIG, type Config } from "../../src/shared/config";
import { parseLogEvent, type LogEvent } from "../../src/shared/events";
import { blockFormKind, missingFormItems } from "../../src/shared/forms";
import type { Attempt, SegmentId } from "../../src/shared/ids";
import { blockFileNames, blockFilePrefix, SESSION_DIRS, SESSION_FILES } from "../../src/shared/paths";
import { expectedWavFrames } from "../../src/shared/schedule";
import { parseWavHeader, pcmBytesToFloat } from "../../src/shared/wav";
import { beatLockedPeaks, DEFAULT_PEAK_CONFIG, type PeakConfig } from "./peaks";
import { mappingStepMs } from "../../src/app/audio/mapping-settle";
import { assessPcmGaps } from "../../src/app/audio/pcm-gaps";
import type { PcmGap } from "../../src/shared/protocols/logger";
import type { ClockMapping } from "../../src/shared/time";

export type ProblemClass = "MISSING" | "INVALID" | "GAP" | "LINK" | "INTEGRITY";
export interface Problem {
  cls: ProblemClass;
  code: string;
  message: string;
  where: string;
  severity: "error" | "warn";
}

export interface ValidateOptions {
  /** Segments that must be present and complete. Default: B1 to B5 and both cue-only segments, plus calibration.json and the end form. */
  blocks?: readonly SegmentId[];
  peak?: Partial<PeakConfig>;
}

export interface BlockReport {
  segment: SegmentId;
  attempt: Attempt;
  attempts_seen: Attempt[];
  wav_frames: number | null;
  expected_wav_frames: number | null;
  head_rows: number | null;
  head_rate_hz: number | null;
  face_lost_share: number | null;
  cue_only_flagged_share: number | null;
}

export interface ValidationReport {
  ok: boolean;
  folder: string;
  problems: Problem[];
  warnings: Problem[];
  blocks: BlockReport[];
  stats: { events: number; runs: string[] };
}

const FULL_BLOCKS: readonly SegmentId[] = ["B1", "B2", "B3", "B4", "B5", "CO_aud", "CO_hap"];
const META_KEYS: (keyof BlockMeta)[] = [
  "block", "attempt", "kind", "modality", "T0_master_ms", "ctxT0_frame", "sampleRate", "wav_first_sample_ctx_frame", "ioi_ms", "n_beats",
  "lead_in_beats", "block_length_ms", "completed", "wav_frames",
];
// Optional meta keys (contracts v4), checked where they are used, never required: `pcm_gap_frames` (PCM_GAP_TOLERATED).

/**
 * Tunables added after a session may have been recorded: an older config snapshot lacks them, so today's default
 * stands in (the snapshot still wins when it has the value).
 */
function laterTunables(cfg: Config): { clockAudioStepWarnMs: number; pcmGapToleratedMs: number } {
  return {
    clockAudioStepWarnMs: cfg.validation?.clockAudioStepWarnMs ?? DEFAULT_CONFIG.validation.clockAudioStepWarnMs,
    pcmGapToleratedMs: cfg.audio?.pcmGapToleratedMs ?? DEFAULT_CONFIG.audio.pcmGapToleratedMs,
  };
}
const MAX_PER_CODE = 8;

class Collector {
  readonly problems: Problem[] = [];
  private counts = new Map<string, number>();
  add(severity: "error" | "warn", cls: ProblemClass, code: string, where: string, message: string): void {
    const n = (this.counts.get(code) ?? 0) + 1;
    this.counts.set(code, n);
    if (n <= MAX_PER_CODE) this.problems.push({ cls, code, message, where, severity });
    else if (n === MAX_PER_CODE + 1) this.problems.push({ cls, code, message: `${code}: more of the same, further ones not listed`, where, severity });
  }
  err = (cls: ProblemClass, code: string, where: string, message: string): void => this.add("error", cls, code, where, message);
  warn = (cls: ProblemClass, code: string, where: string, message: string): void => this.add("warn", cls, code, where, message);
}

async function readText(p: string): Promise<string | null> {
  try {
    return await fsp.readFile(p, "utf8");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw e;
  }
}

async function readJson(p: string, c: Collector, where: string, required = true): Promise<Record<string, any> | null> {
  const text = await readText(p);
  if (text === null) {
    if (required) c.err("MISSING", "FILE_MISSING", where, `${where} does not exist`);
    return null;
  }
  try {
    const v = JSON.parse(text);
    if (typeof v !== "object" || v === null || Array.isArray(v)) throw new Error("not an object");
    return v as Record<string, any>;
  } catch (e) {
    c.err("INVALID", "BAD_JSON", where, `${where} is not valid JSON: ${(e as Error).message}`);
    return null;
  }
}

/** Minimal CSV reader: quoted cells with doubled quotes, newlines inside quotes. */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let q = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (q) {
      if (ch === '"' && text[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (ch === '"') q = false;
      else cell += ch;
    } else if (ch === '"') q = true;
    else if (ch === ",") {
      row.push(cell);
      cell = "";
    } else if (ch === "\n") {
      row.push(cell);
      rows.push(row);
      row = [];
      cell = "";
    } else if (ch !== "\r") cell += ch;
  }
  if (cell !== "" || row.length > 0) {
    row.push(cell);
    rows.push(row);
  }
  return rows;
}

const asObjects = (rows: string[][]): Record<string, string>[] => {
  const [head, ...rest] = rows;
  if (!head) return [];
  return rest.filter((r) => r.length > 1 || r[0] !== "").map((r) => Object.fromEntries(head.map((h, i) => [h, r[i] ?? ""])));
};

interface RunEvents {
  run: string;
  events: LogEvent[];
}

export async function validateSession(folder: string, options: ValidateOptions = {}): Promise<ValidationReport> {
  const c = new Collector();
  const report: ValidationReport = { ok: false, folder, problems: [], warnings: [], blocks: [], stats: { events: 0, runs: [] } };
  const finish = (): ValidationReport => {
    report.problems = c.problems.filter((p) => p.severity === "error");
    report.warnings = c.problems.filter((p) => p.severity === "warn");
    report.ok = report.problems.length === 0;
    return report;
  };
  try {
    const st = await fsp.stat(folder);
    if (!st.isDirectory()) throw new Error("not a directory");
  } catch {
    c.err("MISSING", "FOLDER_MISSING", folder, "session folder does not exist");
    return finish();
  }
  const full = options.blocks === undefined;
  const expected = options.blocks ?? FULL_BLOCKS;
  const peakCfg: PeakConfig = { ...DEFAULT_PEAK_CONFIG, ...options.peak };

  /* ---- session.json, config snapshot, hardware names ---- */
  const session = await readJson(path.join(folder, SESSION_FILES.sessionJson), c, SESSION_FILES.sessionJson);
  let cfg: Config = DEFAULT_CONFIG;
  let orderGroup: OrderGroup | null = null;
  if (session) {
    if (typeof session.config !== "object" || session.config === null || typeof session.config.timing !== "object") {
      c.err("MISSING", "CONFIG_SNAPSHOT", SESSION_FILES.sessionJson, "session.json has no config snapshot");
    } else cfg = session.config as Config;
    if (session.order_group === "aud_first" || session.order_group === "hap_first") orderGroup = session.order_group;
    else c.err("INVALID", "ORDER_GROUP", SESSION_FILES.sessionJson, `order_group is ${JSON.stringify(session.order_group)}`);
    for (const k of ["mic", "headphones", "phone_model"]) {
      const v = session.hardware?.[k];
      if (typeof v !== "string" || v.trim() === "") c.err("MISSING", "HARDWARE_NAME", SESSION_FILES.sessionJson, `hardware.${k} is not recorded`);
    }
  }
  if (full) await readJson(path.join(folder, SESSION_FILES.calibrationJson), c, SESSION_FILES.calibrationJson);

  /* ---- events.ndjson ---- */
  const runs = new Map<string, LogEvent[]>();
  const evText = await readText(path.join(folder, SESSION_FILES.eventsNdjson));
  if (evText === null) c.err("MISSING", "FILE_MISSING", SESSION_FILES.eventsNdjson, "events.ndjson does not exist");
  else {
    if (evText.length > 0 && !evText.endsWith("\n")) c.err("INTEGRITY", "PARTIAL_LINE", SESSION_FILES.eventsNdjson, "the last line is cut off (no newline)");
    const lines = evText.split("\n");
    if (lines[lines.length - 1] === "") lines.pop();
    const lastSeq = new Map<string, number>();
    const lastT = new Map<string, number>();
    lines.forEach((line, i) => {
      const where = `events.ndjson:${i + 1}`;
      let obj: unknown;
      try {
        obj = JSON.parse(line);
      } catch {
        c.err("INVALID", "BAD_LINE", where, "line is not valid JSON");
        return;
      }
      const parsed = parseLogEvent(obj);
      if (!parsed.ok) {
        c.err("INVALID", "BAD_EVENT", where, parsed.error);
        return;
      }
      const e = parsed.value;
      const prevSeq = lastSeq.get(e.run);
      if (prevSeq === undefined ? e.seq !== 0 : e.seq !== prevSeq + 1) {
        if (prevSeq !== undefined && e.seq <= prevSeq) c.err("INTEGRITY", "SEQ_REPEAT", where, `run ${e.run}: seq ${e.seq} after ${prevSeq}`);
        else c.err("GAP", "SEQ_GAP", where, `run ${e.run}: seq ${e.seq} after ${prevSeq ?? "nothing"} (events are missing)`);
      }
      lastSeq.set(e.run, e.seq);
      // `t` is monotonic per run AND source. Sources reach the logger with different latencies (a game event keeps its
      // simulation time but is logged when the next frame runs), so across sources an event may be back-dated by a
      // little, never by more than `validation.eventBackdateMaxMs` behind the latest `t` of the run.
      const srcKey = `${e.run}|${e.src}`;
      const pt = lastT.get(srcKey);
      if (pt !== undefined && e.t < pt) c.err("INTEGRITY", "NON_MONOTONIC_TIME", where, `run ${e.run}: ${e.src} t ${e.t} is before the previous ${e.src} event at ${pt}`);
      lastT.set(srcKey, pt === undefined ? e.t : Math.max(pt, e.t));
      const top = lastT.get(e.run);
      const backdateMax = cfg.validation.eventBackdateMaxMs ?? DEFAULT_CONFIG.validation.eventBackdateMaxMs;
      if (top !== undefined && e.t < top - backdateMax) c.err("INTEGRITY", "NON_MONOTONIC_TIME", where, `run ${e.run}: t ${e.t} is more than ${backdateMax} ms before the latest t ${top} of the run`);
      lastT.set(e.run, top === undefined ? e.t : Math.max(top, e.t));
      if (!runs.has(e.run)) runs.set(e.run, []);
      runs.get(e.run)!.push(e);
      report.stats.events += 1;
    });
    report.stats.runs = [...runs.keys()];
    if (![...runs.values()].some((evs) => evs.some((e) => e.ev === "config_snapshot"))) c.err("MISSING", "CONFIG_SNAPSHOT_EVENT", SESSION_FILES.eventsNdjson, "no config_snapshot event was logged");
  }
  const runList: RunEvents[] = [...runs].map(([run, events]) => ({ run, events }));

  /* ---- head roll stream ---- */
  const headByRun = new Map<string, { t: number; face: boolean }[]>();
  const headText = await readText(path.join(folder, SESSION_FILES.headRollCsv));
  if (headText === null) {
    if (expected.some((b) => table(orderGroup).get(b)?.hasGame)) c.err("MISSING", "FILE_MISSING", SESSION_FILES.headRollCsv, "head_roll.csv does not exist");
  } else {
    for (const r of asObjects(parseCsv(headText))) {
      if (!headByRun.has(r.run_id!)) headByRun.set(r.run_id!, []);
      headByRun.get(r.run_id!)!.push({ t: Number(r.t_ms), face: r.face_found === "true" });
    }
  }

  /* ---- block metas on disk ---- */
  const blocksDir = path.join(folder, SESSION_DIRS.blocks);
  let blockFiles: string[] = [];
  try {
    blockFiles = await fsp.readdir(blocksDir);
  } catch {
    c.err("MISSING", "FILE_MISSING", SESSION_DIRS.blocks, "blocks/ does not exist");
  }
  const attemptsOf = new Map<SegmentId, { attempt: Attempt; meta: Partial<BlockMeta>; file: string }[]>();
  for (const f of blockFiles.filter((n) => n.endsWith(".json"))) {
    const meta = await readJson(path.join(blocksDir, f), c, `blocks/${f}`, false);
    if (!meta || typeof meta.block !== "string" || !Number.isInteger(meta.attempt)) continue;
    const list = attemptsOf.get(meta.block as SegmentId) ?? [];
    list.push({ attempt: meta.attempt, meta: meta as Partial<BlockMeta>, file: f });
    attemptsOf.set(meta.block as SegmentId, list);
  }
  for (const f of blockFiles.filter((n) => n.endsWith(".pcm.part"))) {
    c.warn("INTEGRITY", "PCM_UNFINALIZED", `blocks/${f}`, "audio file was never finalized (the server's startup step finalizes it)");
  }

  /* ---- every expected segment ---- */
  // Contract v6: a form after EVERY measured block, with the items of its block kind, only when this session's own
  // config snapshot says so. A snapshot without the value (a session before v6) or with false keeps the original rule:
  // a form with the original nine items after each combined block only.
  const formsEveryBlock = session?.config?.questionnaire?.afterEveryBlock === true;
  const specs = table(orderGroup, formsEveryBlock);
  for (const seg of expected) {
    const spec = specs.get(seg);
    if (!spec) {
      c.err("INVALID", "UNKNOWN_SEGMENT", seg, `${seg} is not a segment of this session's plan`);
      continue;
    }
    const attempts = (attemptsOf.get(seg) ?? []).sort((a, b) => a.attempt - b.attempt);
    if (attempts.length === 0) {
      c.err("MISSING", "BLOCK_MISSING", seg, `${seg} has no block meta: the block was never recorded`);
      continue;
    }
    const complete = [...attempts].reverse().find((a) => a.meta.completed === true && endOf(runList, seg, a.attempt) !== null);
    if (!complete) {
      c.err("MISSING", "BLOCK_INCOMPLETE", seg, `${seg} has attempts ${attempts.map((a) => a.attempt).join(", ")} but none is complete (meta completed and a block_end event)`);
      continue;
    }
    const br: BlockReport = { segment: seg, attempt: complete.attempt, attempts_seen: attempts.map((a) => a.attempt), wav_frames: null, expected_wav_frames: null, head_rows: null, head_rate_hz: null, face_lost_share: null, cue_only_flagged_share: null };
    report.blocks.push(br);
    await checkBlock({ c, cfg, folder, spec, attempt: complete.attempt, meta: complete.meta, runList, headByRun, br, peakCfg });
  }

  /* ---- forms ---- */
  const formsText = await readText(path.join(folder, SESSION_FILES.formsCsv));
  const formRows = formsText === null ? [] : asObjects(parseCsv(formsText));
  const answersOf = (r: Record<string, string>): Record<string, unknown> => {
    if (r.answers_json) {
      try {
        return JSON.parse(r.answers_json);
      } catch {
        /* fall through to the columns */
      }
    }
    return r;
  };
  const needForms = expected.filter((s) => specs.get(s)?.formAfter);
  if (needForms.length > 0 && formsText === null) c.err("MISSING", "FILE_MISSING", SESSION_FILES.formsCsv, "forms.csv does not exist");
  for (const seg of needForms) {
    const rows = formRows.filter((r) => r.segment === seg && r.form === "post_block");
    if (rows.length === 0) {
      if (formsText !== null) c.err("MISSING", "FORM_MISSING", seg, `no post-block form for ${seg}`);
      continue;
    }
    const missing = missingFormItems("post_block", answersOf(rows[rows.length - 1]!), formsEveryBlock ? blockFormKind(specs.get(seg)!.kind) : null);
    if (missing.length > 0) c.err("INVALID", "FORM_INCOMPLETE", seg, `form for ${seg} lacks ${missing.join(", ")}`);
  }
  if (full) {
    const end = formRows.filter((r) => r.form === "end");
    if (end.length === 0) c.err("MISSING", "FORM_MISSING", "end", "no end-of-session form");
    else {
      const missing = missingFormItems("end", answersOf(end[end.length - 1]!));
      if (missing.length > 0) c.err("INVALID", "FORM_INCOMPLETE", "end", `end form lacks ${missing.join(", ")}`);
    }
  }
  return finish();
}

function table(group: OrderGroup | null, formsEveryBlock = false): Map<SegmentId, BlockSpec> {
  const m = new Map<SegmentId, BlockSpec>();
  for (const b of blocksForOrderGroup(group ?? "aud_first", formsEveryBlock)) m.set(b.id, b);
  m.set("CO_aud", cueOnlySpec("aud"));
  m.set("CO_hap", cueOnlySpec("hap"));
  return m;
}

/** The block_end event (completed) of a (segment, attempt), with its run, or null. */
function endOf(runList: RunEvents[], seg: SegmentId, attempt: Attempt): { run: RunEvents; end: LogEvent; start: LogEvent } | null {
  for (const r of runList) {
    const end = r.events.find((e) => e.ev === "block_end" && e.block === seg && e.attempt === attempt && (e.d as { completed?: boolean }).completed === true);
    const start = r.events.find((e) => e.ev === "block_start" && e.block === seg && e.attempt === attempt && (!end || e.seq < end.seq));
    if (end && start) return { run: r, end, start };
  }
  return null;
}

interface CheckCtx {
  c: Collector;
  cfg: Config;
  folder: string;
  spec: BlockSpec;
  attempt: Attempt;
  meta: Partial<BlockMeta>;
  runList: RunEvents[];
  headByRun: Map<string, { t: number; face: boolean }[]>;
  br: BlockReport;
  peakCfg: PeakConfig;
}

async function checkBlock(x: CheckCtx): Promise<void> {
  const { c, cfg, folder, spec, attempt, meta, br } = x;
  const seg = spec.id;
  const where = `${seg} attempt ${attempt}`;
  for (const k of META_KEYS) if (meta[k] === undefined) c.err("MISSING", "META_FIELD", where, `block meta lacks "${k}"`);
  if (meta.kind !== spec.kind || meta.modality !== spec.modality) {
    c.err("INVALID", "META_MISMATCH", where, `block meta says ${meta.kind}/${meta.modality}, the plan says ${spec.kind}/${spec.modality}`);
  }
  const names = blockFileNames(spec, attempt);
  const sr = meta.sampleRate ?? 0;
  const lengthMs = meta.block_length_ms ?? cfg.timing.blockLengthMs;

  /* WAV */
  const wavPath = path.join(folder, SESSION_DIRS.blocks, names.wav);
  let wavBytes: Uint8Array | null = null;
  try {
    const st = await fsp.stat(wavPath);
    const fh = await fsp.open(wavPath, "r");
    try {
      const head = Buffer.alloc(64);
      await fh.read(head, 0, 64, 0);
      const parsed = parseWavHeader(head);
      const available = st.size - parsed.dataOffset;
      if (parsed.declaredDataBytes === 0 && available > 0) c.err("INTEGRITY", "WAV_UNFINALIZED", names.wav, "the header says 0 data bytes but the file holds audio: it was never finalized");
      else if (parsed.declaredDataBytes !== available) c.err("INTEGRITY", "WAV_SIZE_MISMATCH", names.wav, `header declares ${parsed.declaredDataBytes} data bytes, the file holds ${available}`);
      const frames = Math.floor(available / parsed.bytesPerFrame);
      br.wav_frames = frames;
      if (sr && parsed.sampleRate !== sr) c.err("INVALID", "WAV_RATE", names.wav, `wav rate ${parsed.sampleRate} differs from block meta ${sr}`);
      if (sr) {
        const want = expectedWavFrames(cfg, parsed.sampleRate, lengthMs);
        br.expected_wav_frames = want;
        const tol = Math.round((cfg.validation.wavLengthToleranceMs / 1000) * parsed.sampleRate);
        if (Math.abs(frames - want) > tol) {
          c.err("INVALID", "WAV_LENGTH", names.wav, `wav has ${frames} frames, the recording window is ${want} (${frames < want ? "short" : "long"} by ${Math.abs(frames - want)}, tolerance ${tol})`);
        }
      }
      if (meta.wav_frames !== null && meta.wav_frames !== undefined && meta.wav_frames !== frames) {
        c.err("INTEGRITY", "META_WAV_FRAMES", where, `block meta says ${meta.wav_frames} frames, the wav holds ${frames}`);
      }
      if (spec.kind === "cue_only") wavBytes = new Uint8Array(await fsp.readFile(wavPath));
    } finally {
      await fh.close();
    }
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") c.err("MISSING", "WAV_MISSING", names.wav, `${names.wav} does not exist`);
    else c.err("INVALID", "WAV_HEADER", names.wav, `cannot read wav: ${(e as Error).message}`);
  }

  /* PCM index: gaps and recovery */
  const idxText = await readText(path.join(folder, SESSION_DIRS.blocks, `${blockFilePrefix(seg, attempt)}.pcm_index.ndjson`));
  if (idxText !== null) {
    let frames = 0;
    let lastMarker: string | null = null;
    const gaps: PcmGap[] = [];
    for (const line of idxText.split("\n")) {
      if (line === "") continue;
      const o = JSON.parse(line) as Record<string, any>;
      if (o.chunk !== undefined) frames += o.frame_count;
      else if (o.gap) gaps.push(o.gap as PcmGap);
      else if (o.recovered) lastMarker = "recovered";
      else if (o.resumed) lastMarker = "resumed";
      else if (o.final) lastMarker = "final";
    }
    // A gap the shell kept (meta `pcm_gap_frames`) is a warning only when the chunk index agrees: forward gaps,
    // no missing chunk, within the tolerance, and a missing-frame count equal to the claim (the index total against the
    // WAV is checked separately by PCM_INDEX_MISMATCH). Anything else stays a PCM_GAP error.
    const claimed = meta.pcm_gap_frames;
    const verdict = sr ? assessPcmGaps(gaps, sr, laterTunables(cfg).pcmGapToleratedMs) : null;
    if (typeof claimed === "number" && verdict?.kind === "tolerated" && verdict.missingFrames === claimed) {
      c.warn("GAP", "PCM_GAP_TOLERATED", where, `the recording lost ${claimed} frames (${((claimed / sr) * 1000).toFixed(1)} ms) in ${verdict.gapCount} gap(s), within the ${verdict.toleratedFrames} tolerated; the chunk index agrees. Realign on the index's first_frame after each gap`);
    } else {
      const note = typeof claimed === "number" ? ` (block meta claims ${claimed} tolerated frames, the index does not confirm it)` : "";
      for (const g of gaps) c.err("GAP", "PCM_GAP", where, `audio gap: expected chunk ${g.expected_chunk_index} at frame ${g.expected_first_frame}, got chunk ${g.got_chunk_index} at frame ${g.got_first_frame}${note}`);
      if (typeof claimed === "number" && gaps.length === 0) c.warn("INTEGRITY", "PCM_GAP_TOLERATED", where, `block meta claims ${claimed} lost frames but the chunk index has no gap`);
    }
    if (br.wav_frames !== null && frames !== br.wav_frames) c.err("INTEGRITY", "PCM_INDEX_MISMATCH", where, `the chunk index sums to ${frames} frames, the wav holds ${br.wav_frames}`);
    if (lastMarker === "recovered") c.warn("INTEGRITY", "WAV_RECOVERED", where, "the audio was finalized by the startup recovery after a server crash");
  } else if (br.wav_frames !== null) c.warn("INTEGRITY", "PCM_INDEX_MISSING", where, "no chunk index next to the wav, gaps cannot be checked");

  /* beats */
  let beatRows: Record<string, string>[] = [];
  if (spec.hasCue) {
    const beatsText = await readText(path.join(folder, SESSION_DIRS.blocks, names.beats));
    if (beatsText === null) c.err("MISSING", "BEATS_MISSING", names.beats, `${names.beats} does not exist`);
    else {
      beatRows = asObjects(parseCsv(beatsText));
      const planned = Math.floor(lengthMs / cfg.timing.beatIntervalMs);
      if (beatRows.length !== planned) c.err("INVALID", "BEAT_COUNT", where, `${beatRows.length} beats in the file, the plan has ${planned}`);
      if (meta.n_beats !== undefined && meta.n_beats !== beatRows.length) c.err("INVALID", "BEAT_COUNT", where, `block meta says ${meta.n_beats} beats, the file has ${beatRows.length}`);
      const bad = beatRows.findIndex((r, i) => Number(r.k) !== i);
      if (bad >= 0) c.err("INVALID", "BEAT_ORDER", where, `beat rows are not k = 0, 1, 2 ... (row ${bad + 1})`);
      const inAnalysis = beatRows.filter((r) => r.in_analysis === "1" || r.in_analysis === "true").length;
      if (meta.lead_in_beats !== undefined && inAnalysis !== beatRows.length - meta.lead_in_beats) {
        c.err("INVALID", "BEAT_LEAD_IN", where, `${inAnalysis} beats are in analysis, expected ${beatRows.length - meta.lead_in_beats}`);
      }
    }
  }

  /* events inside the block */
  const found = endOf(x.runList, seg, attempt);
  if (!found) return;
  const { run, start, end } = found;
  const window = run.events.filter((e) => e.seq >= start.seq && e.seq <= end.seq);

  /* audio clock mapping: a step from the last sample before block_start (the one T0 may have been read from) to the end */
  const clockAudio = run.events.filter((e) => e.ev === "clock_audio");
  const lastBefore = clockAudio.filter((e) => e.seq < start.seq).pop();
  const series = [...(lastBefore ? [lastBefore] : []), ...clockAudio.filter((e) => e.seq > start.seq && e.seq <= end.seq)];
  const stepWarn = laterTunables(cfg).clockAudioStepWarnMs;
  const t0 = meta.T0_master_ms;
  for (let i = 1; i < series.length; i++) {
    const a = series[i - 1]!.d as ClockMapping;
    const b = series[i]!.d as ClockMapping;
    if (a.sample_rate !== b.sample_rate) continue;
    const step = mappingStepMs(a, b);
    if (Math.abs(step) > stepWarn) {
      const when = t0 === undefined ? "" : b.master_ms <= t0 ? ", before T0" : `, ${((b.master_ms - t0) / 1000).toFixed(1)} s after T0`;
      c.warn(
        "INTEGRITY",
        "MAPPING_JUMP",
        where,
        `the audio clock mapping stepped by ${step > 0 ? "+" : ""}${step.toFixed(1)} ms between the output timestamps at master ${Math.round(a.master_ms)} and ${Math.round(b.master_ms)} ms${when} (limit ${stepWarn} ms): ctx frames and master time disagree by that much across it, so the beat frames and the phone start may be off by the step`,
      );
    }
  }
  if (spec.modality === "aud") {
    const n = window.filter((e) => e.ev === "beat_scheduled" && e.attempt === attempt).length;
    if (meta.n_beats !== undefined && n !== meta.n_beats) c.err("INVALID", "BEAT_COUNT_EVENTS", where, `${n} beat_scheduled events, expected ${meta.n_beats}`);
  }

  if (spec.modality === "hap" || spec.modality === "both") {
    for (const e of window) {
      if (e.ev === "phone_lost") c.err("LINK", "PHONE_LOST", where, `phone_lost at t=${e.t}`);
      else if (e.ev === "engine_stopped") c.err("LINK", "ENGINE_STOPPED", where, `haptic engine stopped at t=${e.t}: ${(e.d as { reason: string }).reason}`);
      else if (e.ev === "phone_armed" && (e.d as { armed: boolean }).armed === false) c.err("LINK", "NOT_ARMED", where, `phone not armed at t=${e.t}`);
    }
    const armedBefore = [...run.events].filter((e) => e.ev === "phone_armed" && e.seq < start.seq).pop();
    if (!armedBefore) c.err("LINK", "NOT_ARMED", where, "no phone_armed event before the block");
    else if ((armedBefore.d as { armed: boolean }).armed === false) c.err("LINK", "NOT_ARMED", where, "the phone was NOT ARMED when the block started");

    const syncs = run.events.filter((e) => e.ev === "clock_sync");
    const before = syncs.filter((e) => e.seq < start.seq).pop();
    const inside = syncs.filter((e) => e.seq >= start.seq && e.seq <= end.seq);
    const series = [...(before ? [before] : []), ...inside];
    if (series.length === 0) c.err("MISSING", "NO_CLOCK_SYNC", where, "no clock_sync event for this haptic block");
    else {
      for (let i = 1; i < series.length; i++) {
        const gap = series[i]!.t - series[i - 1]!.t;
        if (gap > cfg.validation.clockSyncMaxGapMs) c.err("GAP", "CLOCK_SYNC_GAP", where, `${Math.round(gap)} ms between clock syncs (limit ${cfg.validation.clockSyncMaxGapMs})`);
      }
      const tail = end.t - series[series.length - 1]!.t;
      if (tail > cfg.validation.clockSyncMaxGapMs) c.err("GAP", "CLOCK_SYNC_GAP", where, `${Math.round(tail)} ms from the last clock sync to the block end (limit ${cfg.validation.clockSyncMaxGapMs})`);
    }
    if (meta.haptic_sync_rtt_ms === null || meta.haptic_sync_rtt_ms === undefined) c.err("MISSING", "SYNC_RTT", where, "block meta has no haptic_sync_rtt_ms");
    else if (meta.haptic_sync_rtt_ms > cfg.validation.hapticSyncRttMaxMs) {
      c.err("LINK", "SYNC_RTT_HIGH", where, `sync RTT ${meta.haptic_sync_rtt_ms} ms exceeds ${cfg.validation.hapticSyncRttMaxMs} ms`);
    }
  }

  if (spec.hasGame) {
    const rows = (x.headByRun.get(run.run) ?? []).filter((r) => meta.T0_master_ms !== undefined && r.t >= meta.T0_master_ms && r.t < meta.T0_master_ms + lengthMs);
    br.head_rows = rows.length;
    br.head_rate_hz = rows.length / (lengthMs / 1000);
    br.face_lost_share = rows.length === 0 ? null : rows.filter((r) => !r.face).length / rows.length;
    if (br.head_rate_hz < cfg.validation.headStreamMinRateHz) c.err("GAP", "HEAD_RATE", where, `head stream ${br.head_rate_hz.toFixed(1)} Hz, floor ${cfg.validation.headStreamMinRateHz} Hz`);
  }

  if (spec.kind === "cue_only" && wavBytes && beatRows.length > 0 && meta.wav_first_sample_ctx_frame !== undefined) {
    try {
      const wav = parseWavHeader(wavBytes);
      const samples = pcmBytesToFloat(wavBytes.subarray(wav.dataOffset), wav);
      const frames = beatRows.filter((r) => r.in_analysis === "1" || r.in_analysis === "true").map((r) => Number(r.ctx_frame_nominal) - meta.wav_first_sample_ctx_frame!);
      const res = beatLockedPeaks(samples, wav.sampleRate, meta.ioi_ms ?? cfg.timing.beatIntervalMs, frames, x.peakCfg);
      br.cue_only_flagged_share = res.flaggedShare;
      if (res.failed) c.err("INTEGRITY", "CUE_ONLY_BEAT_LOCKED", where, `${res.flaggedBeats} of ${res.measuredBeats} beats show energy locked to the beat in a no-clap segment`);
    } catch (e) {
      c.err("INVALID", "WAV_HEADER", names.wav, `cannot analyse wav: ${(e as Error).message}`);
    }
  }
}

export function formatReport(r: ValidationReport): string {
  const lines: string[] = [];
  lines.push(`${r.ok ? "PASS" : "FAIL"}  ${r.folder}`);
  lines.push(`  ${r.stats.events} events in runs ${r.stats.runs.join(", ") || "(none)"}; ${r.blocks.length} segments checked`);
  for (const p of r.problems) lines.push(`  ERROR   ${p.cls} ${p.code}  ${p.where}: ${p.message}`);
  for (const p of r.warnings) lines.push(`  warning ${p.cls} ${p.code}  ${p.where}: ${p.message}`);
  for (const b of r.blocks) {
    const extra = [b.face_lost_share !== null ? `face_lost share ${(b.face_lost_share * 100).toFixed(1)}%` : "", b.head_rate_hz !== null ? `head ${b.head_rate_hz.toFixed(1)} Hz` : ""].filter(Boolean).join(", ");
    lines.push(`  ${b.segment} attempt ${b.attempt} (of ${b.attempts_seen.join(",")}): ${b.wav_frames ?? "no"} wav frames${extra ? ", " + extra : ""}`);
  }
  return lines.join("\n");
}
