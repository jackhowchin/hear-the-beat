/** Simple clap peak detector with a refractory period. Pure: samples in, clap frames out. */
import { highpassCoeffs, filtfilt } from "./biquad";
import { rectifiedEnvelope, median } from "./envelope";
import { onsetBeforePeak } from "./onset";
import { msToSamples, type AudioDspParams } from "../params";

export interface ClapDetection {
  /** Index of the clap's envelope peak, offset by `firstFrame`: a ctx frame when `firstFrame` is the WAV anchor. */
  peak_frame: number;
  /** First sample where the envelope crosses `onsetFraction` of this clap's peak, same offset. */
  onset_frame: number;
  peak_level: number;
}

export interface ClapDetectorInput {
  samples: ArrayLike<number>;
  sampleRate: number;
  /** Frame number of samples[0] (the WAV anchor), added to every returned frame. 0 for a bare array. */
  firstFrame?: number;
  /** Fraction of peak that defines the onset (`Config.audio.calibrationOnsetFraction`). */
  onsetFraction: number;
  params: AudioDspParams;
}

/**
 * High-pass (zero-phase), rectify and smooth, then walk the envelope: the first sample above
 * max(clapMinPeak, clapThresholdOverFloor * median envelope) opens a clap, whose peak is the maximum of the next
 * `clapPeakSearchMs`; no further clap is accepted until `clapRefractoryMs` after that clap's onset.
 */
export function detectClaps(input: ClapDetectorInput): ClapDetection[] {
  const { samples, sampleRate, params } = input;
  const offset = input.firstFrame ?? 0;
  if (samples.length === 0) return [];
  const hp = filtfilt(samples, highpassCoeffs(params.clapHighpassHz, sampleRate));
  const env = rectifiedEnvelope(hp, msToSamples(params.envelopeWindowMs, sampleRate));
  const floor = median(env);
  const threshold = Math.max(params.clapMinPeak, params.clapThresholdOverFloor * floor);
  const searchLen = msToSamples(params.clapPeakSearchMs, sampleRate);
  const lookback = msToSamples(params.clapOnsetLookbackMs, sampleRate);
  const refractory = msToSamples(params.clapRefractoryMs, sampleRate);
  const out: ClapDetection[] = [];
  let i = 0;
  while (i < env.length) {
    if (env[i] < threshold) {
      i++;
      continue;
    }
    const end = Math.min(env.length, i + searchLen);
    let peakIndex = i;
    for (let j = i; j < end; j++) if (env[j] > env[peakIndex]) peakIndex = j;
    const onset = onsetBeforePeak(env, peakIndex, input.onsetFraction, lookback);
    out.push({ peak_frame: offset + peakIndex, onset_frame: offset + onset, peak_level: env[peakIndex] });
    i = Math.max(peakIndex + 1, onset + refractory);
  }
  return out;
}
