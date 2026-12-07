/**
 * Read-only access to the session folders in data/. Everything is parsed on demand and kept in memory; nothing is
 * ever written, renamed or deleted. A folder is re-read when the size or modification time of one of its key files
 * changes, so a session that is still being recorded shows up to date.
 */
import { promises as fsp } from "node:fs";
import path from "node:path";
import { blocksForOrderGroup, cueOnlySpec, practiceForOrderGroup, type BlockSpec, type OrderGroup } from "../../src/shared/blocks";
import { DEFAULT_CONFIG, type Config } from "../../src/shared/config";
import { SESSION_DIRS, SESSION_FILES, blockFilePrefix } from "../../src/shared/paths";
import { expectedWavFrames } from "../../src/shared/schedule";
import { parseCsv, validateSession, type ValidationReport } from "../validate-session/validate";
import { clapOffsets, detectBlockClaps, type BeatTime, type ClapOffset } from "./claps";
import { FrameMap, type IndexChunk } from "./frame-map";
import { analyzeDodges, clapMetrics, dodgeMetrics, faceLostShare, gameMetrics, median, tlxRawMean, type DodgeAnalysis } from "./metrics";
import { SEGMENT_COLUMNS, type SegmentSummary } from "./shared-logic";
import { peakAbs, readWavFile, type WavSamples } from "./wav-envelope";

export interface Ev {
  seq: number;
  run: string;
  t: number;
  src: string;
  ev: string;
  block: string | null;
  attempt: number | null;
  d: Record<string, any>;
}

export interface AttemptInfo {
  attempt: number;
  meta: Record<string, any>;
  file: string;
}

interface HeadRow {
  t: number;
  roll: number;
  face: boolean;
}

export interface LoadedSession {
  folderName: string;
  dir: string;
  participantId: string;
  sessionJson: Record<string, any> | null;
  calibration: Record<string, any> | null;
  forms: Record<string, string>[];
  events: Ev[];
  cfg: Config;
  orderGroup: OrderGroup | null;
  attempts: Map<string, AttemptInfo[]>;
  validation: { report: ValidationReport; source: "file" | "computed" } | null;
  signature: string;
  headByRun: Map<string, HeadRow[]> | null;
  analyses: Map<string, Promise<BlockAnalysis>>;
  summaries: Promise<SegmentSummary[]> | null;
}

async function readText(p: string): Promise<string | null> {
  try {
    return await fsp.readFile(p, "utf8");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw e;
  }
}

async function readJsonFile(p: string): Promise<Record<string, any> | null> {
  const t = await readText(p);
  if (t === null) return null;
  try {
    const v = JSON.parse(t);
    return typeof v === "object" && v !== null && !Array.isArray(v) ? v : null;
  } catch {
    return null;
  }
}

async function statSig(p: string): Promise<string> {
  try {
    const s = await fsp.stat(p);
    return `${s.size}:${Math.round(s.mtimeMs)}`;
  } catch {
    return "-";
  }
}

/** Folder names in the data root that could hold a session (every directory not starting with a dot). */
export async function listSessionFolders(root: string): Promise<string[]> {
  let entries;
  try {
    entries = await fsp.readdir(root, { withFileTypes: true });
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw e;
  }
  return entries.filter((e) => e.isDirectory() && !e.name.startsWith(".")).map((e) => e.name).sort();
}

const cache = new Map<string, LoadedSession>();

export function specFor(seg: string, group: OrderGroup | null): BlockSpec | null {
  const g = group ?? "aud_first";
  const all = [...practiceForOrderGroup(g), ...blocksForOrderGroup(g), cueOnlySpec("aud"), cueOnlySpec("hap")];
  return all.find((s) => s.id === seg) ?? null;
}

/** `folderName` must be one of `listSessionFolders` (the caller checks, so a URL can never name another path). */
export async function loadSession(root: string, folderName: string): Promise<LoadedSession> {
  const dir = path.join(root, folderName);
  const blocksDir = path.join(dir, SESSION_DIRS.blocks);
  let blockNames: string[] = [];
  try {
    blockNames = await fsp.readdir(blocksDir);
  } catch {
    blockNames = [];
  }
  const sigParts = await Promise.all([SESSION_FILES.sessionJson, SESSION_FILES.eventsNdjson, SESSION_FILES.formsCsv, SESSION_FILES.calibrationJson, SESSION_FILES.headRollCsv, "derived/validation.json"].map((f) => statSig(path.join(dir, f))));
  const signature = [...sigParts, blockNames.length, await statSig(blocksDir)].join("|");
  const hit = cache.get(folderName);
  if (hit && hit.signature === signature) return hit;

  const sessionJson = await readJsonFile(path.join(dir, SESSION_FILES.sessionJson));
  const calibration = await readJsonFile(path.join(dir, SESSION_FILES.calibrationJson));
  const cfg: Config = sessionJson?.config?.timing ? (sessionJson.config as Config) : DEFAULT_CONFIG;
  const orderGroup: OrderGroup | null = sessionJson?.order_group === "aud_first" || sessionJson?.order_group === "hap_first" ? sessionJson.order_group : null;

  const events: Ev[] = [];
  const evText = await readText(path.join(dir, SESSION_FILES.eventsNdjson));
  if (evText) {
    for (const line of evText.split("\n")) {
      if (!line) continue;
      try {
        events.push(JSON.parse(line) as Ev);
      } catch {
        /* a cut-off last line while recording: skip it */
      }
    }
  }

  const forms: Record<string, string>[] = [];
  const formsText = await readText(path.join(dir, SESSION_FILES.formsCsv));
  if (formsText) {
    const [head, ...rest] = parseCsv(formsText);
    for (const r of rest) if (head && (r.length > 1 || r[0] !== "")) forms.push(Object.fromEntries(head.map((h, i) => [h, r[i] ?? ""])));
  }

  const attempts = new Map<string, AttemptInfo[]>();
  for (const f of blockNames.filter((n) => n.endsWith(".json"))) {
    const meta = await readJsonFile(path.join(blocksDir, f));
    if (!meta || typeof meta.block !== "string" || !Number.isInteger(meta.attempt)) continue;
    const list = attempts.get(meta.block) ?? [];
    list.push({ attempt: meta.attempt, meta, file: f });
    attempts.set(meta.block, list);
  }
  for (const list of attempts.values()) list.sort((a, b) => a.attempt - b.attempt);

  let validation: LoadedSession["validation"] = null;
  const fromFile = await readJsonFile(path.join(dir, "derived", "validation.json"));
  if (fromFile && typeof fromFile.ok === "boolean" && Array.isArray(fromFile.blocks)) validation = { report: fromFile as unknown as ValidationReport, source: "file" };
  else {
    try {
      validation = { report: await validateSession(dir), source: "computed" };
    } catch {
      validation = null;
    }
  }

  const participantId = typeof sessionJson?.participant_id === "string" ? sessionJson.participant_id : folderName.split("_")[0]!;
  const ls: LoadedSession = { folderName, dir, participantId, sessionJson, calibration, forms, events, cfg, orderGroup, attempts, validation, signature, headByRun: null, analyses: new Map(), summaries: null };
  cache.set(folderName, ls);
  return ls;
}

async function headRows(ls: LoadedSession): Promise<Map<string, HeadRow[]>> {
  if (ls.headByRun) return ls.headByRun;
  const out = new Map<string, HeadRow[]>();
  const text = await readText(path.join(ls.dir, SESSION_FILES.headRollCsv));
  if (text) {
    const [head, ...rest] = parseCsv(text);
    const col = (n: string): number => head?.indexOf(n) ?? -1;
    const ci = { run: col("run_id"), t: col("t_ms"), roll: col("roll_deg"), face: col("face_found") };
    if (Object.values(ci).every((i) => i >= 0)) {
      for (const r of rest) {
        if (r.length < 4) continue;
        const run = r[ci.run]!;
        if (!out.has(run)) out.set(run, []);
        out.get(run)!.push({ t: Number(r[ci.t]), roll: Number(r[ci.roll]), face: r[ci.face] === "true" });
      }
    }
  }
  ls.headByRun = out;
  return out;
}

/* ---- which attempt, which status ---- */

export interface Chosen {
  status: "complete" | "incomplete" | "missing";
  attempt: AttemptInfo | null;
  all: number[];
}

/** The last complete attempt (meta completed and a block_end event that is not a failure), as the validator does. */
export function chooseAttempt(ls: Pick<LoadedSession, "attempts" | "events">, seg: string): Chosen {
  const list = ls.attempts.get(seg) ?? [];
  if (list.length === 0) return { status: "missing", attempt: null, all: [] };
  const ended = (a: number): boolean => ls.events.some((e) => e.ev === "block_end" && e.block === seg && e.attempt === a && e.d?.completed !== false);
  const done = [...list].reverse().find((a) => a.meta.completed === true && ended(a.attempt));
  if (done) return { status: "complete", attempt: done, all: list.map((a) => a.attempt) };
  return { status: "incomplete", attempt: list[list.length - 1]!, all: list.map((a) => a.attempt) };
}

/* ---- WAV cache (two at a time) ---- */

const wavCache = new Map<string, WavSamples>();
export async function wavFor(file: string): Promise<WavSamples> {
  const st = await fsp.stat(file);
  const key = `${file}:${st.size}:${Math.round(st.mtimeMs)}`;
  const hit = wavCache.get(key);
  if (hit) {
    wavCache.delete(key);
    wavCache.set(key, hit);
    return hit;
  }
  const wav = await readWavFile(file);
  wavCache.set(key, wav);
  while (wavCache.size > 2) wavCache.delete(wavCache.keys().next().value!);
  return wav;
}

/* ---- block analysis ---- */

export interface GameLane {
  available: boolean;
  reason: string | null;
  mapping: { offsetMs: number; spreadMs: number; samples: number; t0OffsetMs: number; t0DifferenceMs: number } | null;
  neutralDeg: number | null;
  onDeg: number;
  roll: { t: number[]; roll: number[] } | null;
  lostSpans: { t0: number; t1: number }[];
  tilts: { t: number; dir: "left" | "right"; rollDeg: number | null }[];
  hits: { t: number; obstacle: number | null }[];
}

export interface BlockAnalysis {
  segment: string;
  attempt: number;
  status: "complete" | "incomplete";
  kind: string;
  modality: string | null;
  hasClaps: boolean;
  hasGame: boolean;
  sampleRate: number;
  ioiMs: number;
  durationSec: number;
  beats: BeatTime[];
  claps: ClapOffset[];
  peak: number;
  metrics: Record<string, number | null>;
  quality: {
    wavFrames: number | null;
    expectedFrames: number | null;
    wavToleranceMs: number;
    pcmGaps: { atSec: number; lostFrames: number; lostMs: number }[];
    pcmGapFramesMeta: number | null;
    faceLostShare: number | null;
    headRateHz: number | null;
    notes: { level: "warn" | "error"; code: string; message: string }[];
  };
  game: GameLane | null;
}

const KIND_CLAPS = new Set(["clap_alone", "combined", "practice"]);
const KIND_GAME = new Set(["game_alone", "combined", "practice"]);

async function readBeats(ls: LoadedSession, seg: string, attempt: number, wavFirst: number, sr: number): Promise<BeatTime[]> {
  const text = await readText(path.join(ls.dir, SESSION_DIRS.blocks, `${blockFilePrefix(seg as never, attempt)}_beats.csv`));
  if (!text) return [];
  const [head, ...rest] = parseCsv(text);
  const ik = head?.indexOf("k") ?? -1;
  const ic = head?.indexOf("ctx_frame_nominal") ?? -1;
  const ia = head?.indexOf("in_analysis") ?? -1;
  if (ik < 0 || ic < 0 || ia < 0) return [];
  return rest.filter((r) => r.length > ic).map((r) => ({ k: Number(r[ik]), t: (Number(r[ic]) - wavFirst) / sr, inAnalysis: r[ia] === "1" || r[ia] === "true" }));
}

async function readIndex(ls: LoadedSession, seg: string, attempt: number): Promise<IndexChunk[]> {
  const text = await readText(path.join(ls.dir, SESSION_DIRS.blocks, `${blockFilePrefix(seg as never, attempt)}.pcm_index.ndjson`));
  const chunks: IndexChunk[] = [];
  if (!text) return chunks;
  for (const line of text.split("\n")) {
    if (!line) continue;
    try {
      const o = JSON.parse(line);
      if (typeof o.first_frame === "number" && typeof o.frame_count === "number") chunks.push({ first_frame: o.first_frame, frame_count: o.frame_count });
    } catch {
      /* skip */
    }
  }
  return chunks;
}

function runOf(ls: LoadedSession, seg: string, attempt: number): string | null {
  return ls.events.find((e) => e.ev === "block_start" && e.block === seg && e.attempt === attempt)?.run ?? null;
}

interface GameBits {
  counts: { tilts: number; hits: number; resolved: number };
  dodge: DodgeAnalysis;
  faceLost: number | null;
  headRate: number | null;
  rows: HeadRow[];
  run: string | null;
}

async function gameBits(ls: LoadedSession, seg: string, attempt: number, meta: Record<string, any>): Promise<GameBits> {
  const evs = ls.events.filter((e) => e.block === seg && e.attempt === attempt);
  const tilts = evs.filter((e) => e.src === "head" && (e.ev === "tilt_left" || e.ev === "tilt_right")).length;
  const hits = evs.filter((e) => e.src === "game" && e.ev === "collision").length;
  const passed = evs.filter((e) => e.src === "game" && e.ev === "obstacle_passed").length;
  const run = runOf(ls, seg, attempt);
  const lengthMs: number = meta.block_length_ms ?? ls.cfg.timing.blockLengthMs;
  const T0: number | undefined = meta.T0_master_ms;
  const all = run ? ((await headRows(ls)).get(run) ?? []) : [];
  const rows = T0 === undefined ? [] : all.filter((r) => r.t >= T0 && r.t < T0 + lengthMs);
  const dodge = analyzeDodges(evs.filter((e) => e.src === "game" || e.src === "head"), ls.cfg.game.laneCount);
  return { counts: { tilts, hits, resolved: passed + hits }, dodge, faceLost: faceLostShare(rows), headRate: lengthMs > 0 ? rows.length / (lengthMs / 1000) : null, rows, run };
}

function buildGameLane(ls: LoadedSession, seg: string, attempt: number, meta: Record<string, any>, bits: GameBits, wavFirst: number, sr: number): GameLane {
  const base: GameLane = { available: false, reason: null, mapping: null, neutralDeg: null, onDeg: ls.cfg.tilt?.onDeg ?? DEFAULT_CONFIG.tilt.onDeg, roll: null, lostSpans: [], tilts: [], hits: [] };
  const T0: number | undefined = meta.T0_master_ms;
  const lengthMs: number = meta.block_length_ms ?? ls.cfg.timing.blockLengthMs;
  if (T0 === undefined || bits.run === null) return { ...base, reason: "the block has no logged start time or run" };
  if (bits.rows.length === 0) return { ...base, reason: "no head-roll rows were logged for this block" };
  const samples = ls.events.filter((e) => e.run === bits.run && e.src === "audio" && e.ev === "clock_audio" && e.d.master_ms >= T0 - 1500 && e.d.master_ms <= T0 + lengthMs + 2000);
  if (samples.length < 3) return { ...base, reason: `only ${samples.length} logged clock_audio samples around this block, too few to map master time to the audio timeline` };
  const offsets = samples.map((e) => e.d.master_ms - (1000 * e.d.ctx_frame) / e.d.sample_rate);
  const spread = Math.max(...offsets) - Math.min(...offsets);
  const stepWarn = ls.cfg.validation?.clockAudioStepWarnMs ?? DEFAULT_CONFIG.validation.clockAudioStepWarnMs;
  if (spread > stepWarn) return { ...base, reason: `the logged audio clock mapping is not steady in this block (spread ${spread.toFixed(1)} ms, limit ${stepWarn} ms), so head time cannot be placed on the audio timeline` };
  const offsetMs = median(offsets);
  const t0OffsetMs = T0 - (1000 * meta.ctxT0_frame) / sr;
  const toAudio = (masterMs: number): number => (masterMs - offsetMs) / 1000 - wavFirst / sr;
  const r3 = (x: number): number => Math.round(x * 1000) / 1000;
  const evs = ls.events.filter((e) => e.block === seg && e.attempt === attempt);
  const neutralSet = [...ls.events].reverse().find((e) => e.run === bits.run && e.ev === "neutral_set" && e.t <= T0);
  const firstTilt = evs.find((e) => e.src === "head" && typeof e.d?.neutral_deg === "number");
  const spans: { t0: number; t1: number }[] = [];
  let open: number | null = null;
  for (const r of bits.rows) {
    if (!r.face && open === null) open = r.t;
    if (r.face && open !== null) {
      spans.push({ t0: r3(toAudio(open)), t1: r3(toAudio(r.t)) });
      open = null;
    }
  }
  if (open !== null) spans.push({ t0: r3(toAudio(open)), t1: r3(toAudio(bits.rows[bits.rows.length - 1]!.t)) });
  return {
    available: true,
    reason: null,
    mapping: { offsetMs, spreadMs: spread, samples: samples.length, t0OffsetMs, t0DifferenceMs: offsetMs - t0OffsetMs },
    neutralDeg: neutralSet?.d?.neutral_deg ?? firstTilt?.d?.neutral_deg ?? null,
    onDeg: base.onDeg,
    roll: { t: bits.rows.map((r) => r3(toAudio(r.t))), roll: bits.rows.map((r) => Math.round(r.roll * 100) / 100) },
    lostSpans: spans,
    tilts: evs.filter((e) => e.src === "head" && (e.ev === "tilt_left" || e.ev === "tilt_right")).map((e) => ({ t: r3(toAudio(e.t)), dir: e.ev === "tilt_left" ? ("left" as const) : ("right" as const), rollDeg: typeof e.d?.roll_deg === "number" ? e.d.roll_deg : null })),
    hits: evs.filter((e) => e.src === "game" && e.ev === "collision").map((e) => ({ t: r3(toAudio(e.t)), obstacle: typeof e.d?.obstacle === "number" ? e.d.obstacle : null })),
  };
}

export function wavPathFor(ls: LoadedSession, info: AttemptInfo): string {
  return path.join(ls.dir, SESSION_DIRS.blocks, info.file.replace(/\.json$/, ".wav"));
}

/** Everything the participant view and the matrix need about one block attempt. Cached per session load. */
export function analyzeBlock(ls: LoadedSession, seg: string): Promise<BlockAnalysis> {
  let p = ls.analyses.get(seg);
  if (!p) {
    p = analyzeBlockUncached(ls, seg);
    ls.analyses.set(seg, p);
    p.catch(() => ls.analyses.delete(seg));
  }
  return p;
}

async function analyzeBlockUncached(ls: LoadedSession, seg: string): Promise<BlockAnalysis> {
  const chosen = chooseAttempt(ls, seg);
  if (chosen.status === "missing" || !chosen.attempt) throw new Error(`${seg} has no recording`);
  const { meta } = chosen.attempt;
  const attempt = chosen.attempt.attempt;
  const spec = specFor(seg, ls.orderGroup);
  const kind: string = meta.kind ?? spec?.kind ?? "";
  const hasClaps = KIND_CLAPS.has(kind);
  const hasGame = KIND_GAME.has(kind);
  const sr: number = meta.sampleRate ?? ls.sessionJson?.audio_sample_rate ?? 44100;
  const wavFirst: number = meta.wav_first_sample_ctx_frame ?? meta.ctxT0_frame ?? 0;
  const ioiMs: number = meta.ioi_ms ?? ls.cfg.timing.beatIntervalMs;
  const lengthMs: number = meta.block_length_ms ?? ls.cfg.timing.blockLengthMs;

  const wav = await wavFor(wavPathFor(ls, chosen.attempt));
  const chunks = await readIndex(ls, seg, attempt);
  const map = new FrameMap(chunks, wavFirst, wav.samples.length);
  const beats = await readBeats(ls, seg, attempt, wavFirst, sr);
  const durationSec = (map.lastCtxFrame - wavFirst) / sr;

  let claps: ClapOffset[] = [];
  let metrics: Record<string, number | null> = {};
  if (hasClaps) {
    const dsp = { ...DEFAULT_CONFIG.audio.dsp, ...(ls.cfg.audio?.dsp ?? {}) };
    const onsetFraction = ls.cfg.audio?.calibrationOnsetFraction ?? DEFAULT_CONFIG.audio.calibrationOnsetFraction;
    const found = detectBlockClaps(wav.samples, sr, map, wavFirst, onsetFraction, dsp);
    claps = clapOffsets(found, beats, ioiMs);
    metrics = { ...clapMetrics(claps) };
  }

  let bits: GameBits | null = null;
  let game: GameLane | null = null;
  if (hasGame) {
    bits = await gameBits(ls, seg, attempt, meta);
    Object.assign(metrics, gameMetrics(bits.counts, lengthMs), { face_lost_share: bits.faceLost }, dodgeMetrics(bits.dodge, lengthMs));
    game = buildGameLane(ls, seg, attempt, meta, bits, wavFirst, sr);
  }

  const report = ls.validation?.report;
  const notes = [...(report?.problems ?? []), ...(report?.warnings ?? [])]
    .filter((p) => p.where === seg || p.where.startsWith(`${seg} `))
    .map((p) => ({ level: p.severity === "error" ? ("error" as const) : ("warn" as const), code: p.code, message: p.message }));

  const result: BlockAnalysis = {
    segment: seg,
    attempt,
    status: chosen.status === "complete" ? "complete" : "incomplete",
    kind,
    modality: meta.modality ?? spec?.modality ?? null,
    hasClaps,
    hasGame,
    sampleRate: sr,
    ioiMs,
    durationSec,
    beats,
    claps,
    peak: peakAbs(wav.samples),
    metrics,
    quality: {
      wavFrames: wav.samples.length,
      expectedFrames: expectedWavFrames(ls.cfg, sr, lengthMs),
      wavToleranceMs: ls.cfg.validation?.wavLengthToleranceMs ?? DEFAULT_CONFIG.validation.wavLengthToleranceMs,
      pcmGaps: map.gaps().map((g) => ({ atSec: (g.atCtxFrame - wavFirst) / sr, lostFrames: g.lostFrames, lostMs: (1000 * g.lostFrames) / sr })),
      pcmGapFramesMeta: typeof meta.pcm_gap_frames === "number" ? meta.pcm_gap_frames : null,
      faceLostShare: bits?.faceLost ?? null,
      headRateHz: bits?.headRate ?? null,
      notes,
    },
    game,
  };
  // Not part of the JSON the page receives: what the envelope endpoint needs to read the same WAV.
  Object.defineProperty(result, "internal", { value: { map, wavFirst, wavPath: wavPathFor(ls, chosen.attempt) }, enumerable: false });
  return result;
}

export function internalOf(a: BlockAnalysis): { map: FrameMap; wavFirst: number; wavPath: string } {
  return (a as unknown as { internal: { map: FrameMap; wavFirst: number; wavPath: string } }).internal;
}

/* ---- the row summaries for the matrix ---- */

/** One summary per column. A clap block is analysed (WAV read once, then cached); other blocks use the event log only. */
export function summarizeSegments(ls: LoadedSession): Promise<SegmentSummary[]> {
  if (!ls.summaries) ls.summaries = summarizeUncached(ls);
  return ls.summaries;
}

async function summarizeUncached(ls: LoadedSession): Promise<SegmentSummary[]> {
  const out: SegmentSummary[] = [];
  for (const seg of SEGMENT_COLUMNS) {
    const chosen = chooseAttempt(ls, seg);
    const spec = specFor(seg, ls.orderGroup);
    const meta = chosen.attempt?.meta;
    const kind: string = meta?.kind ?? spec?.kind ?? "";
    const base: SegmentSummary = {
      segment: seg,
      status: chosen.status,
      attempt: chosen.status === "complete" ? chosen.attempt!.attempt : null,
      attemptsSeen: chosen.all,
      modality: (meta?.modality ?? spec?.modality ?? null) as SegmentSummary["modality"],
      hasClaps: KIND_CLAPS.has(kind),
      hasGame: KIND_GAME.has(kind),
      metrics: {},
    };
    if (chosen.status === "complete") {
      try {
        if (base.hasClaps) base.metrics = (await analyzeBlock(ls, seg)).metrics;
        else if (base.hasGame) {
          const bits = await gameBits(ls, seg, chosen.attempt!.attempt, meta!);
          const lengthMs: number = meta!.block_length_ms ?? ls.cfg.timing.blockLengthMs;
          base.metrics = { ...gameMetrics(bits.counts, lengthMs), face_lost_share: bits.faceLost, ...dodgeMetrics(bits.dodge, lengthMs) };
        }
      } catch {
        base.metrics = {};
      }
    }
    // The questionnaire after this block (the last row if it was redone), if any: its NASA-TLX raw mean.
    const formRow = [...ls.forms].reverse().find((f) => f.form === "post_block" && f.segment === seg);
    const tlx = formRow ? tlxRawMean(formRow) : null;
    if (tlx !== null && chosen.status === "complete") base.metrics = { ...base.metrics, tlx_raw_mean: tlx };
    out.push(base);
  }
  return out;
}

/* ---- header facts for the participant view ---- */

export function headerFacts(ls: LoadedSession) {
  const v = ls.validation?.report;
  const post = ls.forms.filter((f) => f.form === "post_block");
  const end = ls.forms.find((f) => f.form === "end");
  const num = (s: string | undefined): number | null => (s !== undefined && s !== "" && Number.isFinite(Number(s)) ? Number(s) : null);
  return {
    folder: ls.folderName,
    participantId: ls.participantId,
    orderGroup: ls.orderGroup,
    startedIso: (ls.sessionJson?.started_iso as string | undefined) ?? null,
    verdict: v ? { ok: v.ok, source: ls.validation!.source, problems: v.problems.length, warnings: v.warnings.length } : null,
    problems: v ? v.problems.map((p) => ({ code: p.code, where: p.where, message: p.message })) : [],
    warnings: v ? v.warnings.map((p) => ({ code: p.code, where: p.where, message: p.message })) : [],
    calibration: ls.calibration
      ? { preAdvanceMs: ls.calibration.haptic_pre_advance_ms ?? null, runs: Array.isArray(ls.calibration.runs) ? ls.calibration.runs.length : null, testRetestPass: ls.calibration.test_retest_pass ?? null, cueOnlyPeaks: ls.calibration.cue_only_peaks ?? null }
      : null,
    forms: post.map((f) => {
      const seg = f.segment ?? "";
      const spec = specFor(seg, ls.orderGroup);
      return {
        segment: seg,
        modality: spec?.modality ?? null,
        follow: num(f.rating_follow_beat),
        intuitive: num(f.rating_cue_intuitive),
        distraction: num(f.rating_distraction),
        clapsMatch: num(f.rating_claps_match),
        concentration: num(f.rating_concentration),
        attentionSplit: num(f.rating_attention_split),
        steering: num(f.rating_steering_affected),
        tlxMean: tlxRawMean(f),
      };
    }),
    preferred: end?.preferred_modality || null,
  };
}
