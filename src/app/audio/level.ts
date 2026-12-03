/** Mic level for the operator page and the dev page only (never the participant screen). Pure. */
import type { MicLevel } from "../../shared/protocols/operator";
import { masterMs, type MasterMs } from "../../shared/time";

const DB_FLOOR = -120;
const CLIP_LEVEL = 0.999;

const toDb = (lin: number): number => (lin > 0 ? Math.max(DB_FLOOR, 20 * Math.log10(lin)) : DB_FLOOR);

export function levelOf(samples: Float32Array, t: MasterMs = masterMs(0)): MicLevel {
  let peak = 0;
  let sum = 0;
  for (let i = 0; i < samples.length; i++) {
    const a = Math.abs(samples[i]);
    if (a > peak) peak = a;
    sum += samples[i] * samples[i];
  }
  const rms = samples.length > 0 ? Math.sqrt(sum / samples.length) : 0;
  return { t_master_ms: t, peak_dbfs: toDb(peak), rms_dbfs: toDb(rms), clipping: peak >= CLIP_LEVEL };
}
