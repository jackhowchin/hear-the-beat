/** Measured quantities derived from the game events. Pure, so analysis and the dev page agree. */
import type { EventDraft } from "../../shared/events";

export interface GameSummary {
  spawned: number;
  /** Obstacles resolved so far (passed or hit). */
  resolved: number;
  passed: number;
  collisions: number;
  /** Resolved obstacles with `requires_change` (the denominator of the error rate). */
  requiredResolved: number;
  /** Collisions on obstacles with `requires_change`. */
  requiredCollisions: number;
  laneChanges: number;
  /** requiredCollisions / requiredResolved, or null while no required obstacle has been resolved. */
  errorRate: number | null;
}

export function errorRate(requiredCollisions: number, requiredResolved: number): number | null {
  return requiredResolved > 0 ? requiredCollisions / requiredResolved : null;
}

export function summarizeGame(events: ReadonlyArray<EventDraft>): GameSummary {
  const s = { spawned: 0, resolved: 0, passed: 0, collisions: 0, requiredResolved: 0, requiredCollisions: 0, laneChanges: 0 };
  for (const e of events) {
    if (e.src !== "game") continue;
    switch (e.ev) {
      case "obstacle_spawn":
        s.spawned += 1;
        break;
      case "obstacle_passed":
        s.resolved += 1;
        s.passed += 1;
        if (e.d.requires_change) s.requiredResolved += 1;
        break;
      case "collision":
        s.resolved += 1;
        s.collisions += 1;
        if (e.d.requires_change) {
          s.requiredResolved += 1;
          s.requiredCollisions += 1;
        }
        break;
      case "lane_change":
        s.laneChanges += 1;
        break;
      default:
        break;
    }
  }
  return { ...s, errorRate: errorRate(s.requiredCollisions, s.requiredResolved) };
}
