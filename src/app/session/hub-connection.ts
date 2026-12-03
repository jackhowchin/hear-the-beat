/**
 * ONE WebSocket from the app tab to the Node hub, shared by everything in the tab that talks to it.
 *
 * Why: the hub decides a connection's role from its first message and allows ONE app connection (a second one
 * replaces the first, hub.ts). The logger client, the tab-side haptic port and the operator status all belong to
 * the app, so they must share a socket. The logger client owns the handshake (`open_session`), so this class
 * gives it a `socketFactory`, taps every text frame the hub sends back, and lets the other two send JSON once
 * the logger has announced the connection. Frames sent before that are dropped, never sent without a role.
 *
 * No reconnect logic here: the logger client reconnects by calling the factory again, and the new socket
 * becomes the shared one.
 */
import type { Unsubscribe } from "../../shared/ports";
import { parseOperatorClientMsg, type AppStatus, type RelayedOperatorMsg } from "../../shared/protocols/operator";
import type { HapticServerMsg } from "../../shared/protocols/haptic";
import type { HapticTransport } from "../haptic/transport";
import type { AppOperatorTransport } from "./operator-transport";

/** The slice of `WebSocket` the hub connection needs (a browser `WebSocket` fits). */
export interface WebSocketLike {
  readyState: number;
  bufferedAmount: number;
  binaryType: string;
  send(data: string | Uint8Array): void;
  close(code?: number, reason?: string): void;
  addEventListener(type: "open" | "message" | "close" | "error", listener: (ev: never) => void): void;
}

/** What the logger client calls its socket. Same shape, declared here so this file does not import another lane's. */
export interface SocketLike {
  readyState: number;
  bufferedAmount: number;
  binaryType: string;
  send(data: string | Uint8Array): void;
  close(code?: number, reason?: string): void;
  onopen: ((ev: unknown) => void) | null;
  onmessage: ((ev: { data: unknown }) => void) | null;
  onclose: ((ev: unknown) => void) | null;
  onerror: ((ev: unknown) => void) | null;
}

const OPEN = 1;

class SharedSocket implements SocketLike {
  onopen: ((ev: unknown) => void) | null = null;
  onmessage: ((ev: { data: unknown }) => void) | null = null;
  onclose: ((ev: unknown) => void) | null = null;
  onerror: ((ev: unknown) => void) | null = null;
  announced = false;

  constructor(
    readonly ws: WebSocketLike,
    private readonly hub: HubConnection,
  ) {
    ws.addEventListener("open", ((e: unknown) => this.onopen?.(e)) as (ev: never) => void);
    ws.addEventListener("message", ((e: { data: unknown }) => {
      if (typeof e.data === "string") hub.dispatchFrame(e.data);
      this.onmessage?.(e);
    }) as (ev: never) => void);
    ws.addEventListener("close", ((e: unknown) => {
      hub.detach(this);
      this.onclose?.(e);
    }) as (ev: never) => void);
    ws.addEventListener("error", ((e: unknown) => this.onerror?.(e)) as (ev: never) => void);
  }

  get readyState(): number {
    return this.ws.readyState;
  }
  get bufferedAmount(): number {
    return this.ws.bufferedAmount;
  }
  get binaryType(): string {
    return this.ws.binaryType;
  }
  set binaryType(v: string) {
    this.ws.binaryType = v;
  }

  send(data: string | Uint8Array): void {
    this.ws.send(data);
    // The first text message is the logger's `open_session`: the hub now knows this is the app.
    if (!this.announced && typeof data === "string") {
      this.announced = true;
      this.hub.announce(this);
    }
  }

  close(code?: number, reason?: string): void {
    this.ws.close(code, reason);
  }
}

export class HubConnection {
  private current: SharedSocket | null = null;
  private readonly frames = new Set<(raw: string) => void>();
  private readonly opens = new Set<() => void>();
  private readonly closes = new Set<() => void>();

  constructor(private readonly makeSocket: (url: string) => WebSocketLike = (url) => new WebSocket(url) as unknown as WebSocketLike) {}

  /** Hand this to the logger client as `socketFactory`. */
  readonly socketFactory = (url: string): SocketLike => new SharedSocket(this.makeSocket(url), this);

  /** True when the logger announced the connection and the socket is open: haptic and operator frames can go. */
  isOpen(): boolean {
    return this.current !== null && this.current.announced && this.current.readyState === OPEN;
  }

  /** Send one JSON frame as the app. Returns false (and sends nothing) when the link is not announced and open. */
  sendJson(obj: unknown): boolean {
    if (!this.isOpen()) return false;
    this.current!.ws.send(JSON.stringify(obj));
    return true;
  }

  /** Every text frame the hub sends to the app (the logger's replies, relayed phone frames, relayed operator messages). */
  onFrame(l: (raw: string) => void): Unsubscribe {
    this.frames.add(l);
    return () => this.frames.delete(l);
  }
  onOpen(l: () => void): Unsubscribe {
    this.opens.add(l);
    return () => this.opens.delete(l);
  }
  onClose(l: () => void): Unsubscribe {
    this.closes.add(l);
    return () => this.closes.delete(l);
  }

  /** @internal called by the shared socket. */
  dispatchFrame(raw: string): void {
    for (const l of [...this.frames]) l(raw);
  }
  /** @internal */
  announce(s: SharedSocket): void {
    this.current = s;
    for (const l of [...this.opens]) l();
  }
  /** @internal */
  detach(s: SharedSocket): void {
    if (this.current !== s) return;
    this.current = null;
    for (const l of [...this.closes]) l();
  }

  /** The tab-side haptic port's view of this connection. */
  hapticTransport(): HapticTransport {
    return {
      send: (frame: HapticServerMsg) => void this.sendJson(frame),
      onFrame: (l) => this.onFrame(l),
      onOpen: (l) => this.onOpen(l),
      onClose: (l) => this.onClose(l),
      isOpen: () => this.isOpen(),
      close: () => {},
    };
  }

  /** The operator link over the hub: status goes up as `app_status`, commands come down relayed. */
  appOperatorTransport(): AppOperatorTransport {
    const messages = new Set<(m: RelayedOperatorMsg) => void>();
    const off = this.onFrame((raw) => {
      const parsed = parseOperatorClientMsg(raw);
      if (!parsed.ok || parsed.value.type === "operator_hello") return;
      for (const l of [...messages]) l(parsed.value as RelayedOperatorMsg);
    });
    return {
      publish: (status: AppStatus) => void this.sendJson({ type: "app_status", status }),
      onMessage: (l) => {
        messages.add(l);
        return () => messages.delete(l);
      },
      // The hub answers an operator's hello itself with the last status it holds, so the app never sees it.
      onHello: () => () => {},
      link: () =>
        this.isOpen()
          ? { name: "operator", state: "ok", detail: "relayed by the hub (the hub does not say how many operator pages are attached)" }
          : { name: "operator", state: "warn", detail: "the hub link opens at login, so the operator page sees nothing yet" },
      dispose: () => off(),
    };
  }
}
