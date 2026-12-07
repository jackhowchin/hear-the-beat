// `npm run pack`: build a clean zip of this folder to hand to teammates, at dist-share/hear-the-beat-<date>.zip.
//
// 1. Copies an allowlist of top-level items into dist-share/stage/hear-the-beat/, leaving out data/, .git,
//    node_modules, recordings, personal signing files and the like (rules in tools/pack-lib.mjs).
//    public/mediapipe is included on purpose even though git ignores it: the head tracker needs it.
// 2. Post-check on the staged tree. Any excluded item, any Apple team id assignment, the forbidden word, any email
//    address, any file over 50 MB: prints every finding and exits 1 WITHOUT writing a zip.
// 3. Zips it (zip, ditto on macOS, or tar on Windows). If none is found it says so and leaves the staged folder.
// Node standard library only. Never touches data/.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { isExcludedPath, MAX_FILE_BYTES, REQUIRED_FILES, scanTree, TOP_LEVEL_ALLOW, walk, zipName } from "./pack-lib.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const outDir = path.join(root, "dist-share");
const stageParent = path.join(outDir, "stage");
const stageDir = path.join(stageParent, "hear-the-beat");
const zipPath = path.join(outDir, zipName(new Date()));

const fail = (msg) => {
  console.error(`\nPACK FAILED: ${msg}`);
  process.exit(1);
};
const have = (cmd, args) => {
  try {
    execFileSync(cmd, args, { stdio: "ignore", timeout: 5000 });
    return true;
  } catch {
    return false;
  }
};

// 0. required files exist in the source folder
const missing = REQUIRED_FILES.filter((f) => !fs.existsSync(path.join(root, f)));
if (missing.length) {
  fail(`these files are needed in the hand-out but are missing in the source folder:\n  ${missing.join("\n  ")}\n(public/mediapipe comes from \`npm run setup\`.)`);
}

// 1. stage
fs.rmSync(stageParent, { recursive: true, force: true });
fs.mkdirSync(stageDir, { recursive: true });
let skipped = 0;
for (const item of TOP_LEVEL_ALLOW) {
  const src = path.join(root, item);
  if (!fs.existsSync(src)) continue;
  const st = fs.lstatSync(src);
  if (st.isDirectory()) {
    for (const { rel, symlink } of walk(src)) {
      const relRoot = `${item}/${rel}`;
      if (symlink || isExcludedPath(relRoot)) {
        skipped++;
        continue;
      }
      const dest = path.join(stageDir, ...relRoot.split("/"));
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.copyFileSync(path.join(root, ...relRoot.split("/")), dest);
    }
  } else if (st.isFile() && !isExcludedPath(item)) {
    fs.copyFileSync(src, path.join(stageDir, item));
  }
}
console.log(`staged ${stageDir} (${skipped} excluded files left out)`);

// 2. post-check
const scan = scanTree(stageDir);
if (scan.findings.length) {
  console.error(`\nPOST-CHECK FAILED: ${scan.findings.length} finding(s). No zip was written.`);
  for (const f of scan.findings) console.error(`  [${f.kind}] ${f.file}: ${f.detail}`);
  fs.rmSync(stageParent, { recursive: true, force: true });
  console.error("The staged copy was deleted. Fix the source files named above (or the exclusion rules in tools/pack-lib.mjs) and run again.");
  process.exit(1);
}
console.log(`post-check: PASS (no excluded item, no team id, no forbidden word, no email address, no file over ${MAX_FILE_BYTES / 1024 / 1024} MB)`);

// 3. zip
fs.rmSync(zipPath, { force: true });
let how = null;
if (have("zip", ["-v"])) {
  execFileSync("zip", ["-r", "-X", "-q", zipPath, "hear-the-beat"], { cwd: stageParent, stdio: "inherit" });
  how = "zip";
} else if (process.platform === "darwin" && have("ditto", ["-h"])) {
  execFileSync("ditto", ["-c", "-k", "--norsrc", "--keepParent", stageDir, zipPath], { stdio: "inherit" });
  how = "ditto";
} else if (process.platform === "win32" && have("tar", ["--version"])) {
  execFileSync("tar", ["-a", "-c", "-f", zipPath, "hear-the-beat"], { cwd: stageParent, stdio: "inherit" });
  how = "tar";
}
if (!how || !fs.existsSync(zipPath)) {
  console.error(`\nNo zip tool found (tried zip, ditto, tar). The clean, checked folder is here: ${stageDir}`);
  console.error("Compress that folder by hand (right-click, Compress or Send to > Compressed folder) and hand out the result.");
  process.exit(1);
}
fs.rmSync(stageParent, { recursive: true, force: true });
const zipBytes = fs.statSync(zipPath).size;
console.log(`\nfiles: ${scan.fileCount}`);
console.log(`size of the files: ${(scan.totalBytes / 1e6).toFixed(1)} MB, zip: ${(zipBytes / 1e6).toFixed(1)} MB (made with ${how})`);
console.log(`zip: ${zipPath}`);
console.log("Unzipping gives one folder, hear-the-beat/. Hand over the zip through a private channel, never a public link.");
