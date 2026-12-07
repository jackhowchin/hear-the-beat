import { describe, expect, it } from "vitest";
import { autopilot, answersFor, startDryRun } from "../session/dry-run";
import { screenFor, screenKey, type Screen } from "./screens";
import { TEXT } from "./texts";
import { RATING_LABELS, TLX_LABELS, TLX_VALUES, RATING_VALUES, COMFORT_LABELS, DEMOGRAPHIC_CHOICES, COMMENT_QUESTION, OPTIONAL_END_HINT, OPTIONAL_SECTION_HEADINGS } from "./form-labels";
import { COMFORT_ITEMS, DEMOGRAPHIC_ITEMS, DEMOGRAPHIC_VALUES, RATING_ITEMS, TLX_ITEMS } from "../../shared/forms";
import { createConfig, type Config } from "../../shared/config";
import { checkForm } from "../session/form-model";

/** Walk a whole session and collect the screen seen at every step. */
async function collect(participant = "P07", cfg?: Config) {
  const { rig, conductor } = await startDryRun(cfg ? { cfg } : {});
  const seen: { screen: Screen; spec: string | null; flow: string | null }[] = [];
  const record = () => {
    const snap = conductor.snapshot();
    seen.push({ screen: screenFor(snap), spec: snap.current?.spec.id ?? null, flow: snap.flow?.state ?? null });
  };
  seen.push({ screen: screenFor(conductor.snapshot()), spec: null, flow: null });
  await conductor.login({ participant_id: participant });
  await autopilot(rig, conductor, {
    hook: ({ snap }) => {
      void snap;
      record();
      return false;
    },
  });
  record();
  return { seen, conductor };
}

/** Built from its code point so this file itself stays free of the character. */
const EM_DASH = String.fromCharCode(0x2014);

describe("participant screens", () => {
  it("starts at login and ends at the thank-you screen", async () => {
    const { seen } = await collect();
    expect(seen[0]!.screen.kind).toBe("login");
    expect(seen.at(-1)!.screen).toMatchObject({ kind: "end", line: TEXT.endLine });
  });

  it("a clap-alone round is a neutral screen with at most one instruction line, no obstacles and no feedback", async () => {
    const { seen } = await collect();
    for (const id of ["B2", "B3"]) {
      const running = seen.filter((s) => s.spec === id && s.flow === "running");
      expect(running.length, id).toBeGreaterThan(0);
      for (const s of running) {
        expect(s.screen.kind).toBe("neutral");
        // the only keys: the kind and the instruction line. Nothing that could carry a level or a rhythm.
        expect(Object.keys(s.screen).sort()).toEqual(["kind", "prompt"]);
        const line = (s.screen as Extract<Screen, { kind: "neutral" }>).prompt;
        expect([null, TEXT.listen, TEXT.clapAlong], `${id}: ${String(line)}`).toContain(line);
      }
    }
  });

  it("shows the game screen only in segments with a game, and the marked clap's prompt only in the first practice round", async () => {
    const { seen } = await collect();
    for (const id of ["PR1", "PR2", "B1", "B4", "B5"]) {
      const run = seen.filter((s) => s.spec === id && s.flow === "running");
      expect(run.every((s) => s.screen.kind === "game"), id).toBe(true);
    }
    for (const id of ["CO_aud", "CO_hap"]) {
      const run = seen.filter((s) => s.spec === id && s.flow === "running");
      expect(run.every((s) => s.screen.kind === "neutral" && s.screen.prompt === TEXT.stillAndQuiet), id).toBe(true);
    }
    const clapPrompts = (spec: string | null) => seen.filter((s) => s.spec === spec && "prompt" in s.screen && s.screen.prompt === TEXT.clapOnce);
    expect(clapPrompts("PR1").length).toBeGreaterThan(0);
    for (const id of ["PR2", "B1", "B2", "B3", "B4", "B5", "CO_aud", "CO_hap"]) expect(clapPrompts(id), id).toHaveLength(0);
  });

  it("before T0 the screen says Get ready or a silent Starting in 3, 2, 1, and the still-and-quiet line for cue-only", async () => {
    const { seen } = await collect();
    const b2 = seen.filter((s) => s.spec === "B2" && s.flow === "countdown").map((s) => s.screen);
    expect(b2.length).toBeGreaterThan(0);
    for (const sc of b2) {
      expect(sc.kind).toBe("get_ready");
      expect((sc as Extract<Screen, { kind: "get_ready" }>).line).toMatch(new RegExp(`^(${TEXT.getReady}|${TEXT.startingIn} [123])$`));
    }
    const co = seen.filter((s) => s.spec === "CO_aud" && s.flow === "countdown").map((s) => s.screen);
    for (const sc of co) expect(sc).toEqual({ kind: "get_ready", line: TEXT.stillAndQuiet });
  });

  it("no line shown during a round contains a digit, so nothing on screen can count the beat", async () => {
    const { seen } = await collect();
    const lines = seen.flatMap((s) => (s.screen.kind === "game" || s.screen.kind === "neutral") && s.screen.prompt !== null ? [s.screen.prompt] : []);
    expect(lines.length).toBeGreaterThan(0);
    for (const line of lines) expect(line).not.toMatch(/\d/);
  });

  it("the link status panel appears during setup only, and the mic level on no participant screen at all", async () => {
    const { seen } = await collect();
    for (const { screen } of seen) {
      expect("links" in screen, screen.kind).toBe(screen.kind === "setup");
      expect(JSON.stringify(screen)).not.toMatch(/dbfs|peak|rms|clipping|mic_level/i);
    }
    expect(seen.some((s) => s.screen.kind === "setup")).toBe(true);
  });

  it("tells the participant what comes next in a break, from the segment alone", async () => {
    const { seen } = await collect();
    const breaks = seen.filter((s) => s.screen.kind === "break").map((s) => (s.screen as Extract<Screen, { kind: "break" }>).next);
    expect(breaks.some((n) => n?.startsWith("Practice: "))).toBe(true);
    expect(breaks.some((n) => n === "Play the game with your head. There is nothing to clap to.")).toBe(true);
    expect(breaks.some((n) => n === "Clap along with the sound in your headphones. Nothing happens on the screen.")).toBe(true);
    expect(breaks.some((n) => n === "Clap along with the vibration from the phone. Nothing happens on the screen.")).toBe(true);
  });

  it("opens a post-block form after every block B1 to B5 and the end form last, then never rebuilds a form on a status update", async () => {
    const { seen } = await collect();
    const forms = seen.filter((s) => s.screen.kind === "form").map((s) => screenKey(s.screen));
    expect([...new Set(forms)]).toEqual(["form:post_block:B1", "form:post_block:B2", "form:post_block:B3", "form:post_block:B4", "form:post_block:B5", "form:end:-"]);
    const kinds = seen.flatMap((s) => (s.screen.kind === "form" && s.screen.form === "post_block" ? [`${s.screen.after}:${s.screen.blockKind}`] : []));
    expect([...new Set(kinds)]).toEqual(["B1:game_alone", "B2:clap_alone", "B3:clap_alone", "B4:combined", "B5:combined"]);
  });

  it("with questionnaire.afterEveryBlock false it opens the original forms after B4 and B5 only, with no block kind", async () => {
    const { seen } = await collect("P07", createConfig({ timing: { blockLengthMs: 12_000, practiceLengthMs: 6000, cueOnlyBeats: 8 }, questionnaire: { afterEveryBlock: false } }));
    const forms = seen.filter((s) => s.screen.kind === "form").map((s) => screenKey(s.screen));
    expect([...new Set(forms)]).toEqual(["form:post_block:B4", "form:post_block:B5", "form:end:-"]);
    for (const s of seen) if (s.screen.kind === "form" && s.screen.form === "post_block") expect(s.screen.blockKind).toBeNull();
  });

  it("uses the wording file and has no em dash in any participant text", () => {
    const all = [TEXT.title, ...Object.values(TEXT).flatMap((v) => (typeof v === "string" ? [v] : [...v]))];
    for (const t of all) expect(t, t).not.toContain(EM_DASH);
    for (const l of [...Object.values(RATING_LABELS), ...Object.values(TLX_LABELS)]) expect(`${l.label}${l.low}${l.high}`).not.toContain(EM_DASH);
  });
});

describe("form wording and scales", () => {
  it("has a label for every shared item key and a value for every scale step", () => {
    for (const k of RATING_ITEMS) expect(RATING_LABELS[k].key).toBe(k);
    for (const k of TLX_ITEMS) expect(TLX_LABELS[k].key).toBe(k);
    expect(RATING_VALUES).toEqual([1, 2, 3, 4, 5, 6, 7]);
    expect(TLX_VALUES[0]).toBe(0);
    expect(TLX_VALUES.at(-1)).toBe(100);
    expect(TLX_VALUES).toHaveLength(21);
  });

  it("every value the scales offer passes the form check", () => {
    const answers = answersFor("post_block");
    expect(checkForm("post_block", answers).ok).toBe(true);
    for (const v of TLX_VALUES) expect(checkForm("post_block", { ...answers, tlx_effort: v }).ok).toBe(true);
    for (const v of RATING_VALUES) expect(checkForm("post_block", { ...answers, rating_distraction: v }).ok).toBe(true);
  });
});

describe("optional end item wording", () => {
  it("has a label for every comfort item and a tap target for every stored value, in the same order", () => {
    for (const k of COMFORT_ITEMS) expect(COMFORT_LABELS[k].key).toBe(k);
    expect(DEMOGRAPHIC_CHOICES.map((c) => c.key)).toEqual([...DEMOGRAPHIC_ITEMS]);
    for (const c of DEMOGRAPHIC_CHOICES) expect(c.options.map((o) => o.value)).toEqual([...DEMOGRAPHIC_VALUES[c.key as (typeof DEMOGRAPHIC_ITEMS)[number]]]);
    for (const c of DEMOGRAPHIC_CHOICES) for (const o of c.options) expect(checkForm("end", { preferred_modality: "aud", preference_reason: "x", [c.key]: o.value }).ok, `${c.key}=${o.value}`).toBe(true);
  });

  it("has no em dash in any optional item text", () => {
    const texts = [
      ...Object.values(COMFORT_LABELS).flatMap((l) => [l.label, l.low, l.high]),
      ...DEMOGRAPHIC_CHOICES.flatMap((c) => [c.question, ...c.options.map((o) => o.label)]),
      COMMENT_QUESTION,
      OPTIONAL_END_HINT,
      ...Object.values(OPTIONAL_SECTION_HEADINGS),
    ];
    for (const t of texts) expect(t, t).not.toContain(EM_DASH);
  });
});
