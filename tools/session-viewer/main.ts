/**
 * Read-only session viewer. `npx tsx tools/session-viewer/main.ts` then open the printed address.
 * Serves the static page and a small JSON API over the session folders in data/. Binds to 127.0.0.1 only.
 * Never writes to data/. Everything it derives is kept in memory.
 */
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { readFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { analyzeBlock, headerFacts, internalOf, listSessionFolders, loadSession, summarizeSegments, chooseAttempt, specFor } from "./session-data";
import { SEGMENT_COLUMNS } from "./shared-logic";
import { minMaxEnvelope, type Envelope } from "./wav-envelope";
import { wavFor } from "./session-data";

export const PORT = 8090;
export const HOST = "127.0.0.1";
const HERE = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.join(HERE, "public");
export const DATA_ROOT = path.resolve(HERE, "..", "..", "data");

const STATIC: Record<string, { file: string; type: string }> = {
  "/": { file: "index.html", type: "text/html; charset=utf-8" },
  "/app.js": { file: "app.js", type: "text/javascript; charset=utf-8" },
  "/style.css": { file: "style.css", type: "text/css; charset=utf-8" },
};

function send(res: ServerResponse, status: number, type: string, body: string): void {
  res.writeHead(status, { "content-type": type, "cache-control": "no-store", "x-content-type-options": "nosniff" });
  res.end(body);
}
const sendJson = (res: ServerResponse, status: number, value: unknown): void => send(res, status, "application/json; charset=utf-8", JSON.stringify(value));

class HttpError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

async function folderParam(root: string, raw: string | null): Promise<string> {
  const folders = await listSessionFolders(root);
  if (!raw || !folders.includes(raw)) throw new HttpError(404, "no such session folder");
  return raw;
}

function segParam(raw: string | null): string {
  if (!raw || !(SEGMENT_COLUMNS as readonly string[]).includes(raw)) throw new HttpError(400, "unknown segment");
  return raw;
}

const round = (x: number): number | null => (Number.isFinite(x) ? Math.round(x * 10000) / 10000 : null);
const envJson = (e: Envelope): { min: (number | null)[]; max: (number | null)[] } => ({ min: Array.from(e.min, round), max: Array.from(e.max, round) });

async function handleApi(root: string, url: URL, res: ServerResponse): Promise<void> {
  const q = url.searchParams;
  switch (url.pathname) {
    case "/api/participants": {
      const out = [];
      for (const name of await listSessionFolders(root)) {
        const ls = await loadSession(root, name);
        const h = headerFacts(ls);
        out.push({ folder: name, id: h.participantId, orderGroup: h.orderGroup, verdict: h.verdict });
      }
      return sendJson(res, 200, out);
    }
    case "/api/row": {
      const ls = await loadSession(root, await folderParam(root, q.get("folder")));
      return sendJson(res, 200, { folder: ls.folderName, summaries: await summarizeSegments(ls) });
    }
    case "/api/session": {
      const ls = await loadSession(root, await folderParam(root, q.get("folder")));
      const segments = SEGMENT_COLUMNS.map((seg) => {
        const c = chooseAttempt(ls, seg);
        return { segment: seg, status: c.status, attempt: c.attempt?.attempt ?? null, attemptsSeen: c.all, modality: c.attempt?.meta.modality ?? specFor(seg, ls.orderGroup)?.modality ?? null };
      });
      return sendJson(res, 200, { ...headerFacts(ls), segments });
    }
    case "/api/block": {
      const ls = await loadSession(root, await folderParam(root, q.get("folder")));
      try {
        return sendJson(res, 200, await analyzeBlock(ls, segParam(q.get("seg"))));
      } catch (e) {
        if (e instanceof HttpError) throw e;
        throw new HttpError(404, (e as Error).message);
      }
    }
    case "/api/envelope": {
      const ls = await loadSession(root, await folderParam(root, q.get("folder")));
      const a = await analyzeBlock(ls, segParam(q.get("seg")));
      const { map, wavFirst, wavPath } = internalOf(a);
      const cols = Math.max(1, Math.min(4000, Math.floor(Number(q.get("cols")))));
      const t0 = Math.max(0, Number(q.get("t0")));
      const t1 = Math.min(a.durationSec, Number(q.get("t1")));
      if (!Number.isFinite(cols) || !Number.isFinite(t0) || !Number.isFinite(t1) || t1 <= t0) throw new HttpError(400, "bad time range");
      const wav = await wavFor(wavPath);
      const lo = map.ctxToWavClamped(wavFirst + t0 * a.sampleRate);
      const hi = map.ctxToWavClamped(wavFirst + t1 * a.sampleRate);
      return sendJson(res, 200, { t0, t1, cols, ...envJson(minMaxEnvelope(wav.samples, lo, hi, cols)) });
    }
    case "/api/compare": {
      const out = [];
      for (const name of await listSessionFolders(root)) {
        const ls = await loadSession(root, name);
        const sums = await summarizeSegments(ls);
        const pick = (segs: string[], key: string): { aud: number | null; hap: number | null } => {
          const r: { aud: number | null; hap: number | null } = { aud: null, hap: null };
          for (const s of sums) {
            if (!segs.includes(s.segment) || s.status !== "complete") continue;
            if (s.modality === "aud" || s.modality === "hap") r[s.modality] = s.metrics[key] ?? null;
          }
          return r;
        };
        const h = headerFacts(ls);
        out.push({ folder: name, id: h.participantId, orderGroup: h.orderGroup, offsetSd: pick(["B2", "B3"], "offset_sd_ms"), tiltsPerMin: pick(["B4", "B5"], "tilts_per_min") });
      }
      return sendJson(res, 200, out);
    }
    default:
      throw new HttpError(404, "no such endpoint");
  }
}

export function createViewerServer(root: string = DATA_ROOT) {
  return createServer((req: IncomingMessage, res: ServerResponse) => {
    void (async () => {
      try {
        const host = (req.headers.host ?? "").toLowerCase();
        if (host !== `${HOST}:${PORT}` && host !== `localhost:${PORT}`) throw new HttpError(403, "this viewer only answers on 127.0.0.1");
        if (req.method !== "GET") throw new HttpError(405, "read-only: GET only");
        const url = new URL(req.url ?? "/", `http://${HOST}:${PORT}`);
        if (url.pathname.startsWith("/api/")) return await handleApi(root, url, res);
        if (url.pathname === "/logic.js") {
          const src = readFileSync(path.join(HERE, "shared-logic.ts"), "utf8");
          return send(res, 200, "text/javascript; charset=utf-8", stripTypeScriptTypes(src));
        }
        const s = STATIC[url.pathname];
        if (!s) throw new HttpError(404, "not found");
        return send(res, 200, s.type, readFileSync(path.join(PUBLIC_DIR, s.file), "utf8"));
      } catch (e) {
        const status = e instanceof HttpError ? e.status : 500;
        sendJson(res, status, { error: (e as Error).message });
      }
    })();
  });
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  // Lowest scheduling priority: this viewer must never compete with a recording running on the same machine.
  try {
    os.setPriority(19);
  } catch {
    /* not fatal */
  }
  const server = createViewerServer();
  server.listen(PORT, HOST, () => {
    console.log(`Session viewer (read-only) on http://${HOST}:${PORT}/`);
    console.log(`Reading ${DATA_ROOT}`);
  });
  const stop = (): void => {
    server.close();
    process.exit(0);
  };
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
}
