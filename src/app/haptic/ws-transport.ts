/**
 * `HapticTransport` over a plain WebSocket (the browser's, or Node 24's global one). The hub decides a
 * connection's role from its FIRST message, so the app side must open with one of the app announcements
 * (`log_hello` or `open_session`). `firstMessage` is sent on every open, including a reconnect.
 * No automatic reconnect here: the owner of the connection (session shell, dev page) decides that.
 */
import type { HapticServerMsg } from "../../shared/protocols/haptic";
import type { Unsubscribe } from "../../shared/ports";
import type { HapticTransport } from "./transport";

export interface WsTransportOptions {
  url: string;
  /** The role announcement the hub expects first, e.g. a `log_hello` object. */
  firstMessage: () => object;
}

export function createWebSocketTransport(opts: WsTransportOptions): HapticTransport {
  const frames = new Set<(f: unknown) => void>();
  const opens = new Set<() => void>();
  const closes = new Set<() => void>();
  const ws = new WebSocket(opts.url);
  ws.addEventListener("open", () => {
    ws.send(JSON.stringify(opts.firstMessage()));
    for (const l of opens) l();
  });
  ws.addEventListener("message", (e: MessageEvent) => {
    if (typeof e.data !== "string") return; // binary frames are the PCM path, not ours
    for (const l of frames) l(e.data);
  });
  ws.addEventListener("close", () => {
    for (const l of closes) l();
  });
  const sub = <T>(set: Set<T>, l: T): Unsubscribe => {
    set.add(l);
    return () => set.delete(l);
  };
  return {
    send(frame: HapticServerMsg): void {
      if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(frame));
    },
    onFrame: (l) => sub(frames, l),
    onOpen: (l) => sub(opens, l),
    onClose: (l) => sub(closes, l),
    isOpen: () => ws.readyState === WebSocket.OPEN,
    close: () => ws.close(),
  };
}
