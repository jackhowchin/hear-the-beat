/**
 * The calibration (`CAL`) and cue-only (`CO_aud`, `CO_hap`) segments of the setup. They run through the SAME T0
 * flow as every block (`runSegment`: sync, `pickT0`, audio and phone start, the events, the block meta, the beats,
 * the closed WAV on the server, abort), and the audio lane's `runCalibration` / `runCueOnly` do the analysis on
 * the recording that flow produced (they take it through their `record` hook). So there is one T0 flow, not two.
 *
 * After a calibration run the new pre-advance (applied plus residual) is set on the haptic port, so every later
 * block start uses it, and `calibration.json` is rewritten with the run, the pre-advance and the cue-only peaks.
 */
import { runCalibration, runCueOnly, chunksToRecording, type SegmentPlan, type SegmentRecording } from "../audio/calibration";
import type { PcmChunk } from "../../shared/protocols/pcm";
import { buildBeatSchedule } from "../../shared/schedule";
import { pickT0 } from "../../shared/time";
import { runSegment, type FlowArgs, type FlowDeps, type FlowHandle, type FlowResult } from "./block-flow";
import type { CalibrationBook } from "./calibration-book";

export interface SetupSegmentDeps extends FlowDeps {
  book: CalibrationBook;
  /** Write the book's record as `calibration.json`. Resolves when the server confirmed it. */
  writeCalibration: () => Promise<void>;
}

/** The segment did not complete, so there is nothing to analyse. */
class SegmentDidNotComplete extends Error {
  constructor(readonly result: FlowResult) {
    super(result.reason ?? "the segment did not complete");
  }
}

const msg = (e: unknown): string => (e instanceof Error ? e.message : String(e));

export function runSetupSegment(deps: SetupSegmentDeps, args: FlowArgs): FlowHandle {
  const { ports, cfg } = deps;
  if (!cfg) throw new Error("runSetupSegment needs the config");
  const { spec, attempt } = args;
  let inner: FlowHandle | null = null;
  let abortReason: string | null = null;
  let innerResult: FlowResult | null = null;
  const extraWarnings: string[] = [];

  const record = async (plan: SegmentPlan): Promise<SegmentRecording> => {
    const chunks: PcmChunk[] = [];
    const off = ports.audio.onChunk((c) => {
      if (c.header.segment === plan.segment && c.header.attempt === plan.attempt) chunks.push(c);
    });
    try {
      inner = runSegment(deps, { spec: plan.spec, attempt: plan.attempt, seed: null });
      if (abortReason !== null) inner.abort(abortReason);
      innerResult = await inner.done;
    } finally {
      off();
    }
    const meta = innerResult.meta;
    if (!innerResult.completed || !meta) throw new SegmentDidNotComplete(innerResult);
    const rec = chunksToRecording(chunks);
    // The rows are a pure function of the block meta, so rebuilding them gives exactly what the flow scheduled.
    const rows = buildBeatSchedule(cfg, { T0_master_ms: meta.T0_master_ms, ctxT0_frame: meta.ctxT0_frame, sampleRate: meta.sampleRate, nBeats: meta.n_beats }, "ctx_frame");
    return {
      segment: plan.segment,
      attempt: plan.attempt,
      samples: rec.samples,
      firstFrame: rec.firstFrame,
      sampleRate: meta.sampleRate,
      rows,
      t0_master_ms: meta.T0_master_ms,
      ctxT0_frame: meta.ctxT0_frame,
      chunkCount: chunks.length,
      gaps: rec.gaps,
      haptic: ports.haptic ? { ok: true, error: null } : null,
    };
  };

  const analyse = async (): Promise<FlowResult> => {
    const runnerDeps = { audio: ports.audio, haptic: ports.haptic, clock: ports.clock, cfg, pickT0, record };
    if (spec.id === "CAL") {
      const applied = ports.haptic.preAdvanceMs();
      const peaks = deps.book.record().cue_only_peaks;
      const res = await runCalibration(runnerDeps, {
        attempt,
        preAdvanceAppliedMs: applied,
        cueOnlyPeaks: { aud: peaks.aud ?? NaN, hap: peaks.hap ?? NaN },
        runId: `cal-r${attempt}-${new Date().toISOString()}`,
      });
      extraWarnings.push(...res.problems.map((p) => `calibration: ${p}`));
      const beats = res.recording.rows.length;
      const found = (missed: number): number => (beats === 0 ? 0 : (beats - missed) / beats);
      const minShare = cfg.audio.calibrationMinFoundShare;
      const usable =
        res.run !== null &&
        Number.isFinite(res.run.haptic_minus_click_median_ms) &&
        found(res.analysis.missed.click) >= minShare &&
        found(res.analysis.missed.haptic) >= minShare;
      if (!usable || !res.run) {
        return {
          ...innerResult!,
          completed: false,
          reason: `calibration_unusable: ${res.problems.join("; ") || `fewer than ${Math.round(minShare * 100)}% of the click and phone pulses were found in the recording`}`,
          warnings: [...innerResult!.warnings, ...extraWarnings],
        };
      }
      const next = deps.book.addRun(res.run);
      ports.haptic.setPreAdvanceMs(next);
      extraWarnings.push(`calibration: haptic pre-advance ${applied.toFixed(2)} ms plus residual ${res.run.haptic_minus_click_median_ms.toFixed(2)} ms: now ${next.toFixed(2)} ms`);
    } else {
      const modality = spec.modality === "aud" ? "aud" : "hap";
      const res = await runCueOnly(runnerDeps, modality, attempt);
      deps.book.setCueOnlyPeaks(modality, res.peak_count);
      if (res.peak_count > 0) extraWarnings.push(`${spec.id}: the clap detector found ${res.peak_count} peak(s) in a no-clap segment: a click or buzz is leaking into the mic (the pass value is zero)`);
    }
    try {
      // Never wait forever on a server that is down: the document stays queued in the logger and is sent when the link returns.
      await new Promise<void>((resolve, reject) => {
        const h = ports.clock.setTimeout(() => reject(new Error(`not confirmed within ${cfg.session.loggerConfirmMs / 1000} s (it stays queued)`)), cfg.session.loggerConfirmMs);
        deps.writeCalibration().then(
          () => {
            ports.clock.clearTimeout(h);
            resolve();
          },
          (e: unknown) => {
            ports.clock.clearTimeout(h);
            reject(e instanceof Error ? e : new Error(String(e)));
          },
        );
      });
    } catch (e) {
      extraWarnings.push(`could not write calibration.json: ${msg(e)}`);
    }
    return { ...innerResult!, warnings: [...innerResult!.warnings, ...extraWarnings] };
  };

  const done: Promise<FlowResult> = analyse().catch(async (e: unknown): Promise<FlowResult> => {
    if (e instanceof SegmentDidNotComplete) return e.result;
    // The recording is fine and on disk; the analysis failed. The step is not done, so the operator redoes it.
    const base = innerResult ?? { completed: false, reason: null, started: false, meta: null, warnings: [] };
    return { ...base, completed: false, reason: `analysis_failed: ${msg(e)}`, warnings: [...base.warnings, ...extraWarnings] };
  });

  return {
    done,
    abort: (reason: string) => {
      if (abortReason === null) abortReason = reason;
      inner?.abort(reason);
    },
  };
}
