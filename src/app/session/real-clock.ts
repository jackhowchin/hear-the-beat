/** The real master clock: `performance.now()` of this tab, and the browser's timers. The only real `ClockPort`. */
import type { ClockPort, LinkStatus, TimerHandle } from "../../shared/ports";
import { masterMs, type MasterMs } from "../../shared/time";

export function createRealClock(): ClockPort {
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
    status: (): LinkStatus => ({ name: "clock", state: "ok", detail: "performance.now() of this tab" }),
    dispose(): void {
      for (const t of timers.values()) clearTimeout(t);
      timers.clear();
    },
  };
}
