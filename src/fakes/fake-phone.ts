/**
 * FAKE. A haptic client that speaks the phone protocol (plan section 5b) with no network and no hardware.
 * It answers hello, sync pings, a preflight, `block_pattern` (`pattern_ready`, then `pattern_started` right
 * away, like the iOS app, or `pattern_ready` ok false "late" when the lead is below `minStartLeadMs`) and
 * sends heartbeats. Its client clock is master time plus a fixed offset, so a
 * clock estimator can be tested against a known answer.
 *
 * Wire it to a server side by passing messages both ways:
 *   phone.onSend((msg) => server.handle(msg));   server.send = (msg) => phone.receive(msg);
 */
import { DEFAULT_CONFIG, type Config } from "../shared/config";
import { parseHapticServerMsg, type HapticClientMsg, type HapticServerMsg } from "../shared/protocols/haptic";
import { clientMs, type ClientMs } from "../shared/time";
import type { ClockPort, TimerHandle } from "../shared/ports";

/** FAKE value: the fake phone clock runs this far ahead of the master clock. Arbitrary, known, so tests can recover it. */
export const FAKE_CLIENT_OFFSET_MS = 41_203.5;

export interface FakePhoneOptions {
  clock: ClockPort;
  cfg?: Config;
  /** Client clock minus master clock, ms. */
  clientOffsetMs?: number;
  model?: string;
  os?: string;
  /** Answer `pattern_ready` with ok = false (simulates an AHAP the app cannot parse). */
  rejectPatterns?: boolean;
  /** Answer the preflight as "not played" (simulates Touch > Vibration off in iOS settings). */
  silentEngine?: boolean;
}

type BlockPatternMsg = Extract<HapticServerMsg, { type: "block_pattern" }>;

export class FakePhone {
  readonly clientOffsetMs: number;
  /** Everything the fake sent, in order, for asserts. */
  readonly sent: HapticClientMsg[] = [];
  /** Every `block_pattern` received. */
  readonly patterns: BlockPatternMsg[] = [];
  private sink: (msg: HapticClientMsg) => void = () => {};
  private startTimer: TimerHandle | null = null;
  private heartbeatTimer: TimerHandle | null = null;
  private heartbeatN = 0;
  private armed = false;
  private engineRunning = true;
  private current: { block: BlockPatternMsg["block"]; attempt: number } | null = null;
  private readonly clock: ClockPort;
  private readonly cfg: Config;
  private readonly opts: FakePhoneOptions;

  constructor(opts: FakePhoneOptions) {
    this.opts = opts;
    this.clock = opts.clock;
    this.cfg = opts.cfg ?? DEFAULT_CONFIG;
    this.clientOffsetMs = opts.clientOffsetMs ?? FAKE_CLIENT_OFFSET_MS;
  }

  /** The phone's own clock now. */
  clientNowMs(): ClientMs {
    return clientMs(this.clock.nowMs() + this.clientOffsetMs);
  }

  onSend(sink: (msg: HapticClientMsg) => void): void {
    this.sink = sink;
  }

  private send(msg: HapticClientMsg): void {
    this.sent.push(msg);
    this.sink(msg);
  }

  /** Open the link: `hello`, then `arm`, then start the heartbeat. */
  connect(): void {
    this.send({ type: "hello", client: "ios-native", model: this.opts.model ?? "FAKE-iPhone", os: this.opts.os ?? "FAKE-iOS", app_version: "fake", protocol_version: this.cfg.network.protocolVersion });
    this.armed = true;
    this.send({ type: "arm", armed: true, engine_running: this.engineRunning });
    this.scheduleHeartbeat();
  }

  private scheduleHeartbeat(): void {
    this.heartbeatTimer = this.clock.setTimeout(() => {
      this.send({ type: "heartbeat", n: this.heartbeatN++, t_client_ms: this.clientNowMs(), armed: this.armed, engine_running: this.engineRunning });
      this.scheduleHeartbeat();
    }, this.cfg.haptic.heartbeatIntervalMs);
  }

  /** Stop the heartbeat, as if the phone dropped off the network (the server should log `phone_lost`). */
  goSilent(): void {
    if (this.heartbeatTimer !== null) this.clock.clearTimeout(this.heartbeatTimer);
    this.heartbeatTimer = null;
  }

  /** Simulate the engine stopping (call mid-block to test the invalid-block path). */
  stopEngine(reason: string): void {
    this.engineRunning = false;
    this.send({ type: "engine_stopped", reason, block: this.current?.block ?? null, attempt: this.current?.attempt ?? null });
  }

  /** Feed one message from the server (object or raw JSON text). Unknown messages throw: the fake is strict. */
  receive(input: HapticServerMsg | string): void {
    const parsed = parseHapticServerMsg(input);
    if (!parsed.ok) throw new Error(`FakePhone got a bad message: ${parsed.error}`);
    const msg = parsed.value;
    switch (msg.type) {
      case "welcome":
        return;
      case "sync_ping": {
        const now = this.clientNowMs();
        this.send({ type: "sync_pong", id: msg.id, t_ping_send_ms: msg.t_send_ms, t_recv_ms: now, t_send_ms: now });
        return;
      }
      case "sync_pong":
        return;
      case "preflight_pulse":
        this.send({ type: "preflight_result", id: msg.id, played: !this.opts.silentEngine, engine_running: this.engineRunning, error: this.opts.silentEngine ? "no haptics (fake)" : null });
        return;
      case "block_pattern": {
        this.patterns.push(msg);
        const now = this.clientNowMs();
        const lead = msg.start_at_client_ms - now;
        const parsedOk = !this.opts.rejectPatterns && msg.ahap.Pattern.length === msg.event_count;
        const late = lead < this.cfg.haptic.minStartLeadMs;
        const ok = parsedOk && !late;
        const error = ok ? null : parsedOk ? "late" : "pattern rejected (fake)";
        this.send({ type: "pattern_ready", block: msg.block, attempt: msg.attempt, ok, error });
        if (!ok) return;
        this.current = { block: msg.block, attempt: msg.attempt };
        // start(atTime:) is called once, right now, for a time `lead` ms ahead; the report goes out at once.
        this.send({
          type: "pattern_started",
          block: msg.block,
          attempt: msg.attempt,
          engine_time_s: now / 1000,
          engine_start_at_s: (now + lead) / 1000,
          uptime_ms: now,
          requested_start_ms: msg.start_at_client_ms,
        });
        return;
      }
      case "stop_pattern":
        if (this.startTimer !== null) this.clock.clearTimeout(this.startTimer);
        this.startTimer = null;
        this.current = null;
        return;
      case "schedule":
        return; // Android backup only, ignored by the iOS fake.
    }
  }

  dispose(): void {
    this.goSilent();
    if (this.startTimer !== null) this.clock.clearTimeout(this.startTimer);
  }
}
