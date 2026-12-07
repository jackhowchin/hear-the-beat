import { describe, expect, it } from "vitest";
import {
  DEFAULT_CONFIG,
  blocksForOrderGroup,
  calibrationSpec,
  cueOnlySpec,
  derivedOrderGroup,
  participantIdFor,
  practiceForOrderGroup,
  isBlockId,
  isSegmentId,
  SEGMENT_NUMBERS,
  segmentFromNumber,
} from "../src/shared";

describe("blocks", () => {
  it("lays out B1 to B5 for the sound-first group (decision A1)", () => {
    const b = blocksForOrderGroup("aud_first");
    expect(b.map((x) => `${x.id}:${x.kind}:${x.modality}`)).toEqual([
      "B1:game_alone:null",
      "B2:clap_alone:aud",
      "B3:clap_alone:hap",
      "B4:combined:aud",
      "B5:combined:hap",
    ]);
  });
  it("swaps both modality slots for the vibration-first group", () => {
    const b = blocksForOrderGroup("hap_first");
    expect(b.map((x) => x.modality)).toEqual([null, "hap", "aud", "hap", "aud"]);
  });
  it("sets the content flags: game in B1, B4, B5; claps in B2 to B5; forms after the combined blocks when questionnaire.afterEveryBlock is false", () => {
    const b = blocksForOrderGroup("aud_first", false);
    expect(b.map((x) => x.hasGame)).toEqual([true, false, false, true, true]);
    expect(b.map((x) => x.hasClaps)).toEqual([false, true, true, true, true]);
    expect(b.map((x) => x.hasCue)).toEqual([false, true, true, true, true]);
    expect(b.map((x) => x.formAfter)).toEqual([false, false, false, true, true]);
    expect(b.every((x) => x.recordsMic)).toBe(true);
  });
  it("puts a form after every measured block B1 to B5 by default (contract v6), never after practice, cue-only or calibration", () => {
    expect(blocksForOrderGroup("aud_first").map((x) => x.formAfter)).toEqual([true, true, true, true, true]);
    expect(blocksForOrderGroup("hap_first", true).map((x) => x.formAfter)).toEqual([true, true, true, true, true]);
    expect(practiceForOrderGroup("aud_first").some((x) => x.formAfter)).toBe(false);
    expect(cueOnlySpec("aud").formAfter).toBe(false);
    expect(calibrationSpec().formAfter).toBe(false);
  });
  it("practice covers both cues in the participant's order", () => {
    expect(practiceForOrderGroup("hap_first").map((x) => `${x.id}:${x.modality}`)).toEqual(["PR1:hap", "PR2:aud"]);
  });
  it("has ids and numbers that agree", () => {
    expect(isBlockId("B3")).toBe(true);
    expect(isBlockId("PR1")).toBe(false);
    expect(isSegmentId("PR1")).toBe(true);
    for (const [id, n] of Object.entries(SEGMENT_NUMBERS)) expect(segmentFromNumber(n)).toBe(id);
    expect(segmentFromNumber(0)).toBeNull();
  });
});

describe("order groups and ids", () => {
  it("odd participants start with sound, even with vibration, balanced 8 and 8 over 1 to 16", () => {
    const groups = Array.from({ length: 16 }, (_, i) => derivedOrderGroup(i + 1));
    expect(groups.filter((g) => g === "aud_first")).toHaveLength(8);
    expect(groups.filter((g) => g === "hap_first")).toHaveLength(8);
    expect(derivedOrderGroup(1)).toBe("aud_first");
    expect(derivedOrderGroup(2)).toBe("hap_first");
  });
  it("formats participant ids and rejects bad numbers", () => {
    expect(participantIdFor(7, DEFAULT_CONFIG)).toBe("P07");
    expect(participantIdFor(16, DEFAULT_CONFIG)).toBe("P16");
    expect(() => participantIdFor(0, DEFAULT_CONFIG)).toThrow(RangeError);
    expect(() => participantIdFor(100, DEFAULT_CONFIG)).toThrow(RangeError);
    expect(() => derivedOrderGroup(0)).toThrow(RangeError);
  });
});
