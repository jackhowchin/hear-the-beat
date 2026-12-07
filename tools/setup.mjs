// `npm run setup`: fetch the head tracker files, but only when they are not already in the folder.
// If public/mediapipe already holds the model and the wasm files (for example, they came in the zip), nothing is
// downloaded or copied. Otherwise it runs tools/setup-mediapipe.mjs, which needs the network once.
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { missingMediapipe } from "./doctor-lib.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const mp = path.join(root, "public", "mediapipe");
const sizeOf = (rel) => {
  try {
    return fs.statSync(path.join(mp, ...rel.split("/"))).size;
  } catch {
    return -1;
  }
};

const missing = missingMediapipe(sizeOf);
if (missing.length === 0) {
  console.log("setup: public/mediapipe already has the model and the wasm files, nothing to do.");
  process.exit(0);
}
console.log(`setup: missing or empty in public/mediapipe: ${missing.join(", ")}. Fetching (needs the network once)...`);
const r = spawnSync(process.execPath, [path.join(root, "tools", "setup-mediapipe.mjs")], { stdio: "inherit", cwd: root });
process.exit(r.status ?? 1);
