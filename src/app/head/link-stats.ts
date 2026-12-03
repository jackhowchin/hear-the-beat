/**
 * Rolling frame-rate and face-lost share, and the `LinkStatus` they produce. Pure: times are passed in.
 *
 * The thresholds are `Config.tilt` (`statsWindowFrames`, `faceLostWarnShare`, `noFrameFailMs`). The exported
 * names below are the defaults, for tests and callers that have no config in hand.
 */
import { DEFAULT_CONFIG } from "../../shared/config";
import type { LinkStatus } from "../../shared/ports";

export const STATS_WINDOW_FRAMES = DEFAULT_CONFIG.tilt.statsWindowFrames;
export const FACE_LOST_WARN_SHARE = DEFAULT_CONFIG.tilt.faceLostWarnShare;
export const NO_FRAME_FAIL_MS = DEFAULT_CONFIG.tilt.noFrameFailMs;

/** The two thresholds of the webcam line. */
export interface WebcamLimits {
  noFrameFailMs: number;
  faceLostWarnShare: number;
}

export class FrameStats {
  private readonly times: number[] = [];
  private readonly found: boolean[] = [];

  constructor(private readonly windowFrames = STATS_WINDOW_FRAMES) {}

  add(t_ms: number, faceFound: boolean): void {
    this.times.push(t_ms);
    this.found.push(faceFound);
    if (this.times.length > this.windowFrames) {
      this.times.shift();
      this.found.shift();
    }
  }

  get frames(): number {
    return this.times.length;
  }

  get lastFrameMs(): number | null {
    return this.times.length === 0 ? null : (this.times[this.times.length - 1] ?? null);
  }

  /** Frames per second over the window, or null with fewer than two frames. */
  fps(): number | null {
    const n = this.times.length;
    if (n < 2) return null;
    const span = (this.times[n - 1] ?? 0) - (this.times[0] ?? 0);
    return span > 0 ? ((n - 1) * 1000) / span : null;
  }

  /** Share of the window's frames with no face, 0 to 1. */
  faceLostShare(): number {
    const n = this.found.length;
    if (n === 0) return 0;
    return this.found.filter((f) => !f).length / n;
  }

  reset(): void {
    this.times.length = 0;
    this.found.length = 0;
  }
}

export interface TrackerHealth {
  /** Camera and model are up. */
  ready: boolean;
  /** Reason the camera or model failed, in plain words. Null when nothing failed. */
  failure: string | null;
  /** Frames are being processed (start was called). */
  running: boolean;
  now_ms: number;
}

/** The webcam line on the preflight screen. `minFps` is `validation.headStreamMinRateHz`. */
export function statusFromStats(stats: FrameStats, health: TrackerHealth, minFps: number, limits: WebcamLimits = DEFAULT_CONFIG.tilt): LinkStatus {
  const name = "webcam";
  if (health.failure) return { name, state: "fail", detail: health.failure };
  if (!health.ready) return { name, state: "warn", detail: "camera not started yet" };
  const last = stats.lastFrameMs;
  if (last === null || health.now_ms - last > limits.noFrameFailMs) {
    return { name, state: "fail", detail: "camera is on but no frames are arriving" };
  }
  const fps = stats.fps();
  const share = stats.faceLostShare();
  const fpsText = fps === null ? "fps unknown" : `${fps.toFixed(1)} fps`;
  const lostText = `face lost in ${(share * 100).toFixed(0)}% of recent frames`;
  if (fps !== null && fps < minFps) {
    return { name, state: "warn", detail: `${fpsText}, below ${minFps}; ${lostText}` };
  }
  if (share > limits.faceLostWarnShare) {
    return { name, state: "warn", detail: `${fpsText}; ${lostText}, check the camera framing` };
  }
  return { name, state: "ok", detail: `${fpsText}; ${lostText}` };
}
