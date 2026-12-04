/** The per-block numbers behind the matrix. Every one is derived from the raw logs; none is the study analysis. Pure. */
import type { ClapOffset } from "./claps";

export function median(v: readonly number[]): number {
  if (v.length === 0) return NaN;
  const s = [...v].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
}

/** Sample SD (n minus 1). NaN for fewer than two values. */
export function sampleSd(v: readonly number[]): number {
  if (v.length < 2) return NaN;
  const mean = v.reduce((a, b) => a + b, 0) / v.length;
  return Math.sqrt(v.reduce((a, b) => a + (b - mean) ** 2, 0) / (v.length - 1));
}

const finiteOrNull = (x: number): number | null => (Number.isFinite(x) ? x : null);

export interface ClapMetrics {
  clap_count: number;
  /** Median of the absolute offset to the nearest beat: how far off a typical clap is, whatever the direction. */
  typical_miss_ms: number | null;
  median_offset_ms: number | null;
  /** SD of the offsets to the nearest beat (the compare view's number). */
  offset_sd_ms: number | null;
  /** SD of the intervals between consecutive analysed claps, ms. */
  clap_sd_ms: number | null;
}

export function clapMetrics(offsets: readonly ClapOffset[]): ClapMetrics {
  const a = offsets.filter((o) => o.inAnalysis).sort((x, y) => x.t - y.t);
  const intervals: number[] = [];
  for (let i = 1; i < a.length; i++) intervals.push((a[i]!.t - a[i - 1]!.t) * 1000);
  return {
    clap_count: a.length,
    typical_miss_ms: finiteOrNull(median(a.map((o) => Math.abs(o.offsetMs)))),
    median_offset_ms: finiteOrNull(median(a.map((o) => o.offsetMs))),
    offset_sd_ms: finiteOrNull(sampleSd(a.map((o) => o.offsetMs))),
    clap_sd_ms: finiteOrNull(sampleSd(intervals)),
  };
}

export interface GameCounts {
  tilts: number;
  hits: number;
  /** Obstacles that resolved: passed or hit. */
  resolved: number;
}

export interface GameMetrics {
  tilts_per_min: number | null;
  hit_share: number | null;
}

export function gameMetrics(g: GameCounts, blockLengthMs: number): GameMetrics {
  return {
    tilts_per_min: blockLengthMs > 0 ? (g.tilts * 60000) / blockLengthMs : null,
    hit_share: g.resolved > 0 ? g.hits / g.resolved : null,
  };
}

/** Share of head-roll rows with no face. Null with no rows. */
export function faceLostShare(rows: readonly { face: boolean }[]): number | null {
  return rows.length === 0 ? null : rows.filter((r) => !r.face).length / rows.length;
}
