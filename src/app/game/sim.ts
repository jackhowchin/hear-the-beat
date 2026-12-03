/**
 * The pure game simulation. No wall clock, no Math.random, no rendering, no DOM.
 *
 * Fixed step (`cfg.game.fixedStepHz`, 120). Step n happens at sim time n * 1000 / hz ms. The ball sits at z = 0 and
 * the world moves toward it at a constant `speedUnitsPerSecond`. Obstacles spawn `obstacleSpawnAheadUnits` ahead,
 * one every 60000 / requiredChangesPerMinute ms, and are resolved when their front edge reaches the ball: if the
 * lane nearest to the ball's lateral position is blocked it is a collision (hit counter +1, play goes on), else a
 * pass. There is no game over, no reset, no pause, and nothing ever changes the speed.
 *
 * Time: the caller passes the master time of every step (`step(tMaster)`) and of every key (`input(dir, tMaster)`).
 * A key is applied at the first step whose master time is at or after the key's. Events carry that master time as
 * `t` (a lane change carries the key's own time) and the sim time as `t_sim_ms`.
 */
import { DEFAULT_CONFIG, type Config } from "../../shared/config";
import type { EventDraft, Lane } from "../../shared/events";
import type { Attempt, SegmentId } from "../../shared/ids";
import type { GameInput } from "../../shared/ports";
import { masterMs, type MasterMs } from "../../shared/time";
import { planObstacle } from "./generator";
import { mulberry32 } from "./prng";

export type GameEventDraft = Extract<EventDraft, { src: "game" }>;

/** How far behind the ball a resolved obstacle stays in the snapshot before it is dropped (view only). */
const KEEP_BEHIND_UNITS = 12;

export interface ObstacleSnapshot {
  id: number;
  /** Distance ahead of the ball to the obstacle centre, in units. Negative once it has passed. */
  z: number;
  blockedLanes: readonly Lane[];
  /** The lane in which the ball hit this obstacle, or null (not hit, or not resolved yet). */
  hitLane: Lane | null;
}

export interface GameSnapshot {
  stepCount: number;
  tSimMs: number;
  distanceUnits: number;
  speedUnitsPerSecond: number;
  /** Lateral position of the ball in lane units (0 = leftmost lane, fractional while sliding). */
  ballX: number;
  /** Lane the ball occupies now (nearest lane). */
  ballLane: Lane;
  /** Lane the ball is heading to (the last key). */
  targetLane: Lane;
  hits: number;
  /** Obstacles passed without a hit. */
  passed: number;
  /** Obstacles resolved so far (passed plus hit). */
  resolved: number;
  spawned: number;
  obstacles: readonly ObstacleSnapshot[];
}

interface Obstacle {
  id: number;
  spawnStep: number;
  blocked: Lane[];
  resolved: boolean;
  hitLane: Lane | null;
}

interface PendingKey {
  dir: GameInput;
  t: MasterMs;
}

export interface GameSimOptions {
  cfg?: Config;
  seed: number;
  block?: SegmentId | null;
  attempt?: Attempt | null;
}

export class GameSim {
  private readonly cfg: Config;
  private readonly block: SegmentId | null;
  private readonly attempt: Attempt | null;
  private readonly rng: () => number;
  private readonly stepMs: number;
  private readonly spacingSteps: number;
  private readonly travelSteps: number;
  private readonly keepSteps: number;
  private readonly slidePerStep: number;

  private n = 0;
  private x: number;
  private target: Lane;
  private possible: Lane[];
  private obstacles: Obstacle[] = [];
  private nextId = 0;
  private keys: PendingKey[] = [];
  private hits = 0;
  private passed = 0;

  constructor(opts: GameSimOptions) {
    const cfg = opts.cfg ?? DEFAULT_CONFIG;
    const g = cfg.game;
    if (!(g.fixedStepHz > 0) || !(g.speedUnitsPerSecond > 0) || !(g.requiredChangesPerMinute > 0) || g.laneCount < 2) {
      throw new RangeError("invalid game config");
    }
    this.cfg = cfg;
    this.block = opts.block ?? null;
    this.attempt = opts.attempt ?? null;
    this.rng = mulberry32(opts.seed);
    this.stepMs = 1000 / g.fixedStepHz;
    this.spacingSteps = Math.max(1, Math.round(((60_000 / g.requiredChangesPerMinute) * g.fixedStepHz) / 1000));
    const frontAhead = g.obstacleSpawnAheadUnits - g.obstacleLengthUnits / 2;
    this.travelSteps = Math.max(1, Math.ceil((frontAhead / g.speedUnitsPerSecond) * g.fixedStepHz - 1e-9));
    this.keepSteps = Math.ceil((KEEP_BEHIND_UNITS / g.speedUnitsPerSecond) * g.fixedStepHz);
    this.slidePerStep = g.laneChangeDurationMs > 0 ? this.stepMs / g.laneChangeDurationMs : Infinity;
    this.target = Math.floor(g.laneCount / 2);
    this.x = this.target;
    this.possible = [this.target];
  }

  get stepCount(): number {
    return this.n;
  }

  /** Sim time of step `n`, ms. */
  simTimeMs(n: number): number {
    return n * this.stepMs;
  }

  /** Queue a key press. It is applied at the first step whose master time is at or after `tMaster`. */
  input(dir: GameInput, tMaster: MasterMs): void {
    this.keys.push({ dir, t: tMaster });
  }

  /** Advance one fixed step. `tMaster` is the master time of this step. Returns the events it produced, in order. */
  step(tMaster: MasterMs): GameEventDraft[] {
    const g = this.cfg.game;
    const n = this.n;
    const tSim = this.simTimeMs(n);
    const out: GameEventDraft[] = [];
    const base = { src: "game" as const, block: this.block, attempt: this.attempt, t_sim_ms: tSim };

    // 1. keys that are due
    while (this.keys.length > 0 && this.keys[0]!.t <= tMaster) {
      const k = this.keys.shift()!;
      const to = k.dir === "left" ? this.target - 1 : this.target + 1;
      if (to < 0 || to >= g.laneCount) continue; // at the edge: nothing happens, nothing is logged
      const from = this.target;
      this.target = to;
      out.push({
        ...base,
        t: k.t,
        ev: "lane_change",
        d: { from_lane: from, to_lane: to, key: k.dir === "left" ? "ArrowLeft" : "ArrowRight" },
      });
    }

    // 2. the ball slides toward its target lane at a constant rate
    const dx = this.target - this.x;
    this.x = Math.abs(dx) <= this.slidePerStep ? this.target : this.x + Math.sign(dx) * this.slidePerStep;

    // 3. spawn
    if (n % this.spacingSteps === 0) {
      const plan = planObstacle(this.rng, g.laneCount, this.possible, g.twoLaneObstacleProbability);
      this.possible = plan.possibleAfter;
      const id = this.nextId++;
      this.obstacles.push({ id, spawnStep: n, blocked: plan.blocked, resolved: false, hitLane: null });
      out.push({
        ...base,
        t: tMaster,
        ev: "obstacle_spawn",
        d: { obstacle: id, blocked_lanes: [...plan.blocked], player_lane: this.target, requires_change: true },
      });
    }

    // 4. resolve obstacles whose front edge has reached the ball
    const lane = this.currentLane();
    for (const o of this.obstacles) {
      if (o.resolved || n - o.spawnStep < this.travelSteps) continue;
      o.resolved = true;
      if (o.blocked.includes(lane)) {
        o.hitLane = lane;
        this.hits += 1;
        out.push({
          ...base,
          t: tMaster,
          ev: "collision",
          d: { obstacle: o.id, lane, requires_change: true, hits_total: this.hits },
        });
      } else {
        this.passed += 1;
        out.push({ ...base, t: tMaster, ev: "obstacle_passed", d: { obstacle: o.id, player_lane: lane, requires_change: true } });
      }
      out.push({ ...base, t: tMaster, ev: "score", d: { hits_total: this.hits, obstacles_passed: this.passed } });
    }

    // 5. drop obstacles that are well behind the ball
    this.obstacles = this.obstacles.filter((o) => !(o.resolved && n - o.spawnStep >= this.travelSteps + this.keepSteps));

    this.n += 1;
    return out;
  }

  snapshot(): GameSnapshot {
    const g = this.cfg.game;
    const resolved = this.hits + this.passed;
    return {
      stepCount: this.n,
      tSimMs: this.simTimeMs(this.n),
      distanceUnits: (this.n * g.speedUnitsPerSecond) / g.fixedStepHz,
      speedUnitsPerSecond: g.speedUnitsPerSecond,
      ballX: this.x,
      ballLane: this.currentLane(),
      targetLane: this.target,
      hits: this.hits,
      passed: this.passed,
      resolved,
      spawned: this.nextId,
      obstacles: this.obstacles.map((o) => ({
        id: o.id,
        z: g.obstacleSpawnAheadUnits - (g.speedUnitsPerSecond * (this.n - o.spawnStep)) / g.fixedStepHz,
        blockedLanes: o.blocked,
        hitLane: o.hitLane,
      })),
    };
  }

  private currentLane(): Lane {
    return Math.min(this.cfg.game.laneCount - 1, Math.max(0, Math.round(this.x)));
  }
}

export interface ScriptedInput {
  /** The step index at which the key is applied. */
  step: number;
  dir: GameInput;
}

/** Run a whole scripted game with no clock: master time of step n is `t0 + n * 1000 / hz`. For tests and tools. */
export function runScript(opts: {
  seed: number;
  steps: number;
  inputs?: readonly ScriptedInput[];
  t0?: number;
  cfg?: Config;
  block?: SegmentId | null;
  attempt?: Attempt | null;
}): { events: GameEventDraft[]; sim: GameSim } {
  const t0 = opts.t0 ?? 0;
  const sim = new GameSim(opts);
  const events: GameEventDraft[] = [];
  const inputs = [...(opts.inputs ?? [])].sort((a, b) => a.step - b.step);
  let next = 0;
  for (let n = 0; n < opts.steps; n++) {
    const t = masterMs(t0 + sim.simTimeMs(n));
    while (next < inputs.length && inputs[next]!.step <= n) {
      sim.input(inputs[next]!.dir, t);
      next++;
    }
    events.push(...sim.step(t));
  }
  return { events, sim };
}
