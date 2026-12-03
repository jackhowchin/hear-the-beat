/**
 * The real tab-side `HapticPort` (contracts.md "Haptic path and clock owner"). The TAB is the protocol
 * server: master time is its `performance.now()` (through `ClockPort`), so this class runs the clock sync,
 * sends the pattern, and emits every phone event itself with `t` = the moment the frame arrived here.
 * The Node hub only relays frames.
 *
 * Order the session shell follows: `syncClock`, THEN `pickT0`, then `startBlock`. `startBlock` sends
 * `start_at_client_ms = hapticStartAtClientMs(estimate at T0, T0, hapticPreAdvanceMs)`: the pre-advance is
 * SUBTRACTED, a late motor starts earlier.
 */
import { DEFAULT_CONFIG, type Config } from "../../shared/config";
import type { EventDraft } from "../../shared/events";
import type { Attempt, SegmentId } from "../../shared/ids";
import {
  parseHapticClientMsg,
  type HapticClientMsg,
  type HapticServerMsg,
} from "../../shared/protocols/haptic";
import { parseHubToAppMsg } from "../../shared/protocols/hub";
import type {
  ClockPort,
  EventSink,
  HapticBlockStart,
  HapticPort,
  HapticStartResult,
  LinkStatus,
  PreflightResult,
  TimerHandle,
  Unsubscribe,
} from "../../shared/ports";
import { buildAhapPattern } from "../../shared/schedule";
import { hapticStartAtClientMs, type ClockSyncEstimate, type MasterMs } from "../../shared/time";
import { ClockSyncEstimator, type ClockSyncOptions } from "./clock-sync";
import type { HapticTransport } from "./transport";

type Phase = "pre_block" | "in_block" | "idle";
type Msg<T extends HapticClientMsg["type"]> = Extract<HapticClientMsg, { type: T }>;

export interface TabHapticPortOptions {
  clock: ClockPort;
  transport: HapticTransport;
  cfg?: Config;
  syncOptions?: Partial<ClockSyncOptions>;
  /** Run an idle probe every `clockSyncIntervalMs` while a phone is connected (feeds drift and keeps the estimate fresh). Default true. */
  keepAlive?: boolean;
}

export class TabHapticPort implements HapticPort {
  private readonly clock: ClockPort;
  private readonly transport: HapticTransport;
  private readonly cfg: Config;
  private readonly keepAlive: boolean;
  private readonly estimator: ClockSyncEstimator;
  private readonly listeners = new Set<EventSink>();
  private readonly unsubs: Unsubscribe[] = [];

  private connected = false;
  private lost = false;
  private armed = false;
  private engineRunning = false;
  private lastHeartbeatAt: MasterMs | null = null;
  private lastMinRttMs: number | null = null;
  private preAdvance: number;

  private pingId = 0;
  private probeNo = 0;
  private syncing = false;
  private readonly pendingProbes = new Map<number, { t0: MasterMs; phase: Phase; resolve: (ok: boolean) => void; timer: TimerHandle }>();
  private pendingReady: { block: SegmentId; attempt: Attempt; resolve: (m: Msg<"pattern_ready"> | null) => void } | null = null;
  private pendingPreflight = new Map<number, (m: Msg<"preflight_result"> | null) => void>();
  private preflightId = 0;
  private current: { segment: SegmentId; attempt: Attempt; until: MasterMs } | null = null;

  private heartbeatTimer: TimerHandle | null = null;
  private keepAliveTimer: TimerHandle | null = null;
  private disposed = false;

  constructor(opts: TabHapticPortOptions) {
    this.clock = opts.clock;
    this.transport = opts.transport;
    this.cfg = opts.cfg ?? DEFAULT_CONFIG;
    this.keepAlive = opts.keepAlive ?? true;
    this.preAdvance = this.cfg.haptic.hapticPreAdvanceMs;
    this.estimator = new ClockSyncEstimator({ ...this.cfg.haptic.clockSync, ...opts.syncOptions });
    this.unsubs.push(this.transport.onFrame((f) => this.onFrame(f)));
    this.unsubs.push(this.transport.onClose(() => this.markLost()));
  }

  /* ---------- pre-advance ---------- */

  preAdvanceMs(): number {
    return this.preAdvance;
  }

  setPreAdvanceMs(ms: number): void {
    if (!Number.isFinite(ms)) throw new RangeError(`pre-advance must be a finite number of ms, got ${ms}`);
    this.preAdvance = ms;
  }

  /* ---------- events ---------- */

  private emit(draft: EventDraft): void {
    for (const l of this.listeners) l(draft);
  }

  private blockNow(): { block: SegmentId | null; attempt: Attempt | null } {
    const c = this.current;
    if (c && this.clock.nowMs() <= c.until) return { block: c.segment, attempt: c.attempt };
    return { block: null, attempt: null };
  }

  private base() {
    return { t: this.clock.nowMs(), ...this.blockNow() };
  }

  private send(msg: HapticServerMsg): void {
    this.transport.send(msg);
  }

  /* ---------- incoming ---------- */

  private onFrame(frame: unknown): void {
    if (this.disposed) return;
    const phone = parseHapticClientMsg(frame);
    if (phone.ok) {
      this.onPhoneMsg(phone.value);
      return;
    }
    const link = parseHubToAppMsg(frame);
    if (link.ok) {
      if (!link.value.connected) this.markLost();
    }
    // Anything else (a malformed frame) is ignored: the hub relays verbatim and never reports meaning.
  }

  private onPhoneMsg(m: HapticClientMsg): void {
    switch (m.type) {
      case "hello": {
        this.connected = true;
        this.lost = false;
        this.armed = false;
        this.engineRunning = false;
        this.lastHeartbeatAt = this.clock.nowMs();
        this.estimator.reset(); // a new phone session has a new uptime origin
        this.lastMinRttMs = null;
        this.emit({ ...this.base(), src: "phone", ev: "phone_connected", d: { client: m.client, model: m.model, os: m.os, app_version: m.app_version } });
        const ok = m.protocol_version === this.cfg.network.protocolVersion;
        this.send({ type: "welcome", protocol_version: this.cfg.network.protocolVersion, ok, error: ok ? null : `protocol_version ${m.protocol_version} not supported, need ${this.cfg.network.protocolVersion}` });
        this.startWatchers();
        return;
      }
      case "arm":
        this.armed = m.armed;
        this.engineRunning = m.engine_running;
        this.emit({ ...this.base(), src: "phone", ev: "phone_armed", d: { armed: m.armed } });
        return;
      case "heartbeat":
        this.lastHeartbeatAt = this.clock.nowMs();
        this.armed = m.armed;
        this.engineRunning = m.engine_running;
        if (this.lost) {
          // The link was reported lost but heartbeats are back (a gap, not a restart: a restart sends `hello`).
          this.lost = false;
          this.connected = true;
          this.emit({ ...this.base(), src: "phone", ev: "phone_armed", d: { armed: m.armed } });
          this.startWatchers();
        }
        return;
      case "sync_pong":
        this.onPong(m);
        return;
      case "sync_ping": {
        // The phone may ping us too: answer with the master clock.
        const now = this.clock.nowMs();
        this.send({ type: "sync_pong", id: m.id, t_ping_send_ms: m.t_send_ms, t_recv_ms: now, t_send_ms: now });
        return;
      }
      case "pattern_ready":
        if (this.pendingReady && this.pendingReady.block === m.block && this.pendingReady.attempt === m.attempt) {
          const p = this.pendingReady;
          this.pendingReady = null;
          p.resolve(m);
        }
        return;
      case "pattern_started":
        this.emit({
          ...this.base(),
          block: m.block,
          attempt: m.attempt,
          src: "phone",
          ev: "haptic_pattern_started",
          d: { requested_start_ms: m.requested_start_ms, engine_time_s: m.engine_time_s, engine_start_at_s: m.engine_start_at_s, uptime_ms: m.uptime_ms },
        });
        return;
      case "engine_stopped": {
        this.engineRunning = false;
        this.emit({ ...this.base(), ...(m.block !== null ? { block: m.block } : {}), ...(m.attempt !== null ? { attempt: m.attempt } : {}), src: "phone", ev: "engine_stopped", d: { reason: m.reason } });
        if (this.pendingReady) {
          const p = this.pendingReady;
          this.pendingReady = null;
          p.resolve({ type: "pattern_ready", block: p.block, attempt: p.attempt, ok: false, error: `engine stopped: ${m.reason}` });
        }
        return;
      }
      case "preflight_result": {
        const r = this.pendingPreflight.get(m.id);
        if (r) {
          this.pendingPreflight.delete(m.id);
          r(m);
        }
        return;
      }
      case "fired":
        return; // Android backup only
    }
  }

  private onPong(m: Msg<"sync_pong">): void {
    const p = this.pendingProbes.get(m.id);
    if (!p) return; // late pong for a probe we gave up on
    this.pendingProbes.delete(m.id);
    this.clock.clearTimeout(p.timer);
    const t3 = this.clock.nowMs();
    const s = this.estimator.add(p.t0, m.t_recv_ms, m.t_send_ms, t3);
    if (!s) {
      p.resolve(false);
      return;
    }
    const model = this.estimator.model(t3)!;
    this.lastMinRttMs = model.rtt_min_ms;
    this.emit({
      ...this.base(),
      src: "phone",
      ev: "clock_sync",
      d: { probe: this.probeNo++, rtt_ms: s.rtt_ms, offset_ms: s.offset_ms, best_offset_ms: model.client_minus_master_ms, drift_ppm: model.drift_ppm, phase: p.phase },
    });
    p.resolve(true);
  }

  /* ---------- watchers: heartbeat loss and idle sync ---------- */

  private startWatchers(): void {
    if (this.heartbeatTimer === null) this.scheduleHeartbeatCheck();
    if (this.keepAlive && this.keepAliveTimer === null) this.scheduleKeepAlive();
  }

  private scheduleHeartbeatCheck(): void {
    this.heartbeatTimer = this.clock.setTimeout(() => {
      this.heartbeatTimer = null;
      if (this.disposed) return;
      if (this.connected && this.lastHeartbeatAt !== null && this.clock.nowMs() - this.lastHeartbeatAt > this.cfg.haptic.heartbeatLossThresholdMs) this.markLost();
      this.scheduleHeartbeatCheck();
    }, this.cfg.haptic.heartbeatIntervalMs);
  }

  private scheduleKeepAlive(): void {
    this.keepAliveTimer = this.clock.setTimeout(async () => {
      this.keepAliveTimer = null;
      if (this.disposed) return;
      if (this.connected && !this.syncing && this.pendingProbes.size === 0) await this.probe(this.phaseNow());
      if (!this.disposed) this.scheduleKeepAlive();
    }, this.cfg.haptic.clockSyncIntervalMs);
  }

  private phaseNow(): Phase {
    const c = this.current;
    return c && this.clock.nowMs() <= c.until ? "in_block" : "idle";
  }

  private markLost(): void {
    if (!this.connected) return;
    const age = this.lastHeartbeatAt === null ? 0 : this.clock.nowMs() - this.lastHeartbeatAt;
    this.connected = false;
    this.lost = true;
    this.armed = false;
    this.engineRunning = false;
    this.emit({ ...this.base(), src: "phone", ev: "phone_lost", d: { last_heartbeat_age_ms: age } });
    for (const p of [...this.pendingProbes.values()]) {
      this.clock.clearTimeout(p.timer);
      p.resolve(false);
    }
    this.pendingProbes.clear();
    if (this.pendingReady) {
      const p = this.pendingReady;
      this.pendingReady = null;
      p.resolve(null);
    }
    for (const r of this.pendingPreflight.values()) r(null);
    this.pendingPreflight.clear();
  }

  /* ---------- HapticPort ---------- */

  isReady(): boolean {
    return this.transport.isOpen() && this.connected && this.armed && this.engineRunning;
  }

  /** One ping-pong. Resolves true when a pong arrived and was usable, false on timeout or loss. */
  private probe(phase: Phase): Promise<boolean> {
    return new Promise<boolean>((resolve) => {
      const id = ++this.pingId;
      const t0 = this.clock.nowMs();
      const timer = this.clock.setTimeout(() => {
        this.pendingProbes.delete(id);
        resolve(false);
      }, this.cfg.haptic.probeTimeoutMs);
      this.pendingProbes.set(id, { t0, phase, resolve, timer });
      this.send({ type: "sync_ping", id, t_send_ms: t0 });
    });
  }

  async syncClock(probeCount: number): Promise<ClockSyncEstimate> {
    if (!this.connected) throw new Error("phone not connected");
    this.syncing = true;
    try {
      let got = 0;
      // One at a time: a burst would queue the answers behind each other and inflate every RTT.
      for (let i = 0; i < probeCount; i++) {
        if (!this.connected) break;
        if (await this.probe("pre_block")) got++;
      }
      if (got === 0) throw new Error("no sync pongs received");
      const est = this.estimator.estimate(this.clock.nowMs());
      if (!est) throw new Error("no sync pongs received");
      return est;
    } finally {
      this.syncing = false;
    }
  }

  async preflight(): Promise<PreflightResult> {
    if (!this.connected) return { played: false, engine_running: false, error: "phone not connected" };
    const id = ++this.preflightId;
    const h = this.cfg.haptic;
    const answer = new Promise<Msg<"preflight_result"> | null>((resolve) => {
      const timer = this.clock.setTimeout(() => {
        this.pendingPreflight.delete(id);
        resolve(null);
      }, h.preflightPulseCount * h.preflightPulseSpacingMs + h.preflightGraceMs);
      this.pendingPreflight.set(id, (m) => {
        this.clock.clearTimeout(timer);
        resolve(m);
      });
    });
    this.send({ type: "preflight_pulse", id, count: h.preflightPulseCount, spacing_ms: h.preflightPulseSpacingMs });
    const r = await answer;
    const result: PreflightResult = r
      ? { played: r.played, engine_running: r.engine_running, error: r.error }
      : { played: false, engine_running: false, error: this.connected ? "preflight timeout" : "phone lost" };
    this.emit({ ...this.base(), src: "phone", ev: "phone_preflight", d: { preflight_id: id, played: result.played, felt: null } });
    return result;
  }

  async startBlock(args: HapticBlockStart): Promise<HapticStartResult> {
    const fail = (error: string): HapticStartResult => ({ ok: false, start_at_client_ms: null, estimate: null, error });
    const now = this.clock.nowMs();
    if (!this.connected) return fail("phone not connected");
    if (!this.armed || !this.engineRunning) return fail("phone not armed");
    const model = this.estimator.model(args.t0_master_ms);
    if (!model) return fail("no clock estimate");
    if (now - model.newest_mid_ms > this.cfg.haptic.maxEstimateAgeMs) return fail("stale clock estimate");

    // The estimate is evaluated AT T0, so a fitted drift is applied to the 2 s between the sync and the start.
    const est: ClockSyncEstimate = { client_minus_master_ms: model.client_minus_master_ms, rtt_ms: model.rtt_min_ms, probes_used: model.samples_kept };
    const ahap = buildAhapPattern(this.cfg, args.beats);
    // T0 on the phone clock MINUS the pre-advance: a motor that fires late is started earlier.
    const start = hapticStartAtClientMs(est, args.t0_master_ms, this.preAdvance);

    this.current = {
      segment: args.segment,
      attempt: args.attempt,
      until: (args.t0_master_ms + this.cfg.timing.blockLengthMs + this.cfg.timing.recordTailMs) as MasterMs,
    };
    const deadline = args.t0_master_ms - this.cfg.haptic.minStartLeadMs;
    const waitMs = Math.max(deadline - now, this.cfg.haptic.readyMinWaitMs);
    const ready = new Promise<Msg<"pattern_ready"> | null>((resolve) => {
      const timer = this.clock.setTimeout(() => {
        if (this.pendingReady?.resolve === wrapped) this.pendingReady = null;
        resolve(null);
      }, waitMs);
      const wrapped = (m: Msg<"pattern_ready"> | null) => {
        this.clock.clearTimeout(timer);
        resolve(m);
      };
      this.pendingReady = { block: args.segment, attempt: args.attempt, resolve: wrapped };
    });
    this.send({ type: "block_pattern", block: args.segment, attempt: args.attempt, ahap, start_at_client_ms: start, event_count: ahap.Pattern.length });
    const r = await ready;
    if (r === null) {
      this.send({ type: "stop_pattern", block: args.segment, attempt: args.attempt }); // it may have started after all
      this.current = null;
      return fail(this.connected ? "timeout waiting for pattern_ready" : "phone lost");
    }
    if (!r.ok) {
      this.current = null;
      return fail(r.error ?? "pattern rejected");
    }
    return { ok: true, start_at_client_ms: start, estimate: est, error: null };
  }

  stopBlock(): void {
    const c = this.current;
    if (c) this.send({ type: "stop_pattern", block: c.segment, attempt: c.attempt });
    this.current = null;
  }

  onEvent(listener: EventSink): Unsubscribe {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** Latest sync quality for a UI or a log line (null before the first probe). */
  syncQuality() {
    return this.estimator.model(this.clock.nowMs());
  }

  /** What the phone reported in its last `hello` and `arm`/heartbeat, for display. */
  phoneState() {
    return { connected: this.connected, lost: this.lost, armed: this.armed, engineRunning: this.engineRunning };
  }

  status(): LinkStatus {
    if (!this.transport.isOpen()) return { name: "phone", state: "fail", detail: "link to the hub is closed" };
    if (this.lost) return { name: "phone", state: "fail", detail: "phone lost (no heartbeat)" };
    if (!this.connected) return { name: "phone", state: "fail", detail: "phone not connected" };
    if (!this.armed) return { name: "phone", state: "warn", detail: "phone connected, not armed" };
    if (!this.engineRunning) return { name: "phone", state: "fail", detail: "phone armed but its haptic engine is not running" };
    const rtt = this.lastMinRttMs === null ? "no clock sync yet" : `best RTT ${this.lastMinRttMs.toFixed(1)} ms`;
    return { name: "phone", state: "ok", detail: `armed, engine running, ${rtt}` };
  }

  dispose(): void {
    this.disposed = true;
    for (const u of this.unsubs.splice(0)) u();
    if (this.heartbeatTimer !== null) this.clock.clearTimeout(this.heartbeatTimer);
    if (this.keepAliveTimer !== null) this.clock.clearTimeout(this.keepAliveTimer);
    this.heartbeatTimer = null;
    this.keepAliveTimer = null;
    for (const p of this.pendingProbes.values()) this.clock.clearTimeout(p.timer);
    this.pendingProbes.clear();
    this.listeners.clear();
  }
}
