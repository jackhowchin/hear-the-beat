import { describe, expect, it } from "vitest";
import { DEFAULT_CONFIG } from "../../shared/config";
import { GameSim } from "./sim";
import { masterMs } from "../../shared/time";
import { armAssignment, eggAhead, isFreshResolution, isFreshSpawn, leanTarget, smoothTo, THROW_MS, throwPhase } from "./view-anim";

const g = DEFAULT_CONFIG.game;
const stepUnits = g.speedUnitsPerSecond / g.fixedStepHz;
const contact = 0.7 + 0.3; // egg radius plus chest front, any fixed value: the mapping is relative

describe("egg timing against the sim", () => {
  it("an obstacle's egg touches the player in the frame the sim resolves it", () => {
    const sim = new GameSim({ seed: g.mainSeed });
    const resolvedAt = new Map<number, number>();
    const seenAhead = new Map<number, number>();
    for (let n = 0; n < g.fixedStepHz * 20; n++) {
      const events = sim.step(masterMs(sim.simTimeMs(n)));
      const snap = sim.snapshot();
      for (const o of snap.obstacles) {
        if (!seenAhead.has(o.id)) seenAhead.set(o.id, eggAhead(o.z, g.obstacleLengthUnits, contact));
      }
      for (const e of events) {
        if (e.ev !== "collision" && e.ev !== "obstacle_passed") continue;
        const id = (e.d as { obstacle: number }).obstacle;
        const o = snap.obstacles.find((x) => x.id === id)!;
        resolvedAt.set(id, eggAhead(o.z, g.obstacleLengthUnits, contact));
        if (e.ev === "collision") expect(o.hitLane).not.toBeNull();
      }
    }
    expect(resolvedAt.size).toBeGreaterThan(5);
    // In the resolving frame the egg centre is `contact` ahead minus at most one step: its surface touches the chest.
    for (const d of resolvedAt.values()) {
      expect(d).toBeGreaterThan(contact - 1.5 * stepUnits);
      expect(d).toBeLessThanOrEqual(contact + 1e-9);
    }
    // At its first snapshot the egg is just inside the thrower's reach (spawn distance), never further out.
    for (const d of seenAhead.values()) {
      expect(d).toBeLessThanOrEqual(g.obstacleSpawnAheadUnits - g.obstacleLengthUnits / 2 + contact + 1e-9);
      expect(d).toBeGreaterThan(g.obstacleSpawnAheadUnits - g.obstacleLengthUnits / 2 + contact - 1.5 * stepUnits);
    }
  });

  it("a new obstacle is fresh in its first snapshot", () => {
    const sim = new GameSim({ seed: g.mainSeed });
    sim.step(masterMs(0));
    const o = sim.snapshot().obstacles[0]!;
    expect(isFreshSpawn(o.z, g.obstacleSpawnAheadUnits, g.speedUnitsPerSecond, 250)).toBe(true);
    expect(isFreshSpawn(g.obstacleSpawnAheadUnits - 5, g.obstacleSpawnAheadUnits, g.speedUnitsPerSecond, 250)).toBe(false);
    expect(isFreshResolution(0.9, g.obstacleLengthUnits, g.speedUnitsPerSecond, 200)).toBe(true);
    expect(isFreshResolution(-8, g.obstacleLengthUnits, g.speedUnitsPerSecond, 200)).toBe(false);
  });
});

describe("throw animation", () => {
  it("is short, starts at rest and ends at rest", () => {
    expect(THROW_MS).toBeGreaterThanOrEqual(150);
    expect(THROW_MS).toBeLessThanOrEqual(250);
    expect(throwPhase(0)).toBe(0);
    expect(throwPhase(THROW_MS)).toBe(0);
    expect(throwPhase(-5)).toBe(0);
    expect(Math.max(...Array.from({ length: THROW_MS }, (_, i) => throwPhase(i)))).toBeGreaterThan(0.95);
  });
});

describe("arm assignment", () => {
  it("one arm per egg, two eggs use both arms", () => {
    expect(armAssignment([0], 3, 0)).toEqual([{ lane: 0, arm: "right" }]);
    expect(armAssignment([2], 3, 0)).toEqual([{ lane: 2, arm: "left" }]);
    expect(armAssignment([1], 3, 0)[0]!.arm).not.toBe(armAssignment([1], 3, 1)[0]!.arm);
    expect(armAssignment([2, 0], 3, 4)).toEqual([
      { lane: 0, arm: "right" },
      { lane: 2, arm: "left" },
    ]);
    expect(armAssignment([], 3, 0)).toEqual([]);
  });
});

describe("lean", () => {
  it("leans toward the target lane and relaxes on arrival", () => {
    expect(leanTarget(1, 2, 0.4)).toBeCloseTo(0.4);
    expect(leanTarget(1, 0, 0.4)).toBeCloseTo(-0.4);
    expect(leanTarget(1.5, 2, 0.4)).toBeCloseTo(0.2);
    expect(leanTarget(2, 2, 0.4)).toBe(0);
  });
  it("smoothing does not move without elapsed time and converges with it", () => {
    expect(smoothTo(0.1, 0.4, 0, 50)).toBe(0.1);
    expect(smoothTo(0, 1, 1000, 50)).toBeGreaterThan(0.99);
  });
});
