/**
 * A real `ClockPort` over `performance.now()` and `setTimeout`, for the dev page and the end-to-end test.
 * The session shell owns the real master clock; this one exists so this lane can run without it.
 */
import type { ClockPort, LinkStatus, TimerHandle } from "../../shared/ports";
import { masterMs, type MasterMs } from "../../shared/time";

export function createPerformanceClock(): ClockPort {
  const timers = new Map<number, ReturnType<typeof setTimeout>>();
  let next = 1;
  return {
    nowMs: (): MasterMs => masterMs(performance.now()),
    setTimeout(fn: () => void, delayMs: number): TimerHandle {
      const id = next++;
      timers.set(
        id,
        setTimeout(() => {
          timers.delete(id);
          fn();
        }, delayMs),
      );
      return id;
    },
    clearTimeout(handle: TimerHandle): void {
      const t = timers.get(handle);
      if (t !== undefined) clearTimeout(t);
      timers.delete(handle);
    },
    status: (): LinkStatus => ({ name: "clock", state: "ok", detail: "performance.now()" }),
    dispose(): void {
      for (const t of timers.values()) clearTimeout(t);
      timers.clear();
    },
  };
}
