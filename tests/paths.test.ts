import { describe, expect, it } from "vitest";
import {
  DEFAULT_CONFIG,
  PathSafetyError,
  blockFileNames,
  blockFilePrefix,
  blockPaths,
  blocksForOrderGroup,
  formatSessionStamp,
  isParticipantId,
  isSafeSegment,
  safeJoin,
  sanitizeRunId,
  sessionDir,
  sessionFolderName,
} from "../src/shared";

describe("run id sanitizer", () => {
  it("accepts r<number> only", () => {
    expect(sanitizeRunId("r1")).toBe("r1");
    expect(sanitizeRunId("r42")).toBe("r42");
    for (const bad of ["", "r", "r0", "R1", "run1", "r01", "r1/", "../r1", "r1 ", " r1", "r1\n", "r1.json", "r1234567", 1, null, undefined, {}]) {
      expect(sanitizeRunId(bad), JSON.stringify(bad)).toBeNull();
    }
  });
});

describe("path traversal guard", () => {
  it("joins safe segments", () => {
    expect(safeJoin("data", "P07_2026-12-09T13-02", "events.ndjson")).toBe("data/P07_2026-12-09T13-02/events.ndjson");
    expect(safeJoin("data/", "a")).toBe("data/a");
    expect(safeJoin("/abs/data", "a")).toBe("/abs/data/a");
  });

  it.each([
    "..", ".", "../etc", "a/b", "a\\b", "/etc/passwd", "C:\\x", "", ".hidden", "a\0b", "a..b", "%2e%2e", "~", "name with space", "x".repeat(65),
  ])("rejects the segment %j", (seg) => {
    expect(isSafeSegment(seg)).toBe(false);
    expect(() => safeJoin("data", seg)).toThrow(PathSafetyError);
  });

  it("rejects a bad root", () => {
    expect(() => safeJoin("")).toThrow(PathSafetyError);
    expect(() => safeJoin("da\0ta", "a")).toThrow(PathSafetyError);
  });

  it("never lets a result leave the root", () => {
    const out = safeJoin("data", "P07_x", "blocks", "B1_game_alone.json");
    expect(out.startsWith("data/")).toBe(true);
    expect(out.split("/")).not.toContain("..");
  });
});

describe("session folder naming", () => {
  it("formats the stamp and folder", () => {
    expect(formatSessionStamp(new Date(Date.UTC(2026, 11, 9, 13, 2)), "utc")).toBe("2026-12-09T13-02");
    expect(sessionFolderName("P07", "2026-12-09T13-02", DEFAULT_CONFIG)).toBe("P07_2026-12-09T13-02");
    expect(sessionDir(DEFAULT_CONFIG, "P07_2026-12-09T13-02")).toBe("data/P07_2026-12-09T13-02");
  });

  it("rejects bad participant ids and stamps", () => {
    for (const bad of ["P7", "p07", "P007", "07", "../P07", "P07/", ""]) {
      expect(isParticipantId(bad, DEFAULT_CONFIG), bad).toBe(false);
      expect(() => sessionFolderName(bad, "2026-12-09T13-02", DEFAULT_CONFIG)).toThrow(PathSafetyError);
    }
    expect(() => sessionFolderName("P07", "2026-12-09T13:02", DEFAULT_CONFIG)).toThrow(PathSafetyError);
    expect(() => sessionFolderName("P07", "../x", DEFAULT_CONFIG)).toThrow(PathSafetyError);
  });
});

describe("block file names", () => {
  const blocks = blocksForOrderGroup("hap_first");
  it("uses the plan's names for attempt 1 and an _aN suffix for a redo", () => {
    expect(blockFilePrefix("B2", 1)).toBe("B2");
    expect(blockFilePrefix("B2", 2)).toBe("B2_a2");
    expect(blockFileNames(blocks[0]!, 1)).toEqual({ meta: "B1_game_alone.json", beats: "B1_beats.csv", wav: "B1_game_alone.wav" });
    expect(blockFileNames(blocks[1]!, 1)).toEqual({ meta: "B2_clap_alone_hap.json", beats: "B2_beats.csv", wav: "B2_clap_alone_hap.wav" });
    expect(blockFileNames(blocks[4]!, 2)).toEqual({ meta: "B5_a2_combined_aud.json", beats: "B5_a2_beats.csv", wav: "B5_a2_combined_aud.wav" });
  });

  it("never reuses a file name across attempts", () => {
    const names = [1, 2, 3].map((a) => blockFileNames(blocks[3]!, a).wav);
    expect(new Set(names).size).toBe(3);
  });

  it("builds guarded full paths and rejects a bad attempt", () => {
    const root = sessionDir(DEFAULT_CONFIG, "P07_2026-12-09T13-02");
    expect(blockPaths(root, blocks[3]!, 1).wav).toBe("data/P07_2026-12-09T13-02/blocks/B4_combined_hap.wav");
    expect(() => blockFilePrefix("B1", 0)).toThrow(RangeError);
    expect(() => blockFilePrefix("B1", 1.5)).toThrow(RangeError);
  });
});
