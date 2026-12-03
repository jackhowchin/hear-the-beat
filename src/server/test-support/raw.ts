/** TEST SUPPORT: a bare WebSocket with an inbox, for protocol tests that must control every frame. */
export interface RawConn {
  ws: WebSocket;
  inbox: unknown[];
  send(msg: object): void;
  sendText(text: string): void;
  sendBytes(bytes: Uint8Array): void;
  /** Wait for the first not-yet-consumed message matching `pred`. Rejects after `timeoutMs`. */
  expect<T = Record<string, unknown>>(pred: (m: Record<string, any>) => boolean, timeoutMs?: number): Promise<T>;
  expectType<T = Record<string, any>>(type: string, timeoutMs?: number): Promise<T>;
  close(): void;
  closed: Promise<number>;
}

export async function rawConnect(url: string): Promise<RawConn> {
  const ws = new WebSocket(url);
  const inbox: unknown[] = [];
  const waiters: (() => void)[] = [];
  let resolveClosed: (code: number) => void = () => undefined;
  const closed = new Promise<number>((r) => (resolveClosed = r));
  ws.addEventListener("message", (ev) => {
    inbox.push(typeof ev.data === "string" ? JSON.parse(ev.data) : ev.data);
    for (const w of waiters.splice(0)) w();
  });
  ws.addEventListener("close", (ev) => resolveClosed(ev.code));
  await new Promise<void>((resolve, reject) => {
    ws.addEventListener("open", () => resolve());
    ws.addEventListener("error", () => reject(new Error(`cannot connect to ${url}`)));
  });
  const conn: RawConn = {
    ws,
    inbox,
    send: (m) => ws.send(JSON.stringify(m)),
    sendText: (t) => ws.send(t),
    sendBytes: (b) => ws.send(b as unknown as ArrayBuffer),
    closed,
    close: () => ws.close(),
    expect(pred, timeoutMs = 3000) {
      return new Promise((resolve, reject) => {
        const deadline = setTimeout(() => reject(new Error(`timed out waiting for a message; inbox: ${JSON.stringify(inbox).slice(0, 600)}`)), timeoutMs);
        const check = (): void => {
          const i = inbox.findIndex((m) => typeof m === "object" && m !== null && pred(m as Record<string, any>));
          if (i >= 0) {
            clearTimeout(deadline);
            resolve(inbox.splice(i, 1)[0] as never);
          } else waiters.push(check);
        };
        check();
      });
    },
    expectType: (type, timeoutMs) => conn.expect((m) => m.type === type, timeoutMs) as never,
  };
  return conn;
}
