// Pure helpers for tools/pack.mjs (exclusion rules and the post-check scanners). Node standard library only.
// The only file system use is scanTree, which reads a folder it is given.
import fs from "node:fs";
import path from "node:path";

/** Top-level items of the repo that go into the hand-out. Everything else is left out. */
export const TOP_LEVEL_ALLOW = [
  "src",
  "public",
  "tools",
  "docs",
  "tests",
  "dev",
  "ios",
  ".github",
  ".gitignore",
  "package.json",
  "package-lock.json",
  "tsconfig.json",
  "vite.config.ts",
  "index.html",
  "operator.html",
  "README.md",
  "SETUP.md",
  "HUMAN_GUIDE.md",
  "CLAUDE.md",
];

/** Files that must be in the hand-out or it cannot run (paths relative to the repo root). */
export const REQUIRED_FILES = [
  "package.json",
  "package-lock.json",
  "SETUP.md",
  "HUMAN_GUIDE.md",
  "CLAUDE.md",
  "README.md",
  "index.html",
  "operator.html",
  "src/server/main.ts",
  "tools/doctor.mjs",
  "tools/setup-mediapipe.mjs",
  "public/mediapipe/face_landmarker.task",
  "public/mediapipe/wasm/vision_wasm_internal.wasm",
  "public/mediapipe/wasm/vision_wasm_internal.js",
  "public/mediapipe/wasm/vision_wasm_module_internal.wasm",
  "public/mediapipe/wasm/vision_wasm_module_internal.js",
  "ios/BeatPulse.xcodeproj/project.pbxproj",
  "ios/Signing.xcconfig",
  "ios/Local.xcconfig.example",
];

/** Any path segment with one of these names is left out, at any depth. */
export const EXCLUDED_SEGMENTS = new Set(["data", ".git", "node_modules", "dist-share", "dist", "certs", "xcuserdata", "DerivedData", ".DS_Store", ".vite", "recordings"]);
export const EXCLUDED_EXTENSIONS = [".wav", ".webm", ".mp4", ".mov", ".xcuserstate", ".pem", ".p12", ".p8", ".mobileprovision"];
export const EXCLUDED_FILES = new Set(["HANDOFF_last_convo.md", "ios/Local.xcconfig"]);
const EXCLUDED_SEGMENTS_LC = new Set([...EXCLUDED_SEGMENTS].map((s) => s.toLowerCase()));
const EXCLUDED_FILES_LC = new Set([...EXCLUDED_FILES].map((s) => s.toLowerCase()));
export const MAX_FILE_BYTES = 50 * 1024 * 1024;

/** True when a path relative to the repo root (forward slashes) must not be in the hand-out. */
export function isExcludedPath(relPath) {
  const rel = relPath.replace(/\\/g, "/").replace(/^\.\//, "");
  // Case-insensitive: macOS and Windows file systems treat Data/ and data/ as one folder.
  if (EXCLUDED_FILES_LC.has(rel.toLowerCase())) return true;
  const segments = rel.split("/");
  if (segments.some((s) => EXCLUDED_SEGMENTS_LC.has(s.toLowerCase()))) return true;
  const lower = (segments[segments.length - 1] ?? "").toLowerCase();
  if (lower === ".env" || lower.startsWith(".env.") || lower.endsWith(".env")) return true;
  return EXCLUDED_EXTENSIONS.some((e) => lower.endsWith(e));
}

/** "hear-the-beat-2026-12-08.zip" from a Date (local date). */
export function zipName(date) {
  const p = (n) => String(n).padStart(2, "0");
  return `hear-the-beat-${date.getFullYear()}-${p(date.getMonth() + 1)}-${p(date.getDate())}.zip`;
}

/** The documented placeholder in ios/Local.xcconfig.example is allowed; any other 10 character team id is not. */
export const PLACEHOLDER_TEAM_ID = "ABCDE12345";

/** @returns {string[]} one entry per DEVELOPMENT_TEAM = <10 character id> assignment (the id is not returned). */
export function findTeamAssignments(text) {
  const out = [];
  // Catches DEVELOPMENT_TEAM = X, DEVELOPMENT_TEAM: X, quoted forms, the conditional key DEVELOPMENT_TEAM[sdk=...] = X and DevelopmentTeam = X.
  const re = /DEVELOPMENT_?TEAM(?:\[[^\]\n]*\])?\s*[=:]\s*["']?([A-Za-z0-9]{10})(?![A-Za-z0-9])/gi;
  let m;
  while ((m = re.exec(text)) !== null) {
    if (m[1] !== PLACEHOLDER_TEAM_ID) out.push("DEVELOPMENT_TEAM assignment with a 10 character id");
  }
  return out;
}

// The forbidden word is assembled from two pieces so that this very file does not trip its own scanner.
const FORBIDDEN_WORD = new RegExp(`\\w*${"hand"}${"book"}\\w*`, "gi");

/** Case-insensitive match of the forbidden word (also inside longer words and hyphenated names). Returns the matched words. */
export function findForbiddenWord(text) {
  return text.match(FORBIDDEN_WORD) ?? [];
}

const ALLOWED_EMAIL_DOMAIN = /(^|\.)(example\.(com|org|net)|invalid|localhost|test)$/i;

/** Email addresses in the text, except reserved documentation domains (example.com, *.invalid, ...). */
export function findEmails(text) {
  const found = text.match(/[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/g) ?? [];
  return found.filter((e) => !ALLOWED_EMAIL_DOMAIN.test(e.slice(e.lastIndexOf("@") + 1)));
}

/** True when a buffer looks like text (no NUL byte in the first 8 KB). */
export function looksLikeText(buf) {
  const n = Math.min(buf.length, 8192);
  for (let i = 0; i < n; i++) if (buf[i] === 0) return false;
  return true;
}

/** Every file under `dir` as a path relative to it, forward slashes. Symlinks are listed as such, not followed. */
export function walk(dir, rel = "") {
  const out = [];
  for (const e of fs.readdirSync(path.join(dir, rel), { withFileTypes: true })) {
    const r = rel ? `${rel}/${e.name}` : e.name;
    if (e.isDirectory()) out.push(...walk(dir, r));
    else out.push({ rel: r, symlink: e.isSymbolicLink() });
  }
  return out;
}

/**
 * Post-check of a staged folder. Returns { fileCount, totalBytes, findings } where each finding is
 * { kind, file, detail }. No findings means the tree is clean. Team ids and email addresses are never put in
 * `detail` in full, so the report can be pasted anywhere.
 */
export function scanTree(dir) {
  const findings = [];
  let fileCount = 0;
  let totalBytes = 0;
  for (const { rel, symlink } of walk(dir)) {
    fileCount++;
    if (symlink) {
      findings.push({ kind: "symlink", file: rel, detail: "symbolic links are not allowed in the hand-out" });
      continue;
    }
    if (isExcludedPath(rel)) findings.push({ kind: "excluded-item", file: rel, detail: "this path must not be in the hand-out" });
    const abs = path.join(dir, rel);
    const size = fs.statSync(abs).size;
    totalBytes += size;
    if (size > MAX_FILE_BYTES) findings.push({ kind: "too-large", file: rel, detail: `${(size / 1e6).toFixed(1)} MB is over the 50 MB limit` });
    const buf = fs.readFileSync(abs);
    if (!looksLikeText(buf)) continue;
    const text = buf.toString("utf8");
    for (const d of findTeamAssignments(text)) findings.push({ kind: "team-id", file: rel, detail: d });
    for (const w of findForbiddenWord(text)) findings.push({ kind: "forbidden-word", file: rel, detail: `contains "${w.slice(0, 3)}..." (the word is not allowed in the hand-out)` });
    for (const e of findEmails(text)) findings.push({ kind: "email", file: rel, detail: `email address starting "${e.slice(0, 2)}..."` });
  }
  return { fileCount, totalBytes, findings };
}
