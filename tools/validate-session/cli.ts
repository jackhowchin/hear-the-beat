/**
 * `npx tsx tools/validate-session/cli.ts <session folder> [--blocks B2,B4] [--json] [--no-write]`
 * Exit 0: no problems. Exit 1: problems found (named in the output). Exit 2: wrong usage.
 * A full report is also written to `<folder>/derived/validation.json` unless `--no-write`.
 */
import { promises as fsp } from "node:fs";
import path from "node:path";
import { isSegmentId, type SegmentId } from "../../src/shared/ids";
import { formatReport, validateSession } from "./validate";

async function main(argv: string[]): Promise<number> {
  const args = argv.slice(2);
  const flag = (name: string): boolean => args.includes(name);
  const value = (name: string): string | undefined => {
    const i = args.indexOf(name);
    return i >= 0 ? args[i + 1] : undefined;
  };
  const folder = args.find((a, i) => !a.startsWith("--") && args[i - 1] !== "--blocks");
  if (!folder) {
    console.error("usage: validate-session <session folder> [--blocks B2,B4] [--json] [--no-write]");
    return 2;
  }
  let blocks: SegmentId[] | undefined;
  const list = value("--blocks");
  if (list !== undefined) {
    const parts = list.split(",").map((s) => s.trim()).filter(Boolean);
    const bad = parts.filter((p) => !isSegmentId(p));
    if (parts.length === 0 || bad.length > 0) {
      console.error(`--blocks needs segment ids like B2,B4 (bad: ${bad.join(", ") || "empty"})`);
      return 2;
    }
    blocks = parts as SegmentId[];
  }
  const report = await validateSession(path.resolve(folder), { blocks });
  console.log(flag("--json") ? JSON.stringify(report, null, 2) : formatReport(report));
  if (!flag("--no-write")) {
    try {
      const dir = path.join(path.resolve(folder), "derived");
      await fsp.mkdir(dir, { recursive: true });
      await fsp.writeFile(path.join(dir, "validation.json"), JSON.stringify(report, null, 2) + "\n");
    } catch (e) {
      console.error(`could not write derived/validation.json: ${(e as Error).message}`);
    }
  }
  return report.ok ? 0 : 1;
}

main(process.argv).then(
  (code) => process.exit(code),
  (e: unknown) => {
    console.error(e);
    process.exit(1);
  },
);
