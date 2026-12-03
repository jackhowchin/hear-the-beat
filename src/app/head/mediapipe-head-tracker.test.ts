import { afterEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_CONFIG } from "../../shared/config";
import { masterMs } from "../../shared/time";
import { MediaPipeHeadTracker } from "./mediapipe-head-tracker";

/**
 * The browser half cannot run here (no camera, no model), so these tests replace its `doInit` and look only at the
 * order of things: the session shell calls `calibrateNeutral()` in setup, long before the first game block's
 * `start()`, so calibration itself has to open the camera.
 */
interface Inside {
  doInit: () => Promise<void>;
  core: { processFrame(f: { t_ms: ReturnType<typeof masterMs>; frame_t_ms: number; roll_deg: number | null }): void };
}

function setup(doInit: () => Promise<void>) {
  const tracker = new MediaPipeHeadTracker({ video: {} as HTMLVideoElement, keyTarget: new EventTarget(), now: () => 0 });
  const inside = tracker as unknown as Inside;
  inside.doInit = vi.fn(doInit);
  const feedFaceFrames = (n: number, roll: number) => {
    for (let i = 0; i < n; i++) inside.core.processFrame({ t_ms: masterMs(i * 33), frame_t_ms: i * 33, roll_deg: roll });
  };
  return { tracker, inside, feedFaceFrames };
}

afterEach(() => vi.useRealTimers());

describe("MediaPipeHeadTracker.calibrateNeutral", () => {
  it("opens the camera itself, and does not start its wait for a face until the camera is open", async () => {
    vi.useFakeTimers();
    let opened!: () => void;
    const { tracker, inside, feedFaceFrames } = setup(() => new Promise<void>((r) => (opened = r)));
    const p = tracker.calibrateNeutral();
    expect(inside.doInit).toHaveBeenCalledTimes(1);

    // A permission prompt or a slow model load longer than the face window must not use up the face window.
    await vi.advanceTimersByTimeAsync(DEFAULT_CONFIG.tilt.calibrationTimeoutMs * 2);
    opened();
    await vi.advanceTimersByTimeAsync(0);
    feedFaceFrames(DEFAULT_CONFIG.tilt.neutralCalibrationFrames, 6);
    await expect(p).resolves.toEqual({ neutral_deg: 6 });
  });

  it("opens the camera only once across calibrations", async () => {
    const { tracker, inside, feedFaceFrames } = setup(async () => {});
    // Frames fed before the calibration window has opened are dropped, so let the open settle first.
    const settle = () => new Promise<void>((r) => setTimeout(r, 0));
    const first = tracker.calibrateNeutral();
    await settle();
    feedFaceFrames(DEFAULT_CONFIG.tilt.neutralCalibrationFrames, 2);
    await first;
    const second = tracker.calibrateNeutral();
    await settle();
    feedFaceFrames(DEFAULT_CONFIG.tilt.neutralCalibrationFrames, 3);
    await second;
    expect(inside.doInit).toHaveBeenCalledTimes(1);
  });

  it("a second calibrate while the first is still waiting joins it instead of failing with 'already running'", async () => {
    // The shell gives up after its own timeout and the operator presses Calibrate again while the camera is still opening.
    let opened!: () => void;
    const { tracker, inside, feedFaceFrames } = setup(() => new Promise<void>((r) => (opened = r)));
    const settle = () => new Promise<void>((r) => setTimeout(r, 0));
    const first = tracker.calibrateNeutral();
    const retry = tracker.calibrateNeutral();
    expect(inside.doInit).toHaveBeenCalledTimes(1);
    opened();
    await settle();
    feedFaceFrames(DEFAULT_CONFIG.tilt.neutralCalibrationFrames, 4);
    await expect(first).resolves.toEqual({ neutral_deg: 4 });
    await expect(retry).resolves.toEqual({ neutral_deg: 4 });
  });

  it("lets go of a half-opened camera and model when a later step fails, so a retry starts clean", async () => {
    const stop = vi.fn();
    const close = vi.fn();
    const { tracker, inside } = setup(async () => {});
    // Restore the real doInit's cleanup path: it must release whatever it had already opened before rethrowing.
    const state = tracker as unknown as { stream: unknown; landmarker: unknown; video: { srcObject: unknown } };
    inside.doInit = vi.fn(async () => {
      state.landmarker = { close };
      state.stream = { getTracks: () => [{ stop }] };
      throw new DOMException("Permission denied", "NotAllowedError");
    });
    await expect(tracker.calibrateNeutral()).rejects.toThrow(/camera permission denied/);
    expect(stop).toHaveBeenCalledTimes(1);
    expect(close).toHaveBeenCalledTimes(1);
    expect(state.stream).toBeNull();
    expect(state.landmarker).toBeNull();
  });

  it("says why the camera did not open, instead of waiting for a face that cannot come", async () => {
    const { tracker } = setup(() => Promise.reject(new DOMException("Permission denied", "NotAllowedError")));
    await expect(tracker.calibrateNeutral()).rejects.toThrow(/camera permission denied/);
    expect(tracker.status()).toMatchObject({ name: "webcam", state: "fail" });
    expect(tracker.status().detail).toMatch(/camera permission denied/);
  });
});
