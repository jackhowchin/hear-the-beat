/**
 * Test and dry-run helpers: a whole rig of fakes on one virtual clock, and a driver that runs virtual time
 * forward while promises settle. Not imported by the app.
 */
import { createConfig, DEFAULT_CONFIG, type Config } from "../../shared/config";
import type { Ports } from "../../shared/ports";
import { FakeAudioPort, FakeClock, FakeGame, FakeHapticPort, FakeHeadTracker, FakeLoggerSink, type TiltScriptEntry } from "../../fakes";

export interface FakeRig {
  cfg: Config;
  clock: FakeClock;
  logger: FakeLoggerSink;
  audio: FakeAudioPort;
  haptic: FakeHapticPort;
  game: FakeGame;
  head: FakeHeadTracker;
  ports: Ports;
}

export interface RigOptions {
  cfg?: Config;
  startMs?: number;
  headScript?: readonly TiltScriptEntry[];
  rejectPatterns?: boolean;
  /** Connect and arm the fake phone (default true). */
  phoneConnected?: boolean;
}

/** Short blocks so a fake session runs in well under a second of real time. */
export function shortConfig(over: Parameters<typeof createConfig>[0] = {}): Config {
  return createConfig({ timing: { blockLengthMs: 12_000, practiceLengthMs: 6000, cueOnlyBeats: 8 }, ...over });
}

export async function makeFakeRig(opts: RigOptions = {}): Promise<FakeRig> {
  const cfg = opts.cfg ?? shortConfig();
  const clock = new FakeClock(opts.startMs ?? 1000);
  const logger = new FakeLoggerSink();
  const audio = new FakeAudioPort({ clock, cfg });
  const haptic = new FakeHapticPort({ clock, cfg, phoneOptions: { rejectPatterns: opts.rejectPatterns ?? false } });
  const game = new FakeGame({ clock, cfg });
  const head = new FakeHeadTracker({ clock, cfg, script: opts.headScript ?? [{ at_ms: 2500, dir: "left" }, { at_ms: 4000, dir: "right" }], emitRoll: true });
  await audio.init();
  if (opts.phoneConnected !== false) haptic.connect();
  return { cfg, clock, logger, audio, haptic, game, head, ports: { clock, logger, audio, haptic, game, head } };
}

/** Let pending promises settle. Uses the real event loop, so it never moves virtual time. */
export const tick = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

/** Advance virtual time in steps until `promise` settles, letting promises run between steps. */
export async function driveUntil<T>(clock: FakeClock, promise: Promise<T>, stepMs = 200, maxSteps = 100_000): Promise<T> {
  let settled = false;
  let value!: T;
  let error: unknown;
  let failed = false;
  promise.then(
    (v) => {
      settled = true;
      value = v;
    },
    (e: unknown) => {
      settled = true;
      failed = true;
      error = e;
    },
  );
  for (let i = 0; i < maxSteps && !settled; i++) {
    await tick();
    if (settled) break;
    clock.advance(stepMs);
  }
  await tick();
  if (!settled) throw new Error(`virtual time ran ${maxSteps * stepMs} ms and the promise never settled`);
  if (failed) throw error;
  return value;
}

export { DEFAULT_CONFIG };
