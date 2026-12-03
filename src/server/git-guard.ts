/**
 * Refuse to run when participant data is tracked by git. `data/` must stay git-ignored (consent, GDPR); a
 * tracked file there means a participant's data could be committed and pushed. Fails closed on "tracked".
 * When the directory is not inside a git work tree there is nothing to track, so it passes.
 */
import { execFile } from "node:child_process";
import { promisify } from "node:util";

const run = promisify(execFile);

export class DataTrackedError extends Error {
  constructor(readonly files: string[]) {
    super(
      `Refusing to start: git tracks files under the data directory (${files.slice(0, 5).join(", ")}${files.length > 5 ? ", ..." : ""}). ` +
        `Run "git rm -r --cached <data dir>" and make sure it is in .gitignore, then start again.`,
    );
    this.name = "DataTrackedError";
  }
}

export interface GuardResult {
  insideGitRepo: boolean;
  /** Non-fatal observations, to print. */
  warnings: string[];
}

async function git(cwd: string, args: string[]): Promise<{ code: number; stdout: string } | null> {
  try {
    const { stdout } = await run("git", ["-C", cwd, ...args], { maxBuffer: 64 * 1024 * 1024 });
    return { code: 0, stdout };
  } catch (e) {
    const err = e as NodeJS.ErrnoException & { code?: number | string; stdout?: string };
    if (err.code === "ENOENT") return null; // git is not installed
    return { code: typeof err.code === "number" ? err.code : 1, stdout: err.stdout ?? "" };
  }
}

export async function assertDataNotTracked(rootDir: string, dataRootDir: string): Promise<GuardResult> {
  const inside = await git(rootDir, ["rev-parse", "--is-inside-work-tree"]);
  if (inside === null) return { insideGitRepo: false, warnings: ["git is not installed, so the data directory could not be checked for tracking"] };
  if (inside.code !== 0 || inside.stdout.trim() !== "true") return { insideGitRepo: false, warnings: [] };
  const tracked = await git(rootDir, ["ls-files", "-z", "--", dataRootDir]);
  if (tracked === null || tracked.code !== 0) throw new Error("could not ask git which files are tracked; refusing to start");
  const files = tracked.stdout.split("\0").filter((f) => f !== "");
  if (files.length > 0) throw new DataTrackedError(files);
  const warnings: string[] = [];
  const ignored = await git(rootDir, ["check-ignore", "-q", "--", `${dataRootDir.replace(/\/+$/, "")}/probe`]);
  if (ignored && ignored.code !== 0) warnings.push(`${dataRootDir} is not git-ignored; add it to .gitignore before recording participants`);
  return { insideGitRepo: true, warnings };
}
