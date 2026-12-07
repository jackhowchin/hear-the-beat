import { describe, expect, it } from "vitest";
import { DEFAULT_CONFIG, createConfig } from "../../shared/config";
import { derivedOrderGroup } from "../../shared/plan";
import { createPlanner, groupCounts, overrideNoteText, planSession, PlanError } from "./planner";

describe("planSession: forms follow the config (contract v6)", () => {
  it("puts a form after every block by default and after the combined blocks only with questionnaire.afterEveryBlock false", () => {
    expect(planSession({ participant_no: 7 }).blocks.map((b) => b.formAfter)).toEqual([true, true, true, true, true]);
    const legacy = planSession({ participant_no: 7 }, createConfig({ questionnaire: { afterEveryBlock: false } }));
    expect(legacy.blocks.map((b) => b.formAfter)).toEqual([false, false, false, true, true]);
    expect(legacy.practice.every((b) => !b.formAfter)).toBe(true);
  });
});

describe("planSession: counterbalancing (decision D9)", () => {
  it("gives odd participant numbers sound first and even numbers vibration first", () => {
    for (let n = 1; n <= 16; n++) {
      const plan = planSession({ participant_no: n });
      expect(plan.order_group).toBe(n % 2 === 1 ? "aud_first" : "hap_first");
      expect(plan.group_source).toBe("derived");
      expect(plan.override).toBeNull();
    }
  });

  it("is balanced over participants 1 to 16 and after every even count", () => {
    expect(groupCounts(16)).toEqual({ aud_first: 8, hap_first: 8 });
    for (let n = 2; n <= 16; n += 2) expect(groupCounts(n).aud_first).toBe(groupCounts(n).hap_first);
    const groups = Array.from({ length: 16 }, (_, i) => planSession({ participant_no: i + 1 }).order_group);
    expect(groups.filter((g) => g === "aud_first")).toHaveLength(8);
    expect(groups.filter((g) => g === "hap_first")).toHaveLength(8);
  });

  it("gives each participant a distinct id in the configured format", () => {
    const ids = Array.from({ length: 16 }, (_, i) => planSession({ participant_no: i + 1 }).participant_id);
    expect(new Set(ids).size).toBe(16);
    for (const id of ids) expect(id).toMatch(new RegExp(DEFAULT_CONFIG.session.participantIdPattern));
    expect(planSession({ participant_no: 7 }).participant_id).toBe("P07");
  });

  it("lays out practice and blocks for the group, with the fixed seeds", () => {
    const aud = planSession({ participant_no: 7 });
    expect(aud.practice.map((s) => `${s.id}:${s.modality}`)).toEqual(["PR1:aud", "PR2:hap"]);
    expect(aud.blocks.map((s) => `${s.id}:${s.modality}`)).toEqual(["B1:null", "B2:aud", "B3:hap", "B4:aud", "B5:hap"]);
    const hap = planSession({ participant_no: 8 });
    expect(hap.practice.map((s) => s.modality)).toEqual(["hap", "aud"]);
    expect(hap.blocks.map((s) => s.modality)).toEqual([null, "hap", "aud", "hap", "aud"]);
    expect(aud.seeds).toEqual({ practice: DEFAULT_CONFIG.game.practiceSeed, main: DEFAULT_CONFIG.game.mainSeed });
  });

  it("is pure: the same input gives the same plan, and a config change is honoured", () => {
    expect(planSession({ participant_no: 5 })).toEqual(planSession({ participant_no: 5 }));
    const cfg = createConfig({ game: { mainSeed: 99, practiceSeed: 98 } });
    expect(planSession({ participant_no: 5 }, cfg).seeds).toEqual({ practice: 98, main: 99 });
  });

  it("rejects participant numbers outside 1 to 99", () => {
    for (const n of [0, -1, 100, 1.5, Number.NaN]) expect(() => planSession({ participant_no: n })).toThrow(RangeError);
  });
});

describe("planSession: the logged override", () => {
  it("lets a replacement inherit the excluded participant's group and records what the rule would have given", () => {
    // P18 would be vibration first by the rule. It replaces P05 (sound first, excluded).
    const plan = planSession({
      participant_no: 18,
      override: { inherits_from_participant_no: 5, order_group: "aud_first", reason: "replaces P05, excluded: tracker failed" },
    });
    expect(plan.group_source).toBe("override");
    expect(plan.order_group).toBe("aud_first");
    expect(plan.blocks.map((b) => b.modality)).toEqual([null, "aud", "hap", "aud", "hap"]);
    expect(plan.override).toEqual({
      inherits_from_participant_no: 5,
      order_group: "aud_first",
      reason: "replaces P05, excluded: tracker failed",
      participant_no: 18,
      participant_id: "P18",
      derived_group: derivedOrderGroup(18),
    });
    expect(plan.override!.derived_group).toBe("hap_first");
  });

  it("echoes the override as a readable note", () => {
    const plan = planSession({ participant_no: 18, override: { inherits_from_participant_no: 5, order_group: "aud_first", reason: "replaces P05" } });
    const text = overrideNoteText(plan.override!);
    expect(text).toContain("P18");
    expect(text).toContain("aud_first");
    expect(text).toContain("hap_first");
    expect(text).toContain("P05");
    expect(text).toContain("replaces P05");
  });

  it("requires a written reason, a participant to inherit from and a known group", () => {
    const base = { inherits_from_participant_no: 5, order_group: "aud_first" as const, reason: "ok" };
    expect(() => planSession({ participant_no: 18, override: { ...base, reason: "   " } })).toThrow(PlanError);
    expect(() => planSession({ participant_no: 18, override: { ...base, inherits_from_participant_no: 0 } })).toThrow(PlanError);
    expect(() => planSession({ participant_no: 18, override: { ...base, order_group: "both" as never } })).toThrow(PlanError);
  });

  it("an override equal to the rule is still logged as an override", () => {
    const plan = planSession({ participant_no: 6, override: { inherits_from_participant_no: 4, order_group: "hap_first", reason: "replaces P04" } });
    expect(plan.group_source).toBe("override");
    expect(plan.override!.derived_group).toBe("hap_first");
  });
});

describe("createPlanner", () => {
  it("implements the shared CounterbalancingPlanner contract", () => {
    const p = createPlanner();
    expect(p.derivedGroup(3)).toBe("aud_first");
    expect(p.derivedGroup(4)).toBe("hap_first");
    expect(p.plan({ participant_no: 3 })).toEqual(planSession({ participant_no: 3 }));
  });
});
