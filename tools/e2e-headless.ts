/**
 * Protocol check on the Mac with no phone: the dev hub, the real tab-side `TabHapticPort`, and the Swift
 * protocol code (`ios/Headless`, a simulated engine behind the app's own HapticClient) over real sockets.
 * Prints the event sequence and the start arithmetic. Exit code 0 only when every check holds.
 *
 *   ios/Headless/run.sh            # builds the Swift stand-in, then runs this
 *   npx tsx tools/e2e-headless.ts <path to headless-phone binary>
 */
import { spawn } from "node:child_process";
import { createPerformanceClock } from "../src/app/haptic/perf-clock";
import { TabHapticPort } from "../src/app/haptic/haptic-port";
import { createWebSocketTransport } from "../src/app/haptic/ws-transport";
import { createConfig } from "../src/shared/config";
import type { EventDraft } from "../src/shared/events";
import { buildBeatSchedule } from "../src/shared/schedule";
import { ctxFrame, masterMs } from "../src/shared/time";
import { startDevHub } from "./dev-hub";

const binary = process.argv[2];
if (!binary) {
  console.error("usage: tsx tools/e2e-headless.ts <headless-phone binary>");
  process.exit(2);
}

const PRE_ADVANCE_MS = 12; // exercised on purpose: it must be SUBTRACTED
const LEAD_MS = 1500;
const checks: { name: string; ok: boolean; detail: string }[] = [];
const check = (name: string, ok: boolean, detail = "") => {
  checks.push({ name, ok, detail });
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? "  " + detail : ""}`);
};
const until = async (cond: () => boolean, ms = 5000) => {
  const t0 = Date.now();
  while (!cond()) {
    if (Date.now() - t0 > ms) throw new Error("timed out");
    await new Promise((r) => setTimeout(r, 10));
  }
};

const cfg = createConfig({ haptic: { hapticPreAdvanceMs: PRE_ADVANCE_MS } });
const hub = await startDevHub({ port: 0 });
const clock = createPerformanceClock();
const events: EventDraft[] = [];
const transport = createWebSocketTransport({ url: `ws://127.0.0.1:${hub.port}`, firstMessage: () => ({ type: "log_hello", run: "r1", protocol_version: cfg.network.protocolVersion, first_seq: 0 }) });
const port = new TabHapticPort({ clock, transport, cfg, keepAlive: true });
port.onEvent((e) => events.push(e));
await until(() => transport.isOpen());

const phone = spawn(binary, ["127.0.0.1", String(hub.port), "9"], { stdio: ["ignore", "pipe", "inherit"] });
let phoneOut = "";
phone.stdout.on("data", (d: Buffer) => (phoneOut += d.toString()));
let code = 1;
try {
  await until(() => port.isReady(), 8000);
  const hello = events.find((e) => e.ev === "phone_connected")!;
  check("hello decoded by the tab (TypeScript parse of Swift output)", (hello.d as { client: string }).client === "ios-native", JSON.stringify(hello.d));
  check("arm decoded, phone ready", port.isReady());

  const est = await port.syncClock(cfg.haptic.preBlockSyncProbeCount);
  check("clock sync finished", est.probes_used >= 5, `offset ${est.client_minus_master_ms.toFixed(3)} ms, min RTT ${est.rtt_ms.toFixed(2)} ms`);
  check("sync RTT inside the validator limit", est.rtt_ms <= cfg.validation.hapticSyncRttMaxMs, `${est.rtt_ms.toFixed(2)} ms <= ${cfg.validation.hapticSyncRttMaxMs}`);

  const pre = await port.preflight();
  check("preflight answered", pre.played && pre.engine_running, JSON.stringify(pre));

  const t0 = masterMs(clock.nowMs() + LEAD_MS);
  const beats = buildBeatSchedule(cfg, { T0_master_ms: t0, ctxT0_frame: ctxFrame(0), sampleRate: 48_000, nBeats: cfg.timing.blockLengthMs / cfg.timing.beatIntervalMs }, "pattern_ms");
  const res = await port.startBlock({ segment: "B4", attempt: 1, t0_master_ms: t0, beats });
  check("pattern_ready ok", res.ok, JSON.stringify({ error: res.error, start_at: res.start_at_client_ms }));
  await until(() => events.some((e) => e.ev === "haptic_pattern_started"));
  const started = events.find((e) => e.ev === "haptic_pattern_started")!;
  const d = started.d as { requested_start_ms: number; engine_time_s: number; engine_start_at_s: number; uptime_ms: number };
  check("pattern_started echoes the requested start", d.requested_start_ms === res.start_at_client_ms, `${d.requested_start_ms}`);

  // Units and arithmetic. The phone says: at uptime_ms (ms) I made the call for requested_start_ms. The tab knows
  // T0 minus the pre-advance on its own clock and when it received the report. The two leads must agree to within
  // the network delay: that proves ms (not s) on the wire, the sync offset and the pre-advance sign together.
  const leadPhone = d.requested_start_ms - d.uptime_ms;
  const leadTab = t0 - PRE_ADVANCE_MS - (started.t as number);
  check("phone lead is in milliseconds and agrees with the tab's lead", Math.abs(leadPhone - leadTab) < 25 && leadPhone > 100, `phone ${leadPhone.toFixed(2)} ms vs tab ${leadTab.toFixed(2)} ms`);
  const engineLeadMs = (d.engine_start_at_s - d.engine_time_s) * 1000;
  check("engine start = engine now + lead (seconds)", Math.abs(engineLeadMs - leadPhone) < 0.01, `${engineLeadMs.toFixed(3)} ms`);
  // The pre-advance sign: start_at is EARLIER than T0 on the phone clock by exactly the pre-advance.
  const unadvanced = res.estimate!.client_minus_master_ms + t0;
  check("pre-advance subtracted (phone starts earlier than T0)", Math.abs(unadvanced - res.start_at_client_ms! - PRE_ADVANCE_MS) < 1e-6 && res.start_at_client_ms! < unadvanced);

  const late = await port.startBlock({ segment: "B5", attempt: 1, t0_master_ms: masterMs(clock.nowMs() + 100), beats: beats.slice(0, 4) });
  check("late start refused by the Swift client", !late.ok && late.error === "late", JSON.stringify(late.error));

  await until(() => events.filter((e) => e.ev === "clock_sync").length >= 25);
  const q = port.syncQuality()!;
  check("idle keep-alive probes run (drift fit needs minutes, not checked here)", q.samples_in_window >= 25, `${q.samples_in_window} probes, residual SD ${q.residual_sd_ms.toFixed(3)} ms`);

  console.log("\nEVENTS (tab side, in order):");
  for (const e of events.filter((x) => x.ev !== "clock_sync")) console.log(`  t=${(e.t as number).toFixed(1)} ${e.ev} block=${e.block} ${JSON.stringify(e.d)}`);
  code = checks.every((c) => c.ok) ? 0 : 1;
} catch (err) {
  console.error("e2e failed:", (err as Error).message);
} finally {
  phone.kill();
  port.dispose();
  transport.close();
  clock.dispose();
  await hub.close();
  console.log("\nSWIFT STAND-IN OUTPUT (first lines):\n" + phoneOut.split("\n").filter((l) => !l.startsWith("STATE")).slice(0, 14).join("\n"));
  console.log(`\n${checks.filter((c) => c.ok).length}/${checks.length} checks passed`);
}
process.exit(code);
