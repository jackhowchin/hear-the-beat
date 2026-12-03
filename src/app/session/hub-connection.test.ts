import { describe, expect, it } from "vitest";
import type { LinkStatus } from "../../shared/ports";
import { HubConnection, type WebSocketLike } from "./hub-connection";
import { BroadcastAppTransport, BroadcastOperatorTransport, WsOperatorTransport } from "./operator-transports";
import type { AppStatus } from "../../shared/protocols/operator";

class FakeSocket implements WebSocketLike {
  readyState = 0;
  bufferedAmount = 0;
  binaryType = "blob";
  sent: (string | Uint8Array)[] = [];
  private l = new Map<string, ((ev: never) => void)[]>();
  addEventListener(type: string, fn: (ev: never) => void): void {
    this.l.set(type, [...(this.l.get(type) ?? []), fn]);
  }
  fire(type: string, ev: unknown = {}): void {
    for (const f of this.l.get(type) ?? []) f(ev as never);
  }
  send(d: string | Uint8Array): void {
    this.sent.push(d);
  }
  close(): void {
    this.readyState = 3;
    this.fire("close");
  }
  open(): void {
    this.readyState = 1;
    this.fire("open");
  }
}

function setup() {
  const sockets: FakeSocket[] = [];
  const hub = new HubConnection((url) => {
    const s = new FakeSocket();
    sockets.push(s);
    return s;
  });
  return { hub, sockets };
}

describe("HubConnection: one socket shared by the logger, the phone and the operator status", () => {
  it("drops haptic and operator frames until the logger has announced the connection", () => {
    const { hub, sockets } = setup();
    const logger = hub.socketFactory("ws://x/ws");
    sockets[0]!.open();
    expect(hub.sendJson({ type: "sync_ping", id: 1, t_send_ms: 1 })).toBe(false);
    expect(sockets[0]!.sent).toEqual([]);
    logger.send(JSON.stringify({ type: "open_session", participant_id: "P07", stamp: "s", resume: false }));
    expect(hub.isOpen()).toBe(true);
    expect(hub.sendJson({ type: "sync_ping", id: 1, t_send_ms: 1 })).toBe(true);
    expect(sockets[0]!.sent.map((x) => (JSON.parse(x as string) as { type: string }).type)).toEqual(["open_session", "sync_ping"]);
  });

  it("sends the logger's first message BEFORE telling the haptic port the link is open", () => {
    const { hub, sockets } = setup();
    const logger = hub.socketFactory("ws://x/ws");
    sockets[0]!.open();
    const order: string[] = [];
    hub.onOpen(() => {
      order.push(`open (sent so far: ${sockets[0]!.sent.length})`);
      hub.sendJson({ type: "sync_ping", id: 1, t_send_ms: 1 });
    });
    logger.send(JSON.stringify({ type: "open_session", participant_id: "P07", stamp: "s", resume: false }));
    expect(order).toEqual(["open (sent so far: 1)"]);
    expect(sockets[0]!.sent).toHaveLength(2);
  });

  it("gives every text frame to the logger and to the taps, ignores binary for the taps, and tells the logger the socket events", () => {
    const { hub, sockets } = setup();
    const logger = hub.socketFactory("ws://x/ws");
    const loggerGot: unknown[] = [];
    const tapGot: string[] = [];
    logger.onmessage = (e) => loggerGot.push(e.data);
    hub.onFrame((raw) => tapGot.push(raw));
    sockets[0]!.fire("message", { data: '{"type":"hello"}' });
    sockets[0]!.fire("message", { data: new Uint8Array(4) });
    expect(loggerGot).toHaveLength(2);
    expect(tapGot).toEqual(['{"type":"hello"}']);
  });

  it("reports a close to the haptic port and treats a reconnect as the new shared socket", () => {
    const { hub, sockets } = setup();
    const a = hub.socketFactory("ws://x/ws");
    sockets[0]!.open();
    a.send("{}");
    let closed = 0;
    let opened = 0;
    hub.onClose(() => closed++);
    hub.onOpen(() => opened++);
    sockets[0]!.close();
    expect(closed).toBe(1);
    expect(hub.isOpen()).toBe(false);
    const b = hub.socketFactory("ws://x/ws");
    sockets[1]!.open();
    b.send("{}");
    expect(opened).toBe(1);
    expect(hub.isOpen()).toBe(true);
  });

  it("the haptic transport sends through the shared socket and drops frames when the link is down", () => {
    const { hub, sockets } = setup();
    const t = hub.hapticTransport();
    t.send({ type: "stop_pattern", block: "B2", attempt: 1 });
    expect(sockets).toHaveLength(0);
    const logger = hub.socketFactory("ws://x/ws");
    sockets[0]!.open();
    logger.send("{}");
    t.send({ type: "stop_pattern", block: "B2", attempt: 1 });
    expect(JSON.parse(sockets[0]!.sent.at(-1) as string)).toMatchObject({ type: "stop_pattern" });
    expect(t.isOpen()).toBe(true);
  });

  it("the operator transport sends app_status and hands relayed commands to the app", () => {
    const { hub, sockets } = setup();
    const op = hub.appOperatorTransport();
    expect(op.link().state).toBe("warn");
    const logger = hub.socketFactory("ws://x/ws");
    sockets[0]!.open();
    logger.send("{}");
    expect(op.link().state).toBe("ok");
    op.publish({ phase: "setup" } as unknown as AppStatus);
    expect(JSON.parse(sockets[0]!.sent.at(-1) as string)).toEqual({ type: "app_status", status: { phase: "setup" } });
    const got: unknown[] = [];
    op.onMessage((m) => got.push(m));
    sockets[0]!.fire("message", { data: JSON.stringify({ type: "operator_cmd", cmd: "next" }) });
    sockets[0]!.fire("message", { data: JSON.stringify({ type: "sync_pong", id: 1 }) }); // not an operator message
    expect(got).toEqual([{ type: "operator_cmd", cmd: "next" }]);
  });
});

class FakeChannel {
  static all = new Map<string, FakeChannel[]>();
  onmessage: ((ev: { data: unknown }) => void) | null = null;
  constructor(readonly name: string) {
    FakeChannel.all.set(name, [...(FakeChannel.all.get(name) ?? []), this]);
  }
  postMessage(data: unknown): void {
    for (const c of FakeChannel.all.get(this.name) ?? []) if (c !== this) c.onmessage?.({ data: structuredClone(data) });
  }
  close(): void {
    FakeChannel.all.set(this.name, (FakeChannel.all.get(this.name) ?? []).filter((c) => c !== this));
  }
}

describe("second-tab operator transport", () => {
  it("carries status one way and commands the other, with the same messages as the hub", () => {
    const make = (n: string) => new FakeChannel(n);
    const app = new BroadcastAppTransport("t", make);
    const gotCmd: unknown[] = [];
    const hellos: number[] = [];
    app.onMessage((m) => gotCmd.push(m));
    app.onHello(() => hellos.push(1));
    expect(app.link().state).toBe("warn");

    const op = new BroadcastOperatorTransport(undefined, "t", make);
    const links: LinkStatus[] = [];
    const statuses: (AppStatus | null)[] = [];
    op.onLink((l) => links.push(l));
    op.onStatus((s) => statuses.push(s));
    expect(hellos).toEqual([1]);
    expect(app.link().state).toBe("ok");

    app.publish({ phase: "break" } as unknown as AppStatus);
    expect(statuses).toEqual([{ phase: "break" }]);
    expect(links.at(-1)!.state).toBe("ok");

    op.send({ type: "operator_cmd", cmd: "next" });
    op.send({ type: "operator_note", text: "belt loose" });
    op.send({ type: "operator_preflight_answer", preflight_id: 2, felt: true });
    expect(gotCmd).toEqual([
      { type: "operator_cmd", cmd: "next" },
      { type: "operator_note", text: "belt loose" },
      { type: "operator_preflight_answer", preflight_id: 2, felt: true },
    ]);
    app.dispose();
    op.dispose();
  });
});

describe("hub operator transport (the operator page's own socket)", () => {
  it("says hello first, passes status through, and reports a closed link with a reason, then retries", () => {
    const sockets: { onopen: (() => void) | null; onmessage: ((e: { data: unknown }) => void) | null; onclose: (() => void) | null; onerror: null; sent: string[]; readyState: number; send(d: string): void; close(): void }[] = [];
    const timers: (() => void)[] = [];
    const t = new WsOperatorTransport({
      url: "ws://laptop:8080/ws",
      makeSocket: () => {
        const s = {
          onopen: null as (() => void) | null,
          onmessage: null as ((e: { data: unknown }) => void) | null,
          onclose: null as (() => void) | null,
          onerror: null,
          sent: [] as string[],
          readyState: 1,
          send(d: string) {
            this.sent.push(d);
          },
          close() {},
        };
        sockets.push(s);
        return s as never;
      },
      setTimer: (fn) => timers.push(fn),
    });
    const links: LinkStatus[] = [];
    const statuses: (AppStatus | null)[] = [];
    t.onLink((l) => links.push(l));
    t.onStatus((s) => statuses.push(s));
    sockets[0]!.onopen!();
    expect(JSON.parse(sockets[0]!.sent[0]!)).toMatchObject({ type: "operator_hello" });
    expect(links.at(-1)).toMatchObject({ state: "ok" });
    sockets[0]!.onmessage!({ data: JSON.stringify({ type: "operator_status", app: { phase: "setup" } }) });
    expect(statuses).toEqual([{ phase: "setup" }]);
    sockets[0]!.onclose!();
    expect(links.at(-1)).toMatchObject({ state: "fail" });
    expect(links.at(-1)!.detail).toMatch(/rig server running/);
    expect(statuses.at(-1)).toBeNull();
    expect(timers).toHaveLength(1);
    timers[0]!();
    expect(sockets).toHaveLength(2);
    t.dispose();
  });
});
