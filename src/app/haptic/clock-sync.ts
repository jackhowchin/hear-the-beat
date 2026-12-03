/**
 * Pure clock-sync estimator for the haptic link (engineering plan section 5). No timers, no sockets, no
 * `performance.now()`: it is fed finished ping-pong samples and answers "what is the phone clock minus the
 * master clock at master time T".
 *
 * Maths (NTP style, t0 and t3 on the master clock, t1 and t2 on the phone clock):
 *   rtt    = (t3 - t0) - (t2 - t1)
 *   offset = ((t1 - t0) + (t2 - t3)) / 2        // phone minus master
 * The offset is exact only when the two one-way delays are equal. With a one-way delay split of (d1, d2) the
 * error is (d1 - d2) / 2, bounded by rtt / 2 in the worst case. A probe with a small RTT bounds that error
 * tightly, which is why we keep only the low-RTT probes (the min-RTT filter) and report `max_error_ms`
 * (minimum RTT over two) as the honest worst case. Asymmetry itself cannot be seen from the samples.
 *
 * Drift: the two crystals run at slightly different rates (tens of ppm). When the kept samples span enough
 * time, a least-squares line offset = a + b * (mid - ref) is fitted to them and evaluated at the requested
 * master time, so a sync taken some seconds before T0 still lands on the right phone time. A burst of probes
 * inside 100 ms carries no slope information, so below `minDriftSpanMs` the slope is not fitted (it would be
 * noise) and the constant offset is used.
 */
import { DEFAULT_CONFIG, type ClockSyncConfig } from "../../shared/config";
import { syncSample } from "../../shared/protocols/haptic";
import type { ClockSyncEstimate } from "../../shared/time";

export interface SyncSample {
  t0: number;
  t1: number;
  t2: number;
  t3: number;
  rtt_ms: number;
  offset_ms: number;
  /** Master time of the probe's midpoint, (t0 + t3) / 2: where on the master timeline the offset applies. */
  mid_ms: number;
}

/** The estimator's tunables are `Config.haptic.clockSync`; a test may override single fields. */
export type ClockSyncOptions = ClockSyncConfig;

/** The default values, for tests and callers that have no config in hand. */
export const DEFAULT_CLOCK_SYNC_OPTIONS: ClockSyncOptions = DEFAULT_CONFIG.haptic.clockSync;

export interface ClockModel {
  /** Phone clock minus master clock at `at_master_ms`, drift applied when a slope was fitted. */
  client_minus_master_ms: number;
  /** Fitted slope in parts per million (phone ticks faster than master when positive), or null when not fitted. */
  drift_ppm: number | null;
  /** Smallest RTT in the window. */
  rtt_min_ms: number;
  rtt_median_ms: number;
  /** Worst-case offset error from asymmetric delay: half the minimum RTT. */
  max_error_ms: number;
  /** Spread (standard deviation) of the kept samples around the model. High means jitter, not necessarily error. */
  residual_sd_ms: number;
  samples_in_window: number;
  samples_kept: number;
  /** Master time the model was evaluated at. */
  at_master_ms: number;
  /** Master midpoint of the newest sample, so a caller can see how stale the model is. */
  newest_mid_ms: number;
}

const median = (xs: number[]): number => {
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
};

export class ClockSyncEstimator {
  private samples: SyncSample[] = [];
  private readonly opts: ClockSyncOptions;

  constructor(opts: Partial<ClockSyncOptions> = {}) {
    this.opts = { ...DEFAULT_CLOCK_SYNC_OPTIONS, ...opts };
  }

  /** Add one finished probe. Returns the sample with its own rtt and offset. Rejects impossible ones (negative RTT). */
  add(t0: number, t1: number, t2: number, t3: number): SyncSample | null {
    const { rtt_ms, offset_ms } = syncSample(t0, t1, t2, t3);
    // A negative RTT means the clocks or the timestamps are broken (a pong for a ping we never sent, a clock jump).
    if (!Number.isFinite(rtt_ms) || !Number.isFinite(offset_ms) || rtt_ms < 0) return null;
    const s: SyncSample = { t0, t1, t2, t3, rtt_ms, offset_ms, mid_ms: (t0 + t3) / 2 };
    this.samples.push(s);
    const newest = Math.max(...this.samples.map((x) => x.mid_ms));
    this.samples = this.samples.filter((x) => x.mid_ms >= newest - this.opts.windowMs);
    if (this.samples.length > this.opts.maxSamples) this.samples.splice(0, this.samples.length - this.opts.maxSamples);
    return s;
  }

  count(): number {
    return this.samples.length;
  }

  reset(): void {
    this.samples = [];
  }

  /** The sample with the lowest RTT in the window, or null when empty. */
  best(): SyncSample | null {
    let b: SyncSample | null = null;
    for (const s of this.samples) if (!b || s.rtt_ms < b.rtt_ms) b = s;
    return b;
  }

  /** The model evaluated at master time `atMasterMs`, or null with no samples. */
  model(atMasterMs: number): ClockModel | null {
    const all = this.samples;
    if (all.length === 0) return null;
    const rttMin = Math.min(...all.map((s) => s.rtt_ms));
    // Min-RTT filter per time bucket, so one lucky old probe cannot leave the fit with nothing recent.
    const newest = Math.max(...all.map((s) => s.mid_ms));
    const buckets = new Map<number, SyncSample[]>();
    for (const s of all) {
      const key = Math.floor((newest - s.mid_ms) / this.opts.bucketMs);
      const list = buckets.get(key);
      if (list) list.push(s);
      else buckets.set(key, [s]);
    }
    const kept: SyncSample[] = [];
    for (const list of buckets.values()) {
      const bMin = Math.min(...list.map((s) => s.rtt_ms));
      if (bMin > rttMin + this.opts.bucketSlackMs) continue;
      for (const s of list) if (s.rtt_ms <= bMin + this.opts.rttSlackMs) kept.push(s);
    }

    const mids = kept.map((s) => s.mid_ms);
    const span = Math.max(...mids) - Math.min(...mids);
    const ref = mids.reduce((a, b) => a + b, 0) / mids.length;
    const meanOff = kept.reduce((a, s) => a + s.offset_ms, 0) / kept.length;

    let slope: number | null = null;
    if (kept.length >= this.opts.minDriftSamples && span >= this.opts.minDriftSpanMs) {
      let sxx = 0;
      let sxy = 0;
      for (const s of kept) {
        const dx = s.mid_ms - ref;
        sxx += dx * dx;
        sxy += dx * (s.offset_ms - meanOff);
      }
      const b = sxx > 0 ? sxy / sxx : 0;
      if (Math.abs(b * 1e6) <= this.opts.maxPlausibleDriftPpm) slope = b;
    }

    // Without a slope the constant is the median of the kept offsets: robust to one odd probe, and the
    // kept set is a short burst (span below minDriftSpanMs) so drift inside it is a fraction of a millisecond.
    const constant = slope === null ? median(kept.map((s) => s.offset_ms)) : meanOff;
    const at = (t: number): number => (slope === null ? constant : constant + slope * (t - ref));

    const resid = kept.map((s) => s.offset_ms - at(s.mid_ms));
    const rm = resid.reduce((a, b) => a + b, 0) / resid.length;
    const sd = kept.length > 1 ? Math.sqrt(resid.reduce((a, r) => a + (r - rm) ** 2, 0) / (kept.length - 1)) : 0;

    return {
      client_minus_master_ms: at(atMasterMs),
      drift_ppm: slope === null ? null : slope * 1e6,
      rtt_min_ms: rttMin,
      rtt_median_ms: median(all.map((s) => s.rtt_ms)),
      max_error_ms: rttMin / 2,
      residual_sd_ms: sd,
      samples_in_window: all.length,
      samples_kept: kept.length,
      at_master_ms: atMasterMs,
      newest_mid_ms: newest,
    };
  }

  /** The model as the contract's `ClockSyncEstimate`, evaluated at `atMasterMs` (pass T0 for a block start). */
  estimate(atMasterMs: number): ClockSyncEstimate | null {
    const m = this.model(atMasterMs);
    if (!m) return null;
    return { client_minus_master_ms: m.client_minus_master_ms, rtt_ms: m.rtt_min_ms, probes_used: m.samples_kept };
  }
}
