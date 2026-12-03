import { describe, expect, it } from "vitest";
import type { PcmGap } from "../../shared/protocols/logger";
import { assessPcmGaps, toleratedGapFrames } from "./pcm-gaps";

const SR = 48_000;
const TOL_MS = 10; // 480 frames at 48 kHz
/** A forward gap: chunk `i` arrived in order but `lost` frames later than expected. */
const fwd = (i: number, at: number, lost: number): PcmGap => ({ expected_chunk_index: i, got_chunk_index: i, expected_first_frame: at, got_first_frame: at + lost });

describe("toleratedGapFrames", () => {
  it("is the tolerance in whole frames, rounded down", () => {
    expect(toleratedGapFrames(48_000, 10)).toBe(480);
    expect(toleratedGapFrames(44_100, 10)).toBe(441);
    expect(toleratedGapFrames(44_100, 0.03)).toBe(1);
  });
});

describe("assessPcmGaps", () => {
  it("no gaps is whole", () => {
    expect(assessPcmGaps([], SR, TOL_MS)).toEqual({ kind: "whole", missingFrames: 0 });
  });

  it("one lost render quantum (128 frames) is tolerated, with the count", () => {
    expect(assessPcmGaps([fwd(7, 7 * 4800, 128)], SR, TOL_MS)).toEqual({ kind: "tolerated", missingFrames: 128, gapCount: 1, toleratedFrames: 480 });
  });

  it("exactly the tolerance is tolerated, one frame more fails", () => {
    expect(assessPcmGaps([fwd(3, 1000, 480)], SR, TOL_MS).kind).toBe("tolerated");
    const v = assessPcmGaps([fwd(3, 1000, 481)], SR, TOL_MS);
    expect(v.kind).toBe("failed");
    expect(v.missingFrames).toBe(481);
  });

  it("several small gaps that sum over the tolerance fail", () => {
    const gaps = [fwd(2, 1000, 128), fwd(5, 9000, 128), fwd(9, 20_000, 128), fwd(12, 30_000, 128)]; // 512 > 480
    const v = assessPcmGaps(gaps, SR, TOL_MS);
    expect(v).toMatchObject({ kind: "failed", missingFrames: 512, gapCount: 4, toleratedFrames: 480 });
    if (v.kind === "failed") expect(v.why).toMatch(/512 frames lost/);
  });

  it("several small gaps under the tolerance are tolerated", () => {
    expect(assessPcmGaps([fwd(2, 1000, 128), fwd(5, 9000, 128), fwd(9, 20_000, 128)], SR, TOL_MS)).toMatchObject({ kind: "tolerated", missingFrames: 384, gapCount: 3 });
  });

  it("a missing chunk fails whatever its size", () => {
    const g: PcmGap = { expected_chunk_index: 3, got_chunk_index: 4, expected_first_frame: 1000, got_first_frame: 1010 };
    const v = assessPcmGaps([g], SR, TOL_MS);
    expect(v.kind).toBe("failed");
    if (v.kind === "failed") expect(v.why).toMatch(/chunk 3 is missing/);
  });

  it("a gap that is not forward (overlap or repeat) fails", () => {
    const back: PcmGap = { expected_chunk_index: 3, got_chunk_index: 3, expected_first_frame: 1000, got_first_frame: 900 };
    const same: PcmGap = { expected_chunk_index: 3, got_chunk_index: 3, expected_first_frame: 1000, got_first_frame: 1000 };
    for (const g of [back, same]) {
      const v = assessPcmGaps([g], SR, TOL_MS);
      expect(v.kind).toBe("failed");
      if (v.kind === "failed") expect(v.why).toMatch(/not after/);
    }
  });

  it("a bad gap after a tolerated one still fails the whole recording", () => {
    const v = assessPcmGaps([fwd(2, 1000, 128), { expected_chunk_index: 5, got_chunk_index: 7, expected_first_frame: 9000, got_first_frame: 9128 }], SR, TOL_MS);
    expect(v).toMatchObject({ kind: "failed", missingFrames: 256 });
  });

  it("a zero tolerance fails any loss", () => {
    expect(assessPcmGaps([fwd(1, 0, 1)], SR, 0).kind).toBe("failed");
  });
});
