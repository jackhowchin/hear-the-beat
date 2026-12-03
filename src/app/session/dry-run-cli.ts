/**
 * Runs the scripted fake session and writes its session folder, so the validator can be pointed at it:
 *
 *   npx tsx src/app/session/dry-run-cli.ts [out dir] [participant number]
 *   npx tsx tools/validate-session/cli.ts <printed folder> --no-write
 *
 * Virtual time and fakes, so it takes a moment. The folder is dev output: put it outside the repo (the default
 * is the system temp directory) and never mix it with participant data.
 */
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runDryRun, segmentList } from "./dry-run";
import { writeSessionFolder } from "./dry-run-folder";

const out = process.argv[2] ?? join(tmpdir(), "hear-the-beat-dry-run");
const no = Number(process.argv[3] ?? 7);
const { rig, started, conductor } = await runDryRun({ participantNo: no });
const id = `P${String(no).padStart(2, "0")}`;
const dir = writeSessionFolder(rig, out, `${id}_2026-12-09T13-02`);
console.log(`dry run finished (${conductor.snapshot().state}): ${segmentList(started).join(" ")}`);
console.log(`${rig.logger.events.length} events, ${rig.logger.chunks.length} audio chunks, ${rig.logger.docs.length} documents`);
console.log(`folder: ${dir}`);
console.log(`validate: npx tsx tools/validate-session/cli.ts ${dir} --no-write`);
