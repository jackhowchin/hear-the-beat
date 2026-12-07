/**
 * Pure helpers for the egg-thrower view: where an egg is drawn, the arm swing curve, which arm throws which
 * lane, and the lean of the player. No three.js, no DOM, no clock. Everything is a function of the snapshot.
 *
 * TIMING MAP (the sim is the truth, the view only draws it):
 *   The sim resolves an obstacle in the step where `n - spawnStep >= travelSteps`, with
 *   `travelSteps = ceil((spawnAhead - length / 2) / speed * hz)`. That is the step in which the obstacle's front
 *   edge, `z - length / 2` ahead of the ball, reaches the ball. The snapshot taken after that step shows
 *   `z - length / 2 = -speed / hz` (one step past the ball) and, for a hit, `hitLane != null`.
 *   An egg is drawn with its centre `eggAhead(z) = z - length / 2 + contactAhead` ahead of the player, where
 *   `contactAhead = eggRadius + chestFront` is the distance at which the egg's surface touches the player's chest.
 *   So the egg touches the player in the frame in which the sim resolves the obstacle. A hit egg is replaced by
 *   the splat in exactly that frame. A passed egg keeps flying, in a straight line at its lane's x, and is
 *   scaled away a few units behind the player. At the first snapshot of a new obstacle the egg is drawn at
 *   `spawnAhead - speed / hz - length / 2 + contactAhead`, just inside the thrower's reach.
 */

/** Distance ahead of the player of an egg's centre, in units, given the obstacle's snapshot `z`. */
export function eggAhead(z: number, obstacleLength: number, contactAhead: number): number {
  return z - obstacleLength / 2 + contactAhead;
}

/** Arm swing length. Spec: about 150 to 250 ms. */
export const THROW_MS = 220;
const THROW_RISE_MS = 100;

/** Swing curve: 0 at rest, 1 at the release pose. Rises fast, falls back a little slower. */
export function throwPhase(ageMs: number): number {
  if (!(ageMs >= 0) || ageMs >= THROW_MS) return 0;
  if (ageMs < THROW_RISE_MS) {
    const u = ageMs / THROW_RISE_MS;
    return 1 - (1 - u) * (1 - u);
  }
  const u = (ageMs - THROW_RISE_MS) / (THROW_MS - THROW_RISE_MS);
  return 1 - u * u * (3 - 2 * u);
}

export type Arm = "right" | "left";

/**
 * Which of the thrower's two arms throws each blocked lane. The thrower faces the player, so his right arm is on
 * the side of lane 0 (screen left) and his left arm on the side of the last lane. A single egg in a middle lane
 * alternates arms by obstacle id. Two eggs use both arms, lowest lane to the right arm.
 */
export function armAssignment(blocked: readonly number[], laneCount: number, obstacleId: number): { lane: number; arm: Arm }[] {
  const lanes = [...blocked].sort((a, b) => a - b);
  if (lanes.length >= 2) return lanes.slice(0, 2).map((lane, i) => ({ lane, arm: i === 0 ? "right" : "left" }));
  const lane = lanes[0];
  if (lane === undefined) return [];
  const mid = (laneCount - 1) / 2;
  if (lane < mid) return [{ lane, arm: "right" }];
  if (lane > mid) return [{ lane, arm: "left" }];
  return [{ lane, arm: obstacleId % 2 === 0 ? "right" : "left" }];
}

/**
 * Lean target in radians, positive toward higher lanes (screen right). Derived from the snapshot: how far the
 * player still has to slide to the lane they are heading for.
 */
export function leanTarget(ballX: number, targetLane: number, maxLeanRad: number): number {
  const d = targetLane - ballX;
  return Math.max(-1, Math.min(1, d)) * maxLeanRad;
}

/** Exponential approach of `current` to `target` over `dtMs`, time constant `tauMs`. dt 0 changes nothing. */
export function smoothTo(current: number, target: number, dtMs: number, tauMs: number): number {
  if (!(dtMs > 0)) return current;
  return current + (target - current) * (1 - Math.exp(-dtMs / tauMs));
}

/** True when a new obstacle is seen early enough in its flight that its throw can still be drawn. */
export function isFreshSpawn(z: number, spawnAhead: number, speedUnitsPerSecond: number, maxAgeMs: number): boolean {
  return ((spawnAhead - z) / speedUnitsPerSecond) * 1000 <= maxAgeMs;
}

/** True when a snapshot is within `windowMs` of the resolution of the obstacle (so a splat is still on time). */
export function isFreshResolution(z: number, obstacleLength: number, speedUnitsPerSecond: number, windowMs: number): boolean {
  return (z - obstacleLength / 2) / speedUnitsPerSecond > -windowMs / 1000;
}
