/**
 * The audio DSP tunables live in `Config.audio.dsp` (`src/shared/config`), so they are written to `session.json`
 * with every other constant. This file only names the type the pure functions take and reads the values from a
 * config: `dspParamsFor(cfg.audio)` is the default, an override is for a test.
 */
import { DEFAULT_CONFIG, type AudioConfig, type AudioDspConfig, type NoiseColour } from "../../shared/config";

export type { NoiseColour };
export type AudioDspParams = AudioDspConfig;

/** The default values, for tests and dev pages that have no `Config` in hand. */
export const DEFAULT_AUDIO_DSP_PARAMS: AudioDspParams = DEFAULT_CONFIG.audio.dsp;

export function dspParamsFor(audio: AudioConfig, overrides: Partial<AudioDspParams> = {}): AudioDspParams {
  return { ...audio.dsp, ...overrides };
}

export const msToSamples = (ms: number, sampleRate: number): number => Math.max(1, Math.round((ms / 1000) * sampleRate));
