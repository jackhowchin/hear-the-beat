import { describe, expect, it } from "vitest";
import { FrameMap } from "./frame-map";

describe("FrameMap", () => {
  it("is the identity plus the first frame when the recording is whole", () => {
    const m = new FrameMap([
      { first_frame: 1000, frame_count: 100 },
      { first_frame: 1100, frame_count: 100 },
    ]);
    expect(m.gaps()).toEqual([]);
    expect(m.totalFrames).toBe(200);
    expect(m.wavToCtx(150)).toBe(1150);
    expect(m.ctxToWav(1150)).toBe(150);
    expect(m.lastCtxFrame).toBe(1200);
  });

  it("keeps context time after a lost stretch, so the WAV index lags", () => {
    const m = new FrameMap([
      { first_frame: 0, frame_count: 100 },
      { first_frame: 130, frame_count: 100 },
    ]);
    expect(m.gaps()).toEqual([{ atCtxFrame: 100, lostFrames: 30 }]);
    expect(m.wavToCtx(100)).toBe(130);
    expect(m.ctxToWav(130)).toBe(100);
    expect(m.ctxToWav(115)).toBeNull();
    expect(m.ctxToWavClamped(115)).toBe(100);
    expect(m.totalFrames).toBe(200);
  });

  it("falls back to one piece when there is no index", () => {
    const m = new FrameMap([], 500, 40);
    expect(m.wavToCtx(10)).toBe(510);
    expect(m.lastCtxFrame).toBe(540);
  });
});
