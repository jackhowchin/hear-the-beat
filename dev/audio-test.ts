// Test page for lane M2: devices, live level, click schedule, claps (S3), long recording and click-only calibration (S5).
// Not part of the participant app. This page plays the session shell's part (picks T0, computes ctxT0_frame once).
import { DEFAULT_CONFIG } from "../src/shared/config";
import { blocksForOrderGroup, calibrationSpec, type BlockSpec } from "../src/shared/blocks";
import type { SegmentId } from "../src/shared/ids";
import { buildBeatSchedule } from "../src/shared/schedule";
import { masterMsToCtxFrame, pickT0 } from "../src/shared/time";
import { decodePcmChunk, encodePcmChunk, isContiguous, type PcmChunk, type PcmChunkHeader } from "../src/shared/protocols/pcm";
import { WebAudioPort, createBrowserClock, runCalibration, chunksToRecording, detectClaps, DEFAULT_AUDIO_DSP_PARAMS } from "../src/app/audio";
import { encodeWavPcm16 } from "../src/app/audio/wav-encode";
import { recordingLengthMs } from "../src/app/audio/recording-window";

const $ = <T extends HTMLElement>(id: string): T => {
  const el = document.getElementById(id);
  if (!el) throw new Error(`missing #${id}`);
  return el as T;
};

const cfg = DEFAULT_CONFIG;
const clock = createBrowserClock();
const port = new WebAudioPort({ clock, cfg });
const sleep = (ms: number) => new Promise<void>((r) => window.setTimeout(r, Math.max(0, ms)));

/** Stands in for the logger: takes every chunk as a wire frame, checks it round trips and stays contiguous. */
class PageLoggerSink {
  chunks: PcmChunk[] = [];
  bytes = 0;
  violations = 0;
  events: Record<string, number> = {};
  private prev: PcmChunkHeader | null = null;
  reset(): void {
    this.chunks = [];
    this.bytes = 0;
    this.violations = 0;
    this.prev = null;
    this.events = {};
  }
  sendChunk(c: PcmChunk): void {
    const wire = encodePcmChunk(c);
    this.bytes += wire.length;
    const back = decodePcmChunk(wire);
    if (this.prev && !isContiguous(this.prev, back.header)) this.violations += 1;
    this.prev = back.header;
    this.chunks.push(c);
  }
}
const sink = new PageLoggerSink();
port.onChunk((c) => sink.sendChunk(c));
port.onEvent((d) => {
  const key = `${d.src}.${d.ev}`;
  sink.events[key] = (sink.events[key] ?? 0) + 1;
});

interface Recorded {
  segment: SegmentId;
  samples: Float32Array;
  firstFrame: number;
  sampleRate: number;
  ctxT0: number;
  gaps: { from_frame: number; frames: number }[];
}
let last: Recorded | null = null;
let busy = false;
let stopEarly = false;

/* ---------- devices and status ---------- */

async function fillDevices(): Promise<void> {
  const { inputs, outputs } = await port.listDevices();
  const fill = (sel: HTMLSelectElement, list: { deviceId: string; label: string }[]) => {
    const keep = sel.value;
    sel.innerHTML = "";
    for (const d of list) sel.add(new Option(d.label || d.deviceId, d.deviceId));
    if (keep) sel.value = keep;
  };
  fill($("micSel") as HTMLSelectElement, inputs);
  fill($("outSel") as HTMLSelectElement, outputs);
}

async function enable(): Promise<void> {
  const info = await port.init();
  await fillDevices();
  $("rate").textContent = `${info.sample_rate} Hz (expected ${cfg.audio.expectedSampleRateHz})`;
  $("settings").textContent = JSON.stringify(info.mic_settings);
}

async function applyDevices(): Promise<void> {
  const info = await port.setDevices({ inputDeviceId: ($("micSel") as HTMLSelectElement).value || null, outputDeviceId: ($("outSel") as HTMLSelectElement).value || null });
  $("rate").textContent = `${info.sample_rate} Hz (new AudioContext)`;
  $("settings").textContent = JSON.stringify(info.mic_settings);
}

$("enable").addEventListener("click", () => void enable().catch(report("enable")));
$("micSel").addEventListener("change", () => void applyDevices().catch(report("devices")));
$("outSel").addEventListener("change", () => void applyDevices().catch(report("devices")));

function report(what: string) {
  return (err: unknown) => {
    const msg = err instanceof Error ? err.message : String(err);
    $("status").innerHTML = `<span class="fail">${what} failed: ${msg}</span>`;
    busy = false;
  };
}

let peakHold = -120;
let peakHoldAt = 0;
function tick(): void {
  const st = port.status();
  $("status").innerHTML = `<span class="${st.state}">${st.state.toUpperCase()}</span> ${st.detail}`;
  const s = port.stats();
  $("gaps").textContent = `stream gaps ${s.streamGaps} (${s.streamGapFrames} frames), this recording: gaps ${s.blockGaps}, start shortfall ${s.blockStartShortfallFrames} frames, chunks ${s.chunkCount}; sink violations ${sink.violations}, ${(sink.bytes / 1e6).toFixed(2)} MB`;
  const m = port.mapping();
  if (m) $("mapping").textContent = `ctx_frame ${m.ctx_frame} = master ${m.master_ms.toFixed(2)} ms @ ${m.sample_rate} Hz`;
  const lv = port.micLevel();
  if (lv) {
    const now = performance.now();
    if (lv.peak_dbfs > peakHold || now - peakHoldAt > 1500) {
      peakHold = lv.peak_dbfs;
      peakHoldAt = now;
    }
    const pct = (db: number) => Math.max(0, Math.min(100, ((db + 90) / 90) * 100));
    $("bar").style.width = `${pct(lv.rms_dbfs)}%`;
    $("peak").style.left = `${pct(peakHold)}%`;
    $("meter").classList.toggle("clip", lv.clipping);
    $("levelText").textContent = `rms ${lv.rms_dbfs.toFixed(1)} dBFS, peak ${lv.peak_dbfs.toFixed(1)} dBFS${lv.clipping ? "  CLIPPING" : ""}`;
  }
  $("sink").textContent = Object.entries(sink.events).map(([k, v]) => `${k} ${v}`).join(", ") || "-";
}
window.setInterval(tick, 100);

/* ---------- one block, the way the shell does it ---------- */

async function runBlock(o: { segment: SegmentId; spec: BlockSpec; nBeats: number; playClick: boolean; recordMs: number; waitForTail: boolean }): Promise<Recorded & { rows: ReturnType<typeof buildBeatSchedule> }> {
  const map = port.mapping();
  if (!map) throw new Error("enable audio first (no clock mapping yet)");
  sink.reset();
  stopEarly = false;
  const t0 = pickT0(clock.nowMs(), cfg);
  const ctxT0 = masterMsToCtxFrame(map, t0);
  const rows = o.playClick ? buildBeatSchedule(cfg, { T0_master_ms: t0, ctxT0_frame: ctxT0, sampleRate: map.sample_rate, nBeats: o.nBeats }) : [];
  await port.startBlock({ segment: o.segment, attempt: 1, spec: o.spec, t0_master_ms: t0, ctxT0_frame: ctxT0, beats: rows, play_click: o.playClick });
  const endAt = t0 + o.recordMs + (o.waitForTail ? cfg.timing.recordTailMs : 0);
  while (clock.nowMs() < endAt && !stopEarly) await sleep(100);
  await port.stopBlock();
  const rec = chunksToRecording(sink.chunks);
  const out = { segment: o.segment, samples: rec.samples, firstFrame: rec.firstFrame, sampleRate: map.sample_rate, ctxT0, gaps: rec.gaps, rows };
  last = out;
  $("wavInfo").textContent = `${o.segment}: ${rec.samples.length} frames (${(rec.samples.length / map.sample_rate).toFixed(2)} s) at ${map.sample_rate} Hz, first frame ${rec.firstFrame}`;
  return out;
}

const b1 = blocksForOrderGroup("aud_first")[0];

async function playClicks(n: number): Promise<string> {
  const r = await runBlock({ segment: "CAL", spec: calibrationSpec(), nBeats: n, playClick: true, recordMs: n * cfg.timing.beatIntervalMs, waitForTail: true });
  return `played ${r.rows.length} clicks, IOI ${cfg.timing.beatIntervalMs} ms, first at frame ${r.rows[0].ctx_frame_nominal}`;
}

async function recordClaps(secs: number): Promise<string> {
  const r = await runBlock({ segment: "B1", spec: b1, nBeats: 0, playClick: false, recordMs: secs * 1000, waitForTail: false });
  const claps = detectClaps({ samples: r.samples, sampleRate: r.sampleRate, firstFrame: r.firstFrame, onsetFraction: cfg.audio.calibrationOnsetFraction, params: DEFAULT_AUDIO_DSP_PARAMS });
  const lines = [`recorded ${r.samples.length} frames (${(r.samples.length / r.sampleRate).toFixed(2)} s); gaps ${r.gaps.length}; claps detected ${claps.length}`, "  #   onset (s after T0)   interval (ms)   peak"];
  const iv: number[] = [];
  claps.forEach((c, i) => {
    const t = (c.onset_frame - r.ctxT0) / r.sampleRate;
    const dt = i > 0 ? ((c.onset_frame - claps[i - 1].onset_frame) / r.sampleRate) * 1000 : NaN;
    if (i > 0) iv.push(dt);
    lines.push(`${String(i + 1).padStart(3)}   ${t.toFixed(4).padStart(10)}   ${Number.isNaN(dt) ? "-".padStart(12) : dt.toFixed(1).padStart(12)}   ${c.peak_level.toFixed(3)}`);
  });
  if (iv.length > 1) {
    const mean = iv.reduce((a, b) => a + b, 0) / iv.length;
    const sd = Math.sqrt(iv.reduce((a, b) => a + (b - mean) ** 2, 0) / (iv.length - 1));
    lines.push(`mean interval ${mean.toFixed(1)} ms, SD ${sd.toFixed(1)} ms`);
  }
  $("claps").textContent = lines.join("\n");
  return lines[0];
}

async function longRecord(maxSecs?: number): Promise<string> {
  const full = recordingLengthMs(cfg, b1, 0);
  const ms = maxSecs !== undefined ? maxSecs * 1000 : full;
  const r = await runBlock({ segment: "B1", spec: b1, nBeats: 0, playClick: false, recordMs: ms, waitForTail: maxSecs === undefined });
  const expected = maxSecs === undefined ? Math.round(((full + cfg.timing.recordTailMs) / 1000) * r.sampleRate) : null;
  const s = port.stats();
  const verdict = [
    `chunks ${sink.chunks.length}, frames ${r.samples.length}${expected !== null ? ` (expected ${expected}, ${r.samples.length === expected ? "exact" : `differs by ${r.samples.length - expected}`})` : ""}`,
    `dropped: stream gaps ${s.streamGaps}, recording gaps ${s.blockGaps}, contiguity violations in the sink ${sink.violations}`,
    `first sample at frame ${r.firstFrame} (T0 frame ${r.ctxT0}, shortfall ${s.blockStartShortfallFrames})`,
    s.blockGaps === 0 && sink.violations === 0 && s.blockStartShortfallFrames === 0 ? "PASS: no dropped chunks" : "FAIL: dropped chunks or a late start",
  ];
  $("longInfo").innerHTML = verdict.join("<br>");
  return verdict.join(" | ");
}

async function calibrate(n: number): Promise<string> {
  const res = await runCalibration({ audio: port, haptic: null, clock, cfg, pickT0, onPhase: (t) => ($("calOut").textContent = t) }, { nBeats: n });
  last = { segment: "CAL", samples: res.recording.samples, firstFrame: res.recording.firstFrame, sampleRate: res.recording.sampleRate, ctxT0: res.recording.ctxT0_frame, gaps: res.recording.gaps };
  $("wavInfo").textContent = `CAL: ${res.recording.samples.length} frames at ${res.recording.sampleRate} Hz, first frame ${res.recording.firstFrame}`;
  const c = res.analysis.click!;
  const f = (x: number) => (Number.isFinite(x) ? x.toFixed(2) : "n/a");
  const offs = res.analysis.pulses.map((p) => (p.click_onset_frame === null ? null : ((p.click_onset_frame - p.nominal_frame) / res.recording.sampleRate) * 1000));
  const show = (a: (number | null)[]) => a.map((x) => (x === null ? "miss" : x.toFixed(2))).join(" ");
  const lines = [
    `click pulses found ${c.n} of ${n}`,
    `median offset (round-trip output latency, this context run): ${f(c.median_ms)} ms`,
    `mean ${f(c.mean_ms)} ms, SD ${f(c.sd_ms)} ms`,
    `first pulse minus median: ${f(c.first_pulse_outlier_ms)} ms`,
    `drift (median of last 10 minus first 10): ${f(c.drift_ms)} ms   ${Math.abs(c.drift_ms) <= cfg.audio.calibrationToleranceMs ? "PASS (at most 2 ms)" : "FAIL"}`,
    `first 10 offsets (ms): ${show(offs.slice(0, 10))}`,
    `last 10 offsets (ms):  ${show(offs.slice(-10))}`,
    res.problems.length ? `PROBLEMS: ${res.problems.join("; ")}` : "no problems noticed",
  ];
  $("calOut").textContent = lines.join("\n");
  return lines.join(" | ");
}

function downloadWav(): void {
  if (!last) return;
  const bytes = encodeWavPcm16(last.samples, last.sampleRate);
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([bytes as BlobPart], { type: "audio/wav" }));
  a.download = `audio-test_${last.segment}_first${last.firstFrame}_${last.sampleRate}Hz.wav`;
  a.click();
  URL.revokeObjectURL(a.href);
}

function guarded(label: string, fn: () => Promise<string>) {
  return async () => {
    if (busy) return;
    busy = true;
    try {
      const msg = await fn();
      console.log(`[audio-test] ${label}: ${msg}`);
    } catch (e) {
      report(label)(e);
    } finally {
      busy = false;
    }
  };
}

const num = (id: string) => Number(($(id) as HTMLInputElement).value);
$("playClicks").addEventListener("click", guarded("clicks", () => playClicks(num("clickBeats"))));
$("record").addEventListener("click", guarded("record", () => recordClaps(num("recSecs"))));
$("long").addEventListener("click", guarded("long", () => longRecord()));
$("longStop").addEventListener("click", () => (stopEarly = true));
$("cal").addEventListener("click", guarded("calibration", () => calibrate(num("calBeats"))));
$("wav").addEventListener("click", downloadWav);

// A handle for scripted runs (the headless check drives the page through this).
(window as unknown as { audioTest: unknown }).audioTest = {
  enable,
  playClicks,
  recordClaps,
  longRecord,
  calibrate,
  stats: () => ({ ...port.stats(), sinkChunks: sink.chunks.length, sinkViolations: sink.violations, events: { ...sink.events } }),
  status: () => port.status(),
  info: () => ({ mapping: port.mapping(), level: port.micLevel() }),
  chunkHeaders: () => sink.chunks.map((c) => c.header),
  lastInfo: () => (last ? { segment: last.segment, frames: last.samples.length, firstFrame: last.firstFrame, sampleRate: last.sampleRate, ctxT0: last.ctxT0, gaps: last.gaps } : null),
};
