/**
 * FAKE. A scripted stand-in for the gray-box runner (lane M4 replaces it behind `GamePort`). Deterministic from
 * the seed: an obstacle every `60000 / requiredChangesPerMinute` ms, each blocking one random lane, resolved
 * after the travel time. It never stops. Emits game events with both `t` (master) and `t_sim_ms`.
 */
import { DEFAULT_CONFIG, type Config } from "../../shared/config";
import type { Attempt, SegmentId } from "../../shared/ids";
import type { ClockPort, EventSink, GameInput, GamePort, GameStart, LinkStatus, TimerHandle, Unsubscribe } from "../../shared/ports";
import type { MasterMs } from "../../shared/time";

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export class FakeGame implements GamePort {
  private readonly clock: ClockPort;
  private readonly cfg: Config;
  private listeners = new Set<EventSink>();
  private timers = new Set<TimerHandle>();
  private running = false;
  private segment: SegmentId | null = null;
  private attempt: Attempt | null = null;
  private t0: MasterMs | null = null;
  private lane = 1;
  private hits = 0;
  private passed = 0;

  constructor(opts: { clock: ClockPort; cfg?: Config }) {
    this.clock = opts.clock;
    this.cfg = opts.cfg ?? DEFAULT_CONFIG;
  }

  private after(ms: number, fn: () => void): void {
    const h = this.clock.setTimeout(() => {
      this.timers.delete(h);
      if (this.running) fn();
    }, ms);
    this.timers.add(h);
  }

  private ctx() {
    const t = this.clock.nowMs();
    return { t, t_sim_ms: Math.max(0, t - (this.t0 ?? t)), block: this.segment, attempt: this.attempt };
  }

  private emit(draft: Parameters<EventSink>[0]): void {
    for (const l of this.listeners) l(draft);
  }

  start(args: GameStart): void {
    this.running = true;
    this.segment = args.segment;
    this.attempt = args.attempt;
    this.t0 = args.t0_master_ms;
    this.lane = Math.floor(this.cfg.game.laneCount / 2);
    this.hits = 0;
    this.passed = 0;
    const rand = mulberry32(args.seed);
    const spawnEveryMs = 60_000 / this.cfg.game.requiredChangesPerMinute;
    const travelMs = (this.cfg.game.obstacleSpawnAheadUnits / this.cfg.game.speedUnitsPerSecond) * 1000;
    let id = 0;
    const spawn = () => {
      const obstacle = id++;
      const blocked = Math.floor(rand() * this.cfg.game.laneCount);
      this.emit({ ...this.ctx(), src: "game", ev: "obstacle_spawn", d: { obstacle, blocked_lanes: [blocked], player_lane: this.lane, requires_change: blocked === this.lane } });
      const requiresAtSpawn = blocked === this.lane;
      this.after(travelMs, () => {
        if (this.lane === blocked) {
          this.hits += 1;
          this.emit({ ...this.ctx(), src: "game", ev: "collision", d: { obstacle, lane: this.lane, requires_change: requiresAtSpawn, hits_total: this.hits } });
        } else {
          this.passed += 1;
          this.emit({ ...this.ctx(), src: "game", ev: "obstacle_passed", d: { obstacle, player_lane: this.lane, requires_change: requiresAtSpawn } });
        }
        this.emit({ ...this.ctx(), src: "game", ev: "score", d: { hits_total: this.hits, obstacles_passed: this.passed } });
      });
      this.after(spawnEveryMs, spawn);
    };
    this.after(Math.max(0, args.t0_master_ms - this.clock.nowMs()), spawn);
  }

  input(dir: GameInput): void {
    if (!this.running) return;
    const to = dir === "left" ? this.lane - 1 : this.lane + 1;
    if (to < 0 || to >= this.cfg.game.laneCount) return;
    const from = this.lane;
    this.lane = to;
    this.emit({ ...this.ctx(), src: "game", ev: "lane_change", d: { from_lane: from, to_lane: to, key: dir === "left" ? "ArrowLeft" : "ArrowRight" } });
  }

  stop(): void {
    this.running = false;
    for (const h of this.timers) this.clock.clearTimeout(h);
    this.timers.clear();
  }

  onEvent(listener: EventSink): Unsubscribe {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  status(): LinkStatus {
    return { name: "game", state: "ok", detail: "FAKE scripted game" };
  }

  dispose(): void {
    this.stop();
    this.listeners.clear();
  }
}
