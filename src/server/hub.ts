/**
 * The WebSocket hub, per `hubRoute` in shared/protocols/hub.ts. One socket per participant role: the app tab,
 * the phone, and any number of operator pages. The role is set by a connection's first message. Haptic frames
 * are relayed VERBATIM (the original text, never re-serialized) and never parsed for meaning, the hub never
 * writes an event, and its one own message to the app is `phone_link`.
 *
 * Hardening beyond the contract: the app role (the only one that can write participant data) is accepted
 * from a loopback address only, unless `allowRemoteApp` is set. The phone and the operator page connect over
 * the network and cannot write anything.
 */
import type { IncomingMessage } from "node:http";
import type { RawData, WebSocket } from "ws";
import type { Config } from "../shared/config";
import { parseAppStatusMsg, type AppStatus, type OperatorServerMsg } from "../shared/protocols/operator";
import { hubRoute, roleOfFirstMessage, type HubRole, type HubToAppMsg } from "../shared/protocols/hub";
import { parseLoggerClientMsg, type LoggerErrorCode, type LoggerServerMsg } from "../shared/protocols/logger";
import { LoggerEndpoint } from "./logger-endpoint";
import type { SessionStore } from "./session-store";

interface Conn {
  ws: WebSocket;
  role: HubRole | null;
  endpoint: LoggerEndpoint | null;
}

const WS_OPEN = 1;
const CLOSE_POLICY = 1008;
const CLOSE_REPLACED = 4000;

export interface HubOptions {
  allowRemoteApp?: boolean;
  log?: (line: string) => void;
}

const isLoopback = (addr: string | undefined): boolean => addr === "127.0.0.1" || addr === "::1" || addr === "::ffff:127.0.0.1";

export class Hub {
  private app: Conn | null = null;
  private phone: Conn | null = null;
  private operators = new Set<Conn>();
  private phoneHello: string | null = null;
  private phoneArm: string | null = null;
  private lastAppStatus: AppStatus | null = null;
  private readonly log: (line: string) => void;

  constructor(private readonly cfg: Config, private readonly store: SessionStore, private readonly opts: HubOptions = {}) {
    this.log = opts.log ?? ((l) => console.error(l));
  }

  attach(ws: WebSocket, req: IncomingMessage): void {
    const conn: Conn = { ws, role: null, endpoint: null };
    const remote = req.socket.remoteAddress;
    ws.on("message", (data, isBinary) => this.onMessage(conn, data, isBinary, remote));
    ws.on("close", () => this.onClose(conn));
    ws.on("error", (err) => this.log(`[hub] socket error: ${err.message}`));
  }

  /** Close every socket (server shutdown). Waits for in-flight logger writes first. */
  async closeAll(): Promise<void> {
    const conns = [this.app, this.phone, ...this.operators].filter((c): c is Conn => c !== null);
    for (const c of conns) await c.endpoint?.idle();
    for (const c of conns) c.ws.close(1001, "server stopping");
  }

  private sendJson(ws: WebSocket, msg: object): void {
    if (ws.readyState === WS_OPEN) ws.send(JSON.stringify(msg));
  }
  private sendErr(ws: WebSocket, code: LoggerErrorCode, message: string, fatal = false): void {
    this.sendJson(ws, { type: "log_error", code, message, fatal } satisfies LoggerServerMsg);
  }
  private toApp(msg: HubToAppMsg): void {
    if (this.app) this.sendJson(this.app.ws, msg);
  }
  private toOperators(msg: OperatorServerMsg): void {
    for (const o of this.operators) this.sendJson(o.ws, msg);
  }

  private onMessage(conn: Conn, data: RawData, isBinary: boolean, remote: string | undefined): void {
    const raw = Array.isArray(data) ? Buffer.concat(data) : Buffer.isBuffer(data) ? data : Buffer.from(data as ArrayBuffer);
    if (isBinary) {
      if (conn.role !== "app" || !conn.endpoint) {
        this.sendErr(conn.ws, "bad_message", "binary frames are only accepted from the app after open_session");
        return;
      }
      void conn.endpoint.handleBinary(new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength));
      return;
    }
    const text = raw.toString("utf8");
    let obj: unknown;
    try {
      obj = JSON.parse(text);
    } catch {
      this.sendErr(conn.ws, "bad_message", "text frames must be JSON");
      return;
    }
    const type = (obj as { type?: unknown } | null)?.type;
    if (typeof type !== "string") {
      this.sendErr(conn.ws, "bad_message", "message has no type");
      return;
    }
    if (conn.role === null) {
      const role = roleOfFirstMessage(type);
      if (!role) {
        this.sendErr(conn.ws, "bad_message", `${type} cannot start a connection`, true);
        conn.ws.close(CLOSE_POLICY, "bad first message");
        return;
      }
      if (role === "app" && !this.opts.allowRemoteApp && !isLoopback(remote)) {
        this.sendErr(conn.ws, "path_rejected", "the app role is accepted from this computer only", true);
        conn.ws.close(CLOSE_POLICY, "remote app refused");
        return;
      }
      this.assignRole(conn, role);
    }
    const targets = hubRoute(conn.role!, type);
    if (targets.length === 0) {
      this.sendErr(conn.ws, "bad_message", `${type} is not allowed from the ${conn.role} role`);
      return;
    }
    for (const target of targets) this.deliver(conn, target, type, text, obj);
  }

  private assignRole(conn: Conn, role: HubRole): void {
    conn.role = role;
    if (role === "app") {
      const old = this.app;
      this.app = conn;
      conn.endpoint = new LoggerEndpoint(this.store, this.cfg, (m) => this.sendJson(conn.ws, m), this.log);
      old?.ws.close(CLOSE_REPLACED, "replaced by a new app connection");
      this.sendJson(conn.ws, { type: "phone_link", connected: this.phone !== null } satisfies HubToAppMsg);
      if (this.phone) {
        if (this.phoneHello) conn.ws.send(this.phoneHello);
        if (this.phoneArm) conn.ws.send(this.phoneArm);
      }
    } else if (role === "phone") {
      const old = this.phone;
      this.phone = conn;
      this.phoneHello = null;
      this.phoneArm = null;
      old?.ws.close(CLOSE_REPLACED, "replaced by a new phone connection");
      this.toApp({ type: "phone_link", connected: true });
    } else {
      this.operators.add(conn);
    }
  }

  private deliver(from: Conn, target: "hub" | HubRole, type: string, text: string, obj: unknown): void {
    switch (target) {
      case "app":
        if (from.role === "phone" && type === "hello") this.phoneHello = text;
        if (from.role === "phone" && type === "arm") this.phoneArm = text;
        if (this.app) this.app.ws.send(text);
        return;
      case "phone":
        if (this.phone) this.phone.ws.send(text);
        return;
      case "hub":
        this.handleHub(from, type, obj);
        return;
      case "operator":
        return;
    }
  }

  private handleHub(from: Conn, type: string, obj: unknown): void {
    if (from.role === "app") {
      if (type === "app_status") {
        const parsed = parseAppStatusMsg(obj);
        if (!parsed.ok) return this.sendErr(from.ws, "bad_message", parsed.error);
        this.lastAppStatus = parsed.value.status;
        this.toOperators({ type: "operator_status", app: this.lastAppStatus });
        return;
      }
      const parsed = parseLoggerClientMsg(obj);
      if (!parsed.ok) return this.sendErr(from.ws, "bad_message", parsed.error);
      void from.endpoint!.handleMessage(parsed.value);
      return;
    }
    if (from.role === "operator" && type === "operator_hello") {
      this.sendJson(from.ws, { type: "operator_status", app: this.lastAppStatus } satisfies OperatorServerMsg);
    }
  }

  private onClose(conn: Conn): void {
    if (conn === this.app) {
      this.app = null;
      this.lastAppStatus = null;
      this.toOperators({ type: "operator_status", app: null });
    } else if (conn === this.phone) {
      this.phone = null;
      this.toApp({ type: "phone_link", connected: false });
    }
    this.operators.delete(conn);
  }
}
