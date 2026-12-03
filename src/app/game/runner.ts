/**
 * `ThreeGame`: the real `GamePort`. Wires the pure sim to the master clock, the keyboard and the three.js view.
 *
 * Frame-rate independence: every `tick()` runs as many fixed steps as the master clock says are due since T0
 * (step n is due at t0 + n * 1000 / hz), so a slow or bursty frame never changes the game, only how often it is drawn.
 * The master time of step n is exactly t0 + simTime(n), so events carry `t - t_sim_ms = t0`. A key carries the
 * master time at which it was pressed.
 *
 * With `container: null` the game runs headless (no view): the caller drives it with `tick()`. The dev page and the
 * session shell give it a container and it drives itself with requestAnimationFrame.
 */
import { DEFAULT_CONFIG, type Config } from "../../shared/config";
import type { ClockPort, EventSink, GameInput, GamePort, GameStart, LinkStatus, Unsubscribe } from "../../shared/ports";
import { masterMs, type MasterMs } from "../../shared/time";
import { GameSim, type GameSnapshot } from "./sim";
import { createGameView, type GameView } from "./view";

/** No rendered frame for this long while running is a failure (tab hidden, GPU stalled). */
const FRAME_STALL_FAIL_MS = 2000;
/** Frame intervals averaged for the fps reading. */
const FPS_WINDOW_FRAMES = 60;

export interface ThreeGameOptions {
  clock: ClockPort;
  cfg?: Config;
  /** Where to put the canvas and HUD. Null runs headless. */
  container?: HTMLElement | null;
  /** Where `keydown` is listened for. Default `window`. */
  keyTarget?: EventTarget | null;
  /** Show the hit-count HUD (default true). */
  hud?: boolean;
  raf?: (cb: () => void) => number;
  caf?: (handle: number) => void;
}

export class ThreeGame implements GamePort {
  private readonly clock: ClockPort;
  private readonly cfg: Config;
  private readonly view: GameView | null;
  private readonly keyTarget: EventTarget | null;
  private readonly raf: ((cb: () => void) => number) | null;
  private readonly caf: ((h: number) => void) | null;
  private readonly stepMs: number;
  private listeners = new Set<EventSink>();

  private sim: GameSim | null = null;
  private running = false;
  private t0 = 0;
  private rafHandle: number | null = null;
  private lastFrameAt: number | null = null;
  private frameDeltas: number[] = [];
  private disposed = false;

  constructor(opts: ThreeGameOptions) {
    this.clock = opts.clock;
    this.cfg = opts.cfg ?? DEFAULT_CONFIG;
    this.stepMs = 1000 / this.cfg.game.fixedStepHz;
    this.view = opts.container ? createGameView({ container: opts.container, cfg: this.cfg, hud: opts.hud ?? true }) : null;
    this.raf = this.view ? (opts.raf ?? ((cb) => requestAnimationFrame(cb))) : null;
    this.caf = this.view ? (opts.caf ?? ((h) => cancelAnimationFrame(h))) : null;
    this.keyTarget = opts.keyTarget === undefined ? (typeof window !== "undefined" ? window : null) : opts.keyTarget;
    this.keyTarget?.addEventListener("keydown", this.onKeyDown);
  }

  start(args: GameStart): void {
    if (this.disposed) return;
    this.stop();
    this.sim = new GameSim({ cfg: this.cfg, seed: args.seed, block: args.segment, attempt: args.attempt });
    this.t0 = args.t0_master_ms;
    this.running = true;
    this.frameDeltas = [];
    this.lastFrameAt = null;
    this.view?.reset();
    this.scheduleFrame();
  }

  stop(): void {
    this.running = false;
    if (this.rafHandle !== null) {
      this.caf?.(this.rafHandle);
      this.rafHandle = null;
    }
  }

  input(dir: GameInput): void {
    if (!this.running || !this.sim) return;
    const now = this.clock.nowMs();
    if (now < this.t0) return; // before T0 the game has not begun
    this.sim.input(dir, now);
  }

  /** Run every fixed step that is due at the current master time, emit the events, draw. Safe to call any time. */
  tick(): void {
    if (!this.running || !this.sim) return;
    const now = this.clock.nowMs();
    if (now >= this.t0) {
      const due = Math.floor((now - this.t0) / this.stepMs + 1e-9) + 1;
      while (this.sim.stepCount < due) {
        const t: MasterMs = masterMs(this.t0 + this.sim.simTimeMs(this.sim.stepCount));
        for (const draft of this.sim.step(t)) this.emit(draft);
      }
    }
    this.view?.render(this.sim.snapshot());
  }

  snapshot(): GameSnapshot | null {
    return this.sim ? this.sim.snapshot() : null;
  }

  onEvent(listener: EventSink): Unsubscribe {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  status(): LinkStatus {
    const name = "game";
    if (!this.view) return { name, state: "ok", detail: "headless (no view)" };
    if (!this.running) return { name, state: "ok", detail: "idle" };
    const now = this.clock.nowMs();
    if (this.lastFrameAt !== null && now - this.lastFrameAt > FRAME_STALL_FAIL_MS) {
      return { name, state: "fail", detail: `no frame drawn for ${Math.round(now - this.lastFrameAt)} ms` };
    }
    if (this.frameDeltas.length < 10) return { name, state: "ok", detail: "measuring fps" };
    const mean = this.frameDeltas.reduce((a, b) => a + b, 0) / this.frameDeltas.length;
    const fps = mean > 0 ? 1000 / mean : 0;
    const shown = Math.round(fps);
    return fps < this.cfg.game.fpsWarnBelow
      ? { name, state: "warn", detail: `render ${shown} fps, below ${this.cfg.game.fpsWarnBelow}` }
      : { name, state: "ok", detail: `render ${shown} fps` };
  }

  dispose(): void {
    if (this.disposed) return;
    this.stop();
    this.disposed = true;
    this.keyTarget?.removeEventListener("keydown", this.onKeyDown);
    this.listeners.clear();
    this.view?.dispose();
    this.sim = null;
  }

  private emit(draft: Parameters<EventSink>[0]): void {
    for (const l of this.listeners) {
      try {
        l(draft);
      } catch (err) {
        console.error("game event listener threw", err);
      }
    }
  }

  private scheduleFrame(): void {
    if (!this.raf || !this.running || this.rafHandle !== null) return;
    this.rafHandle = this.raf(this.frame);
  }

  private readonly frame = (): void => {
    this.rafHandle = null;
    if (!this.running) return;
    const now = this.clock.nowMs();
    if (this.lastFrameAt !== null) {
      this.frameDeltas.push(now - this.lastFrameAt);
      if (this.frameDeltas.length > FPS_WINDOW_FRAMES) this.frameDeltas.shift();
    }
    this.lastFrameAt = now;
    this.tick();
    this.scheduleFrame();
  };

  private readonly onKeyDown = (e: Event): void => {
    if (!this.running) return;
    const k = e as KeyboardEvent;
    const dir: GameInput | null =
      k.key === this.cfg.tilt.leftKey ? "left" : k.key === this.cfg.tilt.rightKey ? "right" : null;
    if (dir === null) return;
    k.preventDefault?.();
    if (k.repeat) return; // one lane per press, holding the key does nothing more
    this.input(dir);
  };
}
