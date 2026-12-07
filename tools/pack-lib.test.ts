import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { findEmails, findForbiddenWord, findTeamAssignments, isExcludedPath, looksLikeText, MAX_FILE_BYTES, REQUIRED_FILES, scanTree, TOP_LEVEL_ALLOW, zipName } from "./pack-lib.mjs";

// Fixtures are assembled from pieces so this file does not trip the scanners it tests.
const TEAM_KEY = "DEVELOPMENT" + "_TEAM";
const WORD = "hand" + "book";
const at = "@";

describe("isExcludedPath", () => {
  it.each([
    "data/P01_2026-12-09T09-00/session.json",
    "tools/data/x.txt",
    ".git/config",
    "node_modules/three/package.json",
    "dist-share/x.zip",
    "HANDOFF_last_convo.md",
    ".DS_Store",
    "docs/.DS_Store",
    "src/a.wav",
    "docs/clip.WEBM",
    "x/y.mp4",
    "x/y.mov",
    ".env",
    ".env.local",
    "ios/Local.xcconfig",
    "certs/key.pem",
    "ios/BeatPulse.xcodeproj/project.xcworkspace/xcuserdata/a.xcuserdatad/UserInterfaceState.xcuserstate",
    "ios/DerivedData/x",
  ])("excludes %s", (p) => expect(isExcludedPath(p)).toBe(true));

  it.each([
    "src/server/main.ts",
    "public/mediapipe/face_landmarker.task",
    "public/mediapipe/wasm/vision_wasm_internal.wasm",
    "ios/Local.xcconfig.example",
    "ios/Signing.xcconfig",
    "docs/data_formats.md",
    "SETUP.md",
    "tests/config.test.ts",
  ])("keeps %s", (p) => expect(isExcludedPath(p)).toBe(false));

  it("handles Windows separators", () => {
    expect(isExcludedPath("ios\\Local.xcconfig")).toBe(true);
    expect(isExcludedPath("data\\P01\\a.json")).toBe(true);
  });
});

describe("the lists", () => {
  it("never allow-list an excluded top-level item", () => {
    for (const t of TOP_LEVEL_ALLOW) expect(isExcludedPath(t)).toBe(false);
  });
  it("require nothing that is excluded", () => {
    for (const f of REQUIRED_FILES) expect(isExcludedPath(f)).toBe(false);
  });
});

describe("zipName", () => {
  it("uses the local date", () => {
    expect(zipName(new Date(2026, 11, 8, 23, 59))).toBe("hear-the-beat-2026-12-08.zip");
    expect(zipName(new Date(2026, 0, 5))).toBe("hear-the-beat-2026-01-05.zip");
  });
});

describe("scanners", () => {
  it("finds a team id but not the placeholder, empty or variable forms", () => {
    expect(findTeamAssignments(`${TEAM_KEY} = ZZ99QQ11AB`)).toHaveLength(1);
    expect(findTeamAssignments(`\t\t\t${TEAM_KEY} = ZZ99QQ11AB;`)).toHaveLength(1);
    expect(findTeamAssignments(`${TEAM_KEY}="ZZ99QQ11AB"`)).toHaveLength(1);
    expect(findTeamAssignments(`${TEAM_KEY} = ABCDE12345`)).toHaveLength(0);
    expect(findTeamAssignments(`${TEAM_KEY} = ""`)).toHaveLength(0);
    expect(findTeamAssignments(`${TEAM_KEY} = $(OTHER)`)).toHaveLength(0);
    expect(findTeamAssignments(`${TEAM_KEY} is your 10-character Apple Team ID`)).toHaveLength(0);
    expect(findTeamAssignments(`${TEAM_KEY} = ZZ99QQ11ABCD`)).toHaveLength(0);
  });
  it("never returns the id itself", () => {
    expect(findTeamAssignments(`${TEAM_KEY} = ZZ99QQ11AB`).join("")).not.toContain("ZZ99QQ11AB");
  });
  it("finds the forbidden word in any case and inside names", () => {
    expect(findForbiddenWord(`see ${WORD}/README`)).toHaveLength(1);
    expect(findForbiddenWord(`master-${WORD.toUpperCase()}`)).toHaveLength(1);
    expect(findForbiddenWord("nothing here")).toHaveLength(0);
  });
  it("finds emails but not reserved documentation domains", () => {
    expect(findEmails(`write to anna${at}kth.se today`)).toEqual([`anna${at}kth.se`]);
    expect(findEmails(`t${at}example.invalid and a${at}example.com`)).toEqual([]);
    expect(findEmails("@types/node and three@0.187.0")).toEqual([]);
  });
  it("tells text from binary", () => {
    expect(looksLikeText(new TextEncoder().encode("hello"))).toBe(true);
    expect(looksLikeText(new Uint8Array([1, 2, 0, 3]))).toBe(false);
  });
});

describe("scanTree", () => {
  let dir: string;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "pack-scan-"));
  });
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));
  const put = (rel: string, body: string | Buffer): void => {
    const f = path.join(dir, ...rel.split("/"));
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.writeFileSync(f, body);
  };

  it("passes a clean tree and counts files", () => {
    put("src/a.ts", "export const a = 1;\n");
    put("ios/Local.xcconfig.example", `${TEAM_KEY} = ABCDE12345\n`);
    put("public/m.wasm", Buffer.from([0, 1, 2, 0, 0]));
    const r = scanTree(dir);
    expect(r.findings).toEqual([]);
    expect(r.fileCount).toBe(3);
    expect(r.totalBytes).toBeGreaterThan(10);
  });

  it("reports every kind of problem", () => {
    put("data/P01_x/session.json", "{}");
    put("ios/Local.xcconfig", `${TEAM_KEY} = ZZ99QQ11AB\n`);
    put("docs/a.md", `see ${WORD}\n`);
    put("docs/b.md", `mail me${at}kth.se\n`);
    put("x/rec.wav", Buffer.from("RIFF"));
    const kinds = scanTree(dir).findings.map((f) => f.kind);
    expect(kinds).toContain("excluded-item");
    expect(kinds).toContain("team-id");
    expect(kinds).toContain("forbidden-word");
    expect(kinds).toContain("email");
    const text = JSON.stringify(scanTree(dir).findings);
    expect(text).not.toContain("ZZ99QQ11AB");
    expect(text).not.toContain(`me${at}kth.se`);
  });

  it("flags a file over the size limit", () => {
    expect(MAX_FILE_BYTES).toBe(50 * 1024 * 1024);
    const f = path.join(dir, "big.bin");
    const fd = fs.openSync(f, "w");
    fs.ftruncateSync(fd, MAX_FILE_BYTES + 1); // sparse, cheap
    fs.closeSync(fd);
    expect(scanTree(dir).findings.map((x) => x.kind)).toContain("too-large");
  });

  it("flags a symlink", () => {
    put("a.txt", "x");
    fs.symlinkSync(path.join(dir, "a.txt"), path.join(dir, "link.txt"));
    expect(scanTree(dir).findings.map((x) => x.kind)).toContain("symlink");
  });
});

describe("review fixes", () => {
  it("excludes paths whatever their letter case, and key or certificate files", () => {
    for (const p of ["Data/x.json", "Node_Modules/a.js", "x/.ENV", "ios/LOCAL.XCCONFIG", "a/Recordings/x", "k.PEM", "ios/embedded.mobileprovision", "a/b.P12"]) {
      expect(isExcludedPath(p), p).toBe(true);
    }
    expect(isExcludedPath("src/app/main.ts")).toBe(false);
  });

  it("finds a team id in the yaml, single-quoted, conditional-key and project-attribute forms", () => {
    const id = "ZZ" + "9QQ8WW7R";
    for (const line of [`${TEAM_KEY}: ${id}`, `${TEAM_KEY}: '${id}'`, `${TEAM_KEY}[sdk=iphoneos*] = ${id};`, `DevelopmentTeam = ${id};`, `${TEAM_KEY} = "${id}"`]) {
      expect(findTeamAssignments(line).length, line).toBe(1);
    }
    expect(findTeamAssignments(`${TEAM_KEY} =`)).toEqual([]);
    expect(findTeamAssignments(`${TEAM_KEY} = $(inherited)`)).toEqual([]);
  });
});

