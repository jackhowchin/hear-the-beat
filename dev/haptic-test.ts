/** Dev page for lane M5: drive the phone link from a plain tab. Not part of the rig. Pairs with tools/dev-hub.ts. */
import { beatCountPerBlock, DEFAULT_CONFIG } from "../src/shared/config";
import type { EventDraft } from "../src/shared/events";
import { buildBeatSchedule } from "../src/shared/schedule";
import { ctxFrame, masterMs } from "../src/shared/time";
import { createPerformanceClock, createWebSocketTransport, TabHapticPort, type HapticTransport } from "../src/app/haptic";

const cfg = DEFAULT_CONFIG;
const clock = createPerformanceClock();
const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const urlInput = $<HTMLInputElement>("url");
urlInput.value = `ws://${location.hostname || "127.0.0.1"}:${cfg.network.wsPort}`;

let transport: HapticTransport | null = null;
let port: TabHapticPort | null = null;
let busy = false;
const lastBlock: Record<string, string> = {};
let phoneInfo = "no phone yet";
let t0Shown = "";

function log(line: string, cls = ""): void {
  const el = $("log");
  const div = document.createElement("div");
  if (cls) div.className = cls;
  div.textContent = `${(performance.now() / 1000).toFixed(3)}  ${line}`;
  el.appendChild(div);
  el.scrollTop = el.scrollHeight;
}

function row(label: string, value: string, cls = ""): string {
  return `<tr><td>${label}</td><td class="${cls}">${value}</td></tr>`;
}

function renderState(): void {
  const open = transport?.isOpen() ?? false;
  const st = port?.status();
  const q = port?.syncQuality() ?? null;
  const ps = port?.phoneState();
  $("state").innerHTML =
    row("hub link", open ? "open" : "closed", open ? "ok" : "fail") +
    row("phone link", st ? `${st.state}: ${st.detail}` : "n/a", st?.state ?? "") +
    row("phone", phoneInfo) +
    row("armed / engine", ps ? `${ps.armed ? "armed" : "not armed"} / ${ps.engineRunning ? "engine running" : "engine off"}` : "n/a") +
    row("offset (phone minus tab)", q ? `${q.client_minus_master_ms.toFixed(3)} ms` : "n/a") +
    row("min RTT / median", q ? `${q.rtt_min_ms.toFixed(2)} / ${q.rtt_median_ms.toFixed(2)} ms` : "n/a", q && q.rtt_min_ms > cfg.validation.hapticSyncRttMaxMs ? "fail" : "") +
    row("worst-case offset error", q ? `${q.max_error_ms.toFixed(2)} ms (half the min RTT)` : "n/a") +
    row("drift / probes kept", q ? `${q.drift_ppm === null ? "not fitted yet" : q.drift_ppm.toFixed(1) + " ppm"} / ${q.samples_kept} of ${q.samples_in_window}` : "n/a");
  const rows = Object.entries(lastBlock).map(([k, v]) => row(k, v)).join("");
  $("block").innerHTML = rows || row("none yet", "");
  const ready = !!port?.isReady() && !busy;
  for (const id of ["sync", "preflight", "run"]) $<HTMLButtonElement>(id).disabled = !ready;
  $<HTMLButtonElement>("stop").disabled = !port;
  $<HTMLButtonElement>("connect").disabled = open;
  $<HTMLButtonElement>("disconnect").disabled = !open;
}

function onEvent(e: EventDraft): void {
  const d = e.d as Record<string, unknown>;
  log(`${e.ev} ${JSON.stringify(d)}`, e.ev === "phone_lost" || e.ev === "engine_stopped" ? "fail" : "");
  if (e.ev === "phone_connected") phoneInfo = `${d.model} ${d.os} (app ${d.app_version})`;
  if (e.ev === "haptic_pattern_started") {
    const requested = d.requested_start_ms as number;
    const uptime = d.uptime_ms as number;
    const lead = ((d.engine_start_at_s as number) - (d.engine_time_s as number)) * 1000;
    lastBlock["pattern_started received at (tab)"] = `${(e.t as number).toFixed(1)} ms`;
    lastBlock["requested start (phone clock)"] = `${requested.toFixed(3)} ms`;
    lastBlock["phone uptime at start call"] = `${uptime.toFixed(3)} ms`;
    lastBlock["engine start lead"] = `${lead.toFixed(3)} ms after the call`;
    lastBlock["reported start minus requested"] = `${(uptime + lead - requested).toFixed(3)} ms (rounding, should be about 0)`;
  }
  renderState();
}

async function guarded(label: string, fn: () => Promise<void>): Promise<void> {
  busy = true;
  renderState();
  try {
    await fn();
  } catch (err) {
    log(`${label} failed: ${(err as Error).message}`, "fail");
  } finally {
    busy = false;
    renderState();
  }
}

$("connect").addEventListener("click", () => {
  transport = createWebSocketTransport({ url: urlInput.value, firstMessage: () => ({ type: "log_hello", run: "r1", protocol_version: cfg.network.protocolVersion, first_seq: 0 }) });
  port = new TabHapticPort({ clock, transport, cfg });
  port.onEvent(onEvent);
  transport.onOpen(() => (log("hub link open"), renderState()));
  transport.onClose(() => (log("hub link closed", "fail"), renderState()));
  renderState();
});

$("disconnect").addEventListener("click", () => {
  transport?.close();
  port?.dispose();
  port = null;
  phoneInfo = "no phone yet";
  renderState();
});

$("sync").addEventListener("click", () =>
  guarded("sync", async () => {
    const est = await port!.syncClock(cfg.haptic.preBlockSyncProbeCount);
    log(`sync: offset ${est.client_minus_master_ms.toFixed(3)} ms, RTT ${est.rtt_ms.toFixed(2)} ms, ${est.probes_used} probes kept`, "ok");
  }),
);

$("preflight").addEventListener("click", () =>
  guarded("preflight", async () => {
    log("preflight: sent, expect three pulses on the phone");
    const r = await port!.preflight();
    log(`preflight: played=${r.played} engine_running=${r.engine_running} error=${r.error}`, r.played ? "ok" : "fail");
  }),
);

$("run").addEventListener("click", () =>
  guarded("run", async () => {
    const lead = Number($<HTMLInputElement>("lead").value);
    const beatsN = Number($<HTMLInputElement>("beats").value) || beatCountPerBlock(cfg);
    for (const k of Object.keys(lastBlock)) delete lastBlock[k];
    const est = await port!.syncClock(cfg.haptic.preBlockSyncProbeCount); // 1. sync
    const t0 = masterMs(clock.nowMs() + lead); // 2. T0 (the real shell picks it, same order)
    const beats = buildBeatSchedule(cfg, { T0_master_ms: t0, ctxT0_frame: ctxFrame(0), sampleRate: 48_000, nBeats: beatsN }, "pattern_ms");
    t0Shown = `${t0.toFixed(1)} ms (tab clock)`;
    lastBlock["T0"] = t0Shown;
    lastBlock["sync offset / RTT"] = `${est.client_minus_master_ms.toFixed(3)} ms / ${est.rtt_ms.toFixed(2)} ms`;
    lastBlock["beats"] = `${beats.length} at ${cfg.timing.beatIntervalMs} ms`;
    lastBlock["pre-advance applied"] = `${cfg.haptic.hapticPreAdvanceMs} ms (subtracted)`;
    const res = await port!.startBlock({ segment: "B4", attempt: 1, t0_master_ms: t0, beats });
    if (!res.ok) {
      lastBlock["result"] = `REFUSED: ${res.error}`;
      log(`block refused: ${res.error}`, "fail");
      return;
    }
    lastBlock["result"] = "pattern_ready ok";
    lastBlock["start_at_client_ms sent"] = `${res.start_at_client_ms!.toFixed(3)} ms`;
    lastBlock["estimate used (at T0)"] = `${res.estimate!.client_minus_master_ms.toFixed(3)} ms, RTT ${res.estimate!.rtt_ms.toFixed(2)} ms`;
    log(`block started for T0 ${t0Shown}`, "ok");
  }),
);

$("stop").addEventListener("click", () => {
  port?.stopBlock();
  log("stop_pattern sent");
});

setInterval(renderState, 1000);
renderState();
