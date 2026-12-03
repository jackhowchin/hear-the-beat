/**
 * One Node process, one http port: the app pages (through Vite in middleware mode, no build step), and the
 * WebSocket hub on `cfg.network.wsPath` of the same port. `startRigServer` is what `main.ts` and the tests call.
 *
 * Vite runs with HMR and file watching OFF on purpose: a source change must never reload the participant's
 * tab in the middle of a block. Restart the server after editing code.
 */
import http from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { WebSocketServer } from "ws";
import { DEFAULT_CONFIG, type Config } from "../shared/config";
import { Hub } from "./hub";
import { SessionStore } from "./session-store";

export interface RigServerOptions {
  cfg?: Config;
  /** Repo root: the data directory and the Vite root resolve against it. Default: the repo this file is in. */
  rootDir?: string;
  /** 0 picks a free port (tests). Default `cfg.network.serverHttpPort`. */
  port?: number;
  /** Default 0.0.0.0 so the phone and the operator page can reach the laptop. Tests pass 127.0.0.1. */
  host?: string;
  /** Serve the app through Vite. Default true. */
  vite?: boolean;
  allowRemoteApp?: boolean;
  log?: (line: string) => void;
}

export interface RigServer {
  port: number;
  host: string;
  /** Notes from the startup recovery (truncated lines, finalized audio). */
  recoveryNotes: string[];
  store: SessionStore;
  close(): Promise<void>;
}

export const defaultRootDir = (): string => path.resolve(import.meta.dirname, "../..");

export async function startRigServer(opts: RigServerOptions = {}): Promise<RigServer> {
  const cfg = opts.cfg ?? DEFAULT_CONFIG;
  const rootDir = opts.rootDir ?? defaultRootDir();
  const host = opts.host ?? "0.0.0.0";
  const log = opts.log ?? ((l: string) => console.error(l));
  const store = new SessionStore(cfg, rootDir);
  const recoveryNotes = await store.recoverAll();
  for (const n of recoveryNotes) log(`[recovery] ${n}`);
  const hub = new Hub(cfg, store, { allowRemoteApp: opts.allowRemoteApp, log });

  let vite: import("vite").ViteDevServer | null = null;
  if (opts.vite !== false) {
    const { createServer } = await import("vite");
    vite = await createServer({
      root: rootDir,
      appType: "mpa",
      clearScreen: false,
      logLevel: "warn",
      server: { middlewareMode: true, hmr: false, watch: null },
    });
  }

  const httpServer = http.createServer((req, res) => {
    if (req.url === "/healthz") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ ok: true }));
      return;
    }
    if (vite) {
      vite.middlewares(req, res, () => {
        res.writeHead(404, { "content-type": "text/plain" });
        res.end("not found");
      });
      return;
    }
    res.writeHead(404, { "content-type": "text/plain" });
    res.end("not found");
  });

  const wss = new WebSocketServer({ noServer: true });
  httpServer.on("upgrade", (req, socket, head) => {
    const pathname = (req.url ?? "").split("?")[0];
    if (pathname !== cfg.network.wsPath) {
      socket.destroy();
      return;
    }
    wss.handleUpgrade(req, socket, head, (ws) => hub.attach(ws, req));
  });

  await new Promise<void>((resolve, reject) => {
    httpServer.once("error", reject);
    httpServer.listen(opts.port ?? cfg.network.serverHttpPort, host, () => resolve());
  });
  const port = (httpServer.address() as AddressInfo).port;

  return {
    port,
    host,
    recoveryNotes,
    store,
    async close() {
      await hub.closeAll();
      for (const c of wss.clients) c.terminate();
      wss.close();
      await new Promise<void>((resolve) => httpServer.close(() => resolve()));
      httpServer.closeAllConnections();
      await vite?.close();
      await store.closeAll();
    },
  };
}
