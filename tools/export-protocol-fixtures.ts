/**
 * Writes the REAL TypeScript protocol samples (`src/shared/samples/protocols.ts`) and an AHAP pattern built by
 * `buildAhapPattern` to `ios/BeatPulseTests/Fixtures/*.json`. The Swift tests decode and re-encode exactly
 * these files, so the two languages are checked against each other and not against a hand copy.
 *
 *   npx tsx tools/export-protocol-fixtures.ts          # rewrite the fixtures
 *   npx vitest run tools                               # fails when the files on disk are stale
 *
 * One file per message: `client_<type>.json` (phone to tab), `server_<type>.json` (tab to phone), plus
 * `ahap_*.json` and `block_pattern_built.json` from the real builder, and `config_haptic.json` (config values the
 * phone mirrors).
 */
import { mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createConfig, DEFAULT_CONFIG } from "../src/shared/config";
import { buildAhapPattern, buildBeatSchedule } from "../src/shared/schedule";
import { SAMPLE_HAPTIC_CLIENT, SAMPLE_HAPTIC_SERVER } from "../src/shared/samples/protocols";
import { ctxFrame, masterMs } from "../src/shared/time";

export const FIXTURE_DIR = join(dirname(fileURLToPath(import.meta.url)), "..", "ios", "BeatPulseTests", "Fixtures");

/** Beats in the short built pattern (enough to see the 750 ms spacing and a non-zero start). */
const SHORT_BLOCK_BEATS = 12;

export function buildFixtures(): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [type, msg] of Object.entries(SAMPLE_HAPTIC_CLIENT)) out[`client_${type}.json`] = msg;
  for (const [type, msg] of Object.entries(SAMPLE_HAPTIC_SERVER)) out[`server_${type}.json`] = msg;

  const rows = (cfg = createConfig({})) =>
    buildBeatSchedule(cfg, { T0_master_ms: masterMs(10_000), ctxT0_frame: ctxFrame(480_000), sampleRate: 48_000, nBeats: SHORT_BLOCK_BEATS }, "pattern_ms");
  const cfg = createConfig({});
  const ahap = buildAhapPattern(cfg, rows(cfg));
  out["ahap_short.json"] = ahap;
  out["block_pattern_built.json"] = { type: "block_pattern", block: "B4", attempt: 1, ahap, start_at_client_ms: 53_200.5, event_count: ahap.Pattern.length };
  // The default config is the 400 ms continuous pulse (ahap_short.json); the other two shapes stay covered.
  const cont = createConfig({ haptic: { pulseKind: "HapticContinuous", pulseDurationMs: 60 } });
  out["ahap_short_continuous.json"] = buildAhapPattern(cont, rows(cont));
  const transient = createConfig({ haptic: { pulseKind: "HapticTransient" } });
  out["ahap_short_transient.json"] = buildAhapPattern(transient, rows(transient));
  // The few config values the phone has to mirror (it cannot import the TypeScript config); Swift tests compare.
  out["config_haptic.json"] = {
    protocol_version: DEFAULT_CONFIG.network.protocolVersion,
    min_start_lead_ms: DEFAULT_CONFIG.haptic.minStartLeadMs,
    heartbeat_interval_ms: DEFAULT_CONFIG.haptic.heartbeatIntervalMs,
    max_continuous_event_ms: DEFAULT_CONFIG.haptic.maxContinuousEventMs,
    ws_path: DEFAULT_CONFIG.network.wsPath,
    ws_port: DEFAULT_CONFIG.network.wsPort,
  };
  return out;
}

export function writeFixtures(dir: string = FIXTURE_DIR): string[] {
  mkdirSync(dir, { recursive: true });
  const fixtures = buildFixtures();
  for (const f of readdirSync(dir)) if (f.endsWith(".json") && !(f in fixtures)) rmSync(join(dir, f));
  for (const [name, value] of Object.entries(fixtures)) writeFileSync(join(dir, name), JSON.stringify(value, null, 2) + "\n");
  return Object.keys(fixtures);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const names = writeFixtures();
  console.log(`wrote ${names.length} fixtures to ${FIXTURE_DIR}`);
}
