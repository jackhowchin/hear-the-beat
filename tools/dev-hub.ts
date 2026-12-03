/**
 * DEV ONLY, throwaway. A small WebSocket relay that follows `src/shared/protocols/hub.ts` closely enough for the
 * phone app and the tab-side haptic port to be tested before the real server (lane M1) exists. It does only
 * the haptic part of the hub's job: role by first message, verbatim relay by `hubRoute`, `phone_link`, replay
 * of the phone's last `hello` and `arm` to a tab that attaches later, one app and one phone at a time.
 * It never parses a haptic frame for meaning and writes no events and no files. The real hub replaces it.
 *
 *   npx tsx tools/dev-hub.ts [--port 8080] [--host 0.0.0.0]
 */
import { networkInterfaces } from "node:os";
import { pathToFileURL } from "node:url";
import { WebSocketServer, type WebSocket } from "ws";
import { DEFAULT_CONFIG } from "../src/shared/config";
import { hubRoute, roleOfFirstMessage, type HubRole } from "../src/shared/protocols/hub";

export interface DevHubOptions {
  port?: number;
  host?: string;
  log?: (line: string) => void;
}

export interface DevHub {
  port: number;
  close(): Promise<void>;
}

interface Conn {
  ws: WebSocket;
  role: HubRole | null;
}

export async function startDevHub(opts: DevHubOptions = {}): Promise<DevHub> {
  const log = opts.log ?? (() => {});
  const wss = new WebSocketServer({ port: opts.port ?? DEFAULT_CONFIG.network.wsPort, host: opts.host ?? "127.0.0.1" });
  await new Promise<void>((resolve, reject) => {
    wss.once("listening", () => resolve());
    wss.once("error", reject);
  });
  const port = (wss.address() as { port: number }).port;

  let app: Conn | null = null;
  let phone: Conn | null = null;
  let lastHello: string | null = null;
  let lastArm: string | null = null;

  const sendTo = (c: Conn | null, text: string) => {
    if (c && c.ws.readyState === c.ws.OPEN) c.ws.send(text);
  };
  const link = (connected: boolean) => sendTo(app, JSON.stringify({ type: "phone_link", connected }));

  wss.on("connection", (ws, req) => {
    const conn: Conn = { ws, role: null };
    log(`connection from ${req.socket.remoteAddress}`);

    ws.on("message", (data, isBinary) => {
      if (isBinary) return; // PCM is the real hub's business
      const text = data.toString();
      let type: unknown;
      try {
        type = (JSON.parse(text) as { type?: unknown }).type;
      } catch {
        ws.send(JSON.stringify({ type: "log_error", code: "bad_message", message: "not JSON", fatal: false }));
        return;
      }

      if (conn.role === null) {
        const role = roleOfFirstMessage(type);
        if (role === null) {
          ws.send(JSON.stringify({ type: "log_error", code: "bad_message", message: `first message must announce a role, got ${String(type)}`, fatal: true }));
          ws.close();
          return;
        }
        conn.role = role;
        if (role === "phone") {
          if (phone && phone.ws !== ws) phone.ws.close(); // a new phone replaces the old one
          phone = conn;
          lastHello = text;
          lastArm = null;
          log("phone attached");
          link(true);
        } else if (role === "app") {
          if (app && app.ws !== ws) app.ws.close();
          app = conn;
          log("app attached");
          const run = (JSON.parse(text) as { run?: string }).run ?? "r1";
          ws.send(JSON.stringify({ type: "log_welcome", run, next_seq: 0, next_roll_batch: 0, protocol_version: DEFAULT_CONFIG.network.protocolVersion }));
          if (phone) {
            sendTo(app, JSON.stringify({ type: "phone_link", connected: true }));
            if (lastHello) sendTo(app, lastHello);
            if (lastArm) sendTo(app, lastArm);
          }
          return;
        } else {
          log("operator attached (ignored by the dev hub)");
          return;
        }
        // the phone's hello falls through to the relay below
      }

      const role = conn.role!;
      const targets = hubRoute(role, String(type));
      if (targets.length === 0) {
        ws.send(JSON.stringify({ type: "log_error", code: "bad_message", message: `no route for ${String(type)} from ${role}`, fatal: false }));
        return;
      }
      if (role === "phone") {
        if (type === "arm") lastArm = text;
        if (type === "hello") lastHello = text;
      }
      for (const t of targets) {
        if (t === "app") sendTo(app, text);
        else if (t === "phone") sendTo(phone, text);
        // "hub" targets (logger traffic, app_status) are consumed and dropped here
      }
    });

    ws.on("close", () => {
      if (conn.role === "phone" && phone === conn) {
        phone = null;
        log("phone detached");
        link(false);
      } else if (conn.role === "app" && app === conn) {
        app = null;
        log("app detached");
      }
    });
  });

  return {
    port,
    close: () =>
      new Promise<void>((resolve) => {
        for (const c of wss.clients) c.terminate();
        wss.close(() => resolve());
      }),
  };
}

function lanAddresses(): string[] {
  const out: string[] = [];
  for (const list of Object.values(networkInterfaces())) {
    for (const a of list ?? []) if (a.family === "IPv4" && !a.internal) out.push(a.address);
  }
  return out;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const arg = (name: string, fallback: string): string => {
    const i = process.argv.indexOf(name);
    return i >= 0 && process.argv[i + 1] ? process.argv[i + 1]! : fallback;
  };
  const port = Number(arg("--port", String(DEFAULT_CONFIG.network.wsPort)));
  const host = arg("--host", "0.0.0.0");
  const hub = await startDevHub({ port, host, log: (l) => console.log(new Date().toISOString().slice(11, 23), l) });
  console.log(`dev hub listening on ws://${host}:${hub.port}`);
  for (const ip of lanAddresses()) console.log(`  phone app: enter ${ip} and port ${hub.port}`);
  console.log("  tab page: http://localhost:5175/dev/haptic-test.html (npx vite --port 5175 --strictPort --host 127.0.0.1)");
}
