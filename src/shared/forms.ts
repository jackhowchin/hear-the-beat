/**
 * Form item keys, one shared constant for the view (M6), the writer, the validator (M1) and the analysis (M7)
 * so they cannot drift. Wording and the exact NASA-TLX version are owned by the questionnaire lead; the KEYS
 * here are what `form_submitted.answers` and `forms.csv` use. The scale ranges are placeholders until the
 * lead confirms them (decisions D13).
 */

export type FormKind = "post_block" | "end" | "demographics";

/** The three 1 to 7 ratings after each combined block (pre-study section 3). */
export const RATING_ITEMS = ["rating_follow_beat", "rating_cue_intuitive", "rating_distraction"] as const;
export const RATING_SCALE = { min: 1, max: 7 } as const;

/** NASA-TLX subscales, in the standard order. Scale range is a placeholder (0 to 100). */
export const TLX_ITEMS = ["tlx_mental", "tlx_physical", "tlx_temporal", "tlx_performance", "tlx_effort", "tlx_frustration"] as const;
export const TLX_SCALE = { min: 0, max: 100 } as const;
/** Items whose anchors run opposite to the others (TLX performance: perfect to failure), for analysis. */
export const REVERSE_SCORED_ITEMS: readonly string[] = ["tlx_performance"];

/** End of session: preferred modality and a written reason. */
export const PREFERENCE_ITEMS = ["preferred_modality", "preference_reason"] as const;
export const PREFERENCE_VALUES = ["aud", "hap", "no_preference"] as const;

/**
 * Optional end-of-session items (contract v5), asked once at the end form and never required: a participant may
 * skip any of them. Wording is a placeholder owned by the questionnaire lead (see `form-labels.ts`). Demographics
 * are personal data: an age band only, no name and no exact age.
 */
export const DEMOGRAPHIC_ITEMS = ["age_band", "handedness", "music_training", "gaming_frequency", "vision"] as const;
/** The stored value of each choice item (the label the participant reads is in `form-labels.ts`). */
export const DEMOGRAPHIC_VALUES = {
  age_band: ["18_24", "25_34", "35_44", "45_plus", "prefer_not_to_say"],
  handedness: ["right", "left", "both"],
  music_training: ["none", "under_2y", "2_to_5y", "over_5y"],
  gaming_frequency: ["never", "few_per_year", "monthly", "weekly", "daily"],
  vision: ["none", "glasses", "contacts"],
} as const satisfies Record<(typeof DEMOGRAPHIC_ITEMS)[number], readonly string[]>;
/** Cue comfort, 1 to 7 agreement, the same scale as the three ratings. */
export const COMFORT_ITEMS = ["rating_vibration_felt", "rating_belt_comfort", "rating_click_volume"] as const;
/** One free-text comment, trimmed; longer than this is refused (the text area stops at it). */
export const COMMENT_ITEM = "comment";
export const COMMENT_MAX_CHARS = 1000;
export const OPTIONAL_END_ITEMS: readonly string[] = [...COMFORT_ITEMS, ...DEMOGRAPHIC_ITEMS, COMMENT_ITEM];

/** Required keys per form. Demographics keys are owned by the questionnaire lead and not fixed here yet. */
export const FORM_ITEMS: { post_block: readonly string[]; end: readonly string[] } = {
  post_block: [...RATING_ITEMS, ...TLX_ITEMS],
  end: [...PREFERENCE_ITEMS],
};

/** Optional keys per form: stored when answered, never counted as missing. Only the end form has any. */
export const FORM_OPTIONAL_ITEMS: { post_block: readonly string[]; end: readonly string[] } = {
  post_block: [],
  end: OPTIONAL_END_ITEMS,
};

/**
 * Column order of `forms.csv`: segment, attempt, form, then one column per item key in this order. The optional
 * end items are APPENDED after the original columns, so an older file's columns keep their positions.
 */
export const FORMS_CSV_COLUMNS = ["segment", "attempt", "form", ...FORM_ITEMS.post_block, ...FORM_ITEMS.end, ...FORM_OPTIONAL_ITEMS.end] as const;

/** Missing REQUIRED keys for a submitted form (empty when complete); optional items are never missing. Demographics is not checked here. */
export function missingFormItems(form: FormKind, answers: Record<string, unknown>): string[] {
  if (form === "demographics") return [];
  return FORM_ITEMS[form].filter((k) => answers[k] === undefined || answers[k] === "");
}
