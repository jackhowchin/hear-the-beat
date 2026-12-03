/** TEST SUPPORT: the real server in its own process (so a test can SIGKILL it). Env: RIG_ROOT, PORT. Prints LISTENING <port>. */
import { startRigServer } from "../server";
import { TEST_CFG } from "./cfg";

const server = await startRigServer({
  cfg: TEST_CFG,
  rootDir: process.env.RIG_ROOT!,
  port: Number(process.env.PORT ?? 0),
  host: "127.0.0.1",
  vite: false,
  log: (l) => console.log(l),
});
console.log(`LISTENING ${server.port}`);
process.on("SIGTERM", () => void server.close().then(() => process.exit(0)));
