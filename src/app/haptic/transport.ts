/**
 * The tab's side of the haptic link, as the haptic port sees it: send a frame, receive frames, know when the
 * link opens and closes. The session shell adapts its real hub connection to this; tests use an in-memory
 * relay (`memory-relay.ts`); the dev page and the dev hub use `ws-transport.ts`.
 *
 * What arrives in `onFrame` is whatever the hub relays to the app: the phone's haptic messages verbatim, and
 * the hub's own `phone_link {connected}`. Frames may be JSON text or already-parsed objects; the port parses
 * them with `parseHapticClientMsg` and `parseHubToAppMsg` and ignores anything else.
 */
import type { HapticServerMsg } from "../../shared/protocols/haptic";
import type { Unsubscribe } from "../../shared/ports";

export interface HapticTransport {
  /** Send one haptic frame to the phone (through the hub). Must not throw when the link is closed: drop it. */
  send(frame: HapticServerMsg): void;
  onFrame(listener: (frame: unknown) => void): Unsubscribe;
  /** The link to the hub opened (or reopened). */
  onOpen(listener: () => void): Unsubscribe;
  /** The link to the hub closed. The port treats it as a lost phone link. */
  onClose(listener: () => void): Unsubscribe;
  isOpen(): boolean;
  close(): void;
}
