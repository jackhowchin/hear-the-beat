/** The per-block numbers behind the matrix. Every one is derived from the raw logs; none is the study analysis. Pure. */
import { DEFAULT_CONFIG } from "../../src/shared/config";
import { TLX_ITEMS } from "../../src/shared/forms";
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

/**
 * NASA-TLX raw mean: the plain mean of the six `tlx_*` answers (0 to 100), or null unless all six are present numbers.
 * No reversal is needed: every rig item runs low = good, `tlx_performance` included (Perfect 0 to Failure 100). Answers
 * come from forms.csv, so they may be strings.
 */
export function tlxRawMean(answers: Record<string, string | number | undefined>): number | null {
  const values = TLX_ITEMS.map((k) => {
    const v = answers[k];
    return v === undefined || v === "" ? NaN : Number(v);
  });
  return values.every(Number.isFinite) ? values.reduce((a, b) => a + b, 0) / values.length : null;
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

/* ------------------------------------------------------------------------------------------------------------------
 * Dodging: reaction time, margin, surplus lane changes and tilts without effect (docs/08_derived_metrics.md).
 *
 * ATTRIBUTION RULE. Input is the game and head events of ONE block attempt, in log order. Obstacles are judged in
 * spawn order, each from its spawn S (obstacle_spawn: blocked lanes and the player's lane) to its resolution R
 * (collision or obstacle_passed, the moment its front edge reaches the player; the sim's verdict on hit or passed is
 * final). A lane_change is a "candidate" for an obstacle when it falls after S and before R, leaves a lane the
 * obstacle blocks and enters a lane it leaves free.
 *  - Passed, with candidates: the LAST candidate is the dodge. Its time minus S is the reaction time; R minus its
 *    time is the margin. More than one candidate marks the obstacle ambiguous (the last one is kept). When the
 *    dodge took two presses from the player's spawn lane through a blocked lane (and the first press is not the
 *    dodge of an earlier obstacle), the first press starts the clock.
 *  - Passed, no candidate, player already in a free lane at S: if the last lane_change before S left a blocked lane
 *    for a free one and is not already the dodge of an earlier obstacle, it is an anticipatory dodge (made before
 *    the obstacle appeared, possibly while an earlier obstacle was still in flight): negative reaction time, margin
 *    still defined. Otherwise no input was needed (not_required).
 *  - Hit: no dodge, no reaction time, no margin.
 *  - No resolution before the block ended: unresolved (never scored).
 *  - Anything else (no spawn lanes, passed from a blocked lane with no candidate) is UNATTRIBUTED and counted,
 *    never guessed.
 * A lane_change that serves no obstacle is a surplus change (double press, wrong way, nervous input), except a
 * change that is a candidate for an unresolved obstacle: that one is "pending". One change can serve two obstacles
 * in flight at once; that is reported as shared. A tilt event is "without effect" when no lane_change of the same
 * direction follows it within TILT_MATCH_WINDOW_MS (edge lane: the sim ignores it and logs nothing).
 * ---------------------------------------------------------------------------------------------------------------- */

/** A lane_change is the product of a tilt when it comes this long after the tilt (the key time is the tilt time plus under 1 ms in real logs). */
export const TILT_MATCH_WINDOW_MS = 50;
/** A lane_change may carry a timestamp this much before its tilt without being treated as unrelated. */
export const TILT_MATCH_LEAD_MS = 5;

/** The fields of a logged event the dodge analysis reads. */
export interface GameLogEvent {
  src: string;
  ev: string;
  t: number;
  d?: Record<string, any> | null;
}

export type DodgeOutcome = "reactive" | "anticipatory" | "hit" | "not_required" | "unresolved" | "unattributed";

export interface ObstacleDodge {
  obstacle: number;
  spawnT: number;
  /** When the obstacle reached the player (collision or obstacle_passed), or null when the block ended first. */
  resolveT: number | null;
  outcome: DodgeOutcome;
  /** Why the obstacle is unattributed, else null. */
  reason: string | null;
  /** Time of the first input of the dodge (equals dodgeT for a single change). */
  firstInputT: number | null;
  /** Time of the lane_change that took the player out of the blocked lanes. */
  dodgeT: number | null;
  /** firstInputT minus spawnT, ms (Jan's definition). Negative for an anticipatory dodge. Null without a dodge. */
  reactionMs: number | null;
  /** firstInputT minus the later of spawnT and the previous obstacle's resolveT, ms. Reactive dodges only. */
  reactionFromClearMs: number | null;
  /** resolveT minus dodgeT, ms: how long before the obstacle reached the player the dodge was done. Null without a dodge. */
  marginMs: number | null;
  /** Number of lane changes that left a blocked lane for a free one in the window. */
  candidates: number;
  ambiguous: boolean;
}

export interface DodgeAnalysis {
  obstacles: ObstacleDodge[];
  laneChanges: number;
  /** Lane changes that are part of a dodge. */
  servingChanges: number;
  /** Lane changes toward an obstacle that was still unresolved when the block ended. */
  pendingChanges: number;
  /** Lane changes that serve no obstacle. */
  surplusChanges: number;
  /** Lane changes that are the dodge of more than one obstacle. */
  sharedChanges: number;
  tilts: number;
  /** Tilt events with no lane_change after them. */
  ineffectiveTilts: number;
}

export interface DodgeCounts {
  obstacles: number;
  reactive: number;
  anticipatory: number;
  /** reactive plus anticipatory: obstacles with an identified dodge input. */
  attributed: number;
  hit: number;
  notRequired: number;
  unresolved: number;
  unattributed: number;
  ambiguous: number;
}

interface Change {
  pos: number;
  t: number;
  from: number;
  to: number;
  dir: "left" | "right";
  serves: number;
  pending: boolean;
}

const isLane = (x: unknown): x is number => typeof x === "number" && Number.isInteger(x);

/** The longest a lane change may precede an obstacle's spawn and still be scored as its anticipatory dodge, ms (about one spawn interval). */
export const ANTICIPATORY_MAX_LEAD_MS = 4000;

function distanceToFree(lane: number, blocked: readonly number[], laneCount: number): number {
  let best = Infinity;
  for (let l = 0; l < laneCount; l++) if (!blocked.includes(l)) best = Math.min(best, Math.abs(l - lane));
  return best;
}

export function analyzeDodges(events: readonly GameLogEvent[], laneCount: number = DEFAULT_CONFIG.game.laneCount): DodgeAnalysis {
  const evs = events.map((e, i) => ({ e, i })).sort((a, b) => a.e.t - b.e.t || a.i - b.i).map((x) => x.e);

  interface Spawn { id: number; pos: number; t: number; blocked: number[] | null; playerLane: number | null }
  interface Resolve { pos: number; t: number; hit: boolean }
  const spawns: Spawn[] = [];
  const resolves = new Map<number, Resolve>();
  const changes: Change[] = [];
  const tilts: { t: number; dir: "left" | "right" }[] = [];

  evs.forEach((e, pos) => {
    const d = e.d ?? {};
    if (e.src === "game" && e.ev === "obstacle_spawn" && typeof d.obstacle === "number") {
      const blocked = Array.isArray(d.blocked_lanes) && d.blocked_lanes.every(isLane) ? (d.blocked_lanes as number[]) : null;
      if (!spawns.some((s) => s.id === d.obstacle)) spawns.push({ id: d.obstacle, pos, t: e.t, blocked, playerLane: isLane(d.player_lane) ? d.player_lane : null });
    } else if (e.src === "game" && (e.ev === "collision" || e.ev === "obstacle_passed") && typeof d.obstacle === "number") {
      if (!resolves.has(d.obstacle)) resolves.set(d.obstacle, { pos, t: e.t, hit: e.ev === "collision" });
    } else if (e.src === "game" && e.ev === "lane_change" && isLane(d.from_lane) && isLane(d.to_lane)) {
      const dir = d.key === "ArrowLeft" ? "left" : d.key === "ArrowRight" ? "right" : d.to_lane < d.from_lane ? "left" : "right";
      changes.push({ pos, t: e.t, from: d.from_lane, to: d.to_lane, dir, serves: 0, pending: false });
    } else if (e.src === "head" && (e.ev === "tilt_left" || e.ev === "tilt_right")) {
      tilts.push({ t: e.t, dir: e.ev === "tilt_left" ? "left" : "right" });
    }
  });

  const leaves = (c: Change, blocked: readonly number[]): boolean => blocked.includes(c.from) && !blocked.includes(c.to);
  const obstacles: ObstacleDodge[] = [];
  let prevResolveT: number | null = null;
  let lastClaimedPos = -1;
  let prevSpawnPos = -1;

  for (const s of spawns) {
    const prevSpawn = prevSpawnPos;
    prevSpawnPos = s.pos;
    const res = resolves.get(s.id) ?? null;
    const base: ObstacleDodge = { obstacle: s.id, spawnT: s.t, resolveT: res?.t ?? null, outcome: "unattributed", reason: null, firstInputT: null, dodgeT: null, reactionMs: null, reactionFromClearMs: null, marginMs: null, candidates: 0, ambiguous: false };
    const clearT = prevResolveT === null ? s.t : Math.max(s.t, prevResolveT);
    prevResolveT = res?.t ?? null;

    if (s.blocked === null) {
      obstacles.push({ ...base, reason: "spawn event has no blocked lanes" });
      continue;
    }
    if (!res) {
      obstacles.push({ ...base, outcome: "unresolved" });
      for (const c of changes) if (c.pos > s.pos && leaves(c, s.blocked)) c.pending = true;
      continue;
    }
    if (res.hit) {
      obstacles.push({ ...base, outcome: "hit" });
      continue;
    }
    const blocked = s.blocked;
    const cands = changes.filter((c) => c.pos > s.pos && c.pos < res.pos && leaves(c, blocked));
    let dodge: Change | null = cands.length > 0 ? cands[cands.length - 1]! : null;
    let outcome: DodgeOutcome = "reactive";
    const serving: Change[] = [];
    if (dodge) {
      serving.push(dodge);
      // Two presses from the spawn lane, through a blocked lane, each one closer to a free lane: both belong to the dodge.
      const prev = changes.filter((c) => c.pos > s.pos && c.pos < dodge!.pos).pop();
      if (prev && prev.serves === 0 && s.playerLane === prev.from && prev.to === dodge.from && blocked.includes(prev.from) && blocked.includes(prev.to) && distanceToFree(prev.to, blocked, laneCount) < distanceToFree(prev.from, blocked, laneCount)) serving.push(prev);
    } else {
      if (s.playerLane === null) {
        obstacles.push({ ...base, reason: "spawn event has no player lane" });
        continue;
      }
      if (blocked.includes(s.playerLane)) {
        obstacles.push({ ...base, reason: "passed from a blocked lane but no lane change out of a blocked lane was logged" });
        continue;
      }
      const last = changes.filter((c) => c.pos < s.pos).pop();
      // an early move counts only when it came after the previous obstacle appeared and not longer than ANTICIPATORY_MAX_LEAD_MS ago: an older press is surplus, not a dodge
      if (!last || last.pos <= lastClaimedPos || last.pos <= prevSpawn || s.t - last.t > ANTICIPATORY_MAX_LEAD_MS || !leaves(last, blocked)) {
        obstacles.push({ ...base, outcome: "not_required" });
        continue;
      }
      dodge = last;
      outcome = "anticipatory";
      serving.push(dodge);
    }
    const first = serving[serving.length - 1]!;
    for (const c of serving) c.serves += 1;
    lastClaimedPos = Math.max(lastClaimedPos, dodge.pos);
    obstacles.push({
      ...base,
      outcome,
      firstInputT: first.t,
      dodgeT: dodge.t,
      reactionMs: first.t - s.t,
      reactionFromClearMs: outcome === "reactive" ? first.t - clearT : null,
      marginMs: res.t - dodge.t,
      candidates: cands.length,
      ambiguous: cands.length > 1,
    });
  }

  // tilts without effect: pair each tilt with the first unused lane_change of the same direction just after it
  const used = new Set<Change>();
  let ineffective = 0;
  for (const tl of tilts) {
    const match = changes.find((c) => !used.has(c) && c.dir === tl.dir && c.t >= tl.t - TILT_MATCH_LEAD_MS && c.t <= tl.t + TILT_MATCH_WINDOW_MS);
    if (match) used.add(match);
    else ineffective += 1;
  }

  const serving = changes.filter((c) => c.serves > 0).length;
  const pending = changes.filter((c) => c.serves === 0 && c.pending).length;
  return {
    obstacles,
    laneChanges: changes.length,
    servingChanges: serving,
    pendingChanges: pending,
    surplusChanges: changes.length - serving - pending,
    sharedChanges: changes.filter((c) => c.serves > 1).length,
    tilts: tilts.length,
    ineffectiveTilts: ineffective,
  };
}

export function dodgeCounts(a: DodgeAnalysis): DodgeCounts {
  const n = (o: DodgeOutcome): number => a.obstacles.filter((x) => x.outcome === o).length;
  return {
    obstacles: a.obstacles.length,
    reactive: n("reactive"),
    anticipatory: n("anticipatory"),
    attributed: n("reactive") + n("anticipatory"),
    hit: n("hit"),
    notRequired: n("not_required"),
    unresolved: n("unresolved"),
    unattributed: n("unattributed"),
    ambiguous: a.obstacles.filter((x) => x.ambiguous).length,
  };
}

export interface DodgeMetrics {
  /** Median reaction time of the reactive dodges: spawn to the first input of the dodge, ms. */
  reaction_median_ms: number | null;
  /** Median of the same input measured from the moment the previous obstacle had reached the player (or the spawn, if later), ms. */
  reaction_clear_median_ms: number | null;
  /** Median margin of all identified dodges (reactive and anticipatory): ms between the dodge and the obstacle reaching the player. */
  margin_median_ms: number | null;
  surplus_changes: number;
  surplus_changes_per_min: number | null;
  ineffective_tilts: number;
  ineffective_tilts_per_min: number | null;
  /** Obstacles the rule could not attribute (see the rule above). */
  unattributed_obstacles: number;
}

export function dodgeMetrics(a: DodgeAnalysis, blockLengthMs: number): DodgeMetrics {
  const perMin = (n: number): number | null => (blockLengthMs > 0 ? (n * 60000) / blockLengthMs : null);
  const reactive = a.obstacles.filter((o) => o.outcome === "reactive");
  const dodged = a.obstacles.filter((o) => o.outcome === "reactive" || o.outcome === "anticipatory");
  return {
    reaction_median_ms: finiteOrNull(median(reactive.map((o) => o.reactionMs!))),
    reaction_clear_median_ms: finiteOrNull(median(reactive.map((o) => o.reactionFromClearMs!))),
    margin_median_ms: finiteOrNull(median(dodged.map((o) => o.marginMs!))),
    surplus_changes: a.surplusChanges,
    surplus_changes_per_min: perMin(a.surplusChanges),
    ineffective_tilts: a.ineffectiveTilts,
    ineffective_tilts_per_min: perMin(a.ineffectiveTilts),
    unattributed_obstacles: dodgeCounts(a).unattributed,
  };
}
