import { describe, expect, it } from "vitest";
import { BAND_HEX, DEVIATION_BANDS, METRICS, SEGMENT_COLUMNS, buildRowCells, clampDeviation, contrastRatio, deviationBand, headlineText, histogramBins, luminance, metricDomainMax, rampRgb, summarizeDeviations, textRgbOn, type Rgb, type SegmentSummary } from "./shared-logic";

const seg = (segment: string, o: Partial<SegmentSummary> = {}): SegmentSummary => ({ segment, status: "complete", attempt: 1, attemptsSeen: [1], modality: "aud", hasClaps: false, hasGame: false, metrics: {}, ...o });

const row: SegmentSummary[] = [
  seg("PR1", { hasClaps: true, hasGame: true, metrics: { clap_count: 30, median_offset_ms: -20, tilts_per_min: 20, hit_share: 0.1, face_lost_share: 0 } }),
  seg("CO_aud"),
  seg("B1", { modality: null, hasGame: true, metrics: { tilts_per_min: 20, hit_share: 0, face_lost_share: 0.05 } }),
  seg("B2", { hasClaps: true, metrics: { clap_count: 72, median_offset_ms: 40, clap_sd_ms: 55 } }),
  seg("B3", { status: "incomplete", attempt: null, attemptsSeen: [1], modality: "hap", hasClaps: true }),
  // B4 has no summary at all: it was never recorded.
  seg("B5", { modality: "hap", hasClaps: true, hasGame: true, metrics: { clap_count: 70, median_offset_ms: -80, tilts_per_min: 10, hit_share: 0.2, face_lost_share: 0.3 } }),
];

describe("buildRowCells", () => {
  it("always returns one cell per column in the fixed order", () => {
    const cells = buildRowCells(row, "clap_count", metricDomainMax(row, "clap_count"));
    expect(cells.map((c) => c.segment)).toEqual([...SEGMENT_COLUMNS]);
  });

  it("marks a block that was never recorded as missing and one without a complete attempt as incomplete", () => {
    const cells = buildRowCells(row, "clap_count", 72);
    const by = Object.fromEntries(cells.map((c) => [c.segment, c]));
    expect(by.B4!.status).toBe("missing");
    expect(by.B4!.value).toBeNull();
    expect(by.B4!.text).toBe("missing");
    expect(by.PR2!.status).toBe("missing");
    expect(by.B3!.status).toBe("incomplete");
    expect(by.B3!.value).toBeNull();
    expect(by.B3!.t).toBeNull();
  });

  it("prints a number for every complete cell where the metric applies, and n/a where it does not", () => {
    const by = Object.fromEntries(buildRowCells(row, "clap_count", 72).map((c) => [c.segment, c]));
    expect(by.B2!.text).toBe("72");
    expect(by.B2!.applies).toBe(true);
    expect(by.B1!.text).toBe("n/a");
    expect(by.CO_aud!.text).toBe("n/a");
    expect(by.CO_aud!.status).toBe("complete");
  });

  it("scales color from zero: half the maximum is the middle of the scale, never a stretched range", () => {
    const by = Object.fromEntries(buildRowCells(row, "clap_count", 72).map((c) => [c.segment, c]));
    expect(by.B2!.t).toBe(1);
    expect(by.PR1!.t).toBeCloseTo(30 / 72, 9);
  });

  it("prints the sign of an offset but colors by its size", () => {
    const max = metricDomainMax(row, "median_offset_ms");
    expect(max).toBe(80);
    const by = Object.fromEntries(buildRowCells(row, "median_offset_ms", max).map((c) => [c.segment, c]));
    expect(by.PR1!.text).toBe("-20");
    expect(by.B2!.text).toBe("+40");
    expect(by.B5!.text).toBe("-80");
    expect(by.B5!.t).toBe(1);
    expect(by.B2!.t).toBe(0.5);
  });

  it("uses a fixed 0 to 1 scale for shares", () => {
    expect(metricDomainMax(row, "hit_share")).toBe(1);
    const by = Object.fromEntries(buildRowCells(row, "face_lost_share", 1).map((c) => [c.segment, c]));
    expect(by.B5!.t).toBe(0.3);
    expect(by.B1!.text).toBe("0.05");
    expect(by.PR1!.text).toBe("0.00");
    expect(by.PR1!.t).toBe(0);
    expect(by.B2!.text).toBe("n/a");
  });

  it("falls back to 1 when every value is zero, so nothing divides by zero", () => {
    expect(metricDomainMax([seg("B2", { hasClaps: true, metrics: { clap_count: 0 } })], "clap_count")).toBe(1);
  });

  it("says so when a number could not be computed", () => {
    const by = Object.fromEntries(buildRowCells([seg("B2", { hasClaps: true, metrics: { clap_sd_ms: null } })], "clap_sd_ms", 1).map((c) => [c.segment, c]));
    expect(by.B2!.text).toBe("no value");
    expect(by.B2!.t).toBeNull();
  });
});

describe("NASA-TLX raw mean in the matrix", () => {
  const withTlx: SegmentSummary[] = [
    seg("B1", { modality: null, hasGame: true, metrics: { tlx_raw_mean: 40 } }),
    seg("B2", { hasClaps: true, metrics: { tlx_raw_mean: 55 } }),
    seg("B3", { hasClaps: true, metrics: {} }),
    seg("PR1", { hasClaps: true, hasGame: true, metrics: { tlx_raw_mean: 99 } }),
  ];
  it("applies to the measured blocks only, on a fixed 0 to 100 scale, and shows no value when no form was answered", () => {
    const by = Object.fromEntries(buildRowCells(withTlx, "tlx_raw_mean", metricDomainMax(withTlx, "tlx_raw_mean")).map((c) => [c.segment, c]));
    expect(metricDomainMax(withTlx, "tlx_raw_mean")).toBe(100);
    expect(by.B1!.text).toBe("40.0");
    expect(by.B2!.text).toBe("55.0");
    expect(by.B3!.text).toBe("no value");
    expect(by.PR1!.applies).toBe(false);
    expect(by.PR1!.text).toBe("n/a");
    expect(by.PR1!.value).toBeNull();
  });
  it("has an explain text that says all six items run low = good", () => {
    expect(METRICS.find((m) => m.key === "tlx_raw_mean")!.explain).toMatch(/low = good/);
  });
});

describe("metric catalogue and ramp", () => {
  it("names the metrics of the selector, typical miss first, the dodge metrics after the original seven", () => {
    expect(METRICS.map((m) => m.key)).toEqual([
      "typical_miss_ms", "clap_count", "median_offset_ms", "clap_sd_ms", "tilts_per_min", "hit_share", "face_lost_share",
      "reaction_median_ms", "reaction_clear_median_ms", "margin_median_ms", "surplus_changes", "surplus_changes_per_min", "ineffective_tilts", "ineffective_tilts_per_min", "unattributed_obstacles", "tlx_raw_mean",
    ]);
  });

  it("gets lighter with the value, so order survives grayscale", () => {
    const lum = (t: number): number => {
      const c = rampRgb(t);
      return 0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b;
    };
    for (let t = 0.1; t <= 1; t += 0.1) expect(lum(t)).toBeGreaterThan(lum(t - 0.1));
  });

  it("keeps cell text readable on every step (worst step is about 4.4 to 1, bold text)", () => {
    for (let t = 0; t <= 1.0001; t += 0.05) {
      const bg = rampRgb(t);
      expect(contrastRatio(bg, textRgbOn(bg))).toBeGreaterThanOrEqual(4.3);
    }
  });
});

const hex = (h: string): Rgb => ({ r: parseInt(h.slice(1, 3), 16), g: parseInt(h.slice(3, 5), 16), b: parseInt(h.slice(5, 7), 16) });

describe("deviation bands", () => {
  it("keeps the two limits in one constant", () => {
    expect(DEVIATION_BANDS).toEqual({ greenMs: 50, amberMs: 100 });
  });

  it("puts the boundaries exactly at 50 and 100, inclusive, in either direction", () => {
    expect(deviationBand(0)).toBe("good");
    expect(deviationBand(50)).toBe("good");
    expect(deviationBand(-50)).toBe("good");
    expect(deviationBand(50.0001)).toBe("fair");
    expect(deviationBand(100)).toBe("fair");
    expect(deviationBand(-100)).toBe("fair");
    expect(deviationBand(100.0001)).toBe("poor");
    expect(deviationBand(-300)).toBe("poor");
  });

  it("separates the three colors by lightness (amber lightest, green middle, red darkest) and by contrast", () => {
    const l = { good: luminance(hex(BAND_HEX.good)), fair: luminance(hex(BAND_HEX.fair)), poor: luminance(hex(BAND_HEX.poor)) };
    expect(l.fair).toBeGreaterThan(l.good);
    expect(l.good).toBeGreaterThan(l.poor);
    expect(contrastRatio(hex(BAND_HEX.fair), hex(BAND_HEX.good))).toBeGreaterThan(1.5);
    expect(contrastRatio(hex(BAND_HEX.good), hex(BAND_HEX.poor))).toBeGreaterThan(1.5);
  });
});

describe("typical miss in the matrix", () => {
  const sums: SegmentSummary[] = [
    seg("B2", { hasClaps: true, metrics: { typical_miss_ms: 50, clap_count: 72 } }),
    seg("B3", { hasClaps: true, modality: "hap", metrics: { typical_miss_ms: 72.4, clap_count: 72 } }),
    seg("B4", { hasClaps: true, metrics: { typical_miss_ms: 180, clap_count: 72 } }),
    seg("B5", { status: "incomplete", attempt: null, hasClaps: true }),
    seg("B1", { modality: null, hasGame: true, metrics: { tilts_per_min: 20 } }),
  ];

  it("colors by band and prints the number, with no band on the neutral metrics", () => {
    const by = Object.fromEntries(buildRowCells(sums, "typical_miss_ms", metricDomainMax(sums, "typical_miss_ms")).map((c) => [c.segment, c]));
    expect(by.B2!.band).toBe("good");
    expect(by.B2!.text).toBe("50");
    expect(by.B3!.band).toBe("fair");
    expect(by.B3!.text).toBe("72");
    expect(by.B4!.band).toBe("poor");
    expect(by.B5!.band).toBeNull();
    expect(by.B5!.status).toBe("incomplete");
    expect(by.B1!.text).toBe("n/a");
    expect(by.B1!.band).toBeNull();
    const neutral = buildRowCells(sums, "clap_count", 72).find((c) => c.segment === "B2")!;
    expect(neutral.band).toBeNull();
    expect(neutral.t).toBe(1);
  });
});

describe("clampDeviation", () => {
  it("keeps values inside the fixed range and pins the others to the edge, saying which edge", () => {
    expect(clampDeviation(40)).toEqual({ value: 40, outside: null });
    expect(clampDeviation(250)).toEqual({ value: 250, outside: null });
    expect(clampDeviation(-250)).toEqual({ value: -250, outside: null });
    expect(clampDeviation(250.5)).toEqual({ value: 250, outside: "late" });
    expect(clampDeviation(-400)).toEqual({ value: -250, outside: "early" });
    expect(clampDeviation(90, 100)).toEqual({ value: 90, outside: null });
  });
});

describe("histogramBins", () => {
  it("makes 20 bins of 25 ms over plus and minus 250 and counts every value once", () => {
    const h = histogramBins([0, 10, 24.9, 25, -1, -250, 249.9, 250, -250.1, 999]);
    expect(h.bins.length).toBe(20);
    expect(h.bins[0]).toEqual({ lo: -250, hi: -225, count: 1 });
    expect(h.bins[10]!.count).toBe(3); // [0,25): 0, 10, 24.9
    expect(h.bins[11]!.count).toBe(1); // [25,50): 25 sits in the bin above the edge
    expect(h.bins[9]!.count).toBe(1); // [-25,0): -1
    expect(h.bins[19]!.count).toBe(1); // 249.9
    expect(h.late).toBe(2); // 250 and 999
    expect(h.early).toBe(1); // -250.1
    expect(h.bins.reduce((a, b) => a + b.count, 0) + h.early + h.late).toBe(10);
  });

  it("has bin edges on the band limits, so no bin straddles a color change", () => {
    const h = histogramBins([]);
    const edges = new Set(h.bins.flatMap((b) => [b.lo, b.hi]));
    expect(edges.has(50) && edges.has(-50) && edges.has(100) && edges.has(-100)).toBe(true);
  });
});

describe("headline", () => {
  it("states bias, steadiness and how many claps are within the green limit", () => {
    const d = summarizeDeviations([60, 70, 80, -10, 0, 120]);
    expect(d.n).toBe(6);
    expect(d.medianMs).toBe(65);
    expect(d.withinGreen).toBe(2);
    expect(headlineText(d)).toEqual({ bias: "Typically 65 ms late.", spread: `Steadiness: spread ${Math.round(d.sdMs!)} ms.`, within: "2 of 6 claps within 50 ms of the beat." });
  });

  it("says early for a negative median and copes with no claps", () => {
    expect(headlineText(summarizeDeviations([-30, -40, -50])).bias).toBe("Typically 40 ms early.");
    expect(headlineText(summarizeDeviations([])).bias).toBe("No analysed claps found.");
  });
});
