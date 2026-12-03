import { describe, expect, it } from "vitest";
import { DEFAULT_CONFIG } from "../../shared/config";
import type { EventDraft } from "../../shared/events";
import { masterMs } from "../../shared/time";
import { FakeClock } from "../../fakes/fake-clock";
import { ThreeGame } from "./runner";
import { runScript } from "./sim";

const G = DEFAULT_CONFIG.game;

function key(target: EventTarget, k: string, repeat = false): void {
  target.dispatchEvent(Object.assign(new Event("keydown", { cancelable: true }), { key: k, repeat }));
}

function setup(t0Offset = 0) {
  const clock = new FakeClock(5000);
  const keys = new EventTarget();
  const game = new ThreeGame({ clock, container: null, keyTarget: keys });
  const events: EventDraft[] = [];
  game.onEvent((e) => events.push(e));
  game.start({ segment: "B1", attempt: 1, seed: G.mainSeed, t0_master_ms: masterMs(5000 + t0Offset) });
  /** Advance the master clock in frame-sized hops, ticking at each, like a render loop. */
  const run = (ms: number, hopMs = 16.7) => {
    for (let left = ms; left > 0; left -= hopMs) {
      clock.advance(Math.min(hopMs, left));
      game.tick();
    }
  };
  return { clock, keys, game, events, run };
}

describe("ThreeGame as a GamePort (headless)", () => {
  it("matches the pure sim exactly, whatever the frame rate", () => {
    const expected = runScript({ seed: G.mainSeed, steps: 12 * G.fixedStepHz + 1, t0: 5000, block: "B1", attempt: 1 }).events;
    for (const hop of [4, 16.7, 33.3, 250]) {
      const { events, run } = setup();
      run(12_000, hop);
      const lastEvent = events[events.length - 1]!;
      const lastSim = lastEvent.src === "game" ? lastEvent.t_sim_ms : Infinity;
      const upTo = expected.filter((e) => e.t_sim_ms <= lastSim);
      expect(events.length).toBeGreaterThan(5);
      expect(JSON.stringify(events)).toBe(JSON.stringify(upTo.slice(0, events.length)));
    }
  });

  it("real keydown ArrowLeft and ArrowRight move one lane, repeats and other keys do nothing", () => {
    const { keys, run, events } = setup();
    run(100);
    key(keys, "ArrowLeft");
    run(50);
    key(keys, "ArrowLeft", true); // held key repeat
    key(keys, "a");
    run(50);
    key(keys, "ArrowRight");
    run(50);
    const changes = events.filter((e) => e.src === "game" && e.ev === "lane_change");
    expect(changes.map((e) => (e.src === "game" && e.ev === "lane_change" ? [e.d.from_lane, e.d.to_lane, e.d.key] : null))).toEqual([
      [1, 0, "ArrowLeft"],
      [0, 1, "ArrowRight"],
    ]);
  });

  it("input() is the same as the key, and a key before T0 is ignored", () => {
    const { game, run, events, clock } = setup(1000);
    game.input("left"); // clock is at 5000, T0 at 6000
    run(1100);
    game.input("right");
    run(100);
    void clock;
    const changes = events.filter((e) => e.src === "game" && e.ev === "lane_change");
    expect(changes).toHaveLength(1);
    expect(changes[0]!.t).toBeGreaterThanOrEqual(6000);
  });

  it("emits nothing before T0, stamps t - t_sim_ms = T0, and t never goes backwards", () => {
    const { run, events, keys } = setup(500);
    run(400);
    expect(events).toHaveLength(0);
    run(200);
    key(keys, "ArrowRight");
    run(8000);
    expect(events.length).toBeGreaterThan(5);
    let prev = -Infinity;
    for (const e of events) {
      if (e.src !== "game") throw new Error("not a game event");
      if (e.ev === "lane_change") expect(e.t_sim_ms + 5500).toBeGreaterThanOrEqual(e.t); // stamped with the key's own time
      else expect(e.t - e.t_sim_ms).toBeCloseTo(5500, 6);
      expect(e.t).toBeGreaterThanOrEqual(prev);
      prev = e.t;
    }
  });

  it("stop() ends the events, a second start() begins a fresh game, dispose() removes the key listener", () => {
    const { game, run, events, keys, clock } = setup();
    run(6000);
    const n = events.length;
    game.stop();
    run(6000);
    expect(events.length).toBe(n);
    key(keys, "ArrowLeft");
    run(100);
    expect(events.length).toBe(n);

    game.start({ segment: "B4", attempt: 2, seed: 1, t0_master_ms: clock.nowMs() });
    run(100);
    const last = events[events.length - 1]!;
    expect(last.block).toBe("B4");
    expect(last.attempt).toBe(2);
    expect(last.src === "game" && last.ev === "obstacle_spawn" && last.d.obstacle === 0).toBe(true);

    game.dispose();
    game.dispose(); // twice is fine
    const m = events.length;
    key(keys, "ArrowLeft");
    clock.advance(5000);
    game.tick();
    expect(events.length).toBe(m);
  });

  it("reports a LinkStatus", () => {
    const { game } = setup();
    const s = game.status();
    expect(s.name).toBe("game");
    expect(s.state).toBe("ok");
    expect(typeof s.detail).toBe("string");
  });
});
