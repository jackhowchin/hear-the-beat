/** The real master clock for browser code: `performance.now()` and `setTimeout`. Used by the dev page. */
import type { ClockPort, LinkStatus } from "../../shared/ports";
import { masterMs } from "../../shared/time";

export function createBrowserClock(): ClockPort {
  return {
    nowMs: () => masterMs(performance.now()),
    setTimeout: (fn, delayMs) => window.setTimeout(fn, delayMs),
    clearTimeout: (h) => window.clearTimeout(h),
    status: (): LinkStatus => ({ name: "clock", state: "ok", detail: "performance.now()" }),
    dispose: () => {},
  };
}
