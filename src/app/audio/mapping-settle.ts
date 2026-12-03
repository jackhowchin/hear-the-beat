/**
 * PURE. Decides when the context-frame to master-ms mapping can be trusted for a block's `ctxT0_frame`.
 *
 * Why: after about 30 s of silent output Chrome stops feeding the device and renders the context on a timer. When
 * sound starts again (the masking noise) it switches back to the device, and the context clock pauses while the
 * device restarts. Every frame after that plays later on the master clock than the old mapping says (84 and 89 ms
 * in session P75). So the shell starts the noise first and takes T0 only from a mapping that has been steady while
 * the noise was rendering. A step is also what the validator warns about (MAPPING_JUMP).
 */
import type { ClockMapping } from "../../shared/time";

export interface SettleSample {
  mapping: ClockMapping;
  /** Master time when the sample was read (the shell's clock), to judge whether the output is rendering. */
  takenAtMs: number;
}

export interface SettleParams {
  minRenderMs: number;
  agreeingPairs: number;
  toleranceMs: number;
  maxSampleAgeMs: number;
}

/**
 * How far the context clock fell behind the master clock between two samples, in ms: master time elapsed minus
 * context time elapsed. About 0 while the output renders steadily; positive when the context paused.
 */
export function mappingStepMs(a: ClockMapping, b: ClockMapping): number {
  const masterElapsed = b.master_ms - a.master_ms;
  const ctxElapsed = ((b.ctx_frame - a.ctx_frame) / b.sample_rate) * 1000;
  return masterElapsed - ctxElapsed;
}

/** Two samples agree when time moved on between them (a frozen timestamp is no evidence) and the step is within tolerance. */
export function pairAgrees(a: ClockMapping, b: ClockMapping, toleranceMs: number): boolean {
  return a.sample_rate === b.sample_rate && b.master_ms > a.master_ms && b.ctx_frame > a.ctx_frame && Math.abs(mappingStepMs(a, b)) <= toleranceMs;
}

/** The output timestamp is recent, so the output is rendering right now. */
export function isFresh(s: SettleSample, maxSampleAgeMs: number): boolean {
  return s.takenAtMs - s.mapping.master_ms <= maxSampleAgeMs;
}

/**
 * The latest sample, once the last `agreeingPairs` consecutive pairs agree and every sample in them is fresh and
 * was read at least `minRenderMs` after the output started; else null.
 */
export function settledMapping(samples: readonly SettleSample[], outputStartMs: number, p: SettleParams): ClockMapping | null {
  const need = p.agreeingPairs + 1;
  if (samples.length < need) return null;
  const run = samples.slice(samples.length - need);
  for (const s of run) {
    if (s.takenAtMs < outputStartMs + p.minRenderMs) return null;
    if (!isFresh(s, p.maxSampleAgeMs)) return null;
  }
  for (let i = 1; i < run.length; i++) if (!pairAgrees(run[i - 1]!.mapping, run[i]!.mapping, p.toleranceMs)) return null;
  return run[run.length - 1]!.mapping;
}

/** The settle parameters from config. */
export function settleParams(audio: { outputSettleMinRenderMs: number; outputSettleAgreeingPairs: number; outputSettleToleranceMs: number; outputSettleMaxSampleAgeMs: number }): SettleParams {
  return {
    minRenderMs: audio.outputSettleMinRenderMs,
    agreeingPairs: audio.outputSettleAgreeingPairs,
    toleranceMs: audio.outputSettleToleranceMs,
    maxSampleAgeMs: audio.outputSettleMaxSampleAgeMs,
  };
}
