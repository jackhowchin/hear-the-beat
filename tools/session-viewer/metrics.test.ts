import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { ClapOffset } from "./claps";
import { ANTICIPATORY_MAX_LEAD_MS, analyzeDodges, clapMetrics, dodgeCounts, dodgeMetrics, faceLostShare, gameMetrics, median, sampleSd, tlxRawMean, type GameLogEvent } from "./metrics";
import { TLX_ITEMS } from "../../src/shared/forms";

const clap = (t: number, offsetMs: number, inAnalysis = true): ClapOffset => ({ t, peakT: t, level: 0.5, beatK: 0, offsetMs, inAnalysis });

describe("median and SD", () => {
  it("handles odd, even and empty input", () => {
    expect(median([3, 1, 2])).toBe(2);
    expect(median([4, 1, 2, 3])).toBe(2.5);
    expect(median([])).toBeNaN();
    expect(sampleSd([2, 4, 4, 4, 5, 5, 7, 9])).toBeCloseTo(2.138, 3);
    expect(sampleSd([1])).toBeNaN();
  });
});

describe("clapMetrics", () => {
  it("counts only analysed claps and uses sample SD of the intervals", () => {
    const m = clapMetrics([clap(1, 0, false), clap(3, -10), clap(3.75, 20), clap(4.5, 0), clap(5.25, 10)]);
    expect(m.clap_count).toBe(4);
    expect(m.median_offset_ms).toBe(5);
    // |offsets| are 10, 20, 0, 10: the typical miss is their median, whatever the direction
    expect(m.typical_miss_ms).toBe(10);
    // intervals are 750 ms each, so even spacing has zero SD
    expect(m.clap_sd_ms).toBeCloseTo(0, 6);
    expect(m.offset_sd_ms).toBeCloseTo(sampleSd([-10, 20, 0, 10]), 9);
  });

  it("reports a clap that is early and one that is late as equally far off", () => {
    expect(clapMetrics([clap(1, -60), clap(2, 60), clap(3, 60)]).typical_miss_ms).toBe(60);
    expect(clapMetrics([]).typical_miss_ms).toBeNull();
  });

  it("reports an uneven rhythm as a larger SD", () => {
    const even = clapMetrics([clap(0, 0), clap(0.75, 0), clap(1.5, 0), clap(2.25, 0)]);
    const loose = clapMetrics([clap(0, 0), clap(0.7, 0), clap(1.6, 0), clap(2.25, 0)]);
    expect(loose.clap_sd_ms!).toBeGreaterThan(even.clap_sd_ms!);
  });

  it("gives null numbers when there are too few claps", () => {
    const m = clapMetrics([clap(1, 5)]);
    expect(m.clap_count).toBe(1);
    expect(m.median_offset_ms).toBe(5);
    expect(m.clap_sd_ms).toBeNull();
    expect(clapMetrics([]).median_offset_ms).toBeNull();
  });
});

describe("game metrics", () => {
  it("scales tilts to a minute and divides hits by resolved obstacles", () => {
    expect(gameMetrics({ tilts: 18, hits: 1, resolved: 19 }, 60000)).toEqual({ tilts_per_min: 18, hit_share: 1 / 19 });
    expect(gameMetrics({ tilts: 5, hits: 0, resolved: 9 }, 30000).tilts_per_min).toBe(10);
    expect(gameMetrics({ tilts: 0, hits: 0, resolved: 0 }, 60000).hit_share).toBeNull();
  });

  it("measures the share of rows without a face", () => {
    expect(faceLostShare([{ face: true }, { face: false }, { face: true }, { face: true }])).toBe(0.25);
    expect(faceLostShare([])).toBeNull();
  });
});

/* ---- dodging: synthetic logs with answers worked out by hand ---- */

const spawn = (obstacle: number, t: number, blocked: number[], player_lane: number): GameLogEvent => ({ src: "game", ev: "obstacle_spawn", t, d: { obstacle, blocked_lanes: blocked, player_lane, requires_change: true } });
const passed = (obstacle: number, t: number, player_lane = 0): GameLogEvent => ({ src: "game", ev: "obstacle_passed", t, d: { obstacle, player_lane, requires_change: true } });
const hit = (obstacle: number, t: number, lane = 0): GameLogEvent => ({ src: "game", ev: "collision", t, d: { obstacle, lane, requires_change: true, hits_total: 1 } });
const change = (t: number, from_lane: number, to_lane: number): GameLogEvent => ({ src: "game", ev: "lane_change", t, d: { from_lane, to_lane, key: to_lane > from_lane ? "ArrowRight" : "ArrowLeft" } });
const tilt = (t: number, dir: "left" | "right"): GameLogEvent => ({ src: "head", ev: dir === "left" ? "tilt_left" : "tilt_right", t, d: { roll_deg: dir === "left" ? -25 : 25 } });

describe("dodge attribution", () => {
  it("a clean dodge: reaction time from spawn, margin to the moment the obstacle reaches the player", () => {
    // obstacle 0 blocks lane 1 and appears at 0 ms with the player in lane 1; it reaches the player at 2250 ms
    const a = analyzeDodges([spawn(0, 0, [1], 1), change(900, 1, 2), passed(0, 2250, 2)]);
    const o = a.obstacles[0]!;
    expect(o.outcome).toBe("reactive");
    expect(o.reactionMs).toBe(900);
    expect(o.marginMs).toBe(1350);
    expect(o.reactionFromClearMs).toBe(900);
    expect(a.surplusChanges).toBe(0);
    expect(a.servingChanges).toBe(1);
    expect(dodgeCounts(a)).toMatchObject({ obstacles: 1, attributed: 1, unattributed: 0, hit: 0 });
  });

  it("flipping the outcome changes the answer: the same inputs with a collision are a hit with no reaction time", () => {
    const a = analyzeDodges([spawn(0, 0, [1], 1), change(900, 1, 2), hit(0, 2250, 1)]);
    expect(a.obstacles[0]!.outcome).toBe("hit");
    expect(a.obstacles[0]!.reactionMs).toBeNull();
    expect(a.obstacles[0]!.marginMs).toBeNull();
    // the press that did not save the player serves nothing
    expect(a.surplusChanges).toBe(1);
  });

  it("a hit with no input at all is a hit, not an unattributed obstacle", () => {
    const a = analyzeDodges([spawn(0, 0, [1], 1), hit(0, 2250, 1)]);
    expect(dodgeCounts(a)).toMatchObject({ hit: 1, unattributed: 0, attributed: 0 });
  });

  it("a late dodge that still avoids has a small positive margin", () => {
    const a = analyzeDodges([spawn(0, 0, [1], 1), change(2200, 1, 0), passed(0, 2250, 0)]);
    expect(a.obstacles[0]!.reactionMs).toBe(2200);
    expect(a.obstacles[0]!.marginMs).toBe(50);
  });

  it("an anticipatory dodge made before the obstacle appeared has a negative reaction time and a margin", () => {
    const a = analyzeDodges([
      spawn(0, 0, [1], 1),
      change(900, 1, 2),
      passed(0, 2250, 2),
      change(2700, 2, 1), // before obstacle 1 exists
      spawn(1, 3000, [0, 2], 1), // the player is already in the free lane
      passed(1, 5250, 1),
    ]);
    const o1 = a.obstacles[1]!;
    expect(o1.outcome).toBe("anticipatory");
    expect(o1.reactionMs).toBe(-300);
    expect(o1.reactionFromClearMs).toBeNull();
    expect(o1.marginMs).toBe(2550);
    expect(a.surplusChanges).toBe(0);
    expect(dodgeMetrics(a, 60000).reaction_median_ms).toBe(900); // reactive dodges only
    expect(dodgeMetrics(a, 60000).margin_median_ms).toBe((1350 + 2550) / 2); // both kinds
  });

  it("a stale lane change is surplus, not an anticipatory dodge", () => {
    // the player moved 1 to 0 at 1000 ms for no reason; the obstacle blocking lane 1 appears 19 s later
    const a = analyzeDodges([change(1000, 1, 0), spawn(0, 20000, [1], 0), passed(0, 22250, 0)]);
    expect(a.obstacles[0]!.outcome).toBe("not_required");
    expect(a.obstacles[0]!.marginMs).toBeNull();
    expect(a.surplusChanges).toBe(1);
    // the same press just inside the window is the anticipatory dodge
    const b = analyzeDodges([change(1000, 1, 0), spawn(0, 1000 + ANTICIPATORY_MAX_LEAD_MS, [1], 0), passed(0, 1000 + ANTICIPATORY_MAX_LEAD_MS + 2250, 0)]);
    expect(b.obstacles[0]!.outcome).toBe("anticipatory");
    expect(b.surplusChanges).toBe(0);
  });

  it("an obstacle the player was already clear of needs no input", () => {
    const a = analyzeDodges([spawn(0, 0, [1], 1), change(900, 1, 2), passed(0, 2250, 2), spawn(1, 3000, [0], 2), passed(1, 5250, 2)]);
    expect(a.obstacles[1]!.outcome).toBe("not_required");
    expect(a.surplusChanges).toBe(0);
  });

  it("two obstacles in flight with one change serving each: the second change is not the first obstacle's", () => {
    // 4.9 s flight: obstacle 0 reaches the player at 4900, obstacle 1 (spawned at 3000) at 7900
    const a = analyzeDodges([
      spawn(0, 0, [1], 1),
      change(2000, 1, 2), // serves obstacle 0
      spawn(1, 3000, [0, 2], 2),
      passed(0, 4900, 2),
      change(5200, 2, 1), // serves obstacle 1, made while obstacle 1 was the only one left
      passed(1, 7900, 1),
    ]);
    const [o0, o1] = a.obstacles;
    expect(o0).toMatchObject({ outcome: "reactive", reactionMs: 2000, marginMs: 2900 });
    expect(o1).toMatchObject({ outcome: "reactive", reactionMs: 2200, marginMs: 2700 });
    // waiting for obstacle 0 to clear explains most of the 2200 ms: from the clear moment it is 300 ms
    expect(o1!.reactionFromClearMs).toBe(300);
    expect(a.surplusChanges).toBe(0);
    expect(a.sharedChanges).toBe(0);
  });

  it("a change that serves the next obstacle while the current one is hit counts for the next one", () => {
    // obstacle 0 blocks lane 1: the player slides to lane 0 (surplus, it does not save them), then back to lane 1
    // at 1900 ms in expectation of obstacle 1 (blocks 0 and 2, appears at 3000 ms) and is hit by obstacle 0
    const a = analyzeDodges([
      spawn(0, 0, [1], 1),
      change(500, 1, 0),
      change(1900, 0, 1),
      hit(0, 2250, 1),
      spawn(1, 3000, [0, 2], 1),
      passed(1, 5250, 1),
    ]);
    expect(a.obstacles[0]!.outcome).toBe("hit");
    expect(a.obstacles[1]).toMatchObject({ outcome: "anticipatory", reactionMs: -1100, marginMs: 3350 });
    expect(a.surplusChanges).toBe(1); // the 500 ms press
  });

  it("a double change: wobbling out, back in and out again keeps the last exit as the dodge, flags it ambiguous and counts the rest as surplus", () => {
    const a = analyzeDodges([
      spawn(0, 0, [0, 1], 1),
      change(700, 1, 2),
      change(1000, 2, 1),
      change(1300, 1, 2),
      passed(0, 2250, 2),
    ]);
    const o = a.obstacles[0]!;
    expect(o).toMatchObject({ outcome: "reactive", reactionMs: 1300, marginMs: 950, candidates: 2, ambiguous: true });
    expect(a.surplusChanges).toBe(2);
    expect(dodgeCounts(a).ambiguous).toBe(1);
  });

  it("two presses through a blocked lane are one dodge: the first press starts the clock, the last one sets the margin", () => {
    // player in lane 0, obstacle blocks 0 and 1, so lane 2 is the only way out
    const a = analyzeDodges([spawn(0, 0, [0, 1], 0), change(500, 0, 1), change(900, 1, 2), passed(0, 2250, 2)]);
    expect(a.obstacles[0]).toMatchObject({ outcome: "reactive", reactionMs: 500, marginMs: 1350, candidates: 1 });
    expect(a.servingChanges).toBe(2);
    expect(a.surplusChanges).toBe(0);
  });

  it("a press that is already another obstacle's dodge is not reused as the first press of a two-press dodge", () => {
    // 0 to 1 dodges obstacle 0 (blocks 0 only); obstacle 1 (blocks 0 and 1, spawned at 1000) then needs 1 to 2
    const a = analyzeDodges([spawn(0, 0, [0], 0), spawn(1, 1000, [0, 1], 0), change(1500, 0, 1), passed(0, 2250, 1), change(2600, 1, 2), passed(1, 3250, 2)]);
    expect(a.obstacles[1]).toMatchObject({ outcome: "reactive", reactionMs: 1600, marginMs: 650 });
    expect(a.obstacles[1]!.reactionFromClearMs).toBe(350); // from 2250, when obstacle 0 had reached the player
    expect(a.surplusChanges).toBe(0);
  });

  it("a change that really is the dodge of two obstacles is counted for both and reported as shared", () => {
    const a = analyzeDodges([spawn(0, 0, [0], 0), spawn(1, 500, [0], 0), change(1000, 0, 1), passed(0, 2250, 1), passed(1, 2750, 1)]);
    expect(a.obstacles.map((o) => o.outcome)).toEqual(["reactive", "reactive"]);
    expect(a.servingChanges).toBe(1);
    expect(a.sharedChanges).toBe(1);
    expect(a.surplusChanges).toBe(0);
  });

  it("counts an obstacle it cannot explain instead of guessing: passed from a blocked lane with no lane change", () => {
    const a = analyzeDodges([spawn(0, 0, [1], 1), passed(0, 2250, 1)]);
    expect(a.obstacles[0]!.outcome).toBe("unattributed");
    expect(a.obstacles[0]!.reason).toMatch(/blocked lane/);
    expect(dodgeMetrics(a, 60000).unattributed_obstacles).toBe(1);
    expect(dodgeMetrics(a, 60000).reaction_median_ms).toBeNull();
  });

  it("block boundary: an obstacle still ahead when the block ends is unresolved, and the press made for it is pending, not surplus", () => {
    const a = analyzeDodges([
      spawn(0, 0, [1], 1),
      change(900, 1, 2),
      passed(0, 2250, 2),
      spawn(1, 57000, [0, 2], 2), // the block ends before it reaches the player
      change(58500, 2, 1),
    ]);
    expect(a.obstacles[1]!.outcome).toBe("unresolved");
    expect(a.pendingChanges).toBe(1);
    expect(a.surplusChanges).toBe(0);
    expect(dodgeCounts(a)).toMatchObject({ unresolved: 1, unattributed: 0 });
  });

  it("block boundary: only the events of the block that is passed in count, so a press from before the block is no anticipation", () => {
    // the same press that would be anticipatory with the previous block's events in front of it
    const withPrevious = analyzeDodges([change(-500, 2, 1), spawn(0, 0, [0, 2], 1), passed(0, 2250, 1)]);
    const alone = analyzeDodges([spawn(0, 0, [0, 2], 1), passed(0, 2250, 1)]);
    expect(withPrevious.obstacles[0]!.outcome).toBe("anticipatory");
    expect(alone.obstacles[0]!.outcome).toBe("not_required");
  });

  it("a press with no lane in the obstacle's blocked set is surplus, not a dodge", () => {
    const a = analyzeDodges([spawn(0, 0, [2], 1), change(800, 1, 0), passed(0, 2250, 0)]);
    expect(a.obstacles[0]!.outcome).toBe("not_required");
    expect(a.surplusChanges).toBe(1);
  });
});

describe("tilts without effect", () => {
  it("a tilt toward the wall in the edge lane moves nothing and is counted; a tilt that moved the player is not", () => {
    const a = analyzeDodges([
      spawn(0, 0, [1], 1),
      tilt(900, "right"),
      change(900.4, 1, 2), // the key follows the tilt by under a millisecond
      passed(0, 2250, 2),
      tilt(3000, "right"), // lane 2 is the right edge: the sim ignores it and logs no lane_change
    ]);
    expect(a.tilts).toBe(2);
    expect(a.ineffectiveTilts).toBe(1);
    expect(dodgeMetrics(a, 30000)).toMatchObject({ ineffective_tilts: 1, ineffective_tilts_per_min: 2 });
  });

  it("matches by direction and one to one: a left lane change does not excuse a right tilt, and one change cannot excuse two tilts", () => {
    const a = analyzeDodges([tilt(100, "right"), change(100.5, 1, 0), tilt(500, "left"), tilt(520, "left"), change(500.2, 2, 1)]);
    expect(a.ineffectiveTilts).toBe(2); // the right tilt, and one of the two left tilts
  });
});

describe("dodge metrics", () => {
  it("returns zero counts and null medians for a block with no obstacles", () => {
    const m = dodgeMetrics(analyzeDodges([]), 60000);
    expect(m).toMatchObject({ reaction_median_ms: null, margin_median_ms: null, surplus_changes: 0, ineffective_tilts: 0, unattributed_obstacles: 0, surplus_changes_per_min: 0 });
    expect(dodgeMetrics(analyzeDodges([]), 0).surplus_changes_per_min).toBeNull();
  });
});

describe("dodge attribution on the golden obstacle sequence (seed 1203, 30 s)", () => {
  const golden = JSON.parse(readFileSync(new URL("../../src/app/game/golden/seed1203-30s.events.json", import.meta.url), "utf8")) as GameLogEvent[];
  const a = analyzeDodges(golden);
  const by = (i: number) => a.obstacles[i]!;

  it("sorts the ten obstacles the way a hand reading of the log does", () => {
    expect(a.obstacles.map((o) => o.outcome)).toEqual(["hit", "hit", "anticipatory", "reactive", "reactive", "hit", "anticipatory", "hit", "not_required", "reactive"]);
    expect(dodgeCounts(a)).toMatchObject({ obstacles: 10, attributed: 5, hit: 4, notRequired: 1, unattributed: 0 });
  });

  it("gets the reaction times and margins right to the millisecond", () => {
    expect(by(3)).toMatchObject({ reactionMs: 1000, reactionFromClearMs: 1000 }); // spawn 10000, press 11000
    expect(by(3).marginMs).toBeCloseTo(12166.667 - 11000, 2);
    expect(by(4)).toMatchObject({ reactionMs: 500 }); // 13000 to 13500
    expect(by(9)).toMatchObject({ reactionMs: 500 }); // 28000 to 28500
    expect(by(2).reactionMs).toBeCloseTo(6841.667 - 7000, 2); // pressed 158 ms before it appeared
    expect(by(2).marginMs).toBeCloseTo(9166.667 - 6841.667, 2);
  });

  it("counts the surplus presses: three of eight (a press after the hit, a press into the next obstacle, a bounce)", () => {
    expect(a.laneChanges).toBe(8);
    expect(a.servingChanges).toBe(5);
    expect(a.surplusChanges).toBe(3);
    const m = dodgeMetrics(a, 30000);
    expect(m.surplus_changes_per_min).toBe(6);
    expect(m.reaction_median_ms).toBe(500);
    expect(m.margin_median_ms).toBeCloseTo(1666.667, 2);
  });

  it("agrees with the log's own hit count", () => {
    expect(golden.filter((e) => e.ev === "collision").length).toBe(dodgeCounts(a).hit);
  });
});

describe("tlxRawMean", () => {
  const all = (v: number): Record<string, number> => Object.fromEntries(TLX_ITEMS.map((k) => [k, v]));
  it("is the plain mean of the six items, performance included, with no reversal", () => {
    expect(tlxRawMean(all(40))).toBe(40);
    expect(tlxRawMean({ tlx_mental: 50, tlx_physical: 0, tlx_temporal: 65, tlx_performance: 75, tlx_effort: 35, tlx_frustration: 60 })).toBeCloseTo(285 / 6, 10);
    // flipping only the performance item (100 minus x) would give a different number, so the rig's own direction is what is averaged
    expect(tlxRawMean({ ...all(20), tlx_performance: 100 })).toBeCloseTo((5 * 20 + 100) / 6, 10);
  });
  it("reads the strings of forms.csv, and is null unless all six are present", () => {
    expect(tlxRawMean(Object.fromEntries(TLX_ITEMS.map((k) => [k, "30"])))).toBe(30);
    expect(tlxRawMean({ ...all(30), tlx_effort: "" })).toBeNull();
    expect(tlxRawMean({ ...all(30), tlx_effort: undefined })).toBeNull();
    expect(tlxRawMean({})).toBeNull();
    expect(tlxRawMean({ ...all(30), tlx_mental: "n/a" })).toBeNull();
  });
});
