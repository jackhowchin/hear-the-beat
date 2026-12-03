import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { createConfig, DEFAULT_CONFIG } from "../../shared/config";
import { parseLogEvent, type EventDraft } from "../../shared/events";
import type { GameInput } from "../../shared/ports";
import { masterMs } from "../../shared/time";
import { GameSim, runScript, type GameEventDraft, type ScriptedInput } from "./sim";
import { mulberry32 } from "./prng";
import { errorRate, summarizeGame } from "./stats";

const G = DEFAULT_CONFIG.game;
const HZ = G.fixedStepHz;
const STEP_MS = 1000 / HZ;

/* ---------- golden determinism ---------- */

const GOLDEN_FILE = new URL("./golden/seed1203-30s.events.json", import.meta.url);
const GOLDEN_SCRIPT: ScriptedInput[] = [
  { step: 300, dir: "left" },
  { step: 400, dir: "left" }, // at the edge: ignored, no event
  { step: 700, dir: "right" },
  { step: 701, dir: "right" },
  { step: 702, dir: "right" }, // edge again
  { step: 1200, dir: "left" },
  { step: 1500, dir: "right" },
  { step: 2000, dir: "left" },
  { step: 2001, dir: "right" },
  { step: 2800, dir: "right" },
  { step: 3300, dir: "left" },
];

function goldenRun(): string {
  const { events } = runScript({ seed: G.mainSeed, steps: 30 * HZ, inputs: GOLDEN_SCRIPT, t0: 1000, block: "B1", attempt: 1 });
  return JSON.stringify(events, null, 1) + "\n";
}

describe("golden determinism", () => {
  it("same seed and scripted input give a byte-identical event list", () => {
    const got = goldenRun();
    if (process.env.UPDATE_GOLDEN === "1" || !existsSync(GOLDEN_FILE)) writeFileSync(GOLDEN_FILE, got);
    expect(got).toBe(readFileSync(GOLDEN_FILE, "utf8"));
    expect(goldenRun()).toBe(got); // a second run in the same process too
  });

  it("every event parses as a valid game log event with t and t_sim_ms", () => {
    const { events } = runScript({ seed: G.mainSeed, steps: 30 * HZ, inputs: GOLDEN_SCRIPT, t0: 1000, block: "B1", attempt: 1 });
    expect(events.length).toBeGreaterThan(20);
    events.forEach((e, i) => {
      const r = parseLogEvent({ ...e, seq: i, run: "r1" });
      expect(r.ok, JSON.stringify(r)).toBe(true);
      expect(e.t - e.t_sim_ms).toBeCloseTo(1000, 9);
      expect(e.block).toBe("B1");
      expect(e.attempt).toBe(1);
    });
  });
});

/* ---------- helpers ---------- */

/** Obstacle blocked-lane sequence of a seed (independent of input). */
function blockedSequence(seed: number, obstacles: number, cfg = DEFAULT_CONFIG): number[][] {
  const steps = Math.ceil(((obstacles + 1) * 60_000) / cfg.game.requiredChangesPerMinute / (1000 / cfg.game.fixedStepHz));
  const { events } = runScript({ seed, steps, cfg });
  return events.filter((e) => e.ev === "obstacle_spawn").map((e) => (e.ev === "obstacle_spawn" ? e.d.blocked_lanes : []));
}

function randomInputs(rand: () => number, steps: number, count: number): ScriptedInput[] {
  const out: ScriptedInput[] = [];
  for (let i = 0; i < count; i++) {
    out.push({ step: Math.floor(rand() * steps), dir: (rand() < 0.5 ? "left" : "right") as GameInput });
  }
  return out;
}

/* ---------- the game never ends, speed is constant ---------- */

describe("property: the game never ends and speed is constant", () => {
  const STEPS = 6000; // 50 s, about 16 obstacles

  it("holds over many random input sequences and seeds", { timeout: 30_000 }, () => {
    const rand = mulberry32(99);
    for (let trial = 0; trial < 150; trial++) {
      const seed = Math.floor(rand() * 1e9);
      const inputs = randomInputs(rand, STEPS, Math.floor(rand() * 400));
      const sim = new GameSim({ seed });
      const events: GameEventDraft[] = [];
      let prevDistance = 0;
      const prevZ = new Map<number, number>();
      let prevHits = 0;
      const bad: string[] = [];
      const sorted = [...inputs].sort((a, b) => a.step - b.step);
      let next = 0;
      for (let n = 0; n < STEPS; n++) {
        const t = masterMs(sim.simTimeMs(n));
        while (next < sorted.length && sorted[next]!.step <= n) sim.input(sorted[next++]!.dir, t);
        events.push(...sim.step(t));
        const s = sim.snapshot();
        // time and distance advance by exactly one step, speed never changes (cheap checks, collected)
        const perStep = G.speedUnitsPerSecond / HZ;
        if (s.stepCount !== n + 1) bad.push(`step count at ${n}`);
        if (s.speedUnitsPerSecond !== G.speedUnitsPerSecond) bad.push(`speed at ${n}`);
        if (Math.abs(s.distanceUnits - prevDistance - perStep) > 1e-9) bad.push(`distance at ${n}`);
        prevDistance = s.distanceUnits;
        for (const o of s.obstacles) {
          const before = prevZ.get(o.id);
          if (before !== undefined && Math.abs(before - o.z - perStep) > 1e-9) bad.push(`obstacle ${o.id} z at ${n}`);
          prevZ.set(o.id, o.z);
        }
        // the ball stays on the track, the hit counter only goes up
        if (s.targetLane < 0 || s.targetLane >= G.laneCount) bad.push(`target lane at ${n}`);
        if (s.ballX < 0 || s.ballX > G.laneCount - 1) bad.push(`ball x at ${n}`);
        if (s.hits < prevHits) bad.push(`hits went down at ${n}`);
        prevHits = s.hits;
      }
      expect(bad).toEqual([]);
      // it kept spawning and resolving to the end: no game over, no reset
      const sum = summarizeGame(events);
      const expectedSpawns = Math.ceil(STEPS / (60_000 / G.requiredChangesPerMinute / STEP_MS));
      expect(sum.spawned).toBe(expectedSpawns);
      expect(sum.resolved).toBeGreaterThanOrEqual(expectedSpawns - 2);
      expect(sum.resolved).toBe(sum.passed + sum.collisions);
      // hits_total counts 1, 2, 3... with no reset
      const hitTotals = events.flatMap((e) => (e.ev === "collision" ? [e.d.hits_total] : []));
      hitTotals.forEach((h, i) => expect(h).toBe(i + 1));
      // t_sim_ms is never wrong and events are in time order
      events.forEach((e, i) => {
        expect(e.src).toBe("game");
        if (i > 0) expect(e.t_sim_ms).toBeGreaterThanOrEqual(events[i - 1]!.t_sim_ms);
      });
    }
  });

  it("each obstacle is spawned once and resolved once", () => {
    const rand = mulberry32(5);
    const { events } = runScript({ seed: 5, steps: 12_000, inputs: randomInputs(rand, 12_000, 300) });
    const spawned = new Set<number>();
    const resolved = new Set<number>();
    for (const e of events) {
      if (e.ev === "obstacle_spawn") {
        expect(spawned.has(e.d.obstacle)).toBe(false);
        spawned.add(e.d.obstacle);
      }
      if (e.ev === "collision" || e.ev === "obstacle_passed") {
        expect(spawned.has(e.d.obstacle)).toBe(true);
        expect(resolved.has(e.d.obstacle)).toBe(false);
        resolved.add(e.d.obstacle);
      }
    }
    expect(resolved.size).toBeGreaterThan(30);
  });

  it("the obstacle sequence does not depend on the input", () => {
    const rand = mulberry32(8);
    const quiet = runScript({ seed: 31, steps: 9000 }).events.filter((e) => e.ev === "obstacle_spawn");
    const busy = runScript({ seed: 31, steps: 9000, inputs: randomInputs(rand, 9000, 500) }).events.filter(
      (e) => e.ev === "obstacle_spawn",
    );
    const lanes = (es: GameEventDraft[]) => es.map((e) => (e.ev === "obstacle_spawn" ? [e.d.obstacle, e.t_sim_ms, e.d.blocked_lanes] : null));
    expect(lanes(busy)).toEqual(lanes(quiet));
  });

  it("key edge cases: edge presses are ignored, a lane change moves one lane", () => {
    const { events } = runScript({
      seed: 1,
      steps: 200,
      inputs: [
        { step: 1, dir: "left" },
        { step: 2, dir: "left" },
        { step: 3, dir: "left" },
        { step: 4, dir: "right" },
        { step: 4, dir: "right" },
        { step: 5, dir: "right" },
      ],
    });
    const changes = events.filter((e) => e.ev === "lane_change").map((e) => (e.ev === "lane_change" ? [e.d.from_lane, e.d.to_lane, e.d.key] : []));
    expect(changes).toEqual([
      [1, 0, "ArrowLeft"],
      [0, 1, "ArrowRight"],
      [1, 2, "ArrowRight"],
    ]);
  });
});

/* ---------- the guaranteed required-change rate ---------- */

/**
 * A bot that sees the whole obstacle list and dodges only the next unresolved obstacle, by one lane change to a
 * random adjacent free lane. If every obstacle really requires exactly one change and is dodgeable by one, the bot
 * gets zero collisions and makes exactly one change per obstacle.
 */
function runDodgeBot(seed: number, steps: number, cfg = DEFAULT_CONFIG) {
  const sim = new GameSim({ seed, cfg });
  const botRand = mulberry32(seed ^ 0x9e3779b9);
  const events: GameEventDraft[] = [];
  let dodges = 0;
  let neededChange = 0;
  const obstacleCount = () => sim.snapshot().spawned;
  for (let n = 0; n < steps; n++) {
    const t = masterMs(sim.simTimeMs(n));
    const s = sim.snapshot();
    const nextUnresolved = s.obstacles.filter((o) => o.z > cfg.game.obstacleLengthUnits / 2 - 1e-9 || n === 0).sort((a, b) => a.id - b.id)[0];
    if (nextUnresolved && s.targetLane === s.ballLane && nextUnresolved.blockedLanes.includes(s.targetLane)) {
      const free = [s.targetLane - 1, s.targetLane + 1].filter((l) => l >= 0 && l < cfg.game.laneCount && !nextUnresolved.blockedLanes.includes(l));
      expect(free.length, "every obstacle must be dodgeable with one change").toBeGreaterThan(0);
      const to = free[Math.floor(botRand() * free.length)]!;
      sim.input(to < s.targetLane ? "left" : "right", t);
      dodges += 1;
      neededChange += 1;
    }
    events.push(...sim.step(t));
  }
  return { events, dodges, neededChange, spawned: obstacleCount() };
}

describe("the required-change rate", () => {
  it("every obstacle requires exactly one change and is dodgeable: the bot never collides", () => {
    for (const seed of [1, 2, 3, 1203, 2204, 424242]) {
      const { events, dodges, spawned } = runDodgeBot(seed, 20_000);
      const sum = summarizeGame(events);
      expect(sum.collisions).toBe(0);
      expect(sum.resolved).toBeGreaterThan(40);
      // one lane change per obstacle that has come up for dodging
      expect(dodges).toBeGreaterThanOrEqual(sum.resolved);
      expect(dodges).toBeLessThanOrEqual(spawned);
      expect(sum.laneChanges).toBe(dodges);
    }
  });

  it("an idle player (never moves) is hit by every obstacle that blocks the centre lane, and the game goes on", () => {
    const { events } = runScript({ seed: 1203, steps: 30_000 });
    const sum = summarizeGame(events);
    expect(sum.collisions).toBeGreaterThan(10);
    expect(sum.passed + sum.collisions).toBe(sum.resolved);
    expect(sum.errorRate).toBeCloseTo(sum.collisions / sum.requiredResolved, 12);
  });

  it("achieves the configured required-change rate within 1 percent over 250 obstacles", () => {
    for (const rate of [20, 30, 37, 45]) {
      const cfg = createConfig({ game: { requiredChangesPerMinute: rate } });
      const obstacles = 250;
      const minutes = obstacles / rate;
      const steps = Math.round(minutes * 60 * HZ);
      const { events } = runScript({ seed: 77, steps, cfg });
      const spawns = events.filter((e) => e.ev === "obstacle_spawn");
      const required = spawns.filter((e) => e.ev === "obstacle_spawn" && e.d.requires_change);
      expect(required.length).toBe(spawns.length); // every obstacle requires a change
      expect(spawns.length).toBeGreaterThanOrEqual(200);
      const first = spawns[0]!.t_sim_ms;
      const last = spawns[spawns.length - 1]!.t_sim_ms;
      const measuredPerMinute = ((spawns.length - 1) / (last - first)) * 60_000;
      expect(Math.abs(measuredPerMinute - rate) / rate).toBeLessThan(0.01);
    }
  });

  it("blocks the right number of lanes: one or two of three, never all three, never none", () => {
    const seq = blockedSequence(1203, 300);
    expect(seq.length).toBeGreaterThanOrEqual(300);
    const sizes = new Set(seq.map((b) => b.length));
    expect([...sizes].sort()).toEqual([1, 2]);
    const wide = seq.filter((b) => b.length === 2).length / seq.length;
    expect(wide).toBeGreaterThan(0.3);
    expect(wide).toBeLessThan(0.8);
  });
});

/* ---------- seeds ---------- */

describe("seeds", () => {
  it("two different seeds give different obstacle sequences, the same seed gives the same", () => {
    const a = blockedSequence(1203, 60);
    const b = blockedSequence(2204, 60);
    const a2 = blockedSequence(1203, 60);
    expect(a2).toEqual(a);
    expect(b).not.toEqual(a);
    expect(blockedSequence(DEFAULT_CONFIG.game.practiceSeed, 60)).not.toEqual(blockedSequence(DEFAULT_CONFIG.game.mainSeed, 60));
  });
});

/* ---------- error rate arithmetic ---------- */

describe("error rate arithmetic", () => {
  const draft = <E extends GameEventDraft["ev"]>(ev: E, d: Extract<GameEventDraft, { ev: E }>["d"], t = 0): EventDraft =>
    ({ t: masterMs(t), t_sim_ms: t, src: "game", ev, block: "B1", attempt: 1, d }) as EventDraft;

  it("collisions divided by required-change obstacles on a hand-built case", () => {
    const events: EventDraft[] = [];
    // 6 obstacles that require a change: 2 collided, 4 passed. 2 obstacles that do not require one: 1 collided, 1 passed.
    for (let i = 0; i < 6; i++) events.push(draft("obstacle_spawn", { obstacle: i, blocked_lanes: [1], player_lane: 1, requires_change: true }));
    for (let i = 0; i < 2; i++) events.push(draft("collision", { obstacle: i, lane: 1, requires_change: true, hits_total: i + 1 }));
    for (let i = 2; i < 6; i++) events.push(draft("obstacle_passed", { obstacle: i, player_lane: 0, requires_change: true }));
    events.push(draft("obstacle_spawn", { obstacle: 6, blocked_lanes: [2], player_lane: 1, requires_change: false }));
    events.push(draft("obstacle_spawn", { obstacle: 7, blocked_lanes: [2], player_lane: 1, requires_change: false }));
    events.push(draft("collision", { obstacle: 6, lane: 2, requires_change: false, hits_total: 3 }));
    events.push(draft("obstacle_passed", { obstacle: 7, player_lane: 1, requires_change: false }));
    events.push(draft("lane_change", { from_lane: 1, to_lane: 0, key: "ArrowLeft" }));

    const s = summarizeGame(events);
    expect(s.spawned).toBe(8);
    expect(s.resolved).toBe(8);
    expect(s.collisions).toBe(3);
    expect(s.requiredResolved).toBe(6);
    expect(s.requiredCollisions).toBe(2);
    expect(s.errorRate).toBeCloseTo(2 / 6, 12);
    expect(s.laneChanges).toBe(1);
  });

  it("is null before any required obstacle resolves, and exact at the extremes", () => {
    expect(errorRate(0, 0)).toBeNull();
    expect(errorRate(0, 5)).toBe(0);
    expect(errorRate(5, 5)).toBe(1);
    expect(summarizeGame([]).errorRate).toBeNull();
  });
});
