// One-time setup for the head tracker: puts the MediaPipe runtime and the face model under public/mediapipe/
// so the page loads them from this machine and works with Wi-Fi off. Needs the network once, for the model.
//
//   node tools/setup-mediapipe.mjs
//
// 1. Copies node_modules/@mediapipe/tasks-vision/wasm to public/mediapipe/wasm (the version pinned in package.json).
// 2. Downloads face_landmarker.task from Google's official model bucket and checks it against the SHA-256
//    pinned below. A mismatch deletes the file and fails.
// The large files are git-ignored (public/mediapipe/), so run this once per machine.
import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync, readdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const outDir = join(root, "public", "mediapipe");

// Official float16 build of the Face Landmarker bundle, version 1 (MediaPipe docs, Face Landmarker guide).
const MODEL_URL = "https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task";
// Pinned on first download (2026-12-02). Change it only on purpose, and re-run the tilt checks if you do.
const MODEL_SHA256 = "64184e229b263107bc2b804c6625db1341ff2bb731874b0bcc2fe6544e0bc9ff";

const sha256 = (buf) => createHash("sha256").update(buf).digest("hex");
const mb = (n) => `${(n / 1e6).toFixed(2)} MB`;

// 1. wasm runtime from the pinned npm package
const pkgDir = join(root, "node_modules", "@mediapipe", "tasks-vision");
if (!existsSync(pkgDir)) {
  console.error("node_modules/@mediapipe/tasks-vision not found: run `npm ci` first.");
  process.exit(1);
}
const installed = JSON.parse(readFileSync(join(pkgDir, "package.json"), "utf8")).version;
const wanted = JSON.parse(readFileSync(join(root, "package.json"), "utf8")).dependencies["@mediapipe/tasks-vision"];
if (installed !== wanted) {
  console.error(`Installed @mediapipe/tasks-vision ${installed} does not match the pinned ${wanted}. Run \`npm ci\`.`);
  process.exit(1);
}
mkdirSync(outDir, { recursive: true });
rmSync(join(outDir, "wasm"), { recursive: true, force: true });
cpSync(join(pkgDir, "wasm"), join(outDir, "wasm"), { recursive: true });
console.log(`wasm: copied tasks-vision ${installed} runtime to public/mediapipe/wasm`);
for (const f of readdirSync(join(outDir, "wasm")).sort()) {
  const p = join(outDir, "wasm", f);
  console.log(`  ${f}  ${mb(statSync(p).size)}  sha256 ${sha256(readFileSync(p)).slice(0, 16)}...`);
}

// 2. face model
const modelPath = join(outDir, "face_landmarker.task");
let bytes = existsSync(modelPath) ? readFileSync(modelPath) : null;
if (bytes && MODEL_SHA256 && sha256(bytes) === MODEL_SHA256) {
  console.log("model: already present and verified, no download needed");
} else {
  console.log(`model: downloading ${MODEL_URL}`);
  const res = await fetch(MODEL_URL);
  if (!res.ok) {
    console.error(`Download failed: HTTP ${res.status}`);
    process.exit(1);
  }
  bytes = Buffer.from(await res.arrayBuffer());
  writeFileSync(modelPath, bytes);
}
const got = sha256(bytes);
console.log(`model: face_landmarker.task  ${mb(bytes.length)}  sha256 ${got}`);
if (!MODEL_SHA256) {
  console.log("No SHA-256 is pinned yet. Paste the value above into MODEL_SHA256 in tools/setup-mediapipe.mjs.");
} else if (got !== MODEL_SHA256) {
  rmSync(modelPath, { force: true });
  console.error(`SHA-256 mismatch: expected ${MODEL_SHA256}. The file was deleted.`);
  process.exit(1);
} else {
  console.log("model: SHA-256 matches the pin");
}
console.log("Done. The page loads everything from /mediapipe/ only.");
