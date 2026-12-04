/** Clap detection (the rig's own detector) and the offset of each clap to its nearest beat. Pure. */
import { detectClaps } from "../../src/app/audio/dsp";
import type { AudioDspParams } from "../../src/app/audio/params";
import type { FrameMap } from "./frame-map";

export interface BeatTime {
  k: number;
  /** Seconds on the audio timeline: context time since the WAV's first sample. */
  t: number;
  /** False for the lead-in beats. */
  inAnalysis: boolean;
}

export interface Clap {
  /** Onset and envelope peak, seconds on the audio timeline. */
  t: number;
  peakT: number;
  level: number;
}

export interface ClapOffset extends Clap {
  beatK: number;
  /** Clap onset minus the nearest beat, ms. Negative is early. */
  offsetMs: number;
  /** True when the nearest beat is an analysed beat and the clap is inside the analysed span. */
  inAnalysis: boolean;
}

/** Runs the rig's clap detector on the WAV samples and converts the frames to audio-timeline seconds. */
export function detectBlockClaps(samples: Float32Array, sampleRate: number, map: FrameMap, wavFirstCtxFrame: number, onsetFraction: number, params: AudioDspParams): Clap[] {
  const found = detectClaps({ samples, sampleRate, onsetFraction, params });
  const toSec = (wavIndex: number): number => (map.wavToCtx(wavIndex) - wavFirstCtxFrame) / sampleRate;
  return found.map((c) => ({ t: toSec(c.onset_frame), peakT: toSec(c.peak_frame), level: c.peak_level }));
}

/** The beat nearest to time `t` (ties go to the earlier beat). Null with no beats. */
export function nearestBeat(t: number, beats: readonly BeatTime[]): BeatTime | null {
  let best: BeatTime | null = null;
  let bestD = Infinity;
  for (const b of beats) {
    const d = Math.abs(t - b.t);
    if (d < bestD) {
      best = b;
      bestD = d;
    }
  }
  return best;
}

/**
 * Offset of every clap to its nearest beat, in ms. A clap counts as analysed when it lies between half an interval
 * before the first analysed beat and half an interval after the last beat, so a clap in the lead-in (including the
 * single sync clap of the first practice round) never enters a statistic.
 */
export function clapOffsets(claps: readonly Clap[], beats: readonly BeatTime[], ioiMs: number): ClapOffset[] {
  const analysed = beats.filter((b) => b.inAnalysis);
  const half = ioiMs / 2000;
  const from = analysed.length > 0 ? analysed[0]!.t - half : Infinity;
  const to = beats.length > 0 ? beats[beats.length - 1]!.t + half : -Infinity;
  const out: ClapOffset[] = [];
  for (const c of claps) {
    const b = nearestBeat(c.t, beats);
    if (!b) continue;
    out.push({ ...c, beatK: b.k, offsetMs: (c.t - b.t) * 1000, inAnalysis: c.t >= from && c.t <= to && b.inAnalysis });
  }
  return out;
}
