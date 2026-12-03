import { describe, expect, it } from "vitest";
import { blocksForOrderGroup, calibrationSpec, cueOnlySpec, practiceForOrderGroup, type BlockSpec } from "../../shared/blocks";
import { DEFAULT_CONFIG } from "../../shared/config";
import { autopilot, startDryRun } from "../session/dry-run";
import { ICON_NAMES, iconMarkup, promptIcons, segmentIcons } from "./icons";
import { roundPrompt } from "./round-prompts";
import { screenFor } from "./screens";
import { TEXT } from "./texts";

const cfg = DEFAULT_CONFIG;

describe("icon markup", () => {
  it("is a static, monochrome, hidden-from-readers line icon for every name", () => {
    expect(ICON_NAMES).toEqual(["clap", "head", "headphones", "phone"]);
    for (const name of ICON_NAMES) {
      const svg = iconMarkup(name);
      expect(svg, name).toMatch(/^<svg /);
      expect(svg, name).toContain('aria-hidden="true"');
      expect(svg, name).toContain('focusable="false"');
      expect(svg, name).toContain('stroke="currentColor"');
      expect(svg, name).not.toMatch(/#[0-9a-f]{3,6}|rgb|hsl/i);
    }
  });

  it("has nothing that moves: no animate, animation, transition, style, script or event handler", () => {
    for (const name of ICON_NAMES) {
      const svg = iconMarkup(name);
      expect(svg, name).not.toMatch(/animat|transition|<style|<script|\bon[a-z]+=|<set\b|keyframes|class=/i);
    }
  });

  it("carries no text element, so no digit can ever be drawn as text", () => {
    for (const name of ICON_NAMES) expect(iconMarkup(name), name).not.toMatch(/<text|<title|<desc|<tspan/i);
  });

  it("draws four different pictures", () => {
    expect(new Set(ICON_NAMES.map((n) => iconMarkup(n))).size).toBe(ICON_NAMES.length);
  });
});

describe("which icons go with an in-round line", () => {
  it("clap beside the clap lines, clap and head beside keep playing, head beside the game line", () => {
    expect(promptIcons(TEXT.clapAlong)).toEqual(["clap"]);
    expect(promptIcons(TEXT.clapOnce)).toEqual(["clap"]);
    expect(promptIcons(TEXT.clapAlongAndPlay)).toEqual(["clap", "head"]);
    expect(promptIcons(TEXT.playGame)).toEqual(["head"]);
  });

  it("none for the listen line, the sit-still line or a clean screen", () => {
    expect(promptIcons(TEXT.listen)).toEqual([]);
    expect(promptIcons(TEXT.stillAndQuiet)).toEqual([]);
    expect(promptIcons(null)).toEqual([]);
  });

  it("the icons in a round are identical in the sound and the vibration conditions, at every moment", () => {
    for (const group of ["aud_first", "hap_first"] as const) {
      const blocks = blocksForOrderGroup(group);
      const byKind = (kind: BlockSpec["kind"], mod: "aud" | "hap") => blocks.find((b) => b.kind === kind && b.modality === mod)!;
      for (const kind of ["clap_alone", "combined"] as const) {
        const a = byKind(kind, "aud");
        const h = byKind(kind, "hap");
        for (let t = 0; t < 70_000; t += 125) {
          const ia = promptIcons(roundPrompt({ spec: a, elapsedMs: t, syncClap: false, cfg }));
          const ih = promptIcons(roundPrompt({ spec: h, elapsedMs: t, syncClap: false, cfg }));
          expect(ia, `${kind} at ${t} ms`).toEqual(ih);
        }
      }
    }
    const [pr1] = practiceForOrderGroup("aud_first");
    expect(promptIcons(roundPrompt({ spec: pr1!, elapsedMs: 0, syncClap: true, cfg }))).toEqual(["clap"]);
  });
});

describe("which icons go with a segment on a break screen", () => {
  const [b1, b2, b3, b4] = blocksForOrderGroup("aud_first");
  it("headphones for a sound segment, phone for a vibration one, plus what to do", () => {
    expect(segmentIcons(b1!)).toEqual(["head"]);
    expect(segmentIcons(b2!)).toEqual(["headphones", "clap"]);
    expect(segmentIcons(b3!)).toEqual(["phone", "clap"]);
    expect(segmentIcons(b4!)).toEqual(["headphones", "clap", "head"]);
  });

  it("a sit-still segment shows only its cue, and the calibration run both cues", () => {
    expect(segmentIcons(cueOnlySpec("aud"))).toEqual(["headphones"]);
    expect(segmentIcons(cueOnlySpec("hap"))).toEqual(["phone"]);
    expect(segmentIcons(calibrationSpec())).toEqual(["headphones", "phone"]);
  });
});

describe("a whole session", () => {
  it("no in-round screen contains a digit, in its text or in the icons chosen for it", async () => {
    const { rig, conductor } = await startDryRun();
    const rounds: string[] = [];
    await conductor.login({ participant_id: "P07" });
    await autopilot(rig, conductor, {
      hook: ({ snap }) => {
        const sc = screenFor(snap);
        if (sc.kind === "game" || sc.kind === "neutral") {
          rounds.push(JSON.stringify(sc), ...promptIcons(sc.prompt));
        }
        return false;
      },
    });
    expect(rounds.length).toBeGreaterThan(0);
    for (const r of rounds) expect(r).not.toMatch(/\d/);
  });

  it("every break screen that names what comes next carries the matching icons", async () => {
    const { rig, conductor } = await startDryRun();
    const breaks: { next: string | null; nextIcons: string[] }[] = [];
    await conductor.login({ participant_id: "P07" });
    await autopilot(rig, conductor, {
      hook: ({ snap }) => {
        const sc = screenFor(snap);
        if (sc.kind === "break") breaks.push({ next: sc.next, nextIcons: [...sc.nextIcons] });
        return false;
      },
    });
    for (const b of breaks) expect(b.next === null, JSON.stringify(b)).toBe(b.nextIcons.length === 0);
    expect(breaks.some((b) => b.nextIcons.includes("headphones"))).toBe(true);
    expect(breaks.some((b) => b.nextIcons.includes("phone"))).toBe(true);
  });
});
