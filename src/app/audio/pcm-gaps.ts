/**
 * PURE. Whether a recording's gaps are small enough to keep the block. A gap is never padded: the WAV is shorter
 * by the lost frames and the chunk index keeps each chunk's true `first_frame`, so the analysis realigns. A tiny
 * loss (one render quantum, 128 frames) is not worth making the participant redo a 60 s block; a missing chunk or
 * a larger loss is.
 */
import type { PcmGap } from "../../shared/protocols/logger";

export type GapVerdict =
  | { kind: "whole"; missingFrames: 0 }
  | { kind: "tolerated"; missingFrames: number; gapCount: number; toleratedFrames: number }
  | { kind: "failed"; missingFrames: number; gapCount: number; toleratedFrames: number; why: string };

/** Frames tolerated in total at this rate. */
export function toleratedGapFrames(sampleRate: number, toleratedMs: number): number {
  return Math.floor((toleratedMs / 1000) * sampleRate);
}

export function assessPcmGaps(gaps: readonly PcmGap[], sampleRate: number, toleratedMs: number): GapVerdict {
  if (gaps.length === 0) return { kind: "whole", missingFrames: 0 };
  const toleratedFrames = toleratedGapFrames(sampleRate, toleratedMs);
  let missingFrames = 0;
  for (const g of gaps) {
    const lost = g.got_first_frame - g.expected_first_frame;
    if (g.got_chunk_index !== g.expected_chunk_index) {
      return { kind: "failed", missingFrames: missingFrames + Math.max(0, lost), gapCount: gaps.length, toleratedFrames, why: `chunk ${g.expected_chunk_index} is missing (got ${g.got_chunk_index})` };
    }
    if (lost <= 0) {
      return { kind: "failed", missingFrames, gapCount: gaps.length, toleratedFrames, why: `chunk ${g.got_chunk_index} starts at frame ${g.got_first_frame}, not after ${g.expected_first_frame}` };
    }
    missingFrames += lost;
  }
  if (missingFrames > toleratedFrames) {
    return { kind: "failed", missingFrames, gapCount: gaps.length, toleratedFrames, why: `${missingFrames} frames lost, more than the ${toleratedFrames} tolerated` };
  }
  return { kind: "tolerated", missingFrames, gapCount: gaps.length, toleratedFrames };
}
