/**
 * Calibration runner and cue-only segments (plan section 5, steps 1 to 7).
 *
 * The runner plays the real schedule through the real pipeline: a full-length block of clicks on the audio port
 * and, when a haptic port is given, the same beat rows as a phone pattern. Both land in the ONE mic recording
 * the audio port makes, and `analyseCalibration` finds each cue's onset in it. The run plays the role of the
 * session shell for its own segment (`CAL`, `CO_aud`, `CO_hap`), so the caller injects the shell's `pickT0`
 * and this code computes `ctxT0_frame` once from `audio.mapping()`, exactly as the shell does for a block.
 */
import type { Config } from "../../shared/config";
import { calibrationSpec, cueOnlySpec, type BeatRow, type BlockSpec, type Modality } from "../../shared/blocks";
import type { Attempt, SegmentId } from "../../shared/ids";
import type { AudioPort, ClockPort, HapticPort } from "../../shared/ports";
import type { CalibrationRun } from "../../shared/plan";
import { buildBeatSchedule } from "../../shared/schedule";
import { masterMsToCtxFrame, type MasterMs } from "../../shared/time";
import { analyseCalibration, type CalibrationAnalysis } from "./calibration-analysis";
import { detectClaps, type ClapDetection } from "./dsp/clap-detector";
import { dspParamsFor, type AudioDspParams } from "./params";
import { decodePcmPayload } from "./wav-encode";
import type { PcmChunk } from "../../shared/protocols/pcm";

export interface CalibrationDeps {
  audio: AudioPort;
  /** Null for a click-only run (earcup against the mic, no phone). */
  haptic: HapticPort | null;
  clock: ClockPort;
  cfg: Config;
  /** The session shell's T0 picker (`pickT0` from shared/time). Only the shell owns T0; the runner is handed it. */
  pickT0: (nowMs: MasterMs, cfg: Config) => MasterMs;
  params?: Partial<AudioDspParams>;
  /** Progress text for an operator or dev page. */
  onPhase?: (text: string) => void;
  /**
   * How a segment is recorded. Default: `recordSegment` on `audio` and `haptic` (the dev page). The session
   * shell injects its own T0 flow here, so the calibration and cue-only segments run through the same
   * `runSegment` as every block (events, block meta, beats, the closed WAV on the server, abort) and this
   * module only does the analysis. `pickT0`, `audio` and `haptic` are not used when it is given.
   */
  record?: (plan: SegmentPlan) => Promise<SegmentRecording>;
}

export interface SegmentRecording {
  segment: SegmentId;
  attempt: Attempt;
  samples: Float32Array;
  /** Context frame of `samples[0]` (the first chunk's `first_frame`). */
  firstFrame: number;
  sampleRate: number;
  rows: BeatRow[];
  t0_master_ms: MasterMs;
  ctxT0_frame: number;
  chunkCount: number;
  /** Frame ranges missing from the recording (never padded in the logged data; zero filled here for analysis only). */
  gaps: { from_frame: number; frames: number }[];
  /** Haptic start result, when a phone was driven. */
  haptic: { ok: boolean; error: string | null } | null;
}

export interface SegmentPlan {
  segment: SegmentId;
  attempt: Attempt;
  spec: BlockSpec;
  nBeats: number;
  playClick: boolean;
  playHaptic: boolean;
}

const sleep = (clock: ClockPort, ms: number) => new Promise<void>((resolve) => clock.setTimeout(resolve, Math.max(0, ms)));

/** Concatenate chunks by frame number. A hole is zero filled in this analysis copy only and listed in `gaps`. */
export function chunksToRecording(chunks: readonly PcmChunk[]): { samples: Float32Array; firstFrame: number; gaps: { from_frame: number; frames: number }[] } {
  if (chunks.length === 0) return { samples: new Float32Array(0), firstFrame: 0, gaps: [] };
  const sorted = [...chunks].sort((a, b) => a.header.chunk_index - b.header.chunk_index);
  const first = sorted[0].header.first_frame;
  const last = sorted[sorted.length - 1].header;
  const total = last.first_frame + last.frame_count - first;
  const samples = new Float32Array(total);
  const gaps: { from_frame: number; frames: number }[] = [];
  let expected: number = first;
  for (const c of sorted) {
    if (c.header.first_frame > expected) gaps.push({ from_frame: expected, frames: c.header.first_frame - expected });
    samples.set(decodePcmPayload(c.payload, c.header.sample_format), c.header.first_frame - first);
    expected = c.header.first_frame + c.header.frame_count;
  }
  return { samples, firstFrame: first, gaps };
}

const recordWith = (deps: CalibrationDeps, plan: SegmentPlan): Promise<SegmentRecording> => (deps.record ? deps.record(plan) : recordSegment(deps, plan));

/** Run one segment on the real ports and return the recording. */
export async function recordSegment(deps: CalibrationDeps, plan: SegmentPlan): Promise<SegmentRecording> {
  const { audio, haptic, clock, cfg } = deps;
  const say = deps.onPhase ?? (() => {});
  if (plan.playHaptic) {
    if (!haptic || !haptic.isReady()) throw new Error("phone is not connected and armed");
    say("syncing phone clock");
    await haptic.syncClock(cfg.haptic.preBlockSyncProbeCount);
  }
  const t0 = deps.pickT0(clock.nowMs(), cfg);
  const map = audio.mapping();
  if (!map) throw new Error("audio mapping not available yet: call audio.init() and wait for the first sample");
  const ctxT0 = masterMsToCtxFrame(map, t0);
  const sched = { T0_master_ms: t0, ctxT0_frame: ctxT0, sampleRate: map.sample_rate, nBeats: plan.nBeats };
  const rows = buildBeatSchedule(cfg, sched, "ctx_frame");
  const lengthMs = plan.nBeats * cfg.timing.beatIntervalMs;

  const chunks: PcmChunk[] = [];
  const unsub = audio.onChunk((c) => chunks.push(c));
  let hapticResult: SegmentRecording["haptic"] = null;
  try {
    say(`starting ${plan.segment}`);
    const startAudio = audio.startBlock({
      segment: plan.segment,
      attempt: plan.attempt,
      spec: plan.spec,
      t0_master_ms: t0,
      ctxT0_frame: ctxT0,
      beats: plan.playClick ? rows : [],
      play_click: plan.playClick,
    });
    const startHaptic = plan.playHaptic && haptic ? haptic.startBlock({ segment: plan.segment, attempt: plan.attempt, t0_master_ms: t0, beats: buildBeatSchedule(cfg, sched, "pattern_ms") }) : null;
    const [, hres] = await Promise.all([startAudio, startHaptic]);
    if (hres) {
      hapticResult = { ok: hres.ok, error: hres.error };
      if (!hres.ok) throw new Error(`phone did not start the pattern: ${hres.error ?? "unknown"}`);
    }
    say(`recording ${plan.segment} (${Math.round(lengthMs / 1000)} s)`);
    await sleep(clock, t0 - clock.nowMs() + lengthMs + cfg.timing.recordTailMs);
  } catch (err) {
    await audio.stopBlock();
    haptic?.stopBlock();
    unsub();
    throw err;
  }
  await audio.stopBlock();
  if (plan.playHaptic) haptic?.stopBlock();
  unsub();
  const rec = chunksToRecording(chunks);
  return {
    segment: plan.segment,
    attempt: plan.attempt,
    samples: rec.samples,
    firstFrame: rec.firstFrame,
    sampleRate: map.sample_rate,
    rows,
    t0_master_ms: t0,
    ctxT0_frame: ctxT0,
    chunkCount: chunks.length,
    gaps: rec.gaps,
    haptic: hapticResult,
  };
}

/* ---------- calibration ---------- */

export interface CalibrationResult {
  recording: SegmentRecording;
  analysis: CalibrationAnalysis;
  /** Null for a click-only run (there is no haptic half to fill `CalibrationRun`). */
  run: CalibrationRun | null;
  /** Anything that makes the run untrustworthy, in plain words. Empty means nothing was noticed. */
  problems: string[];
}

export interface CalibrationOptions {
  attempt?: Attempt;
  /** Beats to play. Default: the real block length (`blockLengthMs` over the beat interval). */
  nBeats?: number;
  /** From `runCueOnly`: peaks found in the no-clap segments. Unknown stays NaN, never a silent zero. */
  cueOnlyPeaks?: { aud: number; hap: number };
  runId?: string;
  /** The pre-advance in force while the run is recorded. Default `cfg.haptic.hapticPreAdvanceMs`; the shell passes the port's current value. */
  preAdvanceAppliedMs?: number;
}

export async function runCalibration(deps: CalibrationDeps, opts: CalibrationOptions = {}): Promise<CalibrationResult> {
  const { cfg } = deps;
  const params = dspParamsFor(cfg.audio, deps.params);
  const nBeats = opts.nBeats ?? Math.floor(cfg.timing.blockLengthMs / cfg.timing.beatIntervalMs);
  const withHaptic = deps.haptic !== null;
  const recording = await recordWith(deps, { segment: "CAL", attempt: opts.attempt ?? 1, spec: calibrationSpec(), nBeats, playClick: true, playHaptic: withHaptic });
  deps.onPhase?.("analysing");
  const analysis = analyseCalibration({ samples: recording.samples, firstFrame: recording.firstFrame, sampleRate: recording.sampleRate, rows: recording.rows, cfg, params, cues: { click: true, haptic: withHaptic } });
  const problems: string[] = [];
  if (recording.gaps.length > 0) problems.push(`recording has ${recording.gaps.length} gap(s), ${recording.gaps.reduce((a, g) => a + g.frames, 0)} frames lost`);
  if (recording.firstFrame > recording.ctxT0_frame) problems.push(`recording started ${recording.firstFrame - recording.ctxT0_frame} frames after T0`);
  if (analysis.missed.click > 0) problems.push(`${analysis.missed.click} click pulse(s) not found`);
  if (withHaptic && analysis.missed.haptic > 0) problems.push(`${analysis.missed.haptic} haptic pulse(s) not found`);
  const first = analysis.click;
  const first8 = cfg.timing.leadInBeats;
  if (first && Math.abs(first.first_pulse_outlier_ms) > cfg.audio.calibrationToleranceMs) problems.push(`first click pulse is ${first.first_pulse_outlier_ms.toFixed(1)} ms off the median (acceptable only inside the ${first8} beat lead-in)`);
  if (first && Math.abs(first.drift_ms) > cfg.audio.calibrationToleranceMs) problems.push(`click drift ${first.drift_ms.toFixed(2)} ms exceeds ${cfg.audio.calibrationToleranceMs} ms (S5)`);
  let run: CalibrationRun | null = null;
  if (withHaptic && analysis.click && analysis.haptic && analysis.haptic_minus_click_median_ms !== null) {
    run = {
      run_id: opts.runId ?? `cal-${new Date().toISOString()}`,
      started_iso: new Date().toISOString(),
      ioi_ms: cfg.timing.beatIntervalMs,
      block_length_ms: nBeats * cfg.timing.beatIntervalMs,
      click: analysis.click,
      haptic: analysis.haptic,
      pre_advance_applied_ms: opts.preAdvanceAppliedMs ?? cfg.haptic.hapticPreAdvanceMs,
      haptic_minus_click_median_ms: analysis.haptic_minus_click_median_ms,
      cue_only_peaks: opts.cueOnlyPeaks ?? { aud: NaN, hap: NaN },
    };
  }
  return { recording, analysis, run, problems };
}

/* ---------- cue-only, no-clap segments ---------- */

export interface CueOnlyResult {
  modality: Modality;
  recording: SegmentRecording;
  peaks: ClapDetection[];
  /** Zero is the pass value (decision A11): a click leaking from the cups or motor buzz in the mic would otherwise score as a clap. */
  peak_count: number;
}

/** 20 beats (`cueOnlyBeats`), participant still, the real rig worn, no claps: the clap detector must find none. */
export async function runCueOnly(deps: CalibrationDeps, modality: Modality, attempt: Attempt = 1): Promise<CueOnlyResult> {
  const { cfg } = deps;
  const params = dspParamsFor(cfg.audio, deps.params);
  const spec = cueOnlySpec(modality);
  const recording = await recordWith(deps, { segment: spec.id, attempt, spec, nBeats: cfg.timing.cueOnlyBeats, playClick: modality === "aud", playHaptic: modality === "hap" });
  const peaks = detectClaps({ samples: recording.samples, sampleRate: recording.sampleRate, firstFrame: recording.firstFrame, onsetFraction: cfg.audio.calibrationOnsetFraction, params });
  return { modality, recording, peaks, peak_count: peaks.length };
}
