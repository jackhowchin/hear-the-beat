/**
 * The ONE place in the app that imports the fakes: the composition root asks for a fake only when a flag
 * (`?fake=...`) or a failed real start says so. Real code paths never import `src/fakes` anywhere else.
 */
import type { Config } from "../../shared/config";
import type { AudioPort, ClockPort, GamePort, HapticPort, HeadTrackerPort, LoggerPort } from "../../shared/ports";
import { FakeAudioPort, FakeGame, FakeHapticPort, FakeHeadTracker, FakeLoggerSink, type TiltScriptEntry } from "../../fakes";

/** A scripted tilt every this many ms, alternating sides, so a fake game block shows some steering. Demo only. */
const FAKE_TILT_EVERY_MS = 3000;

function tiltScript(cfg: Config): TiltScriptEntry[] {
  const script: TiltScriptEntry[] = [];
  for (let at = FAKE_TILT_EVERY_MS, i = 0; at < cfg.timing.blockLengthMs; at += FAKE_TILT_EVERY_MS, i++) script.push({ at_ms: at, dir: i % 2 === 0 ? "left" : "right" });
  return script;
}

export interface FakePortSet {
  logger(): LoggerPort;
  audio(clock: ClockPort, cfg: Config): AudioPort;
  /** The fake phone connects when `connect()` is called (after login, as a real phone attaches to the hub). */
  haptic(clock: ClockPort, cfg: Config): { port: HapticPort; connect: () => void };
  game(clock: ClockPort, cfg: Config): GamePort;
  head(clock: ClockPort, cfg: Config): HeadTrackerPort;
}

export const fakePorts: FakePortSet = {
  logger: () => new FakeLoggerSink(),
  audio: (clock, cfg) => new FakeAudioPort({ clock, cfg }),
  haptic: (clock, cfg) => {
    const port = new FakeHapticPort({ clock, cfg });
    return { port, connect: () => port.connect() };
  },
  game: (clock, cfg) => new FakeGame({ clock, cfg }),
  head: (clock, cfg) => new FakeHeadTracker({ clock, cfg, script: tiltScript(cfg), emitRoll: true }),
};
