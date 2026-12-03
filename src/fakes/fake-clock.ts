/** FAKE. A virtual master clock: time only moves when `advance` is called, so a fake session is deterministic. */
import { masterMs, type MasterMs } from "../shared/time";
import type { ClockPort, LinkStatus, TimerHandle } from "../shared/ports";

interface Timer {
  id: TimerHandle;
  at: number;
  fn: () => void;
}

export class FakeClock implements ClockPort {
  private t: number;
  private nextId = 1;
  private timers: Timer[] = [];

  constructor(startMs = 0) {
    this.t = startMs;
  }

  nowMs(): MasterMs {
    return masterMs(this.t);
  }

  setTimeout(fn: () => void, delayMs: number): TimerHandle {
    const id = this.nextId++;
    this.timers.push({ id, at: this.t + Math.max(0, delayMs), fn });
    return id;
  }

  clearTimeout(handle: TimerHandle): void {
    this.timers = this.timers.filter((x) => x.id !== handle);
  }

  /** Move time forward by `ms`, running every timer that falls due, in time order (ties in creation order). */
  advance(ms: number): void {
    const target = this.t + ms;
    for (;;) {
      const due = this.timers.filter((x) => x.at <= target).sort((a, b) => a.at - b.at || a.id - b.id)[0];
      if (!due) break;
      this.timers = this.timers.filter((x) => x !== due);
      this.t = due.at;
      due.fn();
    }
    this.t = target;
  }

  pendingTimers(): number {
    return this.timers.length;
  }

  status(): LinkStatus {
    return { name: "clock", state: "ok", detail: "FAKE virtual clock" };
  }

  dispose(): void {
    this.timers = [];
  }
}
