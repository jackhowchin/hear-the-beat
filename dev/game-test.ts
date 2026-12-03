/** Dev page for lane M4: play the game with the arrow keys and watch the measured quantities. Not part of the rig. */
import { DEFAULT_CONFIG } from "../src/shared/config";
import type { EventDraft } from "../src/shared/events";
import type { ClockPort, LinkStatus, TimerHandle } from "../src/shared/ports";
import { masterMs, type MasterMs } from "../src/shared/time";
import { summarizeGame, ThreeGame } from "../src/app/game";

/** A throwaway real clock for this page only. The session shell owns the real one. */
const clock: ClockPort = {
  nowMs: (): MasterMs => masterMs(performance.now()),
  setTimeout: (fn, ms): TimerHandle => window.setTimeout(fn, ms),
  clearTimeout: (h) => window.clearTimeout(h),
  status: (): LinkStatus => ({ name: "clock", state: "ok", detail: "page clock" }),
  dispose: () => {},
};

const params = new URLSearchParams(location.search);
const seedParam = Number(params.get("seed"));
const seed = Number.isFinite(seedParam) && params.has("seed") ? seedParam : DEFAULT_CONFIG.game.mainSeed;

const stage = document.getElementById("stage") as HTMLElement;
const statsEl = document.getElementById("stats") as HTMLTableElement;

const game = new ThreeGame({ clock, container: stage });
const events: EventDraft[] = [];
game.onEvent((e) => events.push(e));
game.start({ segment: "B1", attempt: 1, seed, t0_master_ms: clock.nowMs() });

function pct(x: number | null): string {
  return x === null ? "n/a" : `${(x * 100).toFixed(1)} %`;
}

function paint(): void {
  const s = summarizeGame(events);
  const snap = game.snapshot();
  const st = game.status();
  const rows: [string, string][] = [
    ["seed", String(seed)],
    ["sim time", snap ? `${(snap.tSimMs / 1000).toFixed(1)} s` : "-"],
    ["hits", String(s.collisions)],
    ["obstacles passed", String(s.passed)],
    ["required changes (resolved)", String(s.requiredResolved)],
    ["lane changes (keys)", String(s.laneChanges)],
    ["error rate", pct(s.errorRate)],
    ["game status", `${st.state}: ${st.detail}`],
  ];
  statsEl.replaceChildren(
    ...rows.map(([k, v]) => {
      const tr = document.createElement("tr");
      const a = document.createElement("td");
      const b = document.createElement("td");
      a.textContent = k;
      b.textContent = v;
      tr.append(a, b);
      return tr;
    }),
  );
}
paint();
window.setInterval(paint, 250);

// For checks from the console or a test driver.
Object.assign(window, { __game: game, __events: events });
