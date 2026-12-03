/**
 * A minimal Chrome DevTools Protocol client for the end-to-end checks: launch OUR OWN headless Chrome (a fresh
 * temporary profile, a random high debugging port on 127.0.0.1, never an existing browser), open a page, evaluate
 * in it, read its console. Only the processes started here are ever killed.
 */
import { spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import WebSocket from "ws";

export const CHROME = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

export interface ChromeOptions {
  /** Fake camera and microphone with the permission prompt auto-accepted. */
  fakeDevices?: boolean;
  /** Extra command line flags (for example `--use-file-for-fake-audio-capture=...`). */
  args?: string[];
  /** Where to keep the temporary profile. Default: a new folder under the OS temp dir. */
  profileRoot?: string;
}

export class Chrome {
  readonly port: number;
  readonly profile: string;
  private proc: ChildProcess;

  private constructor(port: number, profile: string, proc: ChildProcess) {
    this.port = port;
    this.profile = profile;
    this.proc = proc;
  }

  static async launch(opts: ChromeOptions = {}): Promise<Chrome> {
    const port = 20000 + Math.floor(Math.random() * 30000);
    const profile = mkdtempSync(join(opts.profileRoot ?? tmpdir(), "htb-chrome-"));
    const args = [
      "--headless=new",
      `--remote-debugging-port=${port}`,
      "--remote-debugging-address=127.0.0.1",
      `--user-data-dir=${profile}`,
      "--no-first-run",
      "--no-default-browser-check",
      "--disable-extensions",
      "--disable-background-timer-throttling",
      "--disable-renderer-backgrounding",
      "--disable-backgrounding-occluded-windows",
      "--autoplay-policy=no-user-gesture-required",
      "--enable-unsafe-swiftshader",
      "--window-size=1280,800",
      ...(opts.fakeDevices ? ["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream"] : []),
      ...(opts.args ?? []),
      "about:blank",
    ];
    const proc = spawn(CHROME, args, { stdio: "ignore" });
    const chrome = new Chrome(port, profile, proc);
    for (let i = 0; i < 100; i++) {
      try {
        const r = await fetch(`http://127.0.0.1:${port}/json/version`);
        if (r.ok) return chrome;
      } catch {
        /* not up yet */
      }
      await sleep(100);
    }
    chrome.kill();
    throw new Error("Chrome did not open its debugging port");
  }

  async version(): Promise<string> {
    const r = (await (await fetch(`http://127.0.0.1:${this.port}/json/version`)).json()) as { Browser: string };
    return r.Browser;
  }

  /** Open a new page at `url` and attach to it. */
  async open(url: string): Promise<Page> {
    const r = await fetch(`http://127.0.0.1:${this.port}/json/new?${encodeURIComponent(url)}`, { method: "PUT" });
    const target = (await r.json()) as { webSocketDebuggerUrl: string; id: string };
    const page = new Page(target.webSocketDebuggerUrl);
    await page.ready();
    await page.send("Runtime.enable");
    await page.send("Page.enable");
    await page.send("Log.enable");
    return page;
  }

  kill(): void {
    try {
      this.proc.kill("SIGTERM");
    } catch {
      /* already gone */
    }
  }

  async close(): Promise<void> {
    this.kill();
    await sleep(500);
    try {
      this.proc.kill("SIGKILL");
    } catch {
      /* already gone */
    }
    rmSync(this.profile, { recursive: true, force: true });
  }
}

export interface ConsoleLine {
  level: string;
  text: string;
  at: number;
}

export class Page {
  private ws: WebSocket;
  private nextId = 1;
  private pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();
  readonly console: ConsoleLine[] = [];

  constructor(url: string) {
    this.ws = new WebSocket(url, { perMessageDeflate: false });
    this.ws.on("message", (raw) => {
      const m = JSON.parse(String(raw)) as { id?: number; result?: unknown; error?: { message: string }; method?: string; params?: Record<string, unknown> };
      if (m.id !== undefined) {
        const p = this.pending.get(m.id);
        if (!p) return;
        this.pending.delete(m.id);
        if (m.error) p.reject(new Error(m.error.message));
        else p.resolve(m.result);
      } else if (m.method === "Runtime.consoleAPICalled") {
        const args = (m.params?.args as { value?: unknown; description?: string }[] | undefined) ?? [];
        this.console.push({ level: String(m.params?.type), text: args.map((a) => (a.value !== undefined ? String(a.value) : (a.description ?? ""))).join(" "), at: Date.now() });
      } else if (m.method === "Runtime.exceptionThrown") {
        const d = (m.params?.exceptionDetails ?? {}) as { text?: string; exception?: { description?: string } };
        this.console.push({ level: "exception", text: d.exception?.description ?? d.text ?? "exception", at: Date.now() });
      } else if (m.method === "Log.entryAdded") {
        const e = (m.params?.entry ?? {}) as { level?: string; text?: string; url?: string };
        this.console.push({ level: `log-${e.level}`, text: `${e.text ?? ""} ${e.url ?? ""}`.trim(), at: Date.now() });
      }
    });
  }

  ready(): Promise<void> {
    return new Promise((resolve, reject) => {
      this.ws.once("open", () => resolve());
      this.ws.once("error", reject);
    });
  }

  send<T = unknown>(method: string, params: Record<string, unknown> = {}): Promise<T> {
    const id = this.nextId++;
    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, { resolve: resolve as (v: unknown) => void, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  /** Evaluate an expression in the page (a user gesture, so audio may start) and return its JSON value. */
  async eval<T = unknown>(expression: string): Promise<T> {
    const r = await this.send<{ result: { value?: T }; exceptionDetails?: { text: string; exception?: { description?: string } } }>("Runtime.evaluate", {
      expression,
      awaitPromise: true,
      returnByValue: true,
      userGesture: true,
    });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
    return r.result.value as T;
  }

  async waitFor(expression: string, timeoutMs: number, what = expression): Promise<void> {
    const end = Date.now() + timeoutMs;
    let last: unknown;
    while (Date.now() < end) {
      try {
        last = await this.eval(expression);
        if (last) return;
      } catch (e) {
        last = e;
      }
      await sleep(200);
    }
    throw new Error(`timed out after ${timeoutMs} ms waiting for ${what} (last: ${String(last)})`);
  }

  close(): void {
    this.ws.close();
  }
}

export { sleep };
