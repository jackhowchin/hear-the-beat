/**
 * The Node hub's job on the WebSocket, as a contract. One socket per participant: the app tab ("app"), the
 * phone ("phone") and any number of operator pages ("operator"). The hub:
 *
 *  - CONSUMES logger messages from the app (writes the session folder) and `app_status` (feeds operators).
 *  - RELAYS haptic frames VERBATIM, by role: every frame from the phone goes to the app, every haptic frame
 *    from the app goes to the phone. It never parses them for meaning, never writes events, never answers
 *    sync pings. The app tab is the haptic protocol server (see haptic.ts).
 *  - RELAYS operator commands, notes and preflight answers to the app.
 *  - Generates exactly one message of its own for the app: `phone_link`.
 *
 * Role of a connection is set by its FIRST message (no separate handshake, so the phone app speaks only the
 * haptic protocol): `hello` is the phone, `open_session` or `log_hello` is the app, `operator_hello` is an
 * operator. One app and one phone at a time: a new app or phone connection replaces the old one (a page
 * reload, a phone restart). The hub keeps the phone's last `hello` and `arm` and replays them to an app that
 * attaches later, so the tab can emit `phone_connected` and `phone_armed`. When the phone socket opens or
 * closes the hub sends the app `phone_link {connected}`; the tab turns a close into `phone_lost`.
 */
import { parseMessage, type RequiredKeys } from "./common";
import { HAPTIC_CLIENT_KEYS, HAPTIC_SERVER_KEYS } from "./haptic";
import { LOGGER_CLIENT_KEYS } from "./logger";

export type HubRole = "app" | "phone" | "operator";
export type HubTarget = "hub" | HubRole;

/** Hub to app. The only message the hub originates for the app. */
export type HubToAppMsg = { type: "phone_link"; connected: boolean };
export const HUB_TO_APP_KEYS: RequiredKeys<HubToAppMsg> = { phone_link: ["connected"] };
export const parseHubToAppMsg = (input: unknown) => parseMessage<HubToAppMsg>(HUB_TO_APP_KEYS, input);

const has = (table: object, type: string): boolean => Object.prototype.hasOwnProperty.call(table, type);

/** The role a first message announces, or null when it is not a valid first message. */
export function roleOfFirstMessage(type: unknown): HubRole | null {
  if (type === "hello") return "phone";
  if (type === "open_session" || type === "log_hello") return "app";
  if (type === "operator_hello") return "operator";
  return null;
}

const OPERATOR_TO_APP = ["operator_cmd", "operator_note", "operator_preflight_answer"] as const;

/**
 * Where the hub sends a frame of message `type` from a connection of `role`. Empty array means drop (and the
 * hub should answer a `log_error` of code `bad_message` to the sender). The same `type` can mean different
 * things by direction (`sync_ping`), which is why the SENDER's role decides.
 */
export function hubRoute(role: HubRole, type: string): HubTarget[] {
  switch (role) {
    case "phone":
      return has(HAPTIC_CLIENT_KEYS, type) ? ["app"] : [];
    case "app":
      if (has(HAPTIC_SERVER_KEYS, type)) return ["phone"];
      if (has(LOGGER_CLIENT_KEYS, type) || type === "app_status") return ["hub"];
      return [];
    case "operator":
      if (type === "operator_hello") return ["hub"];
      return (OPERATOR_TO_APP as readonly string[]).includes(type) ? ["app"] : [];
  }
}
