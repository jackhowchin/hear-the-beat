/** TEST SUPPORT: spawn and kill the server process, find a free port. */
import { spawn, type ChildProcess } from "node:child_process";
import net from "node:net";
import path from "node:path";

export const freePort = (): Promise<number> =>
  new Promise((resolve, reject) => {
    const s = net.createServer();
    s.once("error", reject);
    s.listen(0, "127.0.0.1", () => {
      const port = (s.address() as net.AddressInfo).port;
      s.close(() => resolve(port));
    });
  });

export interface Child {
  proc: ChildProcess;
  lines: string[];
  port: number;
  killHard(): Promise<void>;
  stop(): Promise<void>;
}

const repoRoot = path.resolve(import.meta.dirname, "../../..");

export async function startChildServer(rigRoot: string, port: number): Promise<Child> {
  const proc = spawn(process.execPath, ["--import", "tsx", path.join(repoRoot, "src/server/test-support/child-server.ts")], {
    cwd: repoRoot,
    env: { ...process.env, RIG_ROOT: rigRoot, PORT: String(port) },
    stdio: ["ignore", "pipe", "pipe"],
  });
  const lines: string[] = [];
  let buf = "";
  const onData = (d: Buffer): void => {
    buf += d.toString();
    let i;
    while ((i = buf.indexOf("\n")) >= 0) {
      lines.push(buf.slice(0, i));
      buf = buf.slice(i + 1);
    }
  };
  proc.stdout!.on("data", onData);
  proc.stderr!.on("data", onData);
  const exited = new Promise<number | null>((r) => proc.once("exit", (code) => r(code)));
  await new Promise<void>((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(`child server did not start: ${lines.join(" | ")}`)), 20_000);
    const poll = setInterval(() => {
      if (lines.some((l) => l.startsWith("LISTENING"))) {
        clearTimeout(t);
        clearInterval(poll);
        resolve();
      }
    }, 20);
    void exited.then((c) => {
      clearTimeout(t);
      clearInterval(poll);
      reject(new Error(`child server exited early (${c}): ${lines.join(" | ")}`));
    });
  });
  return {
    proc,
    lines,
    port,
    async killHard() {
      proc.kill("SIGKILL");
      await exited;
    },
    async stop() {
      proc.kill("SIGTERM");
      await exited;
    },
  };
}
