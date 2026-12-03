/** The server refuses to start when `data/` is tracked by git. Uses throwaway git repos in the temp directory. */
import { execFileSync, spawn } from "node:child_process";
import { promises as fsp } from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { assertDataNotTracked, DataTrackedError } from "./git-guard";
import { mkTmpRoot } from "./test-support/fixture";

let root: string;
beforeEach(async () => {
  root = await mkTmpRoot("rig-git-");
});
afterEach(async () => {
  await fsp.rm(root, { recursive: true, force: true });
});

const git = (...args: string[]): string => execFileSync("git", ["-C", root, "-c", "user.name=t", "-c", "user.email=t@example.invalid", "-c", "commit.gpgsign=false", ...args], { encoding: "utf8" });
const repoRoot = path.resolve(import.meta.dirname, "../..");

function runMain(rigRoot: string): Promise<{ code: number | null; out: string }> {
  return new Promise((resolve) => {
    const proc = spawn(process.execPath, ["--import", "tsx", path.join(repoRoot, "src/server/main.ts")], {
      cwd: repoRoot,
      env: { ...process.env, RIG_ROOT: rigRoot, PORT: "0", HOST: "127.0.0.1" },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let out = "";
    let result: number | null | undefined;
    proc.stdout.on("data", (d) => {
      out += d;
      if (result === undefined && out.includes("Rig server on port")) {
        result = null; // it started and kept running: stop it, then report
        proc.kill("SIGTERM");
      }
    });
    proc.stderr.on("data", (d) => (out += d));
    // resolve only after the process is gone, so the temp folder can be removed safely
    proc.on("exit", (code) => resolve({ code: result === undefined ? code : result, out }));
  });
}

describe("data directory must not be tracked", () => {
  it("passes when the folder is not a git repo, or data/ is untracked and ignored", async () => {
    expect((await assertDataNotTracked(root, "data")).insideGitRepo).toBe(false);
    git("init", "-q");
    await fsp.writeFile(path.join(root, ".gitignore"), "data/\n");
    await fsp.mkdir(path.join(root, "data"));
    await fsp.writeFile(path.join(root, "data", "x.txt"), "x");
    git("add", ".gitignore");
    git("commit", "-q", "-m", "init");
    const r = await assertDataNotTracked(root, "data");
    expect(r).toEqual({ insideGitRepo: true, warnings: [] });
  });

  it("warns when data/ is not ignored, and throws DataTrackedError when a file under it is tracked", async () => {
    git("init", "-q");
    await fsp.mkdir(path.join(root, "data"));
    expect((await assertDataNotTracked(root, "data")).warnings[0]).toMatch(/not git-ignored/);
    await fsp.writeFile(path.join(root, "data", "P01_x.json"), "{}");
    git("add", "-f", "data/P01_x.json");
    await expect(assertDataNotTracked(root, "data")).rejects.toBeInstanceOf(DataTrackedError);
    git("commit", "-q", "-m", "tracked");
    await expect(assertDataNotTracked(root, "data")).rejects.toThrow(/P01_x\.json/);
  });

  it("npm run session's entry (main.ts) exits 1 with a clear message on a tracked data/, and starts on a clean checkout", async () => {
    git("init", "-q");
    await fsp.writeFile(path.join(root, ".gitignore"), "data/\n");
    await fsp.mkdir(path.join(root, "data"));
    await fsp.writeFile(path.join(root, "data", "keep.txt"), "x");
    git("add", ".gitignore");
    git("add", "-f", "data/keep.txt");
    git("commit", "-q", "-m", "oops");
    const refused = await runMain(root);
    expect(refused.code).toBe(1);
    expect(refused.out).toContain("Refusing to start");
    git("rm", "-q", "--cached", "data/keep.txt");
    git("commit", "-q", "-m", "fix");
    const ok = await runMain(root);
    expect(ok.out).toContain("Rig server on port");
    expect(ok.code).toBeNull();
  }, 60_000);
});
