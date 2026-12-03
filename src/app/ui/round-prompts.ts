/**
 * What the participant is told, and when. Pure functions of the segment, the time and the config, so the rules are
 * tested without a browser. The rules that matter:
 *  - one short line at a time, so there is never a question of whether to clap;
 *  - the join lines change half a beat after a click, never on one, so a change of line is not a beat marker;
 *  - the only digits are the silent "Starting in 3, 2, 1" BEFORE T0, one per second and not on the beat grid.
 *    Nothing shown during a round contains a digit, so nothing on screen can count the beat (the pre-study allows no
 *    visual rhythm cue);
 *  - the same lines in the sound and the vibration conditions, so the text cannot favour either cue;
 *  - after the join line the screen is clean again: no clap feedback while rhythm clapping.
 */
import type { BlockSpec } from "../../shared/blocks";
import type { Config } from "../../shared/config";
import { TEXT } from "./texts";

/** The line shown before T0 (flow states "ready" and "countdown"). A sit-still segment keeps its static line. */
export function countdownLine(args: { still: boolean; msToT0: number | null; cfg: Config }): string {
  if (args.still) return TEXT.stillAndQuiet;
  const r = args.msToT0;
  if (r === null || r > args.cfg.session.countdownFromMs) return TEXT.getReady;
  // The flow switches to "running" a moment after T0, so a tick can land at r <= 0 while this screen is still up:
  // keep the last digit instead of flashing "Get ready" between "Starting in 1" and the round.
  return `${TEXT.startingIn} ${Math.max(1, Math.ceil(r / 1000))}`;
}

/**
 * The line shown while a round runs, or null for a clean screen. `elapsedMs` is time since T0. `syncClap` is the
 * flow's own flag for the first practice round's marked clap, which takes the screen while it is up.
 */
export function roundPrompt(args: { spec: BlockSpec; elapsedMs: number; syncClap: boolean; cfg: Config }): string | null {
  const { spec, syncClap, cfg } = args;
  const elapsedMs = Math.max(0, args.elapsedMs);
  if (spec.kind === "cue_only" || spec.kind === "calibration") return TEXT.stillAndQuiet;
  if (!spec.hasCue) return elapsedMs < cfg.session.gamePromptMs ? TEXT.playGame : null;
  if (syncClap) return TEXT.clapOnce;
  const beats = elapsedMs / cfg.timing.beatIntervalMs;
  if (beats < cfg.session.joinPromptAtBeats) return TEXT.listen;
  if (beats < cfg.session.joinPromptUntilBeats) return spec.hasGame ? TEXT.clapAlongAndPlay : TEXT.clapAlong;
  return null;
}
