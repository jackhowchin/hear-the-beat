/**
 * The running order of one session as plain data, derived from the plan. The state machine walks it with a
 * cursor, so what comes next is never decided in two places. Also the per-segment length and beat count.
 */
import { beatCountForMs, beatCountPerBlock, type Config } from "../../shared/config";
import type { BlockSpec } from "../../shared/blocks";
import { cueOnlySpec, calibrationSpec } from "../../shared/blocks";
import type { SegmentId } from "../../shared/ids";
import type { SessionPlan } from "../../shared/plan";
import { blockFormKind, type BlockFormKind, type FormKind } from "../../shared/forms";

export type AgendaStep =
  | { kind: "instructions" }
  | { kind: "segment"; spec: BlockSpec }
  | { kind: "break" }
  | { kind: "form"; form: Exclude<FormKind, "demographics">; after: SegmentId | null; blockKind?: BlockFormKind };

/**
 * `instructions`, PR1, PR2, B1 to B5, a form after each block that has one (`spec.formAfter`: every measured block, or
 * only the combined blocks when `questionnaire.afterEveryBlock` is false), the end form. A `break` sits before every segment
 * except PR1 (the instructions screen leads into it). The last step is the end form.
 *
 * With `afterEveryBlock` true, a post-block form step carries the `blockKind` that picks its items. A step without it
 * (the original plan) asks the original nine items.
 */
export function buildAgenda(plan: SessionPlan, cfg: Config): AgendaStep[] {
  const steps: AgendaStep[] = [{ kind: "instructions" }];
  const specs = [...plan.practice, ...plan.blocks];
  specs.forEach((spec, i) => {
    if (i > 0) steps.push({ kind: "break" });
    steps.push({ kind: "segment", spec });
    if (spec.formAfter) {
      const blockKind = cfg.questionnaire.afterEveryBlock ? blockFormKind(spec.kind) : null;
      steps.push(blockKind ? { kind: "form", form: "post_block", after: spec.id, blockKind } : { kind: "form", form: "post_block", after: spec.id });
    }
  });
  steps.push({ kind: "form", form: "end", after: null });
  return steps;
}

export type SetupStepId = "head_neutral" | "vibration" | "CAL" | "CO_aud" | "CO_hap";

/** Setup work in order. Calibration is optional (a day-level job); the cue-only segments are always run. */
export function setupSteps(includeCalibration: boolean): SetupStepId[] {
  const steps: SetupStepId[] = ["head_neutral", "vibration"];
  if (includeCalibration) steps.push("CAL");
  steps.push("CO_aud", "CO_hap");
  return steps;
}

/** The segment spec behind a setup step, or null for a step that is not a segment. */
export function setupSegmentSpec(step: SetupStepId): BlockSpec | null {
  if (step === "CAL") return calibrationSpec();
  if (step === "CO_aud") return cueOnlySpec("aud");
  if (step === "CO_hap") return cueOnlySpec("hap");
  return null;
}

export const isSetupSegment = (id: SegmentId): id is "CAL" | "CO_aud" | "CO_hap" => id === "CAL" || id === "CO_aud" || id === "CO_hap";
export const isPracticeSegment = (id: SegmentId): boolean => id === "PR1" || id === "PR2";

/** How long the cue and game run for this segment (the recording window adds `recordTailMs`). */
export function segmentLengthMs(spec: BlockSpec, cfg: Config): number {
  if (spec.kind === "practice") return cfg.timing.practiceLengthMs;
  if (spec.kind === "cue_only") return cfg.timing.cueOnlyBeats * cfg.timing.beatIntervalMs;
  return cfg.timing.blockLengthMs;
}

/** Beats in the segment, lead-in included. Zero when there is no cue (game alone). */
export function segmentBeatCount(spec: BlockSpec, cfg: Config): number {
  if (!spec.hasCue) return 0;
  if (spec.kind === "practice") return beatCountForMs(cfg, cfg.timing.practiceLengthMs);
  if (spec.kind === "cue_only") return cfg.timing.cueOnlyBeats;
  return beatCountPerBlock(cfg);
}

/**
 * Does the participant make the marked sync clap in this segment? Once per session, in the first practice round
 * (PR1), so it is on a recording and in the log without interrupting any measured round. It lines the separate
 * video up with the microphone recording (decision D12); the analysis does not use it.
 */
export const hasSyncClap = (spec: BlockSpec): boolean => spec.id === "PR1";

export const needsHaptic = (spec: BlockSpec): boolean => spec.hasCue && (spec.modality === "hap" || spec.modality === "both");
export const needsClick = (spec: BlockSpec): boolean => spec.hasCue && (spec.modality === "aud" || spec.modality === "both");
