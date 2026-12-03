import { describe, expect, it } from "vitest";
import { blocksForOrderGroup, calibrationSpec, cueOnlySpec, practiceForOrderGroup } from "../../shared/blocks";
import { DEFAULT_CONFIG } from "../../shared/config";
import { countdownLine, roundPrompt } from "./round-prompts";
import { TEXT } from "./texts";

const cfg = DEFAULT_CONFIG;
const beat = cfg.timing.beatIntervalMs;
const [B1, B2, , B4] = blocksForOrderGroup("hap_first");
const [PR1] = practiceForOrderGroup("hap_first");
const prompt = (spec: Parameters<typeof roundPrompt>[0]["spec"], elapsedMs: number, syncClap = false) => roundPrompt({ spec, elapsedMs, syncClap, cfg });

describe("the countdown before T0", () => {
  it("is silent whole seconds in the last three seconds only, one digit per second", () => {
    const at = (msToT0: number | null) => countdownLine({ still: false, msToT0, cfg });
    expect(at(null)).toBe(TEXT.getReady);
    expect(at(4000)).toBe(TEXT.getReady);
    expect(at(3000)).toBe(`${TEXT.startingIn} 3`);
    expect(at(2001)).toBe(`${TEXT.startingIn} 3`);
    expect(at(2000)).toBe(`${TEXT.startingIn} 2`);
    expect(at(1001)).toBe(`${TEXT.startingIn} 2`);
    expect(at(1000)).toBe(`${TEXT.startingIn} 1`);
    expect(at(1)).toBe(`${TEXT.startingIn} 1`);
    // A tick that lands just after T0, before the flow has switched to running, keeps the last digit.
    expect(at(0)).toBe(`${TEXT.startingIn} 1`);
    expect(at(-40)).toBe(`${TEXT.startingIn} 1`);
  });

  it("is never shown for a sit-still segment, which keeps its static line", () => {
    expect(countdownLine({ still: true, msToT0: 2000, cfg })).toBe(TEXT.stillAndQuiet);
  });
});

describe("what the participant is told during a round", () => {
  it("clap alone: listen first, then join, then a clean screen", () => {
    const join = cfg.session.joinPromptAtBeats * beat;
    const gone = cfg.session.joinPromptUntilBeats * beat;
    expect(prompt(B2!, 0)).toBe(TEXT.listen);
    expect(prompt(B2!, join - 1)).toBe(TEXT.listen);
    expect(prompt(B2!, join)).toBe(TEXT.clapAlong);
    expect(prompt(B2!, gone - 1)).toBe(TEXT.clapAlong);
    expect(prompt(B2!, gone)).toBeNull();
    expect(prompt(B2!, 30_000)).toBeNull();
  });

  it("the line changes fall half a beat after a click, never on one (no line change doubles as a beat marker)", () => {
    expect(cfg.session.joinPromptAtBeats % 1).toBe(0.5);
    expect(cfg.session.joinPromptUntilBeats % 1).toBe(0.5);
  });

  it("combined: the join line also says to keep playing", () => {
    expect(prompt(B4!, 0)).toBe(TEXT.listen);
    expect(prompt(B4!, cfg.session.joinPromptAtBeats * beat)).toBe(TEXT.clapAlongAndPlay);
    expect(prompt(B4!, 20_000)).toBeNull();
  });

  it("game alone: how to play for the first seconds, then nothing", () => {
    expect(prompt(B1!, 0)).toBe(TEXT.playGame);
    expect(prompt(B1!, cfg.session.gamePromptMs - 1)).toBe(TEXT.playGame);
    expect(prompt(B1!, cfg.session.gamePromptMs)).toBeNull();
  });

  it("the first practice round's marked clap wins while its prompt is up, and the join line follows", () => {
    expect(prompt(PR1!, 0)).toBe(TEXT.listen);
    expect(prompt(PR1!, cfg.session.syncClapAtBeats * beat, true)).toBe(TEXT.clapOnce);
    const afterClap = (cfg.session.syncClapAtBeats + cfg.session.syncClapPromptBeats) * beat;
    expect(prompt(PR1!, afterClap, false)).toBe(TEXT.clapAlongAndPlay);
  });

  it("a sit-still segment keeps one static line the whole time", () => {
    for (const spec of [cueOnlySpec("aud"), cueOnlySpec("hap"), calibrationSpec()]) {
      for (const t of [0, 5000, 15_000]) expect(prompt(spec, t)).toBe(TEXT.stillAndQuiet);
    }
  });

  it("a negative elapsed time (a frame before T0) is treated as the start", () => {
    expect(prompt(B2!, -200)).toBe(TEXT.listen);
  });

  it("no line during a round contains a digit: nothing on screen can count the beat", () => {
    const specs = [B1!, B2!, B4!, PR1!, cueOnlySpec("aud"), calibrationSpec()];
    for (const spec of specs) {
      for (let t = 0; t < 70_000; t += 125) {
        for (const syncClap of [false, true]) {
          const line = prompt(spec, t, syncClap);
          if (line !== null) expect(line, `${spec.id} at ${t} ms`).not.toMatch(/\d/);
        }
      }
    }
  });
});
