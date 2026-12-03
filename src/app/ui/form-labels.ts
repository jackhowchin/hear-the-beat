/**
 * Wording for the questionnaire items. The KEYS are `src/shared/forms.ts`; this file only holds what the
 * participant reads. PLACEHOLDER wording for the three ratings and the preference question until the
 * questionnaire lead sends the exact items; the NASA-TLX item wording is the standard one.
 */
import { PREFERENCE_VALUES, RATING_ITEMS, RATING_SCALE, TLX_ITEMS, TLX_SCALE } from "../../shared/forms";

export interface ScaleItem {
  key: string;
  label: string;
  low: string;
  high: string;
}

export const RATING_LABELS: Record<(typeof RATING_ITEMS)[number], ScaleItem> = {
  rating_follow_beat: { key: "rating_follow_beat", label: "It was easy to keep in time with the beat.", low: "Strongly disagree", high: "Strongly agree" },
  rating_cue_intuitive: { key: "rating_cue_intuitive", label: "The beat felt natural to follow.", low: "Strongly disagree", high: "Strongly agree" },
  rating_distraction: { key: "rating_distraction", label: "The beat distracted me from the game.", low: "Strongly disagree", high: "Strongly agree" },
};

export const TLX_LABELS: Record<(typeof TLX_ITEMS)[number], ScaleItem> = {
  tlx_mental: { key: "tlx_mental", label: "Mental demand: how mentally demanding was the task?", low: "Very low", high: "Very high" },
  tlx_physical: { key: "tlx_physical", label: "Physical demand: how physically demanding was the task?", low: "Very low", high: "Very high" },
  tlx_temporal: { key: "tlx_temporal", label: "Temporal demand: how hurried or rushed was the pace of the task?", low: "Very low", high: "Very high" },
  tlx_performance: { key: "tlx_performance", label: "Performance: how successful were you in accomplishing what you were asked to do?", low: "Perfect", high: "Failure" },
  tlx_effort: { key: "tlx_effort", label: "Effort: how hard did you have to work to accomplish your level of performance?", low: "Very low", high: "Very high" },
  tlx_frustration: { key: "tlx_frustration", label: "Frustration: how insecure, discouraged, irritated, stressed and annoyed were you?", low: "Very low", high: "Very high" },
};

/** The TLX answer is one of these values (0 to 100 in steps of this size). A UI choice, not a study value. */
export const TLX_STEP = 5;

/** Every this-many-th tick of a slider is drawn taller (TLX: 0, 25, 50, 75, 100). A UI choice, not a study value. */
export const TLX_MAJOR_EVERY = 5;

export const RATING_VALUES: readonly number[] = Array.from({ length: RATING_SCALE.max - RATING_SCALE.min + 1 }, (_, i) => RATING_SCALE.min + i);
export const TLX_VALUES: readonly number[] = Array.from({ length: (TLX_SCALE.max - TLX_SCALE.min) / TLX_STEP + 1 }, (_, i) => TLX_SCALE.min + i * TLX_STEP);

export const PREFERENCE_LABELS: Record<(typeof PREFERENCE_VALUES)[number], string> = {
  aud: "The sound in the headphones",
  hap: "The vibration from the phone",
  no_preference: "No preference",
};
export const PREFERENCE_QUESTION = "Which beat did you prefer to clap and play with?";
export const PREFERENCE_REASON_QUESTION = "Why? Please write a sentence or two.";
