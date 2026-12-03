/**
 * Operator transports other than the app's hub relay (that one is `HubConnection.appOperatorTransport`):
 *  - `BroadcastAppTransport` and `BroadcastOperatorTransport`: a BroadcastChannel between two tabs of the same
 *    browser. No server needed, so the operator page can be shown against the fakes in a second tab.
 *  - `WsOperatorTransport`: the operator page's own socket to the hub (role operator, announced by `operator_hello`).
 */
import type { Config } from "../../shared/config";
import { DEFAULT_CONFIG } from "../../shared/config";
import type { LinkStatus, Unsubscribe } from "../../shared/ports";
import {
  parseOperatorClientMsg,
  parseOperatorServerMsg,
  type AppStatus,
  type OperatorClientMsg,
  type RelayedOperatorMsg,
} from "../../shared/protocols/operator";
import { OPERATOR_CHANNEL_NAME, type AppOperatorTransport, type OperatorPageTransport } from "./operator-transport";

interface ChannelLike {
  postMessage(msg: unknown): void;
  close(): void;
  onmessage: ((ev: { data: unknown }) => void) | null;
}
type ChannelFactory = (name: string) => ChannelLike;
const defaultChannel: ChannelFactory = (name) => new BroadcastChannel(name) as unknown as ChannelLike;

export class BroadcastAppTransport implements AppOperatorTransport {
  private readonly ch: ChannelLike;
  private readonly messages = new Set<(m: RelayedOperatorMsg) => void>();
  private readonly hellos = new Set<() => void>();
  private seenOperator = false;

  constructor(name: string = OPERATOR_CHANNEL_NAME, make: ChannelFactory = defaultChannel) {
    this.ch = make(name);
    this.ch.onmessage = (ev) => {
      const parsed = parseOperatorClientMsg(ev.data);
      if (!parsed.ok) return;
      this.seenOperator = true;
      if (parsed.value.type === "operator_hello") {
        for (const l of [...this.hellos]) l();
        return;
      }
      for (const l of [...this.messages]) l(parsed.value as RelayedOperatorMsg);
    };
  }

  publish(status: AppStatus): void {
    this.ch.postMessage({ type: "operator_status", app: status });
  }
  onMessage(l: (m: RelayedOperatorMsg) => void): Unsubscribe {
    this.messages.add(l);
    return () => this.messages.delete(l);
  }
  onHello(l: () => void): Unsubscribe {
    this.hellos.add(l);
    return () => this.hellos.delete(l);
  }
  link(): LinkStatus {
    return this.seenOperator
      ? { name: "operator", state: "ok", detail: "operator page attached through the second-tab channel" }
      : { name: "operator", state: "warn", detail: "no operator page yet: open operator.html?via=tab in a second tab of this browser" };
  }
  dispose(): void {
    this.ch.onmessage = null;
    this.ch.close();
  }
}

export class BroadcastOperatorTransport implements OperatorPageTransport {
  private readonly ch: ChannelLike;
  private readonly statuses = new Set<(a: AppStatus | null) => void>();
  private readonly links = new Set<(l: LinkStatus) => void>();

  constructor(cfg: Config = DEFAULT_CONFIG, name: string = OPERATOR_CHANNEL_NAME, make: ChannelFactory = defaultChannel) {
    this.ch = make(name);
    this.ch.onmessage = (ev) => {
      const parsed = parseOperatorServerMsg(ev.data);
      if (!parsed.ok) return;
      for (const l of [...this.links]) l({ name: "app", state: "ok", detail: "receiving status through the second-tab channel" });
      for (const l of [...this.statuses]) l(parsed.value.app);
    };
    this.ch.postMessage({ type: "operator_hello", protocol_version: cfg.network.protocolVersion } satisfies OperatorClientMsg);
  }

  send(msg: OperatorClientMsg): void {
    this.ch.postMessage(msg);
  }
  onStatus(l: (a: AppStatus | null) => void): Unsubscribe {
    this.statuses.add(l);
    return () => this.statuses.delete(l);
  }
  onLink(l: (link: LinkStatus) => void): Unsubscribe {
    this.links.add(l);
    l({ name: "app", state: "warn", detail: "waiting for the participant tab on the second-tab channel (same browser, same address)" });
    return () => this.links.delete(l);
  }
  dispose(): void {
    this.ch.onmessage = null;
    this.ch.close();
  }
}

interface WsLike {
  readyState: number;
  send(data: string): void;
  close(): void;
  onopen: ((ev: unknown) => void) | null;
  onmessage: ((ev: { data: unknown }) => void) | null;
  onclose: ((ev: unknown) => void) | null;
  onerror: ((ev: unknown) => void) | null;
}

export interface WsOperatorOptions {
  url: string;
  cfg?: Config;
  /** Wait between reconnects. The hub is on the same LAN, so a short fixed wait is enough. */
  reconnectMs?: number;
  makeSocket?: (url: string) => WsLike;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (h: unknown) => void;
}

/** Name for a reconnect wait that is not a study tunable: the operator page just retries. */
const OPERATOR_RECONNECT_MS = 1500;

export class WsOperatorTransport implements OperatorPageTransport {
  private readonly cfg: Config;
  private socket: WsLike | null = null;
  private timer: unknown = null;
  private disposed = false;
  private readonly statuses = new Set<(a: AppStatus | null) => void>();
  private readonly links = new Set<(l: LinkStatus) => void>();
  private lastLink: LinkStatus = { name: "hub", state: "warn", detail: "connecting" };

  constructor(private readonly opts: WsOperatorOptions) {
    this.cfg = opts.cfg ?? DEFAULT_CONFIG;
    this.connect();
  }

  private setLink(l: LinkStatus): void {
    this.lastLink = l;
    for (const x of [...this.links]) x(l);
  }

  private connect(): void {
    if (this.disposed) return;
    this.setLink({ name: "hub", state: "warn", detail: `connecting to ${this.opts.url}` });
    let ws: WsLike;
    try {
      ws = (this.opts.makeSocket ?? ((u) => new WebSocket(u) as unknown as WsLike))(this.opts.url);
    } catch (e) {
      this.setLink({ name: "hub", state: "fail", detail: `could not open ${this.opts.url}: ${e instanceof Error ? e.message : String(e)}` });
      this.retry();
      return;
    }
    this.socket = ws;
    ws.onopen = () => {
      ws.send(JSON.stringify({ type: "operator_hello", protocol_version: this.cfg.network.protocolVersion } satisfies OperatorClientMsg));
      this.setLink({ name: "hub", state: "ok", detail: "connected to the hub" });
    };
    ws.onmessage = (ev) => {
      if (typeof ev.data !== "string") return;
      const parsed = parseOperatorServerMsg(ev.data);
      if (parsed.ok) for (const l of [...this.statuses]) l(parsed.value.app);
    };
    ws.onclose = () => {
      if (this.socket !== ws) return;
      this.socket = null;
      this.setLink({ name: "hub", state: "fail", detail: `connection to ${this.opts.url} closed: is the rig server running? Retrying.` });
      for (const l of [...this.statuses]) l(null);
      this.retry();
    };
    ws.onerror = () => {};
  }

  private retry(): void {
    if (this.disposed || this.timer !== null) return;
    const set = this.opts.setTimer ?? ((fn: () => void, ms: number) => setTimeout(fn, ms));
    this.timer = set(() => {
      this.timer = null;
      this.connect();
    }, this.opts.reconnectMs ?? OPERATOR_RECONNECT_MS);
  }

  send(msg: OperatorClientMsg): void {
    if (this.socket && this.socket.readyState === 1) this.socket.send(JSON.stringify(msg));
  }
  onStatus(l: (a: AppStatus | null) => void): Unsubscribe {
    this.statuses.add(l);
    return () => this.statuses.delete(l);
  }
  onLink(l: (link: LinkStatus) => void): Unsubscribe {
    this.links.add(l);
    l(this.lastLink);
    return () => this.links.delete(l);
  }
  dispose(): void {
    this.disposed = true;
    if (this.timer !== null) (this.opts.clearTimer ?? ((h) => clearTimeout(h as ReturnType<typeof setTimeout>)))(this.timer);
    this.socket?.close();
  }
}
