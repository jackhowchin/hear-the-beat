import { describe, expect, it } from "vitest";
import { COMFORT_ITEMS, COMMENT_MAX_CHARS, DEMOGRAPHIC_ITEMS, DEMOGRAPHIC_VALUES, FORM_ITEMS, FORMS_CSV_COLUMNS, OPTIONAL_END_ITEMS, RATING_ITEMS, TLX_ITEMS } from "../../shared/forms";
import { checkForm, cleanAnswers, itemsOf } from "./form-model";

const goodPostBlock = (): Record<string, number> => ({
  ...Object.fromEntries(RATING_ITEMS.map((k) => [k, 4])),
  ...Object.fromEntries(TLX_ITEMS.map((k) => [k, 50])),
});

describe("form model", () => {
  it("accepts a complete post-block form", () => {
    expect(checkForm("post_block", goodPostBlock())).toEqual({ ok: true, missing: [], invalid: [] });
  });

  it("lists every missing item key, so the submit button stays gated", () => {
    const r = checkForm("post_block", {});
    expect(r.ok).toBe(false);
    expect(r.missing).toEqual([...FORM_ITEMS.post_block]);
    const partial = goodPostBlock();
    delete partial.tlx_effort;
    expect(checkForm("post_block", partial).missing).toEqual(["tlx_effort"]);
  });

  it("rejects ratings outside 1 to 7 and TLX outside 0 to 100", () => {
    expect(checkForm("post_block", { ...goodPostBlock(), rating_follow_beat: 0 }).invalid).toEqual(["rating_follow_beat"]);
    expect(checkForm("post_block", { ...goodPostBlock(), rating_follow_beat: 8 }).invalid).toEqual(["rating_follow_beat"]);
    expect(checkForm("post_block", { ...goodPostBlock(), rating_follow_beat: 3.5 }).invalid).toEqual(["rating_follow_beat"]);
    expect(checkForm("post_block", { ...goodPostBlock(), tlx_mental: 101 }).invalid).toEqual(["tlx_mental"]);
    expect(checkForm("post_block", { ...goodPostBlock(), tlx_mental: 0 }).ok).toBe(true);
    expect(checkForm("post_block", { ...goodPostBlock(), tlx_mental: "high" }).invalid).toEqual(["tlx_mental"]);
  });

  it("needs a preference and a written reason at the end", () => {
    expect(checkForm("end", { preferred_modality: "aud", preference_reason: "the click was clearer" }).ok).toBe(true);
    expect(checkForm("end", { preferred_modality: "aud" }).missing).toEqual(["preference_reason"]);
    expect(checkForm("end", { preferred_modality: "aud", preference_reason: "   " }).missing).toEqual(["preference_reason"]);
    expect(checkForm("end", { preferred_modality: "both", preference_reason: "x" }).invalid).toEqual(["preferred_modality"]);
    expect(checkForm("end", { preferred_modality: "no_preference", preference_reason: "x" }).ok).toBe(true);
  });

  it("keeps only the form's keys and trims the reason", () => {
    const cleaned = cleanAnswers("end", { preferred_modality: "hap", preference_reason: "  felt natural  ", stray: 1 });
    expect(cleaned).toEqual({ preferred_modality: "hap", preference_reason: "felt natural" });
  });

  it("uses exactly the shared item keys, which are the forms.csv columns", () => {
    for (const k of itemsOf("post_block")) expect(FORMS_CSV_COLUMNS).toContain(k);
    for (const k of itemsOf("end")) expect(FORMS_CSV_COLUMNS).toContain(k);
    expect(Object.keys(cleanAnswers("post_block", goodPostBlock()))).toEqual([...FORM_ITEMS.post_block]);
  });
});

const goodEnd = { preferred_modality: "hap", preference_reason: "stronger feel" };
const allExtras = (): Record<string, number | string> => ({
  rating_vibration_felt: 6,
  rating_belt_comfort: 5,
  rating_click_volume: 4,
  age_band: "25_34",
  handedness: "left",
  music_training: "over_5y",
  gaming_frequency: "daily",
  vision: "contacts",
  comment: "  the phone slipped a little  ",
});

describe("optional end items", () => {
  it("an old-style end submission without any extra is still complete", () => {
    expect(checkForm("end", goodEnd)).toEqual({ ok: true, missing: [], invalid: [] });
    expect(cleanAnswers("end", goodEnd)).toEqual(goodEnd);
  });

  it("written answers are kept to one line, so a resent row is recognised as a duplicate", () => {
    const cleaned = cleanAnswers("end", { ...goodEnd, preference_reason: "first line\r\nsecond line", comment: "\n a\n\nb \n" });
    expect(cleaned.preference_reason).toBe("first line second line");
    expect(cleaned.comment).toBe("a b");
  });

  it("a fully answered end form is complete and every extra round trips, with the comment trimmed", () => {
    expect(checkForm("end", { ...goodEnd, ...allExtras() }).ok).toBe(true);
    const cleaned = cleanAnswers("end", { ...goodEnd, ...allExtras(), stray: 1 });
    expect(cleaned).toEqual({ ...goodEnd, ...allExtras(), comment: "the phone slipped a little" });
    expect(Object.keys(cleaned)).toEqual([...FORM_ITEMS.end, ...OPTIONAL_END_ITEMS]);
  });

  it("the required items stay required when the extras are filled in", () => {
    expect(checkForm("end", allExtras()).missing).toEqual(["preferred_modality", "preference_reason"]);
  });

  it("a blank or skipped extra is left out, so its csv cell stays empty", () => {
    expect(cleanAnswers("end", { ...goodEnd, comment: "   ", age_band: "" })).toEqual(goodEnd);
    expect(checkForm("end", { ...goodEnd, comment: "   ", age_band: "" }).ok).toBe(true);
  });

  it("an answered extra must be in range", () => {
    expect(checkForm("end", { ...goodEnd, rating_belt_comfort: 8 }).invalid).toEqual(["rating_belt_comfort"]);
    expect(checkForm("end", { ...goodEnd, rating_click_volume: 3.5 }).invalid).toEqual(["rating_click_volume"]);
    expect(checkForm("end", { ...goodEnd, age_band: "40" }).invalid).toEqual(["age_band"]);
    expect(checkForm("end", { ...goodEnd, vision: 2 }).invalid).toEqual(["vision"]);
    expect(checkForm("end", { ...goodEnd, comment: "x".repeat(COMMENT_MAX_CHARS + 1) }).invalid).toEqual(["comment"]);
    expect(checkForm("end", { ...goodEnd, comment: "x".repeat(COMMENT_MAX_CHARS) }).ok).toBe(true);
  });

  it("every offered choice value is accepted", () => {
    for (const k of DEMOGRAPHIC_ITEMS) for (const v of DEMOGRAPHIC_VALUES[k]) expect(checkForm("end", { ...goodEnd, [k]: v }).ok, `${k}=${v}`).toBe(true);
    for (const k of COMFORT_ITEMS) for (const v of [1, 2, 3, 4, 5, 6, 7]) expect(checkForm("end", { ...goodEnd, [k]: v }).ok, `${k}=${v}`).toBe(true);
  });

  it("the post-block form has no optional items and ignores them", () => {
    expect(cleanAnswers("post_block", { ...goodPostBlock(), age_band: "18_24" })).toEqual(goodPostBlock());
  });

  it("the new csv columns come after every original column, in this order", () => {
    expect(FORMS_CSV_COLUMNS).toEqual([
      "segment", "attempt", "form",
      "rating_follow_beat", "rating_cue_intuitive", "rating_distraction",
      "tlx_mental", "tlx_physical", "tlx_temporal", "tlx_performance", "tlx_effort", "tlx_frustration",
      "preferred_modality", "preference_reason",
      "rating_vibration_felt", "rating_belt_comfort", "rating_click_volume",
      "age_band", "handedness", "music_training", "gaming_frequency", "vision", "comment",
    ]);
  });
});
