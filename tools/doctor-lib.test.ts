import { describe, expect, it } from "vitest";
import {
  checkNodeVersion,
  chromeCandidates,
  compareVersions,
  dataGitVerdict,
  effectivePort,
  extractDataDir,
  extractDefaultPort,
  formatResult,
  lanInstructions,
  missingMediapipe,
  osAdvice,
  parseChromeVersion,
  parseVersion,
  participantIdOf,
  pickLanAddresses,
  portVerdict,
  satisfiesEngine,
  sessionFolders,
  summarize,
  syncedFolderVerdict,
} from "./doctor-lib.mjs";

describe("versions", () => {
  it("parses common forms", () => {
    expect(parseVersion("v24.21.0")).toEqual([24, 21, 0]);
    expect(parseVersion("24")).toEqual([24, 0, 0]);
    expect(parseVersion("nonsense")).toBeNull();
  });
  it("compares", () => {
    expect(compareVersions([24, 0, 0], [24, 0, 0])).toBe(0);
    expect(compareVersions([23, 9, 9], [24, 0, 0])).toBeLessThan(0);
    expect(compareVersions([24, 1, 0], [24, 0, 5])).toBeGreaterThan(0);
  });
  it("checks the engines range", () => {
    expect(satisfiesEngine("v24.0.0", ">=24")).toBe(true);
    expect(satisfiesEngine("v22.12.0", ">=24")).toBe(false);
    expect(satisfiesEngine("v24.1.0", ">=24.2")).toBe(false);
    expect(satisfiesEngine("v24.1.0", "^24")).toBeNull();
  });
  it("gives PASS, FAIL and WARN for Node", () => {
    expect(checkNodeVersion("v24.21.0", ">=24").status).toBe("PASS");
    const bad = checkNodeVersion("v20.1.0", ">=24");
    expect(bad.status).toBe("FAIL");
    expect(bad.fix).toMatch(/nodejs\.org/);
    expect(checkNodeVersion("v24.0.0", "weird").status).toBe("WARN");
  });
});

describe("config reading", () => {
  const src = `interface N { serverHttpPort: number; }\nconst c = { network: { serverHttpPort: 8080, wsPath: "/ws" }, paths: { dataRootDir: "data", } };\ninterface P { dataRootDir: string; }`;
  it("reads the default port, not the interface line", () => {
    expect(extractDefaultPort(src)).toBe(8080);
    expect(extractDefaultPort("serverHttpPort: number;")).toBeNull();
  });
  it("reads the data dir", () => {
    expect(extractDataDir(src)).toBe("data");
    expect(extractDataDir("nothing")).toBeNull();
  });
  it("lets PORT win when valid", () => {
    expect(effectivePort("8091", 8080)).toBe(8091);
    expect(effectivePort(undefined, 8080)).toBe(8080);
    expect(effectivePort("", 8080)).toBe(8080);
    expect(effectivePort("abc", 8080)).toBe(8080);
    expect(effectivePort("70000", 8080)).toBe(8080);
  });
  it("reads the real config file", async () => {
    const { readFileSync } = await import("node:fs");
    const real = readFileSync(new URL("../src/shared/config/index.ts", import.meta.url), "utf8");
    expect(extractDefaultPort(real)).toBe(8080);
    expect(extractDataDir(real)).toBe("data");
  });
});

describe("mediapipe files", () => {
  it("reports missing and empty files", () => {
    expect(missingMediapipe(() => 5_000_000)).toEqual([]);
    expect(missingMediapipe((f) => (f.endsWith(".task") ? -1 : 10))).toEqual(["face_landmarker.task"]);
    expect(missingMediapipe((f) => (f.endsWith(".wasm") ? 0 : 5_000_000))).toEqual(["wasm/vision_wasm_internal.wasm", "wasm/vision_wasm_module_internal.wasm"]);
  });
});

describe("session folders", () => {
  it("keeps only session folders", () => {
    expect(sessionFolders([".DS_Store", "P07_2026-12-09T13-02", "notes.txt", "P01_2026-12-09T09-00"])).toEqual(["P01_2026-12-09T09-00", "P07_2026-12-09T13-02"]);
    expect(participantIdOf("P07_2026-12-09T13-02")).toBe("P07");
    expect(participantIdOf("x")).toBeNull();
  });
});

describe("LAN addresses", () => {
  const ifs = {
    lo0: [{ family: "IPv4", address: "127.0.0.1", internal: true }],
    utun3: [{ family: "IPv4", address: "10.8.0.2", internal: false }],
    en0: [
      { family: "IPv6", address: "fe80::1", internal: false },
      { family: "IPv4", address: "192.168.1.20", internal: false },
    ],
    en5: [{ family: "IPv4", address: "169.254.3.4", internal: false }],
    "Wi-Fi": [{ family: 4, address: "10.0.0.5", internal: false }],
  };
  it("drops loopback and IPv6, ranks Wi-Fi first, link-local last", () => {
    const out = pickLanAddresses(ifs);
    expect(out.map((o) => o.address)).toEqual(["192.168.1.20", "10.0.0.5", "10.8.0.2", "169.254.3.4"]);
    expect(out[2]?.virtual).toBe(true);
    expect(out[3]?.linkLocal).toBe(true);
  });
  it("copes with nothing", () => {
    expect(pickLanAddresses({})).toEqual([]);
  });
  it("builds the instructions", () => {
    expect(lanInstructions("192.168.1.20", 8080)).toEqual({ operatorUrl: "http://192.168.1.20:8080/operator.html", phoneAddress: "192.168.1.20", phonePort: 8080 });
  });
});

describe("Chrome", () => {
  it("lists paths per platform", () => {
    expect(chromeCandidates("darwin", { HOME: "/Users/a" })[0]).toBe("/Applications/Google Chrome.app/Contents/MacOS/Google Chrome");
    expect(chromeCandidates("win32", { PROGRAMFILES: "C:\\Program Files", LOCALAPPDATA: "C:\\Users\\a\\AppData\\Local" })).toEqual([
      "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
      "C:\\Users\\a\\AppData\\Local\\Google\\Chrome\\Application\\chrome.exe",
    ]);
    expect(chromeCandidates("linux")).toContain("/usr/bin/google-chrome");
  });
  it("parses versions", () => {
    expect(parseChromeVersion("Google Chrome 131.0.6778.205 ")).toBe("131.0.6778.205");
    expect(parseChromeVersion("    version    REG_SZ    130.0.6723.92")).toBe("130.0.6723.92");
    expect(parseChromeVersion("")).toBeNull();
  });
});

describe("verdicts", () => {
  it("data git verdicts, including no git and no repo", () => {
    expect(dataGitVerdict({ gitInstalled: false, insideWorkTree: false, trackedCount: 0, ignored: null }).status).toBe("PASS");
    expect(dataGitVerdict({ gitInstalled: true, insideWorkTree: false, trackedCount: 0, ignored: null }).status).toBe("PASS");
    expect(dataGitVerdict({ gitInstalled: true, insideWorkTree: true, trackedCount: 2, ignored: true }).status).toBe("FAIL");
    expect(dataGitVerdict({ gitInstalled: true, insideWorkTree: true, trackedCount: 0, ignored: false }).status).toBe("WARN");
    expect(dataGitVerdict({ gitInstalled: true, insideWorkTree: true, trackedCount: 0, ignored: true }).status).toBe("PASS");
  });
  it("port verdicts", () => {
    expect(portVerdict(8080, { free: true }).status).toBe("PASS");
    expect(portVerdict(8080, { free: false, looksLikeRig: true }).status).toBe("WARN");
    const f = portVerdict(8080, { free: false, error: "EADDRINUSE", holder: 'the program "node"' });
    expect(f.status).toBe("FAIL");
    expect(f.fix).toContain("node");
  });
  it("advice differs per OS and mentions the Windows firewall and caffeinate", () => {
    expect(osAdvice("darwin").join(" ")).toContain("caffeinate");
    expect(osAdvice("win32").join(" ")).toMatch(/Firewall/);
    expect(osAdvice("win32").join(" ")).toMatch(/NOT verified/);
  });
  it("formats and summarizes", () => {
    const r = [
      { status: "PASS", name: "a", message: "ok" },
      { status: "WARN", name: "b", message: "hm", fix: "do x" },
      { status: "FAIL", name: "c", message: "bad", fix: "do y" },
    ] as const;
    expect(formatResult(r[1])).toBe("WARN  b: hm\n      fix: do x");
    expect(formatResult(r[0])).toBe("PASS  a: ok");
    expect(summarize([...r])).toEqual({ pass: 1, warn: 1, fail: 1, exitCode: 1 });
    expect(summarize([r[0], r[1]]).exitCode).toBe(0);
  });
});

describe("syncedFolderVerdict", () => {
  it("warns for cloud folders and for Desktop or Documents, passes elsewhere", () => {
    expect(syncedFolderVerdict("/Users/a/Library/Mobile Documents/com~apple~CloudDocs/x", "/Users/a").status).toBe("WARN");
    expect(syncedFolderVerdict("C:\\Users\\a\\OneDrive - KTH\\Documents\\rig", "C:\\Users\\a").status).toBe("WARN");
    expect(syncedFolderVerdict("/Users/a/Dropbox/rig", "/Users/a").status).toBe("WARN");
    expect(syncedFolderVerdict("/Users/a/Desktop/rig", "/Users/a").status).toBe("WARN");
    expect(syncedFolderVerdict("/Users/a/hear-the-beat", "/Users/a").status).toBe("PASS");
    expect(syncedFolderVerdict("C:\\hear-the-beat", "C:\\Users\\a").status).toBe("PASS");
  });
});
