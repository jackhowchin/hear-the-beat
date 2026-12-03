import { describe, expect, it } from "vitest";
import { FakeClock } from "../../fakes";
import { FAKE_CLIENT_OFFSET_MS, FakePhone } from "../../fakes/fake-phone";
import { buildAhapPattern, buildBeatSchedule, createConfig, ctxFrame, masterMs, masterToClientMs, type Config, type EventDraft } from "../../shared";
import { TabHapticPort } from "./haptic-port";
import { MemoryRelay } from "./memory-relay";

/** Advance the virtual clock in small steps until the promise settles (promises resolve between steps). */
async function drive<T>(clock: FakeClock, p: Promise<T>, stepMs = 1, maxMs = 120_000): Promise<T> {
  let done = false;
  let value!: T;
  let error: unknown;
  p.then(
    (v) => ((value = v), (done = true)),
    (e) => ((error = e), (done = true)),
  );
  for (let t = 0; !done && t < maxMs; t += stepMs) {
    await new Promise<void>((r) => setImmediate(r));
    if (done) break;
    clock.advance(stepMs);
  }
  await new Promise<void>((r) => setImmediate(r));
  if (!done) throw new Error("drive: promise did not settle");
  if (error !== undefined) throw error;
  return value;
}

/** Let queued deliveries run for `ms` of virtual time. */
async function run(clock: FakeClock, ms: number, stepMs = 1): Promise<void> {
  for (let t = 0; t < ms; t += stepMs) {
    await new Promise<void>((r) => setImmediate(r));
    clock.advance(stepMs);
  }
  await new Promise<void>((r) => setImmediate(r));
}

function rig(opts: { cfg?: Config; forward?: () => number; backward?: () => number; keepAlive?: boolean; phone?: ConstructorParameters<typeof FakePhone>[0] extends infer O ? Partial<O> : never; dropFromPhone?: (t: string) => boolean } = {}) {
  const cfg = opts.cfg ?? createConfig({});
  const clock = new FakeClock(1000);
  const relay = new MemoryRelay({ clock, forwardMs: opts.forward ?? (() => 2), backwardMs: opts.backward ?? (() => 2), dropFromPhone: opts.dropFromPhone });
  const port = new TabHapticPort({ clock, transport: relay.tab, cfg, keepAlive: opts.keepAlive ?? false });
  const phone = new FakePhone({ clock, cfg, ...(opts.phone ?? {}) });
  relay.attachPhone(phone);
  const events: EventDraft[] = [];
  port.onEvent((d) => events.push(d));
  return { cfg, clock, relay, port, phone, events };
}

async function connect(r: ReturnType<typeof rig>) {
  r.phone.connect();
  r.relay.phoneLink(true);
  await run(r.clock, 20);
}

const beatsFor = (cfg: Config, t0: number, n = 240) =>
  buildBeatSchedule(cfg, { T0_master_ms: masterMs(t0), ctxT0_frame: ctxFrame(0), sampleRate: 48_000, nBeats: n }, "pattern_ms");

describe("TabHapticPort against FakePhone through an in-memory relay", () => {
  it("emits phone_connected and phone_armed with the tab's receive time, and answers hello with welcome", async () => {
    const r = rig();
    await connect(r);
    const kinds = r.events.map((e) => e.ev);
    expect(kinds).toEqual(["phone_connected", "phone_armed"]);
    // 2 ms of relay delay: the phone sent at t=1000, the tab stamps the receive at 1002.
    expect(r.events[0]!.t).toBeCloseTo(1002, 6);
    expect(r.events[0]!.d).toMatchObject({ client: "ios-native", model: "FAKE-iPhone" });
    expect(r.relay.sentByTab[0]).toMatchObject({ type: "welcome", ok: true });
    expect(r.port.isReady()).toBe(true);
    expect(r.port.status().state).toBe("ok");
  });

  it("answers a hello with the wrong protocol version with welcome ok false", async () => {
    const r = rig();
    r.relay.injectFromPhone({ type: "hello", client: "ios-native", model: "x", os: "y", app_version: "z", protocol_version: 99 });
    await run(r.clock, 10);
    expect(r.relay.sentByTab[0]).toMatchObject({ type: "welcome", ok: false });
  });

  it("syncClock recovers the phone's clock offset exactly under symmetric delay", async () => {
    const r = rig();
    await connect(r);
    const est = await drive(r.clock, r.port.syncClock(20));
    expect(est.client_minus_master_ms).toBeCloseTo(FAKE_CLIENT_OFFSET_MS, 6);
    expect(est.rtt_ms).toBeCloseTo(4, 6);
    expect(est.probes_used).toBeGreaterThanOrEqual(10);
    const sync = r.events.filter((e) => e.ev === "clock_sync");
    expect(sync).toHaveLength(20);
    expect(sync[0]!.d).toMatchObject({ phase: "pre_block", probe: 0 });
  });

  it("syncClock stays inside the min-RTT bound with jitter on both legs", async () => {
    let seed = 12345;
    const jitter = () => {
      seed = (Math.imul(seed, 1103515245) + 12345) >>> 0;
      return 1 + ((seed >>> 8) % 1000) / 200; // 1 to 6 ms
    };
    const r = rig({ forward: jitter, backward: jitter });
    await connect(r);
    const est = await drive(r.clock, r.port.syncClock(30));
    const err = est.client_minus_master_ms - FAKE_CLIENT_OFFSET_MS;
    expect(Math.abs(err)).toBeLessThanOrEqual((est.rtt_ms + 2) / 2);
  });

  it("startBlock sends one pattern at T0 converted to the phone clock, and the phone reports it at once", async () => {
    const r = rig();
    await connect(r);
    const est = await drive(r.clock, r.port.syncClock(20));
    const t0 = r.clock.nowMs() + r.cfg.timing.t0LeadMs;
    const beats = beatsFor(r.cfg, t0);
    const res = await drive(r.clock, r.port.startBlock({ segment: "B4", attempt: 1, t0_master_ms: masterMs(t0), beats }));
    expect(res).toMatchObject({ ok: true, error: null });
    expect(res.start_at_client_ms).toBeCloseTo(masterToClientMs(est, masterMs(t0)), 6);
    expect(res.estimate!.client_minus_master_ms).toBeCloseTo(FAKE_CLIENT_OFFSET_MS, 6);

    expect(r.phone.patterns).toHaveLength(1); // one pattern, one start call
    const sent = r.phone.patterns[0]!;
    expect(sent.event_count).toBe(240);
    expect(sent.ahap).toEqual(buildAhapPattern(r.cfg, beats));
    expect(sent).not.toHaveProperty("ahap.Metadata");

    await run(r.clock, 10);
    const started = r.events.find((e) => e.ev === "haptic_pattern_started")!;
    expect(started.block).toBe("B4");
    expect(started.attempt).toBe(1);
    expect(started.t).toBeLessThan(t0 - r.cfg.haptic.minStartLeadMs); // logged long before T0, not at the first beat
    expect(started.d).toMatchObject({ requested_start_ms: sent.start_at_client_ms });
  });

  it("FAILS IF THE PRE-ADVANCE SIGN FLIPS: a late motor (positive pre-advance) is started EARLIER", async () => {
    const preAdvance = 12.5;
    const r = rig({ cfg: createConfig({ haptic: { hapticPreAdvanceMs: preAdvance } }) });
    await connect(r);
    const est = await drive(r.clock, r.port.syncClock(20));
    const t0 = r.clock.nowMs() + r.cfg.timing.t0LeadMs;
    await drive(r.clock, r.port.startBlock({ segment: "B4", attempt: 1, t0_master_ms: masterMs(t0), beats: beatsFor(r.cfg, t0, 8) }));
    const startAt = r.phone.patterns[0]!.start_at_client_ms;
    const unadvanced = masterToClientMs(est, masterMs(t0));
    expect(startAt).toBeLessThan(unadvanced); // earlier, never later
    expect(unadvanced - startAt).toBeCloseTo(preAdvance, 6); // by exactly the pre-advance
    expect(startAt).toBeCloseTo(t0 + FAKE_CLIENT_OFFSET_MS - preAdvance, 6); // against the KNOWN true offset
  });

  it("a pre-advance set after construction (a calibration result) is the one used for the next start, and a non-finite one is refused", async () => {
    const r = rig();
    await connect(r);
    expect(r.port.preAdvanceMs()).toBe(0);
    r.port.setPreAdvanceMs(30.25);
    expect(r.port.preAdvanceMs()).toBe(30.25);
    expect(() => r.port.setPreAdvanceMs(Number.NaN)).toThrow(RangeError);
    expect(r.port.preAdvanceMs()).toBe(30.25);
    await drive(r.clock, r.port.syncClock(10));
    const t0 = r.clock.nowMs() + r.cfg.timing.t0LeadMs;
    await drive(r.clock, r.port.startBlock({ segment: "B4", attempt: 1, t0_master_ms: masterMs(t0), beats: beatsFor(r.cfg, t0, 8) }));
    expect(r.phone.patterns[0]!.start_at_client_ms).toBeCloseTo(t0 + FAKE_CLIENT_OFFSET_MS - 30.25, 6);
  });

  it("a negative pre-advance (early motor) starts later", async () => {
    const r = rig({ cfg: createConfig({ haptic: { hapticPreAdvanceMs: -7 } }) });
    await connect(r);
    await drive(r.clock, r.port.syncClock(10));
    const t0 = r.clock.nowMs() + r.cfg.timing.t0LeadMs;
    await drive(r.clock, r.port.startBlock({ segment: "B2", attempt: 1, t0_master_ms: masterMs(t0), beats: beatsFor(r.cfg, t0, 8) }));
    expect(r.phone.patterns[0]!.start_at_client_ms).toBeCloseTo(t0 + FAKE_CLIENT_OFFSET_MS + 7, 6);
  });

  it("answers `late` and does not start when T0 is closer than minStartLeadMs", async () => {
    const r = rig();
    await connect(r);
    await drive(r.clock, r.port.syncClock(10));
    const t0 = r.clock.nowMs() + r.cfg.haptic.minStartLeadMs - 200; // 300 ms ahead: too close
    const res = await drive(r.clock, r.port.startBlock({ segment: "B4", attempt: 1, t0_master_ms: masterMs(t0), beats: beatsFor(r.cfg, t0, 8) }));
    expect(res).toEqual({ ok: false, start_at_client_ms: null, estimate: null, error: "late" });
    await run(r.clock, 20);
    expect(r.events.some((e) => e.ev === "haptic_pattern_started")).toBe(false);
    expect(r.phone.sent.some((m) => m.type === "pattern_started")).toBe(false);
    expect(r.phone.sent.some((m) => m.type === "pattern_ready" && !m.ok && m.error === "late")).toBe(true);
  });

  it("refuses to start without a clock estimate", async () => {
    const r = rig();
    await connect(r);
    const res = await drive(r.clock, r.port.startBlock({ segment: "B4", attempt: 1, t0_master_ms: masterMs(r.clock.nowMs() + 2000), beats: beatsFor(r.cfg, 3000, 8) }));
    expect(res.ok).toBe(false);
    expect(res.error).toBe("no clock estimate");
    expect(r.phone.patterns).toHaveLength(0);
  });

  it("refuses a stale estimate", async () => {
    const r = rig();
    await connect(r);
    await drive(r.clock, r.port.syncClock(5));
    await run(r.clock, 60_000, 50);
    const res = await drive(r.clock, r.port.startBlock({ segment: "B4", attempt: 1, t0_master_ms: masterMs(r.clock.nowMs() + 2000), beats: beatsFor(r.cfg, 63_000, 8) }));
    expect(res.error).toBe("stale clock estimate");
  });

  it("passes a rejected pattern through as ok false", async () => {
    const r = rig({ phone: { rejectPatterns: true } });
    await connect(r);
    await drive(r.clock, r.port.syncClock(10));
    const t0 = r.clock.nowMs() + 2000;
    const res = await drive(r.clock, r.port.startBlock({ segment: "B4", attempt: 1, t0_master_ms: masterMs(t0), beats: beatsFor(r.cfg, t0, 8) }));
    expect(res.ok).toBe(false);
    expect(res.error).toBe("pattern rejected (fake)");
  });

  it("times out when pattern_ready never arrives, and tells the phone to stop", async () => {
    const r = rig({ dropFromPhone: (t) => t === "pattern_ready" });
    await connect(r);
    await drive(r.clock, r.port.syncClock(10));
    const t0 = r.clock.nowMs() + 2000;
    const res = await drive(r.clock, r.port.startBlock({ segment: "B4", attempt: 1, t0_master_ms: masterMs(t0), beats: beatsFor(r.cfg, t0, 8) }));
    expect(res.ok).toBe(false);
    expect(res.error).toBe("timeout waiting for pattern_ready");
    expect(r.relay.sentByTab.at(-1)).toMatchObject({ type: "stop_pattern", block: "B4" });
  });

  it("preflight: played, and not played when the engine is silent", async () => {
    const r = rig();
    await connect(r);
    const ok = await drive(r.clock, r.port.preflight());
    expect(ok).toEqual({ played: true, engine_running: true, error: null });
    expect(r.events.at(-1)).toMatchObject({ ev: "phone_preflight", d: { preflight_id: 1, played: true, felt: null } });

    const s = rig({ phone: { silentEngine: true } });
    await connect(s);
    const bad = await drive(s.clock, s.port.preflight());
    expect(bad.played).toBe(false);
    expect(bad.error).toContain("no haptics");
  });

  it("logs phone_lost once after the heartbeat gap, then recovers when the phone says hello again", async () => {
    const r = rig();
    await connect(r);
    r.phone.goSilent();
    await run(r.clock, r.cfg.haptic.heartbeatLossThresholdMs + 2 * r.cfg.haptic.heartbeatIntervalMs + 500, 10);
    const lost = r.events.filter((e) => e.ev === "phone_lost");
    expect(lost).toHaveLength(1);
    expect((lost[0]!.d as { last_heartbeat_age_ms: number }).last_heartbeat_age_ms).toBeGreaterThan(r.cfg.haptic.heartbeatLossThresholdMs);
    expect(r.port.status().state).toBe("fail");
    expect(r.port.isReady()).toBe(false);
    r.phone.connect();
    await run(r.clock, 20);
    expect(r.port.isReady()).toBe(true);
    expect(r.events.filter((e) => e.ev === "phone_connected")).toHaveLength(2);
  });

  it("turns the hub's phone_link false into phone_lost, and a closed hub link into a failed status", async () => {
    const r = rig();
    await connect(r);
    r.relay.phoneLink(false);
    await run(r.clock, 10);
    expect(r.events.filter((e) => e.ev === "phone_lost")).toHaveLength(1);
    const res = await drive(r.clock, r.port.startBlock({ segment: "B4", attempt: 1, t0_master_ms: masterMs(r.clock.nowMs() + 2000), beats: beatsFor(r.cfg, 3000, 8) }));
    expect(res.error).toBe("phone not connected");
    r.relay.closeHub();
    expect(r.port.status().detail).toContain("hub is closed");
  });

  it("records engine_stopped with the block it hit", async () => {
    const r = rig();
    await connect(r);
    await drive(r.clock, r.port.syncClock(10));
    const t0 = r.clock.nowMs() + 2000;
    await drive(r.clock, r.port.startBlock({ segment: "B4", attempt: 2, t0_master_ms: masterMs(t0), beats: beatsFor(r.cfg, t0, 8) }));
    r.phone.stopEngine("audioSessionInterrupted");
    await run(r.clock, 10);
    const e = r.events.find((x) => x.ev === "engine_stopped")!;
    expect(e).toMatchObject({ block: "B4", attempt: 2, d: { reason: "audioSessionInterrupted" } });
    expect(r.port.isReady()).toBe(false);
  });

  it("keeps probing once a second (idle, then in_block) and keeps the estimate fresh", async () => {
    const r = rig({ keepAlive: true });
    await connect(r);
    await run(r.clock, 5500, 5);
    const idle = r.events.filter((e) => e.ev === "clock_sync");
    expect(idle.length).toBeGreaterThanOrEqual(4);
    expect(idle.every((e) => (e.d as { phase: string }).phase === "idle")).toBe(true);
    // the idle probes alone are enough for a block start (no explicit syncClock)
    const t0 = r.clock.nowMs() + 2000;
    const res = await drive(r.clock, r.port.startBlock({ segment: "B4", attempt: 1, t0_master_ms: masterMs(t0), beats: beatsFor(r.cfg, t0, 8) }), 5);
    expect(res.ok).toBe(true);
    await run(r.clock, 3000, 5);
    const phases = r.events.filter((e) => e.ev === "clock_sync").map((e) => (e.d as { phase: string }).phase);
    expect(phases).toContain("in_block");
    r.port.dispose();
    expect(r.clock.pendingTimers()).toBeLessThanOrEqual(2); // only the relay's and the phone's own
  });
});
