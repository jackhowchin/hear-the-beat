/** TEST SUPPORT: a small config (short blocks, 8 kHz audio, fast timers) shared by the tests and the child server. */
import { createConfig, type Config } from "../../shared/config";

export const TEST_SAMPLE_RATE = 8000;
export const TEST_CFG: Config = createConfig({
  timing: { blockLengthMs: 3000, recordTailMs: 1000, leadInBeats: 1, cueOnlyBeats: 8, practiceLengthMs: 3000, t0LeadMs: 2000 },
  audio: { micChunkFrames: 800 },
  logging: { flushIntervalMs: 15, resendAfterMs: 250 },
  validation: { wavLengthToleranceMs: 100 },
});
