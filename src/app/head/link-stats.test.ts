import { describe, expect, it } from "vitest";
import { FACE_LOST_WARN_SHARE, FrameStats, NO_FRAME_FAIL_MS, statusFromStats } from "./link-stats";

const MIN = 25;
const health = (over: Partial<Parameters<typeof statusFromStats>[1]> = {}) => ({ ready: true, failure: null, running: true, now_ms: 2000, ...over });

function filled(fps: number, n: number, faceEvery?: number): FrameStats {
  const s = new FrameStats();
  for (let i = 0; i < n; i++) s.add(1000 + (i * 1000) / fps, faceEvery ? i % faceEvery !== 0 : true);
  return s;
}

describe("FrameStats", () => {
  it("computes fps over its window and the face-lost share", () => {
    const s = filled(30, 31);
    expect(s.fps()).toBeCloseTo(30, 6);
    expect(s.faceLostShare()).toBe(0);
    expect(filled(30, 40, 2).faceLostShare()).toBeCloseTo(0.5, 6);
  });
  it("has no fps with fewer than two frames", () => {
    expect(new FrameStats().fps()).toBeNull();
  });
  it("keeps only the window", () => {
    const s = new FrameStats(5);
    for (let i = 0; i < 20; i++) s.add(i * 10, true);
    expect(s.frames).toBe(5);
  });
});

describe("statusFromStats", () => {
  it("is ok at 30 fps with the face found", () => {
    expect(statusFromStats(filled(30, 40), health({ now_ms: 2300 }), MIN).state).toBe("ok");
  });
  it("warns below the fps floor", () => {
    const st = statusFromStats(filled(20, 40), health({ now_ms: 3000 }), MIN);
    expect(st.state).toBe("warn");
    expect(st.detail).toContain("below 25");
  });
  it("warns when too much of the window had no face", () => {
    expect(FACE_LOST_WARN_SHARE).toBeLessThan(0.5);
    expect(statusFromStats(filled(30, 40, 2), health({ now_ms: 2300 }), MIN).state).toBe("warn");
  });
  it("fails with the reason when the camera failed", () => {
    const st = statusFromStats(new FrameStats(), health({ failure: "camera permission denied" }), MIN);
    expect(st).toEqual({ name: "webcam", state: "fail", detail: "camera permission denied" });
  });
  it("warns before init and fails when frames stop", () => {
    expect(statusFromStats(new FrameStats(), health({ ready: false }), MIN).state).toBe("warn");
    expect(statusFromStats(filled(30, 40), health({ now_ms: 2300 + NO_FRAME_FAIL_MS + 1 }), MIN).state).toBe("fail");
  });
});
