import { afterEach, describe, expect, it } from "vitest";
import { WebSocket as NodeWs } from "ws";
import { FakePhone } from "../src/fakes/fake-phone";
import { createPerformanceClock } from "../src/app/haptic/perf-clock";
import { createWebSocketTransport } from "../src/app/haptic/ws-transport";
import { TabHapticPort } from "../src/app/haptic/haptic-port";
import { createConfig } from "../src/shared/config";
import { buildBeatSchedule } from "../src/shared/schedule";
import { ctxFrame, masterMs } from "../src/shared/time";
import type { EventDraft } from "../src/shared/events";
import { startDevHub } from "./dev-hub";

const cleanups: (() => void | Promise<void>)[] = [];
afterEach(async () => {
  for (const c of cleanups.splice(0).reverse()) await c();
});

const until = async (cond: () => boolean, ms = 3000) => {
  const t0 = Date.now();
  while (!cond()) {
    if (Date.now() - t0 > ms) throw new Error("timed out waiting for a condition");
    await new Promise((r) => setTimeout(r, 5));
  }
};

describe("dev hub: the real tab-side port and a FakePhone over real sockets on an ephemeral port", () => {
  it("runs hello, arm, sync, preflight and a block start end to end, and reports the phone link", async () => {
    const hub = await startDevHub({ port: 0 });
    cleanups.push(() => hub.close());
    const url = `ws://127.0.0.1:${hub.port}`;
    const cfg = createConfig({});
    const clock = createPerformanceClock();
    cleanups.push(() => clock.dispose());

    // Tab side: log_hello announces the app role, as the real tab's logger does.
    const transport = createWebSocketTransport({ url, firstMessage: () => ({ type: "log_hello", run: "r1", protocol_version: cfg.network.protocolVersion, first_seq: 0 }) });
    const port = new TabHapticPort({ clock, transport, cfg, keepAlive: false });
    cleanups.push(() => port.dispose());
    cleanups.push(() => transport.close());
    const events: EventDraft[] = [];
    port.onEvent((e) => events.push(e));
    await until(() => transport.isOpen());

    // Phone side: a FakePhone on its own socket, its client clock offset from the tab's by a known amount.
    const phone = new FakePhone({ clock, cfg, clientOffsetMs: 9_000_000.25 });
    cleanups.push(() => phone.dispose());
    const phoneWs = new NodeWs(url);
    cleanups.push(() => phoneWs.terminate());
    await new Promise<void>((r) => phoneWs.once("open", () => r()));
    phone.onSend((m) => phoneWs.send(JSON.stringify(m)));
    phoneWs.on("message", (d) => phone.receive(d.toString()));
    phone.connect();

    await until(() => port.isReady());
    expect(events.map((e) => e.ev)).toEqual(["phone_connected", "phone_armed"]);

    const est = await port.syncClock(10);
    expect(Math.abs(est.client_minus_master_ms - 9_000_000.25)).toBeLessThan(est.rtt_ms / 2 + 0.5);

    const pre = await port.preflight();
    expect(pre.played).toBe(true);

    const t0 = clock.nowMs() + 1200;
    const beats = buildBeatSchedule(cfg, { T0_master_ms: masterMs(t0), ctxT0_frame: ctxFrame(0), sampleRate: 48_000, nBeats: 240 }, "pattern_ms");
    const res = await port.startBlock({ segment: "B4", attempt: 1, t0_master_ms: masterMs(t0), beats });
    expect(res.ok).toBe(true);
    await until(() => events.some((e) => e.ev === "haptic_pattern_started"));
    expect(phone.patterns).toHaveLength(1);
    expect(phone.patterns[0]!.event_count).toBe(240);

    // A late start through the real sockets is refused, nothing started.
    const late = await port.startBlock({ segment: "B5", attempt: 1, t0_master_ms: masterMs(clock.nowMs() + 100), beats: beats.slice(0, 4) });
    expect(late.error).toBe("late");

    // Phone drops: the hub tells the tab, the tab logs phone_lost.
    phoneWs.close();
    await until(() => events.some((e) => e.ev === "phone_lost"));
    expect(port.isReady()).toBe(false);
  });

  it("replays the phone's hello and arm to a tab that attaches later, and rejects a first message with no role", async () => {
    const hub = await startDevHub({ port: 0 });
    cleanups.push(() => hub.close());
    const url = `ws://127.0.0.1:${hub.port}`;
    const clock = createPerformanceClock();
    cleanups.push(() => clock.dispose());
    const phone = new FakePhone({ clock });
    cleanups.push(() => phone.dispose());
    const phoneWs = new NodeWs(url);
    cleanups.push(() => phoneWs.terminate());
    await new Promise<void>((r) => phoneWs.once("open", () => r()));
    phone.onSend((m) => phoneWs.send(JSON.stringify(m)));
    phoneWs.on("message", (d) => phone.receive(d.toString()));
    phone.connect();
    await new Promise((r) => setTimeout(r, 50));

    const transport = createWebSocketTransport({ url, firstMessage: () => ({ type: "log_hello", run: "r2", protocol_version: 2, first_seq: 0 }) });
    cleanups.push(() => transport.close());
    const port = new TabHapticPort({ clock, transport, keepAlive: false });
    cleanups.push(() => port.dispose());
    await until(() => port.isReady());
    expect(port.status().state).toBe("ok");

    const bad = new NodeWs(url);
    cleanups.push(() => bad.terminate());
    const reply = await new Promise<string>((r) => {
      bad.once("open", () => bad.send(JSON.stringify({ type: "heartbeat" })));
      bad.once("message", (d) => r(d.toString()));
    });
    expect(JSON.parse(reply)).toMatchObject({ type: "log_error", code: "bad_message" });
  });
});
