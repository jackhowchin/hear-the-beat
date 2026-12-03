/**
 * Click and masking noise: sample generators (pure) and the sample-accurate scheduler.
 *
 * Scheduling rule: the click for beat row r starts at `r.ctx_frame_nominal / sampleRate` of the SAME
 * AudioContext's own clock, via `AudioBufferSourceNode.start(when)`. Master time, `performance.now()` and
 * timers are never read here. All clicks are handed to the audio thread up front (240 short nodes for a block),
 * so main-thread jank from the game and the head tracker cannot move a click.
 */
import type { Config } from "../../shared/config";
import type { BeatRow } from "../../shared/blocks";
import type { AudioDspParams, NoiseColour } from "./params";

/** A click: sine tone, linear attack (abrupt onset), exponential decay to `clickDecayEndDb`, ends on zero. Peak = `clickGain`. */
export function generateClickSamples(cfg: Config, sampleRate: number, params: Pick<AudioDspParams, "clickDecayEndDb">): Float32Array {
  const a = cfg.audio;
  const n = Math.max(2, Math.round((a.clickLengthMs / 1000) * sampleRate));
  const nAttack = Math.min(n - 1, Math.max(1, Math.round((a.clickAttackMs / 1000) * sampleRate)));
  const out = new Float32Array(n);
  for (let i = 0; i < n - 1; i++) {
    const env = i < nAttack ? (i + 1) / nAttack : Math.pow(10, (params.clickDecayEndDb * ((i - nAttack) / (n - 1 - nAttack))) / 20);
    out[i] = a.clickGain * env * Math.sin((2 * Math.PI * a.clickToneHz * i) / sampleRate);
  }
  out[n - 1] = 0;
  return out;
}

function mulberry32(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function rawNoise(colour: NoiseColour, n: number, rand: () => number): Float64Array {
  const out = new Float64Array(n);
  if (colour === "white") {
    for (let i = 0; i < n; i++) out[i] = rand() * 2 - 1;
  } else if (colour === "brown") {
    let last = 0;
    for (let i = 0; i < n; i++) {
      last = (last + 0.02 * (rand() * 2 - 1)) / 1.02;
      out[i] = last;
    }
  } else {
    // Paul Kellet's economy pink filter.
    let b0 = 0, b1 = 0, b2 = 0, b3 = 0, b4 = 0, b5 = 0, b6 = 0;
    for (let i = 0; i < n; i++) {
      const w = rand() * 2 - 1;
      b0 = 0.99886 * b0 + w * 0.0555179;
      b1 = 0.99332 * b1 + w * 0.0750759;
      b2 = 0.969 * b2 + w * 0.153852;
      b3 = 0.8665 * b3 + w * 0.3104856;
      b4 = 0.55 * b4 + w * 0.5329522;
      b5 = -0.7616 * b5 - w * 0.016898;
      out[i] = b0 + b1 + b2 + b3 + b4 + b5 + b6 + w * 0.5362;
      b6 = w * 0.115926;
    }
  }
  return out;
}

/**
 * One seamless loop of masking noise at `Config.audio.maskingNoiseLevelDbfs` (RMS). The seam is closed with an
 * equal-power crossfade of the tail into the head, so looping makes no tick. Deterministic for a given seed.
 */
export function generateMaskingNoise(cfg: Config, sampleRate: number, params: Pick<AudioDspParams, "maskingNoiseColour" | "noiseLoopSeconds" | "noiseLoopCrossfadeMs" | "noiseSeed">): Float32Array {
  const loop = Math.round(params.noiseLoopSeconds * sampleRate);
  const fade = Math.min(Math.round((params.noiseLoopCrossfadeMs / 1000) * sampleRate), loop >> 1);
  const raw = rawNoise(params.maskingNoiseColour, loop + fade, mulberry32(params.noiseSeed));
  const out = new Float64Array(loop);
  for (let i = 0; i < loop; i++) {
    if (i < fade) {
      const ph = (Math.PI / 2) * (i / fade);
      out[i] = raw[i] * Math.sin(ph) + raw[loop + i] * Math.cos(ph);
    } else {
      out[i] = raw[i];
    }
  }
  let sum = 0;
  for (let i = 0; i < loop; i++) sum += out[i] * out[i];
  const rms = Math.sqrt(sum / loop);
  const scale = rms > 0 ? Math.pow(10, cfg.audio.maskingNoiseLevelDbfs / 20) / rms : 0;
  const result = new Float32Array(loop);
  for (let i = 0; i < loop; i++) result[i] = out[i] * scale;
  return result;
}

/* ---------- scheduler (narrow structural types so it runs against a fake context in tests) ---------- */

export interface ClickSourceLike {
  buffer: unknown;
  connect(destination: unknown): unknown;
  start(when?: number): void;
  stop(when?: number): void;
}

export interface ClickContextLike {
  readonly sampleRate: number;
  /** The context's own clock, seconds. The only clock this module reads. */
  readonly currentTime: number;
  createBufferSource(): ClickSourceLike;
}

export interface ScheduledClicks {
  sources: ClickSourceLike[];
  /** `when` passed to `start`, in context seconds, one per scheduled click. */
  whens: number[];
  /** Beat rows whose frame was already in the past at scheduling time; NOT scheduled (the caller aborts the block). */
  late: BeatRow[];
}

/** Start one click per row at exactly `ctx_frame_nominal / sampleRate` context seconds. */
export function scheduleClicks(ctx: ClickContextLike, buffer: unknown, destination: unknown, rows: readonly BeatRow[]): ScheduledClicks {
  const out: ScheduledClicks = { sources: [], whens: [], late: [] };
  const now = ctx.currentTime;
  for (const r of rows) {
    const when = r.ctx_frame_nominal / ctx.sampleRate;
    if (when <= now) {
      out.late.push(r);
      continue;
    }
    const src = ctx.createBufferSource();
    src.buffer = buffer;
    src.connect(destination);
    src.start(when);
    out.sources.push(src);
    out.whens.push(when);
  }
  return out;
}
