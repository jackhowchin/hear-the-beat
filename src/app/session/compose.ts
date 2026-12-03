/**
 * The composition root: builds the six ports from the URL flags and says, per link, where each one came from.
 *
 *   real by default; `?fake=haptic,head` (or `all`) swaps those links for fakes; a real link that cannot be built
 *   falls back to its fake with the reason, shown amber (a fake is never green).
 *
 * The session conductor never constructs a port itself. Swapping a link is a flag, or one function in
 * `real-ports.ts` / `fake-ports.ts`. A fake logger cannot resume a session (there is no disk), and a real phone
 * needs the real logger (the hub only relays to the connection the logger announced): both are reported.
 */
import type { Config } from "../../shared/config";
import type { AudioPort, ClockPort, GamePort, HapticPort, HeadTrackerPort, LoggerPort, Ports } from "../../shared/ports";
import { createRealClock } from "./real-clock";
import { fakePorts } from "./fake-ports";
import { configFor, operatorRoute, parseFlags, type Flags } from "./flags";
import { HubConnection, type WebSocketLike } from "./hub-connection";
import type { AppOperatorTransport } from "./operator-transport";
import { BroadcastAppTransport } from "./operator-transports";
import { realPorts, type RealFactories } from "./real-ports";
import type { LinkSource, LinkSources, PortKey } from "./status";

export interface ComposeEnv {
  location: { protocol: string; host: string; search: string };
  /** Where the game draws. Null runs the game headless. */
  stage: HTMLElement | null;
  keyTarget: EventTarget;
  /** Replaceable in tests. */
  real?: RealFactories;
  clock?: ClockPort;
  makeSocket?: (url: string) => WebSocketLike;
  makeChannelTransport?: () => AppOperatorTransport;
}

export interface Composition {
  ports: Ports;
  sources: LinkSources;
  cfg: Config;
  flags: Flags;
  operator: AppOperatorTransport | null;
  /** Run after login: a fake phone connects now, as a real one attaches to the hub once the app has announced itself. */
  afterLogin: () => void;
  /** False when both the game and the head tracker are real: the tracker already dispatches real key events. */
  wireHeadToGame: boolean;
  /** Plain-words notes for the setup screen (unknown flags, combinations that cannot work). */
  notes: string[];
  dispose(): void;
}

const msg = (e: unknown): string => (e instanceof Error ? e.message : String(e));

export async function composePorts(env: ComposeEnv, flags: Flags = parseFlags(env.location.search)): Promise<Composition> {
  const cfg = configFor(flags);
  const real = env.real ?? realPorts;
  const clock = env.clock ?? createRealClock();
  const notes = [...flags.notes];
  const sources: Partial<Record<PortKey, LinkSource>> = { clock: { kind: "real", why: "default" } };
  const disposers: (() => void)[] = [];

  const wsUrl = `${env.location.protocol === "https:" ? "wss:" : "ws:"}//${env.location.host}${cfg.network.wsPath}`;
  const needsHub = !flags.fake.has("logger");
  const hub = needsHub ? new HubConnection(env.makeSocket) : null;

  /** Real unless asked to be fake; a real link that throws becomes its fake, with the reason on the status line. */
  async function pick<P>(key: PortKey, makeReal: () => Promise<P>, makeFake: () => P): Promise<P> {
    if (flags.fake.has(key)) {
      sources[key] = { kind: "fake", why: `asked for with ?fake=${key}` };
      return makeFake();
    }
    try {
      const p = await makeReal();
      sources[key] = { kind: "real", why: "default" };
      return p;
    } catch (e) {
      sources[key] = { kind: "fake", why: `the real ${key} could not start: ${msg(e)}` };
      return makeFake();
    }
  }

  let connectFakePhone: () => void = () => {};

  const logger: LoggerPort = await pick<LoggerPort>(
    "logger",
    () => real.logger({ clock, cfg, hub: hub!, url: wsUrl }),
    () => fakePorts.logger(),
  );
  const audio: AudioPort = await pick<AudioPort>(
    "audio",
    () => real.audio({ clock, cfg }),
    () => fakePorts.audio(clock, cfg),
  );
  const haptic: HapticPort = await pick<HapticPort>(
    "haptic",
    async () => {
      if (!hub || sources.logger?.kind === "fake") throw new Error("the logger is fake, and the hub only relays phone frames to the connection the real logger opens: fake the phone too, or use the real logger");
      return real.haptic({ clock, cfg, hub });
    },
    () => {
      const f = fakePorts.haptic(clock, cfg);
      connectFakePhone = f.connect;
      return f.port;
    },
  );
  const game: GamePort = await pick<GamePort>(
    "game",
    () => real.game({ clock, cfg, stage: env.stage }),
    () => fakePorts.game(clock, cfg),
  );
  const head: HeadTrackerPort = await pick<HeadTrackerPort>(
    "head",
    () => real.head({ cfg, keyTarget: env.keyTarget }),
    () => fakePorts.head(clock, cfg),
  );

  const route = operatorRoute(flags);
  let operator: AppOperatorTransport | null = null;
  if (route === "tab") {
    operator = (env.makeChannelTransport ?? (() => new BroadcastAppTransport()))();
  } else if (route === "hub") {
    if (hub) operator = hub.appOperatorTransport();
    else notes.push("?operator=hub needs the real logger (the hub connection opens with it): the operator page will see nothing");
  }
  if (operator) disposers.push(() => operator!.dispose());

  const full = sources as LinkSources;
  const ports: Ports = { clock, logger, audio, haptic, game, head };
  return {
    ports,
    sources: full,
    cfg,
    flags,
    operator,
    afterLogin: () => connectFakePhone(),
    wireHeadToGame: !(full.game.kind === "real" && full.head.kind === "real"),
    notes,
    dispose: () => {
      for (const d of disposers) d();
      for (const p of [head, game, haptic, audio, logger, clock]) {
        try {
          p.dispose();
        } catch {
          /* a port that fails to dispose must not stop the others */
        }
      }
    },
  };
}
