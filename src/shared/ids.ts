/** Identifiers shared by every module: run, attempt, participant, block. */

/**
 * A run is one page load of the app tab, with its own `performance.now()` origin and its own `seq`
 * counter. Format `r<number>` (r1, r2, ...). Create with `makeRunId`, validate untrusted text with
 * `sanitizeRunId` (see paths.ts).
 */
export type RunId = string & { readonly __id: "run" };

export const makeRunId = (n: number): RunId => {
  if (!Number.isInteger(n) || n < 1) throw new RangeError(`run number must be a positive integer, got ${n}`);
  return `r${n}` as RunId;
};

/**
 * A block start is an attempt: any integer of 1 or more. 1 for the first, then one more for every redo or
 * restart of the same segment (including after a page reload). Analysis uses the last complete attempt.
 * The binary PCM header stores it in one byte, so the wire limit is 255.
 */
export type Attempt = number;

/** The measured blocks of a session (decision A1). */
export const BLOCK_IDS = ["B1", "B2", "B3", "B4", "B5"] as const;
export type BlockId = (typeof BLOCK_IDS)[number];

/** Practice segments: PR1 is the participant's first cue plus the game, PR2 the second (decision A6). */
export const PRACTICE_IDS = ["PR1", "PR2"] as const;
export type PracticeId = (typeof PRACTICE_IDS)[number];

/** Cue-only, no-clap segments, one per modality (decision A11). */
export const CUE_ONLY_IDS = ["CO_aud", "CO_hap"] as const;
export type CueOnlyId = (typeof CUE_ONLY_IDS)[number];

/** The latency calibration run (both cues on the same mic, plan section 5). */
export const CALIBRATION_ID = "CAL" as const;
export type CalibrationId = typeof CALIBRATION_ID;

/**
 * Anything that can appear in the `block` field of an event, in a PCM frame and in a file prefix:
 * a measured block, a practice segment, a cue-only segment or the calibration run.
 */
export type SegmentId = BlockId | PracticeId | CueOnlyId | CalibrationId;

export const isBlockId = (x: unknown): x is BlockId => (BLOCK_IDS as readonly unknown[]).includes(x);
export const isSegmentId = (x: unknown): x is SegmentId =>
  isBlockId(x) ||
  (PRACTICE_IDS as readonly unknown[]).includes(x) ||
  (CUE_ONLY_IDS as readonly unknown[]).includes(x) ||
  x === CALIBRATION_ID;

/**
 * Numeric form used in the binary PCM frame header: B1..B5 are 1..5, PR1 and PR2 are 6 and 7,
 * CO_aud and CO_hap are 8 and 9, CAL is 10.
 */
export const SEGMENT_NUMBERS: Record<SegmentId, number> = {
  B1: 1, B2: 2, B3: 3, B4: 4, B5: 5, PR1: 6, PR2: 7, CO_aud: 8, CO_hap: 9, CAL: 10,
};

export function segmentFromNumber(n: number): SegmentId | null {
  for (const [id, num] of Object.entries(SEGMENT_NUMBERS)) if (num === n) return id as SegmentId;
  return null;
}
