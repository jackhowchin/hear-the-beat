import { describe, expect, it } from "vitest";
import { FORM_ITEMS, FORMS_CSV_COLUMNS, RATING_ITEMS, TLX_ITEMS } from "../../shared/forms";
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
