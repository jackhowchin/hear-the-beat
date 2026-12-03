/**
 * Entry point of `npm run session`: guard, recover, serve. Refuses to start when `data/` is tracked by git.
 * Optional environment: PORT (default `network.serverHttpPort`, 0 picks a free one), HOST (default 0.0.0.0),
 * RIG_ROOT (another checkout whose `data/` and pages to serve; default this repo).
 */
import os from "node:os";
import { DEFAULT_CONFIG } from "../shared/config";
import { assertDataNotTracked, DataTrackedError } from "./git-guard";
import { defaultRootDir, startRigServer } from "./server";

async function main(): Promise<void> {
  const cfg = DEFAULT_CONFIG;
  const rootDir = process.env.RIG_ROOT ?? defaultRootDir();
  try {
    const guard = await assertDataNotTracked(rootDir, cfg.paths.dataRootDir);
    for (const w of guard.warnings) console.error(`[warning] ${w}`);
  } catch (e) {
    console.error(e instanceof DataTrackedError ? e.message : `Refusing to start: ${(e as Error).message}`);
    process.exit(1);
  }
  const port = process.env.PORT ? Number(process.env.PORT) : cfg.network.serverHttpPort;
  const server = await startRigServer({ cfg, rootDir, port, host: process.env.HOST ?? "0.0.0.0" });
  const lan = Object.values(os.networkInterfaces())
    .flatMap((a) => a ?? [])
    .filter((a) => a.family === "IPv4" && !a.internal)
    .map((a) => a.address);
  console.log(`Rig server on port ${server.port}, websocket ${cfg.network.wsPath}`);
  console.log(`  participant app:  http://127.0.0.1:${server.port}/`);
  console.log(`  operator page:    http://${lan[0] ?? "<laptop-ip>"}:${server.port}/operator.html  (open it on the other device)`);
  console.log(`  data directory:   ${server.store.dataRootAbs}`);
  let stopping = false;
  const stop = (): void => {
    if (stopping) return;
    stopping = true;
    server.close().then(
      () => process.exit(0),
      (e: unknown) => {
        console.error("shutdown error:", e);
        process.exit(1);
      },
    );
  };
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
}

main().catch((e: unknown) => {
  console.error(e);
  process.exit(1);
});
