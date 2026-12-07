/**
 * Pure logic shared by the server (and its tests) and the page: matrix columns, the metric catalogue, the cell
 * builder and the color ramp. This file has no imports and uses only syntax that Node can strip, because the
 * server hands it to the browser as `/logic.js` (types removed). One source, so the page and the tests cannot
 * drift apart.
 */

/**
 * Display guides for timing error, in ms from the nearest beat. They color the dots, the headline and the matrix.
 * They are a reading aid, not a pass mark and not a scientific criterion. Change them here only.
 */
export const DEVIATION_BANDS = { greenMs: 50, amberMs: 100 } as const;

/** Default half range of the deviation chart in ms. Fixed, never scaled to the data. */
export const DEVIATION_RANGE_MS = 250;

export type Band = "good" | "fair" | "poor";

/** Within the green limit (inclusive) is good, up to the amber limit (inclusive) is fair, beyond is poor. */
export function deviationBand(absMs: number): Band {
  const a = Math.abs(absMs);
  if (a <= DEVIATION_BANDS.greenMs) return "good";
  if (a <= DEVIATION_BANDS.amberMs) return "fair";
  return "poor";
}

/**
 * Red and green are used for timing error only. The three bands also differ in lightness (amber lightest, green
 * middle, red darkest), so they stay apart for viewers who cannot tell red from green.
 */
export const BAND_HEX: Record<Band, string> = { good: "#3fb56a", fair: "#f2dc55", poor: "#c8352f" };
export const BAND_WORD: Record<Band, string> = { good: "green", fair: "amber", poor: "red" };

export interface Clamped {
  /** The value to draw: the input, or the range edge when it lies outside. */
  value: number;
  /** Which edge the input was beyond, or null when it is inside (the edges themselves are inside). */
  outside: "late" | "early" | null;
}

export function clampDeviation(ms: number, range: number = DEVIATION_RANGE_MS): Clamped {
  if (ms > range) return { value: range, outside: "late" };
  if (ms < -range) return { value: -range, outside: "early" };
  return { value: ms, outside: null };
}

export interface HistogramBin {
  /** Inclusive lower and exclusive upper edge, ms. */
  lo: number;
  hi: number;
  count: number;
}

export interface Histogram {
  bins: HistogramBin[];
  /** Counts beyond the range: below -range, and at or above +range. */
  early: number;
  late: number;
}

/** Equal bins of `binMs` over [-range, range). A value on an edge belongs to the bin above it. */
export function histogramBins(values: readonly number[], range: number = DEVIATION_RANGE_MS, binMs = 25): Histogram {
  const n = Math.round((2 * range) / binMs);
  const bins: HistogramBin[] = Array.from({ length: n }, (_, i) => ({ lo: -range + i * binMs, hi: -range + (i + 1) * binMs, count: 0 }));
  let early = 0;
  let late = 0;
  for (const v of values) {
    if (v < -range) early++;
    else if (v >= range) late++;
    else bins[Math.min(n - 1, Math.floor((v + range) / binMs))]!.count++;
  }
  return { bins, early, late };
}

export interface DeviationSummary {
  n: number;
  /** Signed median, ms (negative is early). */
  medianMs: number | null;
  /** Sample SD of the signed deviations, ms. */
  sdMs: number | null;
  withinGreen: number;
}

export function summarizeDeviations(offsetsMs: readonly number[]): DeviationSummary {
  const n = offsetsMs.length;
  if (n === 0) return { n: 0, medianMs: null, sdMs: null, withinGreen: 0 };
  const sorted = [...offsetsMs].sort((a, b) => a - b);
  const m = n >> 1;
  const medianMs = n % 2 ? sorted[m]! : (sorted[m - 1]! + sorted[m]!) / 2;
  let sdMs: number | null = null;
  if (n > 1) {
    const mean = offsetsMs.reduce((a, b) => a + b, 0) / n;
    sdMs = Math.sqrt(offsetsMs.reduce((a, b) => a + (b - mean) ** 2, 0) / (n - 1));
  }
  return { n, medianMs, sdMs, withinGreen: offsetsMs.filter((v) => Math.abs(v) <= DEVIATION_BANDS.greenMs).length };
}

/** The headline in plain words. Numbers are always printed. */
export function headlineText(d: DeviationSummary): { bias: string; spread: string; within: string } {
  if (d.n === 0 || d.medianMs === null) return { bias: "No analysed claps found.", spread: "", within: "" };
  const r = Math.round(Math.abs(d.medianMs));
  const bias = r === 0 ? "Typically on the beat." : `Typically ${r} ms ${d.medianMs > 0 ? "late" : "early"}.`;
  const spread = d.sdMs === null ? "Steadiness: not enough claps." : `Steadiness: spread ${Math.round(d.sdMs)} ms.`;
  return { bias, spread, within: `${d.withinGreen} of ${d.n} claps within ${DEVIATION_BANDS.greenMs} ms of the beat.` };
}

export const SEGMENT_COLUMNS = ["PR1", "PR2", "CO_aud", "CO_hap", "B1", "B2", "B3", "B4", "B5"] as const;
export type SegmentColumn = (typeof SEGMENT_COLUMNS)[number];

export type MetricKey =
  | "typical_miss_ms"
  | "clap_count"
  | "median_offset_ms"
  | "clap_sd_ms"
  | "tilts_per_min"
  | "hit_share"
  | "face_lost_share"
  | "reaction_median_ms"
  | "reaction_clear_median_ms"
  | "margin_median_ms"
  | "surplus_changes"
  | "surplus_changes_per_min"
  | "ineffective_tilts"
  | "ineffective_tilts_per_min"
  | "unattributed_obstacles"
  | "tlx_raw_mean";

export interface MetricSpec {
  key: MetricKey;
  label: string;
  unit: string;
  /** Which segments carry this number: those where the participant claps, those with the game, or the measured blocks B1 to B5 that a questionnaire follows. */
  applies: "clap" | "game" | "form";
  /** A share has a fixed 0 to 1 scale; the others scale from 0 to the largest value shown. */
  fixedMax: number | null;
  /** Signed numbers are printed with their sign, but the color always encodes the size from zero. */
  signed: boolean;
  decimals: number;
  /** One line for the legend: what the number is. */
  explain: string;
  /** "band" colors cells with the timing-error bands, "ramp" with the neutral single-hue ramp. */
  colorBy: "band" | "ramp";
}

export const METRICS: readonly MetricSpec[] = [
  { key: "typical_miss_ms", label: "Typical miss", unit: "ms", applies: "clap", fixedMax: null, signed: false, decimals: 0, explain: "median distance of a clap from its nearest beat, early or late", colorBy: "band" },
  { key: "clap_count", label: "Clap count", unit: "", applies: "clap", fixedMax: null, signed: false, decimals: 0, explain: "claps detected after the lead-in beats", colorBy: "ramp" },
  { key: "median_offset_ms", label: "Median clap offset", unit: "ms", applies: "clap", fixedMax: null, signed: true, decimals: 0, explain: "median of (clap onset minus nearest beat), negative is early; color shows the size, not the sign", colorBy: "ramp" },
  { key: "clap_sd_ms", label: "Clap spacing SD", unit: "ms", applies: "clap", fixedMax: null, signed: false, decimals: 0, explain: "SD of the time between consecutive claps; lower is more even", colorBy: "ramp" },
  { key: "tilts_per_min", label: "Tilts per minute", unit: "/min", applies: "game", fixedMax: null, signed: false, decimals: 1, explain: "head tilts (left plus right) per minute of block length", colorBy: "ramp" },
  { key: "hit_share", label: "Hit share", unit: "", applies: "game", fixedMax: 1, signed: false, decimals: 2, explain: "obstacles hit divided by obstacles passed or hit", colorBy: "ramp" },
  { key: "face_lost_share", label: "Face lost share", unit: "", applies: "game", fixedMax: 1, signed: false, decimals: 2, explain: "share of head-roll samples without a detected face", colorBy: "ramp" },
  { key: "reaction_median_ms", label: "Reaction time", unit: "ms", applies: "game", fixedMax: null, signed: false, decimals: 0, explain: "median time from an obstacle appearing to the first input of the dodge that avoided it; includes any wait while an earlier obstacle was still ahead", colorBy: "ramp" },
  { key: "reaction_clear_median_ms", label: "Reaction time from clear", unit: "ms", applies: "game", fixedMax: null, signed: false, decimals: 0, explain: "same input, timed from the later of the obstacle appearing and the previous obstacle reaching the player; equals reaction time when obstacles never overlap", colorBy: "ramp" },
  { key: "margin_median_ms", label: "Dodge margin", unit: "ms", applies: "game", fixedMax: null, signed: false, decimals: 0, explain: "median time between the dodge input and the obstacle reaching the player; larger is more slack", colorBy: "ramp" },
  { key: "surplus_changes", label: "Surplus lane changes", unit: "", applies: "game", fixedMax: null, signed: false, decimals: 0, explain: "lane changes that served no obstacle: double presses, wrong-way moves, moves into an obstacle, unneeded moves", colorBy: "ramp" },
  { key: "surplus_changes_per_min", label: "Surplus lane changes per minute", unit: "/min", applies: "game", fixedMax: null, signed: false, decimals: 1, explain: "surplus lane changes per minute of block length", colorBy: "ramp" },
  { key: "ineffective_tilts", label: "Tilts without effect", unit: "", applies: "game", fixedMax: null, signed: false, decimals: 0, explain: "tilt events that moved nothing: tilting toward the wall while already in the edge lane", colorBy: "ramp" },
  { key: "ineffective_tilts_per_min", label: "Tilts without effect per minute", unit: "/min", applies: "game", fixedMax: null, signed: false, decimals: 1, explain: "tilts without effect per minute of block length", colorBy: "ramp" },
  { key: "unattributed_obstacles", label: "Unattributed obstacles", unit: "", applies: "game", fixedMax: null, signed: false, decimals: 0, explain: "obstacles the dodge rule could not match to an input (uncertainty in the reaction and margin numbers); 0 is clean", colorBy: "ramp" },
  { key: "tlx_raw_mean", label: "NASA-TLX raw mean", unit: "", applies: "form", fixedMax: 100, signed: false, decimals: 1, explain: "plain mean of the six NASA-TLX answers (0 to 100) the participant gave after the block; lower is a lighter load, since all six items run low = good in this rig, performance included; blank when no form was answered", colorBy: "ramp" },
];

export type CellStatus = "complete" | "incomplete" | "missing";
export type CueModality = "aud" | "hap" | "both" | null;

export interface SegmentSummary {
  segment: string;
  status: CellStatus;
  attempt: number | null;
  attemptsSeen: number[];
  modality: CueModality;
  hasClaps: boolean;
  hasGame: boolean;
  metrics: Record<string, number | null>;
}

export interface Cell {
  segment: string;
  status: CellStatus;
  modality: CueModality;
  /** True when the selected metric exists for this kind of segment. */
  applies: boolean;
  value: number | null;
  /** What is printed in the cell (never empty). */
  text: string;
  /** Position on the 0..1 scale, or null when there is no number to color. */
  t: number | null;
  /** Timing-error band, set only for metrics that color by band. */
  band: Band | null;
  title: string;
}

export const metricSpec = (key: MetricKey): MetricSpec => METRICS.find((m) => m.key === key)!;

export function formatMetric(spec: MetricSpec, v: number): string {
  const s = v.toFixed(spec.decimals);
  const body = spec.signed && v > 0 ? `+${s}` : s;
  return body === "-0" ? "0" : body;
}

const appliesTo = (spec: MetricSpec, s: SegmentSummary): boolean => (spec.applies === "clap" ? s.hasClaps : spec.applies === "game" ? s.hasGame : /^B[1-5]$/.test(s.segment));

function numberFor(spec: MetricSpec, s: SegmentSummary): number | null {
  if (s.status !== "complete" || !appliesTo(spec, s)) return null;
  const v = s.metrics[spec.key];
  return typeof v === "number" && Number.isFinite(v) ? v : null;
}

/** The top of the color scale: 1 for shares, otherwise the largest size shown (never below a tiny floor). */
export function metricDomainMax(summaries: readonly SegmentSummary[], key: MetricKey): number {
  const spec = metricSpec(key);
  if (spec.fixedMax !== null) return spec.fixedMax;
  let max = 0;
  for (const s of summaries) {
    const v = numberFor(spec, s);
    if (v !== null) max = Math.max(max, Math.abs(v));
  }
  return max > 0 ? max : 1;
}

const STATUS_TEXT: Record<CellStatus, string> = { complete: "complete", incomplete: "incomplete or aborted", missing: "missing" };

/** One cell per column in `SEGMENT_COLUMNS` order. A segment with no summary is a missing cell. */
export function buildRowCells(summaries: readonly SegmentSummary[], key: MetricKey, domainMax: number): Cell[] {
  const spec = metricSpec(key);
  return SEGMENT_COLUMNS.map((segment): Cell => {
    const s = summaries.find((x) => x.segment === segment);
    if (!s || s.status === "missing") {
      return { segment, status: "missing", modality: s?.modality ?? null, applies: false, value: null, text: "missing", t: null, band: null, title: `${segment}: no recording` };
    }
    const applies = appliesTo(spec, s);
    if (s.status === "incomplete") {
      return { segment, status: "incomplete", modality: s.modality, applies, value: null, text: "incomplete", t: null, band: null, title: `${segment}: attempts ${s.attemptsSeen.join(", ")}, none complete` };
    }
    if (!applies) {
      return { segment, status: "complete", modality: s.modality, applies: false, value: null, text: "n/a", t: null, band: null, title: `${segment}: ${spec.label} does not apply to this segment` };
    }
    const v = numberFor(spec, s);
    if (v === null) {
      return { segment, status: "complete", modality: s.modality, applies: true, value: null, text: "no value", t: null, band: null, title: `${segment}: ${spec.label} could not be computed` };
    }
    const t = Math.min(1, Math.abs(v) / domainMax);
    const band = spec.colorBy === "band" ? deviationBand(v) : null;
    const unit = spec.unit ? ` ${spec.unit}` : "";
    return { segment, status: "complete", modality: s.modality, applies: true, value: v, text: formatMetric(spec, v), t, band, title: `${segment} attempt ${s.attempt}: ${spec.label} ${formatMetric(spec, v)}${unit} (${STATUS_TEXT.complete})` };
  });
}

/* ---- color: one blue hue, lightness carries magnitude (OKLCH), so equal steps look equal ---- */

export interface Rgb {
  r: number;
  g: number;
  b: number;
}

export function oklchToRgb(L: number, C: number, hDeg: number): Rgb {
  const h = (hDeg * Math.PI) / 180;
  const a = C * Math.cos(h);
  const b = C * Math.sin(h);
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
  const lin = [4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s, -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s, -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s];
  const enc = (x: number): number => {
    const c = Math.min(1, Math.max(0, x));
    return Math.round(255 * (c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055));
  };
  return { r: enc(lin[0]!), g: enc(lin[1]!), b: enc(lin[2]!) };
}

export const RAMP_HUE = 235;
export const RAMP_L_MIN = 0.32;
export const RAMP_L_MAX = 0.9;

/** t in 0..1: dark (zero) to light (the top of the scale). */
export function rampRgb(t: number): Rgb {
  const x = Math.min(1, Math.max(0, t));
  const L = RAMP_L_MIN + (RAMP_L_MAX - RAMP_L_MIN) * x;
  const C = 0.03 + 0.07 * Math.sin(Math.PI * x) ** 0.8;
  return oklchToRgb(L, C, RAMP_HUE);
}

export const rgbCss = (c: Rgb): string => `rgb(${c.r}, ${c.g}, ${c.b})`;

/** Relative luminance (WCAG) of an sRGB color. */
export function luminance(c: Rgb): number {
  const f = (v: number): number => {
    const x = v / 255;
    return x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * f(c.r) + 0.7152 * f(c.g) + 0.0722 * f(c.b);
}

export const contrastRatio = (a: Rgb, b: Rgb): number => {
  const [hi, lo] = luminance(a) >= luminance(b) ? [luminance(a), luminance(b)] : [luminance(b), luminance(a)];
  return (hi + 0.05) / (lo + 0.05);
};

const WHITE: Rgb = { r: 245, g: 247, b: 250 };
const INK: Rgb = { r: 12, g: 14, b: 18 };

/** Whichever of near-white or near-black text reads better on the cell color. */
export function textRgbOn(bg: Rgb): Rgb {
  return contrastRatio(bg, WHITE) >= contrastRatio(bg, INK) ? WHITE : INK;
}
