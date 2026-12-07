// Environment check for the rig: `npm run doctor` (or `node tools/doctor.mjs`).
// Prints PASS, WARN or FAIL per check with a one-line fix. Exit code 1 if any check is FAIL.
// Node standard library only. Safe to run while the rig server is running: it only reads, and the one
// thing it creates is an empty data/ folder when that is missing (the server would do the same).
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

// The version check runs before anything is imported, so an old Node prints a clear message instead of a stack trace.
const major = Number(process.versions.node.split(".")[0]);
if (major < 18) {
  console.log(`FAIL  Node.js: v${process.versions.node} is too old. Install Node 24 or newer from https://nodejs.org, open a new terminal, and run this again.`);
  process.exit(1);
}
const lib = await import("./doctor-lib.mjs");

/** @type {import("./doctor-lib.mjs").CheckResult[]} */
const results = [];
const add = (r) => {
  results.push(r);
  console.log(lib.formatResult(r));
};
const section = (title) => console.log(`\n${title}`);
const readJson = (p) => JSON.parse(fs.readFileSync(p, "utf8"));
const fileSize = (p) => {
  try {
    return fs.statSync(p).size;
  } catch {
    return -1;
  }
};
/** Run a command, return trimmed stdout or null. Never throws, never hangs more than 5 s. */
const tryRun = (cmd, args) => {
  try {
    return execFileSync(cmd, args, { encoding: "utf8", timeout: 5000, stdio: ["ignore", "pipe", "ignore"], windowsHide: true }).trim();
  } catch {
    return null;
  }
};

console.log(`Hear the Beat doctor. Folder: ${root}`);
console.log(`Platform: ${process.platform} ${os.arch()}, ${os.type()} ${os.release()}`);

add(lib.syncedFolderVerdict(root, os.homedir()));

// ---- Node and packages
section("Node and packages");
const pkg = readJson(path.join(root, "package.json"));
add(lib.checkNodeVersion(`v${process.versions.node}`, pkg.engines?.node ?? ">=24"));

const nm = path.join(root, "node_modules");
if (!fs.existsSync(nm)) {
  add({ status: "FAIL", name: "node_modules", message: "not found", fix: "Run `npm install` in this folder (needs the network once)." });
} else {
  const must = ["three", "ws", "tsx", "vite", "@mediapipe/tasks-vision"];
  const nice = ["typescript", "vitest"];
  const missing = [];
  const versions = [];
  for (const p of must) {
    const f = path.join(nm, ...p.split("/"), "package.json");
    if (fs.existsSync(f)) versions.push(`${p} ${readJson(f).version}`);
    else missing.push(p);
  }
  if (missing.length) add({ status: "FAIL", name: "packages", message: `missing: ${missing.join(", ")}`, fix: "Run `npm install` in this folder." });
  else add({ status: "PASS", name: "packages", message: versions.join(", ") });
  const missingNice = nice.filter((p) => !fs.existsSync(path.join(nm, p, "package.json")));
  if (missingNice.length) add({ status: "WARN", name: "test tools", message: `missing: ${missingNice.join(", ")} (only needed for npm run check)`, fix: "Run `npm install` without --omit=dev." });
}

// ---- MediaPipe files
section("Head tracker files");
const mp = path.join(root, "public", "mediapipe");
const mpBad = lib.missingMediapipe((f) => fileSize(path.join(mp, ...f.split("/"))));
if (mpBad.length) add({ status: "FAIL", name: "public/mediapipe", message: `missing or empty: ${mpBad.join(", ")}`, fix: "Run `npm run setup` (needs the network once, about 32 MB)." });
else add({ status: "PASS", name: "public/mediapipe", message: `model ${(fileSize(path.join(mp, "face_landmarker.task")) / 1e6).toFixed(1)} MB and 4 wasm files present` });

// ---- Port
section("Server port");
const configSrc = fs.readFileSync(path.join(root, "src", "shared", "config", "index.ts"), "utf8");
const defaultPort = lib.extractDefaultPort(configSrc);
if (defaultPort === null) {
  add({ status: "WARN", name: "port", message: "could not read serverHttpPort from src/shared/config/index.ts, assuming 8080", fix: "Check the file by eye." });
}
const port = lib.effectivePort(process.env.PORT, defaultPort ?? 8080);
if (process.env.PORT) console.log(`      (PORT=${process.env.PORT} is set in this terminal, checking that port)`);

const probePort = (p) =>
  new Promise((resolve) => {
    const srv = net.createServer();
    srv.once("error", (e) => resolve({ free: false, error: e.code ?? String(e.message) }));
    srv.listen({ port: p, host: "0.0.0.0", exclusive: true }, () => srv.close(() => resolve({ free: true })));
  });
const looksLikeRig = async (p) => {
  try {
    const res = await fetch(`http://127.0.0.1:${p}/operator.html`, { signal: AbortSignal.timeout(2500) });
    return res.ok && (await res.text()).includes("Hear the Beat");
  } catch {
    return false;
  }
};
const portProbe = port === 0 ? { free: true } : await probePort(port);
if (!portProbe.free) {
  portProbe.looksLikeRig = await looksLikeRig(port);
  if (!portProbe.looksLikeRig) {
    const who = process.platform === "win32" ? null : tryRun("lsof", ["-nP", `-iTCP:${port}`, "-sTCP:LISTEN", "-Fc"]);
    const cmdName = who?.split("\n").find((l) => l.startsWith("c"))?.slice(1);
    if (cmdName) portProbe.holder = `the program "${cmdName}"`;
  }
}
add(lib.portVerdict(port, portProbe));
// The rig server also starts Vite, which listens on its hot-reload port. Another Vite dev server (npm run dev) holds it.
if (portProbe.free && port !== 0) {
  const vitePort = 24678;
  const hot = await probePort(vitePort);
  if (!hot.free) {
    add({ status: "WARN", name: `port ${vitePort}`, message: "in use, probably by another Vite dev server (`npm run dev`) or another rig server on this computer; the rig still starts but prints a websocket error", fix: "Close the other dev server before a real session." });
  }
}

// ---- data/
section("Participant data folder");
const dataDirName = lib.extractDataDir(configSrc) ?? "data";
const dataDir = path.join(root, dataDirName);
let dataOk = false;
try {
  if (!fs.existsSync(dataDir)) {
    fs.mkdirSync(dataDir, { recursive: true, mode: 0o700 });
    console.log(`      (${dataDirName}/ did not exist and was created empty)`);
  }
  fs.accessSync(dataDir, fs.constants.R_OK | fs.constants.W_OK);
  dataOk = true;
  add({ status: "PASS", name: `${dataDirName}/`, message: "exists and is readable and writable" });
} catch (e) {
  add({ status: "FAIL", name: `${dataDirName}/`, message: `cannot create or write it (${e.code ?? e.message})`, fix: "Make this folder writable, or move the whole rig folder into your home folder (~/hear-the-beat on a Mac, C:\\hear-the-beat on Windows)." });
}

const gitInstalled = tryRun("git", ["--version"]) !== null;
const probe = { gitInstalled, insideWorkTree: false, trackedCount: 0, ignored: null };
if (gitInstalled) {
  probe.insideWorkTree = tryRun("git", ["-C", root, "rev-parse", "--is-inside-work-tree"]) === "true";
  if (probe.insideWorkTree) {
    const tracked = tryRun("git", ["-C", root, "ls-files", "-z", "--", dataDirName]);
    probe.trackedCount = tracked ? tracked.split("\0").filter(Boolean).length : 0;
    try {
      execFileSync("git", ["-C", root, "check-ignore", "-q", "--", `${dataDirName}/probe`], { stdio: "ignore", timeout: 5000 });
      probe.ignored = true;
    } catch {
      probe.ignored = false;
    }
  }
}
add(lib.dataGitVerdict(probe));

if (dataOk) {
  const folders = lib.sessionFolders(fs.readdirSync(dataDir));
  if (folders.length === 0) {
    console.log("INFO  session folders in data/: none yet");
  } else {
    const ids = [...new Set(folders.map(lib.participantIdOf).filter(Boolean))];
    console.log(`INFO  session folders in data/: ${folders.length} (participant ids already used on this computer: ${ids.join(", ")})`);
    console.log("      Never reuse one of these ids for a new participant.");
  }
}

// ---- Network
section("Network (for the operator page and the phone)");
const lan = lib.pickLanAddresses(os.networkInterfaces());
if (lan.length === 0) {
  add({ status: "WARN", name: "LAN address", message: "no network address found (Wi-Fi off?)", fix: "Join the Wi-Fi that the phone and the operator device use, then run this again." });
} else {
  const best = lan.find((a) => !a.virtual && !a.linkLocal) ?? lan[0];
  const ins = lib.lanInstructions(best.address, port || 8080);
  add({ status: "PASS", name: "LAN address", message: `${best.address} (${best.name})` });
  console.log(`      Operator page, open on the OTHER device: ${ins.operatorUrl}`);
  console.log(`      In the phone app type: address ${ins.phoneAddress}, port ${ins.phonePort}`);
  const others = lan.filter((a) => a !== best);
  if (others.length) console.log(`      Other addresses (use one only if the first does not work): ${others.map((a) => `${a.address} (${a.name})`).join(", ")}`);
  if (best.virtual || best.linkLocal) console.log("      Only a virtual or link-local address was found. Check that Wi-Fi is on.");
}
console.log("      The laptop, the operator device and the phone must be on the SAME Wi-Fi network.");

// ---- Chrome
section("Browser");
const candidates = lib.chromeCandidates(process.platform, process.env);
const chromePath = candidates.find((c) => fs.existsSync(c));
if (!chromePath) {
  add({ status: "FAIL", name: "Google Chrome", message: "not found in the usual places", fix: "Install Google Chrome from https://www.google.com/chrome (the study uses Chrome, not Safari, Edge or Firefox)." });
} else {
  let version = null;
  if (process.platform === "win32") {
    version = lib.parseChromeVersion(tryRun("reg", ["query", "HKCU\\Software\\Google\\Chrome\\BLBeacon", "/v", "version"]) ?? "");
  } else {
    version = lib.parseChromeVersion(tryRun(chromePath, ["--version"]) ?? "");
  }
  add({ status: "PASS", name: "Google Chrome", message: `${version ? `version ${version}` : "version unknown"} at ${chromePath}` });
  console.log("      Write the version down and turn off Chrome auto-update between the pilot and the sessions.");
}

// ---- OS advice
section(`Advice for ${process.platform}`);
for (const line of lib.osAdvice(process.platform)) console.log(`  - ${line}`);

// ---- Summary
const s = lib.summarize(results);
console.log(`\nSummary: ${s.pass} PASS, ${s.warn} WARN, ${s.fail} FAIL`);
if (s.fail) console.log("Not ready: fix every FAIL above, then run `npm run doctor` again.");
else console.log(s.warn ? "Ready, with warnings. Read each WARN." : "Ready.");
process.exit(s.exitCode);
