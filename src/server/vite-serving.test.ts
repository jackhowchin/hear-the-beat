/** The pages other lanes write are served through Vite in middleware mode on the same port as the websocket. */
import { promises as fsp } from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { startRigServer, type RigServer } from "./server";
import { mkTmpRoot } from "./test-support/fixture";
import { TEST_CFG } from "./test-support/cfg";
import { rawConnect } from "./test-support/raw";

let root: string;
let server: RigServer;
beforeEach(async () => {
  root = await mkTmpRoot("rig-vite-");
  await fsp.mkdir(path.join(root, "dev"));
  await fsp.mkdir(path.join(root, "src"));
  await fsp.writeFile(path.join(root, "index.html"), '<!doctype html><title>app</title><script type="module" src="/src/main.ts"></script>');
  await fsp.writeFile(path.join(root, "operator.html"), "<!doctype html><title>operator</title>");
  await fsp.writeFile(path.join(root, "dev", "audio-test.html"), "<!doctype html><title>dev</title>");
  await fsp.writeFile(path.join(root, "src", "main.ts"), "export const answer: number = 42;\nconsole.log(answer);\n");
  server = await startRigServer({ cfg: TEST_CFG, rootDir: root, port: 0, host: "127.0.0.1", log: () => undefined });
});
afterEach(async () => {
  await server.close();
  await fsp.rm(root, { recursive: true, force: true });
});

describe("Vite middleware mode", () => {
  it("serves index.html, operator.html, dev pages and transformed TypeScript, and 404s unknown paths", async () => {
    const base = `http://127.0.0.1:${server.port}`;
    expect(await (await fetch(`${base}/`)).text()).toContain("<title>app</title>");
    expect(await (await fetch(`${base}/operator.html`)).text()).toContain("operator");
    expect(await (await fetch(`${base}/dev/audio-test.html`)).text()).toContain("dev");
    const ts = await fetch(`${base}/src/main.ts`);
    expect(ts.headers.get("content-type")).toContain("javascript");
    expect(await ts.text()).not.toContain(": number");
    expect((await fetch(`${base}/nope.html`)).status).toBe(404);
  });

  it("hosts the websocket on the same port", async () => {
    const c = await rawConnect(`ws://127.0.0.1:${server.port}${TEST_CFG.network.wsPath}`);
    c.send({ type: "operator_hello", protocol_version: 2 });
    expect((await c.expectType("operator_status")).app).toBeNull();
    c.close();
  });
});
