/**
 * How the app talks to operator pages, as two small interfaces, so the same conductor works against the Node
 * hub (a real device), against a BroadcastChannel (a second browser tab, no server needed) and against a
 * loopback in tests. The messages are exactly those of `src/shared/protocols/operator.ts`.
 */
import type { LinkStatus, Unsubscribe } from "../../shared/ports";
import type { AppStatus, OperatorClientMsg, RelayedOperatorMsg } from "../../shared/protocols/operator";

/** The app's side: publish status, receive the operator's commands. */
export interface AppOperatorTransport {
  /** Send the app status (the hub turns it into `operator_status` for every operator page). */
  publish(status: AppStatus): void;
  /** Commands, notes and preflight answers from any operator page. `operator_hello` is not relayed (see `onHello`). */
  onMessage(listener: (msg: RelayedOperatorMsg) => void): Unsubscribe;
  /** An operator page attached: publish the current status at once. */
  onHello(listener: () => void): Unsubscribe;
  /** The one status line for this link, named "operator". */
  link(): LinkStatus;
  dispose(): void;
}

/** The operator page's side. */
export interface OperatorPageTransport {
  send(msg: OperatorClientMsg): void;
  /** The latest app status, or null while no app tab is connected. */
  onStatus(listener: (app: AppStatus | null) => void): Unsubscribe;
  /** Connection to the hub or channel: "ok", "warn" while connecting, "fail" when closed, with the reason. */
  onLink(listener: (link: LinkStatus) => void): Unsubscribe;
  dispose(): void;
}

/** The name used by the second-tab demo channel. The same origin only. */
export const OPERATOR_CHANNEL_NAME = "hear-the-beat-operator";
