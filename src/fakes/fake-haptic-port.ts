/**
 * FAKE. A `HapticPort` whose "server half" talks to a `FakePhone` through a synchronous loopback. It does the
 * same job the real server half (lane M5) will: min-RTT clock sync, build the block pattern from the beat rows,
 * convert T0 to the phone's clock, subtract the pre-advance, send `block_pattern`, report `pattern_ready`.
 * It plays the role of the app tab's HapticPort: master time comes from the `ClockPort`, and every phone event
 * is emitted here with the tab's receive time as `t`.
 */
import { DEFAULT_CONFIG, type Config } from "../shared/config";
import type { EventDraft } from "../shared/events";
import type { Attempt, SegmentId } from "../shared/ids";
import type { HapticClientMsg, HapticServerMsg } from "../shared/protocols/haptic";
import { buildAhapPattern } from "../shared/schedule";
import { syncSample } from "../shared/protocols/haptic";
import type { EventSink, HapticBlockStart, HapticPort, HapticStartResult, LinkStatus, PreflightResult, Unsubscribe } from "../shared/ports";
import { hapticStartAtClientMs, type ClockSyncEstimate, type MasterMs } from "../shared/time";
import { FakePhone, type FakePhoneOptions } from "./fake-phone";
import type { ClockPort } from "../shared/ports";

export class FakeHapticPort implements HapticPort {
  readonly phone: FakePhone;
  private readonly clock: ClockPort;
  private readonly cfg: Config;
  private listeners = new Set<EventSink>();
  private estimate: ClockSyncEstimate | null = null;
  private armed = false;
  private engineRunning = false;
  private pingId = 0;
  private probe = 0;
  private pendingPing = new Map<number, MasterMs>();
  private pongs: { rtt_ms: number; offset_ms: number }[] = [];
  private pendingReady: ((m: Extract<HapticClientMsg, { type: "pattern_ready" }>) => void) | null = null;
  private pendingPreflight: ((m: Extract<HapticClientMsg, { type: "preflight_result" }>) => void) | null = null;
  private current: { segment: SegmentId; attempt: Attempt } | null = null;
  private preflightId = 0;
  private preAdvance: number;

  constructor(opts: { clock: ClockPort; cfg?: Config; phone?: FakePhone; phoneOptions?: Omit<FakePhoneOptions, "clock" | "cfg"> }) {
    this.clock = opts.clock;
    this.cfg = opts.cfg ?? DEFAULT_CONFIG;
    this.preAdvance = this.cfg.haptic.hapticPreAdvanceMs;
    this.phone = opts.phone ?? new FakePhone({ ...opts.phoneOptions, clock: opts.clock, cfg: this.cfg });
    this.phone.onSend((m) => this.handle(m));
  }

  preAdvanceMs(): number {
    return this.preAdvance;
  }

  setPreAdvanceMs(ms: number): void {
    this.preAdvance = ms;
  }

  /** Bring the fake phone online (hello, arm). */
  connect(): void {
    this.phone.connect();
  }

  private emit(draft: EventDraft): void {
    for (const l of this.listeners) l(draft);
  }

  private base() {
    return { t: this.clock.nowMs(), block: this.current?.segment ?? null, attempt: this.current?.attempt ?? null };
  }

  private toPhone(msg: HapticServerMsg): void {
    this.phone.receive(msg);
  }

  private handle(m: HapticClientMsg): void {
    switch (m.type) {
      case "hello":
        this.emit({ ...this.base(), src: "phone", ev: "phone_connected", d: { client: m.client, model: m.model, os: m.os, app_version: m.app_version } });
        this.toPhone({ type: "welcome", protocol_version: this.cfg.network.protocolVersion, ok: m.protocol_version === this.cfg.network.protocolVersion, error: null });
        return;
      case "arm":
        this.armed = m.armed;
        this.engineRunning = m.engine_running;
        this.emit({ ...this.base(), src: "phone", ev: "phone_armed", d: { armed: m.armed } });
        return;
      case "sync_pong": {
        const t0 = this.pendingPing.get(m.id);
        if (t0 === undefined) return;
        this.pendingPing.delete(m.id);
        const s = syncSample(t0, m.t_recv_ms, m.t_send_ms, this.clock.nowMs());
        this.pongs.push(s);
        const best = this.pongs.reduce((a, b) => (b.rtt_ms < a.rtt_ms ? b : a));
        this.emit({ ...this.base(), src: "phone", ev: "clock_sync", d: { probe: this.probe++, rtt_ms: s.rtt_ms, offset_ms: s.offset_ms, best_offset_ms: best.offset_ms, drift_ppm: null, phase: "pre_block" } });
        return;
      }
      case "pattern_ready":
        this.pendingReady?.(m);
        return;
      case "preflight_result":
        this.pendingPreflight?.(m);
        return;
      case "pattern_started":
        this.emit({ ...this.base(), block: m.block, attempt: m.attempt, src: "phone", ev: "haptic_pattern_started", d: { requested_start_ms: m.requested_start_ms, engine_time_s: m.engine_time_s, engine_start_at_s: m.engine_start_at_s, uptime_ms: m.uptime_ms } });
        return;
      case "engine_stopped":
        this.engineRunning = false;
        this.emit({ ...this.base(), src: "phone", ev: "engine_stopped", d: { reason: m.reason } });
        return;
      case "sync_ping": {
        const now = this.clock.nowMs();
        this.toPhone({ type: "sync_pong", id: m.id, t_ping_send_ms: m.t_send_ms, t_recv_ms: now, t_send_ms: now });
        return;
      }
      case "heartbeat":
      case "fired":
        return;
    }
  }

  isReady(): boolean {
    return this.armed && this.engineRunning;
  }

  async preflight(): Promise<PreflightResult> {
    const id = ++this.preflightId;
    const answer = new Promise<Extract<HapticClientMsg, { type: "preflight_result" }>>((resolve) => (this.pendingPreflight = resolve));
    this.toPhone({ type: "preflight_pulse", id, count: this.cfg.haptic.preflightPulseCount, spacing_ms: this.cfg.haptic.preflightPulseSpacingMs });
    const r = await answer;
    this.emit({ ...this.base(), src: "phone", ev: "phone_preflight", d: { preflight_id: id, played: r.played, felt: null } });
    return { played: r.played, engine_running: r.engine_running, error: r.error };
  }

  async syncClock(probeCount: number): Promise<ClockSyncEstimate> {
    this.pongs = [];
    for (let i = 0; i < probeCount; i++) {
      const id = ++this.pingId;
      const t0 = this.clock.nowMs();
      this.pendingPing.set(id, t0);
      this.toPhone({ type: "sync_ping", id, t_send_ms: t0 });
    }
    if (this.pongs.length === 0) throw new Error("no sync pongs received");
    const best = this.pongs.reduce((a, b) => (b.rtt_ms < a.rtt_ms ? b : a));
    this.estimate = { client_minus_master_ms: best.offset_ms, rtt_ms: best.rtt_ms, probes_used: this.pongs.length };
    return this.estimate;
  }

  async startBlock(args: HapticBlockStart): Promise<HapticStartResult> {
    this.current = { segment: args.segment, attempt: args.attempt };
    const est = this.estimate;
    if (!est) return { ok: false, start_at_client_ms: null, estimate: null, error: "no clock estimate" };
    const ahap = buildAhapPattern(this.cfg, args.beats);
    // T0 converted with the sync estimate, MINUS the pre-advance: a late motor is started earlier.
    const start = hapticStartAtClientMs(est, args.t0_master_ms, this.preAdvance);
    const ready = new Promise<Extract<HapticClientMsg, { type: "pattern_ready" }>>((resolve) => (this.pendingReady = resolve));
    this.toPhone({ type: "block_pattern", block: args.segment, attempt: args.attempt, ahap, start_at_client_ms: start, event_count: ahap.Pattern.length });
    const r = await ready;
    return r.ok ? { ok: true, start_at_client_ms: start, estimate: est, error: null } : { ok: false, start_at_client_ms: null, estimate: null, error: r.error };
  }

  stopBlock(): void {
    if (this.current) this.toPhone({ type: "stop_pattern", block: this.current.segment, attempt: this.current.attempt });
  }

  onEvent(listener: EventSink): Unsubscribe {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  status(): LinkStatus {
    return this.isReady()
      ? { name: "phone", state: "ok", detail: "FAKE phone armed, engine running" }
      : { name: "phone", state: "fail", detail: "FAKE phone not armed" };
  }

  dispose(): void {
    this.phone.dispose();
    this.listeners.clear();
  }
}
