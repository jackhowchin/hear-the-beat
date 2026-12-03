/**
 * Obstacle generator (decision A3). Pure: the blocked lanes of obstacle k depend only on the seed, never on what
 * the player does, so the sequence is identical for every participant.
 *
 * Several obstacles are in flight at once, so "the player's current lane" at spawn is not the lane that matters.
 * The generator tracks `possible`: every lane the player could be in once all earlier obstacles are dodged with
 * ONE lane change each. The next obstacle blocks ALL of those lanes (so each obstacle requires a change whatever
 * free lane the player picked), and it is chosen so that every possible lane has an adjacent free lane (so exactly
 * one press is enough). Result: every obstacle requires exactly one lane change, a guaranteed rate.
 */
import type { Lane } from "../../shared/events";

export interface ObstaclePlan {
  /** Blocked lanes, ascending. Always a proper subset of the lanes. */
  blocked: Lane[];
  /** Lanes the ideal player can be in after dodging this obstacle with one change. */
  possibleAfter: Lane[];
}

interface Candidate {
  blocked: Lane[];
  possibleAfter: Lane[];
}

function candidatesFor(laneCount: number, possible: readonly Lane[]): Candidate[] {
  const out: Candidate[] = [];
  const full = (1 << laneCount) - 1;
  for (let mask = 1; mask < full; mask++) {
    if (!possible.every((p) => (mask & (1 << p)) !== 0)) continue;
    const isFree = (l: Lane) => (mask & (1 << l)) === 0;
    const dest = new Set<Lane>();
    let reachable = true;
    for (const p of possible) {
      let found = false;
      for (const q of [p - 1, p + 1]) {
        if (q >= 0 && q < laneCount && isFree(q)) {
          dest.add(q);
          found = true;
        }
      }
      if (!found) {
        reachable = false;
        break;
      }
    }
    if (!reachable) continue;
    const blocked: Lane[] = [];
    for (let l = 0; l < laneCount; l++) if (!isFree(l)) blocked.push(l);
    out.push({ blocked, possibleAfter: [...dest].sort((a, b) => a - b) });
  }
  return out;
}

/**
 * Plan the next obstacle. Consumes exactly two draws from `rng`: one decides narrow (fewest lanes blocked) or wide
 * (most lanes blocked, "two of three"), one picks among the candidates of that kind.
 */
export function planObstacle(
  rng: () => number,
  laneCount: number,
  possible: readonly Lane[],
  wideProbability: number,
): ObstaclePlan {
  const cands = candidatesFor(laneCount, possible);
  if (cands.length === 0) throw new RangeError("no obstacle can require exactly one lane change here");
  const sizes = cands.map((c) => c.blocked.length);
  const minSize = Math.min(...sizes);
  const maxSize = Math.max(...sizes);
  const wide = rng() < wideProbability;
  const pool = cands.filter((c) => c.blocked.length === (wide ? maxSize : minSize));
  const pick = pool[Math.floor(rng() * pool.length)]!;
  return { blocked: pick.blocked, possibleAfter: pick.possibleAfter };
}
