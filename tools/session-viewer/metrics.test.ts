import { describe, expect, it } from "vitest";
import type { ClapOffset } from "./claps";
import { clapMetrics, faceLostShare, gameMetrics, median, sampleSd } from "./metrics";

const clap = (t: number, offsetMs: number, inAnalysis = true): ClapOffset => ({ t, peakT: t, level: 0.5, beatK: 0, offsetMs, inAnalysis });

describe("median and SD", () => {
  it("handles odd, even and empty input", () => {
    expect(median([3, 1, 2])).toBe(2);
    expect(median([4, 1, 2, 3])).toBe(2.5);
    expect(median([])).toBeNaN();
    expect(sampleSd([2, 4, 4, 4, 5, 5, 7, 9])).toBeCloseTo(2.138, 3);
    expect(sampleSd([1])).toBeNaN();
  });
});

describe("clapMetrics", () => {
  it("counts only analysed claps and uses sample SD of the intervals", () => {
    const m = clapMetrics([clap(1, 0, false), clap(3, -10), clap(3.75, 20), clap(4.5, 0), clap(5.25, 10)]);
    expect(m.clap_count).toBe(4);
    expect(m.median_offset_ms).toBe(5);
    // |offsets| are 10, 20, 0, 10: the typical miss is their median, whatever the direction
    expect(m.typical_miss_ms).toBe(10);
    // intervals are 750 ms each, so even spacing has zero SD
    expect(m.clap_sd_ms).toBeCloseTo(0, 6);
    expect(m.offset_sd_ms).toBeCloseTo(sampleSd([-10, 20, 0, 10]), 9);
  });

  it("reports a clap that is early and one that is late as equally far off", () => {
    expect(clapMetrics([clap(1, -60), clap(2, 60), clap(3, 60)]).typical_miss_ms).toBe(60);
    expect(clapMetrics([]).typical_miss_ms).toBeNull();
  });

  it("reports an uneven rhythm as a larger SD", () => {
    const even = clapMetrics([clap(0, 0), clap(0.75, 0), clap(1.5, 0), clap(2.25, 0)]);
    const loose = clapMetrics([clap(0, 0), clap(0.7, 0), clap(1.6, 0), clap(2.25, 0)]);
    expect(loose.clap_sd_ms!).toBeGreaterThan(even.clap_sd_ms!);
  });

  it("gives null numbers when there are too few claps", () => {
    const m = clapMetrics([clap(1, 5)]);
    expect(m.clap_count).toBe(1);
    expect(m.median_offset_ms).toBe(5);
    expect(m.clap_sd_ms).toBeNull();
    expect(clapMetrics([]).median_offset_ms).toBeNull();
  });
});

describe("game metrics", () => {
  it("scales tilts to a minute and divides hits by resolved obstacles", () => {
    expect(gameMetrics({ tilts: 18, hits: 1, resolved: 19 }, 60000)).toEqual({ tilts_per_min: 18, hit_share: 1 / 19 });
    expect(gameMetrics({ tilts: 5, hits: 0, resolved: 9 }, 30000).tilts_per_min).toBe(10);
    expect(gameMetrics({ tilts: 0, hits: 0, resolved: 0 }, 60000).hit_share).toBeNull();
  });

  it("measures the share of rows without a face", () => {
    expect(faceLostShare([{ face: true }, { face: false }, { face: true }, { face: true }])).toBe(0.25);
    expect(faceLostShare([])).toBeNull();
  });
});
