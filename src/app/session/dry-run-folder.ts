/**
 * Writes what a fake session produced into a session folder on disk, in the layout of `src/shared/paths.ts`
 * (the same files the Node server writes), so the validator can be pointed at it. Node only: dev tooling.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { BEAT_CSV_COLUMNS, blocksForOrderGroup, calibrationSpec, cueOnlySpec, practiceForOrderGroup, type BlockSpec } from "../../shared/blocks";
import { FORMS_CSV_COLUMNS } from "../../shared/forms";
import type { CalibrationRecord } from "../../shared/plan";
import { blockFileNames, SESSION_DIRS, SESSION_FILES } from "../../shared/paths";
import type { DocPut } from "../../shared/protocols/logger";
import { HEAD_ROLL_CSV_COLUMNS } from "../../shared/protocols/logger";
import { beatsToCsv } from "../../shared/schedule";
import type { FakeRig } from "./test-rig";

const csvCell = (v: unknown): string => {
  const s = v === null || v === undefined ? "" : String(v);
  return /[",\n]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s;
};

/** A PCM16 WAV file around raw little-endian samples. */
export function wavFile(samples: Uint8Array, sampleRate: number, channels: number): Uint8Array {
  const header = new DataView(new ArrayBuffer(44));
  const text = (o: number, s: string) => [...s].forEach((c, i) => header.setUint8(o + i, c.charCodeAt(0)));
  text(0, "RIFF");
  header.setUint32(4, 36 + samples.byteLength, true);
  text(8, "WAVE");
  text(12, "fmt ");
  header.setUint32(16, 16, true);
  header.setUint16(20, 1, true);
  header.setUint16(22, channels, true);
  header.setUint32(24, sampleRate, true);
  header.setUint32(28, sampleRate * channels * 2, true);
  header.setUint16(32, channels * 2, true);
  header.setUint16(34, 16, true);
  text(36, "data");
  header.setUint32(40, samples.byteLength, true);
  const out = new Uint8Array(44 + samples.byteLength);
  out.set(new Uint8Array(header.buffer), 0);
  out.set(samples, 44);
  return out;
}

const allSpecs = (rig: FakeRig): BlockSpec[] => {
  const specs = new Map<string, BlockSpec>();
  for (const g of ["aud_first", "hap_first"] as const) for (const s of [...practiceForOrderGroup(g), ...blocksForOrderGroup(g)]) specs.set(`${s.id}:${s.modality}`, s);
  for (const s of [cueOnlySpec("aud"), cueOnlySpec("hap"), calibrationSpec()]) specs.set(`${s.id}:${s.modality}`, s);
  void rig;
  return [...specs.values()];
};

/** Write the folder under `root` (created) and return its path. */
export function writeSessionFolder(rig: FakeRig, root: string, folderName: string): string {
  const dir = join(root, folderName);
  mkdirSync(join(dir, SESSION_DIRS.blocks), { recursive: true });
  const docs: DocPut[] = rig.logger.docs;

  const session = [...docs].reverse().find((d) => d.kind === "session_json");
  if (session && session.kind === "session_json") writeFileSync(join(dir, SESSION_FILES.sessionJson), JSON.stringify(session.body, null, 2));
  writeFileSync(join(dir, SESSION_FILES.eventsNdjson), rig.logger.ndjson());
  // calibration.json is written by the audio lane's calibration runner. The dry run has none, so it writes the
  // empty record: no runs yet, no pre-advance applied.
  const calibration: CalibrationRecord = { haptic_pre_advance_ms: 0, haptic_time_scale: 1, runs: [], test_retest_pass: null, cue_only_peaks: { aud: null, hap: null } };
  writeFileSync(join(dir, SESSION_FILES.calibrationJson), JSON.stringify(calibration, null, 2));
  writeFileSync(
    join(dir, SESSION_FILES.headRollCsv),
    [HEAD_ROLL_CSV_COLUMNS.join(","), ...rig.logger.rolls.map((r) => [r.run_id, r.t_ms, r.roll_deg, r.face_found, r.frame_t_ms].map(csvCell).join(","))].join("\n") + "\n",
  );

  const formRows = docs.flatMap((d) => (d.kind === "form_row" ? [d] : []));
  const formLines = formRows.map((d) => {
    const form = d.segment === null ? "end" : "post_block";
    const cells = FORMS_CSV_COLUMNS.map((c) => (c === "segment" ? d.segment : c === "attempt" ? d.attempt : c === "form" ? form : d.answers[c]));
    return cells.map(csvCell).join(",");
  });
  writeFileSync(join(dir, SESSION_FILES.formsCsv), [FORMS_CSV_COLUMNS.join(","), ...formLines].join("\n") + "\n");

  // Block documents: the last meta per (segment, attempt), the beats, and the WAV from the streamed chunks.
  const specs = allSpecs(rig);
  const metas = new Map<string, Extract<DocPut, { kind: "block_meta" }>>();
  for (const d of docs) if (d.kind === "block_meta") metas.set(`${d.segment}#${d.attempt}`, d);
  for (const d of metas.values()) {
    const spec = specs.find((s) => s.id === d.segment && s.modality === d.body.modality);
    if (!spec) continue;
    const names = blockFileNames(spec, d.attempt);
    writeFileSync(join(dir, SESSION_DIRS.blocks, names.meta), JSON.stringify(d.body, null, 2));
    const beats = [...docs].reverse().find((x) => x.kind === "beats" && x.segment === d.segment && x.attempt === d.attempt);
    if (beats && beats.kind === "beats") writeFileSync(join(dir, SESSION_DIRS.blocks, names.beats), beatsToCsv(beats.rows));
    const chunks = rig.logger.chunks.filter((c) => c.header.segment === d.segment && c.header.attempt === d.attempt);
    if (chunks.length > 0) {
      const total = chunks.reduce((n, c) => n + c.payload.byteLength, 0);
      const pcm = new Uint8Array(total);
      let o = 0;
      for (const c of chunks) {
        pcm.set(c.payload, o);
        o += c.payload.byteLength;
      }
      writeFileSync(join(dir, SESSION_DIRS.blocks, names.wav), wavFile(pcm, chunks[0]!.header.sample_rate, chunks[0]!.header.channels));
    }
  }
  void BEAT_CSV_COLUMNS;
  return dir;
}
