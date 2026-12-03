/**
 * Time contracts. The rig has two named timelines and one logged mapping between them.
 *
 *  - AUDIO timeline: AudioContext frame numbers (`CtxFrame`). Cue onsets and mic samples (so claps) live here.
 *  - MASTER timeline: `performance.now()` of the single app tab, in ms (`MasterMs`). Game, head, phone and
 *    UI events live here. A page reload resets it, which is why every page load is a new run.
 *  - CLIENT timeline: the phone's own monotonic clock (`ClientMs`), related to master by `ClockSyncEstimate`.
 *
 * The brands exist so a frame count cannot be passed where milliseconds are expected.
 */
import type { Config } from "./config";

export type MasterMs = number & { readonly __timeline: "master" };
export type CtxFrame = number & { readonly __timeline: "audio" };
export type ClientMs = number & { readonly __timeline: "client" };

export const masterMs = (n: number): MasterMs => n as MasterMs;
export const ctxFrame = (n: number): CtxFrame => n as CtxFrame;
export const clientMs = (n: number): ClientMs => n as ClientMs;

/**
 * One sample of the audio-to-master mapping, from `AudioContext.getOutputTimestamp()`
 * (contextTime seconds times sampleRate gives `ctx_frame`, performanceTime gives `master_ms`).
 * Logged as the `clock_audio` event. Between samples the mapping is linear at the nominal `sample_rate`.
 */
export interface ClockMapping {
  ctx_frame: CtxFrame;
  master_ms: MasterMs;
  /** Actual context sample rate, never the expected one. */
  sample_rate: number;
}

export function ctxFrameToMasterMs(m: ClockMapping, frame: CtxFrame): MasterMs {
  return masterMs(m.master_ms + ((frame - m.ctx_frame) / m.sample_rate) * 1000);
}

export function masterMsToCtxFrame(m: ClockMapping, ms: MasterMs): CtxFrame {
  return ctxFrame(Math.round(m.ctx_frame + ((ms - m.master_ms) / 1000) * m.sample_rate));
}

/**
 * Result of the NTP-style ping-pong between the laptop (server) and a haptic client, min-RTT filtered.
 * `client_minus_master_ms` is added to a master time to get the same instant on the client clock.
 */
export interface ClockSyncEstimate {
  client_minus_master_ms: number;
  /** Round-trip time of the probe the estimate was taken from (the minimum seen). */
  rtt_ms: number;
  probes_used: number;
}

export function masterToClientMs(e: ClockSyncEstimate, t: MasterMs): ClientMs {
  return clientMs(t + e.client_minus_master_ms);
}

export function clientToMasterMs(e: ClockSyncEstimate, t: ClientMs): MasterMs {
  return masterMs(t - e.client_minus_master_ms);
}

/**
 * The phone start time for a block, on the phone clock: T0 converted with the sync estimate, MINUS the
 * pre-advance. A motor that fires late (positive pre-advance) is started earlier. The sign is part of the
 * contract; `tests/fake-block.test.ts` and `tests/time-schedule.test.ts` fail if it flips.
 */
export function hapticStartAtClientMs(e: ClockSyncEstimate, t0: MasterMs, preAdvanceMs: number): ClientMs {
  return clientMs(masterToClientMs(e, t0) - preAdvanceMs);
}

/**
 * T0 OWNERSHIP: the session shell (lane M6) is the only code that calls this. It picks T0 for a block as
 * master now plus `t0LeadMs`. Audio, haptic and game convert the given T0 with their own mapping; they never
 * pick one of their own.
 */
export function pickT0(nowMs: MasterMs, cfg: Config): MasterMs {
  return masterMs(nowMs + cfg.timing.t0LeadMs);
}
