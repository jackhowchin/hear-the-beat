// Pure helpers for tools/doctor.mjs. No file system, no network, no child processes in here, so they can be
// unit tested (tools/doctor-lib.test.ts). Node standard library only.

/** @typedef {"PASS" | "WARN" | "FAIL"} Status */
/** @typedef {{ status: Status, name: string, message: string, fix?: string }} CheckResult */

/** @returns {number[] | null} [major, minor, patch] from "v24.21.0", "24.21" or "24", else null */
export function parseVersion(text) {
  const m = /^v?(\d+)(?:\.(\d+))?(?:\.(\d+))?/.exec(String(text).trim());
  if (!m) return null;
  return [Number(m[1]), Number(m[2] ?? 0), Number(m[3] ?? 0)];
}

/** Compare two [major, minor, patch] triples: negative, zero or positive like a sort comparator. */
export function compareVersions(a, b) {
  for (let i = 0; i < 3; i++) {
    const d = (a[i] ?? 0) - (b[i] ?? 0);
    if (d !== 0) return d;
  }
  return 0;
}

/** Supports the only range this repo uses: ">=24" or ">=24.1". Returns null for a range it does not understand. */
export function satisfiesEngine(version, range) {
  const r = /^>=\s*v?(\d+(?:\.\d+){0,2})$/.exec(String(range).trim());
  const have = parseVersion(version);
  if (!r || !have) return null;
  return compareVersions(have, parseVersion(r[1])) >= 0;
}

/** @returns {CheckResult} */
export function checkNodeVersion(version, enginesRange) {
  const name = "Node.js";
  const ok = satisfiesEngine(version, enginesRange);
  if (ok === null) {
    return { status: "WARN", name, message: `running ${version}; could not read the required range "${enginesRange}"`, fix: "Check package.json engines.node by eye." };
  }
  if (ok) return { status: "PASS", name, message: `${version} (needs ${enginesRange})` };
  return {
    status: "FAIL",
    name,
    message: `${version} is too old (needs ${enginesRange})`,
    fix: "Install Node 24 or newer from https://nodejs.org (the LTS installer), then open a NEW terminal window and run this again.",
  };
}

/** Files the head tracker needs under public/mediapipe, with the smallest believable size in bytes. */
export const MEDIAPIPE_FILES = [
  ["face_landmarker.task", 1_000_000],
  ["wasm/vision_wasm_internal.js", 1],
  ["wasm/vision_wasm_internal.wasm", 1],
  ["wasm/vision_wasm_module_internal.js", 1],
  ["wasm/vision_wasm_module_internal.wasm", 1],
];

/** Which of MEDIAPIPE_FILES are missing or too small. `sizeOf(relativePath)` returns bytes, or -1 when absent. */
export function missingMediapipe(sizeOf) {
  return MEDIAPIPE_FILES.filter(([f, min]) => sizeOf(f) < min).map(([f]) => f);
}

/** Read the default HTTP port from the source of src/shared/config/index.ts without building TypeScript.
 *  The default config has `serverHttpPort: 8080,`; the interface line `serverHttpPort: number;` does not match. */
export function extractDefaultPort(configSource) {
  const m = /\bserverHttpPort:\s*(\d{2,5})\s*,/.exec(configSource);
  return m ? Number(m[1]) : null;
}

/** Same idea for the data directory: `dataRootDir: "data",` in the default config. */
export function extractDataDir(configSource) {
  const m = /\bdataRootDir:\s*"([^"]+)"\s*,/.exec(configSource);
  return m ? m[1] : null;
}

/** The port the server will really use: the PORT environment variable when it is a valid number, else the default. */
export function effectivePort(envPort, defaultPort) {
  if (envPort !== undefined && envPort !== "" && /^\d+$/.test(envPort)) {
    const n = Number(envPort);
    if (n >= 0 && n <= 65535) return n;
  }
  return defaultPort;
}

/** Session folders in data/ look like P07_2026-12-09T13-02. */
export function sessionFolders(entryNames) {
  return entryNames.filter((n) => /^P\d+_/.test(n)).sort();
}

/** "P07_2026-12-09T13-02" -> "P07" */
export function participantIdOf(folderName) {
  const m = /^(P\d+)_/.exec(folderName);
  return m ? m[1] : null;
}

const VIRTUAL_NAME = /^(lo|docker|br-|veth|virbr|vmnet|vboxnet|utun|awdl|llw|bridge|gif|stf|ap\d|vEthernet|VirtualBox|VMware|Hyper-V|Loopback|WSL|tailscale|ztun|zt|tun|tap)/i;
const PREFERRED_NAME = /^(en0|wi-?fi|wlan|wlp|wl)/i;

/**
 * Pick the IPv4 addresses a phone could reach. Input is the result of os.networkInterfaces().
 * Returns objects sorted best first: Wi-Fi like names first, virtual and link-local last.
 * @returns {{ name: string, address: string, virtual: boolean, linkLocal: boolean, preferred: boolean }[]}
 */
export function pickLanAddresses(interfaces) {
  const out = [];
  for (const [name, list] of Object.entries(interfaces ?? {})) {
    for (const a of list ?? []) {
      const family = typeof a.family === "number" ? `IPv${a.family}` : a.family;
      if (family !== "IPv4" || a.internal) continue;
      out.push({
        name,
        address: a.address,
        virtual: VIRTUAL_NAME.test(name),
        linkLocal: a.address.startsWith("169.254."),
        preferred: PREFERRED_NAME.test(name),
      });
    }
  }
  const rank = (x) => (x.linkLocal ? 3 : x.virtual ? 2 : x.preferred ? 0 : 1);
  return out.sort((p, q) => rank(p) - rank(q) || p.name.localeCompare(q.name));
}

/** Candidate Chrome executables per platform. `env` is process.env (Windows paths come from it). */
export function chromeCandidates(platform, env = {}) {
  if (platform === "darwin") {
    return [
      "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
      `${env.HOME ?? ""}/Applications/Google Chrome.app/Contents/MacOS/Google Chrome`,
    ];
  }
  if (platform === "win32") {
    const roots = [env.PROGRAMFILES, env["PROGRAMFILES(X86)"], env.LOCALAPPDATA].filter(Boolean);
    return roots.map((r) => `${r}\\Google\\Chrome\\Application\\chrome.exe`);
  }
  return ["/usr/bin/google-chrome", "/usr/bin/google-chrome-stable", "/opt/google/chrome/chrome", "/usr/bin/chromium", "/usr/bin/chromium-browser", "/snap/bin/chromium"];
}

/** "Google Chrome 131.0.6778.205" or a registry line "version    REG_SZ    131.0.6778.205" -> "131.0.6778.205" */
export function parseChromeVersion(text) {
  const m = /(\d+\.\d+\.\d+\.\d+)/.exec(String(text));
  return m ? m[1] : null;
}

/** Lines of advice that depend on the operating system. These are advice, never PASS or FAIL. */
export function osAdvice(platform) {
  if (platform === "darwin") {
    return [
      "Keep the Mac awake during sessions: run `caffeinate -d` in a second terminal window and leave it running.",
      "The first time Chrome opens the microphone, macOS asks for permission: choose Allow. Later change: System Settings > Privacy & Security > Microphone.",
      "The first time Node starts the server, macOS may ask to accept incoming connections: choose Allow, or the phone cannot connect.",
      "Set the Mic Mode to Standard (menu bar, Mic Mode, while Chrome uses the microphone).",
    ];
  }
  if (platform === "win32") {
    return [
      "Windows is supported but NOT verified. Run the latency calibration (docs/06_guided_setup.md, step 3.6) before trusting any data from a Windows laptop.",
      "Keep the laptop awake: Settings > System > Power > Screen and sleep > set both to Never while plugged in.",
      "The first time Node starts the server, Windows Defender Firewall asks to allow it: tick Private networks and press Allow access, or the phone cannot connect.",
      "Use PowerShell (not Command Prompt). To set the port: $env:PORT = 8091; npm run session",
      "Windows may change the audio sample rate or add sound effects: Settings > System > Sound > the device > Properties, turn Audio enhancements off. The status panel shows the real rate.",
      "Headphones and clap microphone must be the same device (Sound settings), never one of each.",
    ];
  }
  return [
    "This operating system is not a target of the study rig. The rig is built for macOS and (unverified) Windows.",
  ];
}

/** Turn a git probe into a verdict. `probe` is { gitInstalled, insideWorkTree, trackedCount, ignored }. */
export function dataGitVerdict(probe) {
  const name = "data/ not tracked by git";
  if (!probe.gitInstalled) return { status: "PASS", name, message: "git is not installed, so nothing can track data/" };
  if (!probe.insideWorkTree) return { status: "PASS", name, message: "this folder is not a git work tree (normal for a zip), nothing can track data/" };
  if (probe.trackedCount > 0) {
    return {
      status: "FAIL",
      name,
      message: `git tracks ${probe.trackedCount} file(s) under data/: participant data could be committed`,
      fix: "Stop and ask the human. Do not delete anything. The fix is `git rm -r --cached data` plus `data/` in .gitignore, done by the human.",
    };
  }
  if (probe.ignored === false) {
    return { status: "WARN", name, message: "inside a git work tree and data/ is not git-ignored (nothing tracked yet)", fix: "Add the line `data/` to .gitignore before recording participants." };
  }
  return { status: "PASS", name, message: "inside a git work tree, nothing under data/ is tracked and it is git-ignored" };
}

/** Port probe verdict. `probe` is { free, error, looksLikeRig }. */
export function portVerdict(port, probe) {
  const name = `port ${port}`;
  if (probe.free) return { status: "PASS", name, message: "free" };
  if (probe.looksLikeRig) {
    return {
      status: "WARN",
      name,
      message: `in use, and it answers like the rig server (probably a session server already running, which is fine)`,
      fix: `Do not start a second server on this port. To run a second one on the same computer use another port, for example PORT=8091.`,
    };
  }
  return {
    status: "FAIL",
    name,
    message: `in use by something that is not the rig server${probe.error ? ` (${probe.error})` : ""}`,
    fix: probe.holder
      ? `Close ${probe.holder}, or run with another port (PORT=8091 on macOS, $env:PORT = 8091 in PowerShell).`
      : `Find it with \`lsof -i :${port}\` (macOS) or \`netstat -ano | findstr :${port}\` (Windows), close it, or run with another port.`,
  };
}

/** Print form of one result: "PASS  name: message" plus an indented fix line for WARN and FAIL. */
export function formatResult(r) {
  const head = `${r.status.padEnd(4)}  ${r.name}: ${r.message}`;
  return r.fix && r.status !== "PASS" ? `${head}\n      fix: ${r.fix}` : head;
}

/** { pass, warn, fail, exitCode } for a list of results. Any FAIL gives exit code 1. */
export function summarize(results) {
  const count = (s) => results.filter((r) => r.status === s).length;
  const fail = count("FAIL");
  return { pass: count("PASS"), warn: count("WARN"), fail, exitCode: fail > 0 ? 1 : 0 };
}

/** The URLs and the phone entry for one LAN address. */
export function lanInstructions(address, port) {
  return {
    operatorUrl: `http://${address}:${port}/operator.html`,
    phoneAddress: address,
    phonePort: port,
  };
}

/**
 * Warn when the rig folder sits in a place that is often synced to a cloud (iCloud Drive, OneDrive, Dropbox,
 * Google Drive). Recordings of participants must not be uploaded by a sync client.
 * `home` is the user's home folder. Paths are compared case-insensitively with forward slashes.
 */
export function syncedFolderVerdict(rootPath, home = "") {
  const name = "folder location";
  const p = rootPath.replace(/\\/g, "/").toLowerCase();
  const h = home.replace(/\\/g, "/").toLowerCase().replace(/\/+$/, "");
  const sure = /\/(onedrive[^/]*|dropbox|google drive|googledrive|icloud drive|mobile documents|box|box sync)(\/|$)/.test(p);
  if (sure) {
    return { status: "WARN", name, message: "this folder is inside a cloud-synced folder; participant recordings would be uploaded", fix: "Stop and ask the human to move the whole folder out of it, for example to the home folder (~/hear-the-beat or C:\\hear-the-beat), then run again from there." };
  }
  const maybe = h !== "" && (p.startsWith(`${h}/desktop/`) || p.startsWith(`${h}/documents/`));
  if (maybe) {
    return { status: "WARN", name, message: "Desktop and Documents are synced to the cloud on many computers (iCloud Drive, OneDrive)", fix: "Ask the human whether Desktop and Documents sync is on. If it is or they are unsure, move the folder to the home folder (~/hear-the-beat or C:\\hear-the-beat)." };
  }
  return { status: "PASS", name, message: "not in a known cloud-synced location" };
}
