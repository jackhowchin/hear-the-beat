/**
 * Operator page entry. `?via=tab` talks to the participant tab through a BroadcastChannel (same browser, no
 * server: for showing the page against the fakes); the default talks to the Node hub, which relays to the app.
 */
import "../app/ui/styles.css";
import "./operator.css";
import { DEFAULT_CONFIG } from "../shared/config";
import { BroadcastOperatorTransport, WsOperatorTransport } from "../app/session/operator-transports";
import type { OperatorPageTransport } from "../app/session/operator-transport";
import { mountOperator } from "./operator-app";

const params = new URLSearchParams(location.search);
const cfg = DEFAULT_CONFIG;
const via = params.get("via") === "tab" ? "tab" : "hub";
const transport: OperatorPageTransport =
  via === "tab" ? new BroadcastOperatorTransport(cfg) : new WsOperatorTransport({ url: `${location.protocol === "https:" ? "wss:" : "ws:"}//${location.host}${cfg.network.wsPath}`, cfg });

document.body.classList.add("operator");
mountOperator(document.getElementById("operator") as HTMLElement, transport);
