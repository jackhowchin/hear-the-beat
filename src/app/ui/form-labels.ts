/**
 * Wording for the questionnaire items. The KEYS are `src/shared/forms.ts`; this file only holds what the
 * participant reads. PLACEHOLDER wording for the three ratings and the preference question until the
 * questionnaire lead sends the exact items; the NASA-TLX item wording is the standard one.
 */
import { COMFORT_ITEMS, DEMOGRAPHIC_ITEMS, DEMOGRAPHIC_VALUES, PREFERENCE_VALUES, RATING_ITEMS, RATING_SCALE, TLX_ITEMS, TLX_SCALE } from "../../shared/forms";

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
  // The four below (contract v6) follow the group's Google Forms. Wording and end labels are placeholders owned by the
  // questionnaire lead.
  rating_claps_match: { key: "rating_claps_match", label: "How well do you think your claps matched the beat?", low: "Not well at all", high: "Very well" },
  // RECONSTRUCTED end label: the left label is cut off in the source PDF after "Did i". To confirm with Jan.
  rating_concentration: { key: "rating_concentration", label: "How much did you have to concentrate to follow the beat?", low: "Did it without thinking", high: "Had to give my full attention to it" },
  // RECONSTRUCTED end label: the left label is cut off in the source PDF after "All". To confirm with Jan.
  rating_attention_split: {
    key: "rating_attention_split",
    label: "How much of your attention went to following the beat compared to playing the game?",
    low: "All my attention went to the game",
    high: "All my attention went to following the beat",
  },
  rating_steering_affected: { key: "rating_steering_affected", label: "How much did following the beat affect your steering in the game?", low: "Not at all", high: "Very much" },
};

/**
 * Section headings of the post-block form when it has the per-kind items (contract v6). The description is Jan's own
 * wording: the rating directions differ between items, so the participant is told to read them.
 */
export const BLOCK_SECTIONS = {
  beat: {
    heading: "Following the beat",
    description: "The following section asks you questions on a scale of 1 to 7. Please read the questions carefully and mind the direction of the rating.",
  },
  distraction: { heading: "Distraction" },
} as const;

/** The combined-block-only ratings, shown under their own heading after the beat ratings. */
export const DISTRACTION_SECTION_ITEMS: readonly string[] = ["rating_distraction", "rating_attention_split", "rating_steering_affected"];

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

/**
 * The optional end-of-session items (contract v5). PLACEHOLDER wording, owned by the questionnaire lead (Lakmi),
 * like the ratings above. Every item here may be skipped. The stored value of each choice is in `shared/forms.ts`.
 */
export const OPTIONAL_SECTION_HEADINGS = {
  comfort: "About the cues (optional)",
  demographics: "About you (optional)",
  comment: "Anything else (optional)",
} as const;

export const COMFORT_LABELS: Record<(typeof COMFORT_ITEMS)[number], ScaleItem> = {
  rating_vibration_felt: { key: "rating_vibration_felt", label: "I could clearly feel the vibration.", low: "Strongly disagree", high: "Strongly agree" },
  rating_belt_comfort: { key: "rating_belt_comfort", label: "The phone on my abdomen was comfortable.", low: "Strongly disagree", high: "Strongly agree" },
  rating_click_volume: { key: "rating_click_volume", label: "The click sound was at a comfortable volume.", low: "Strongly disagree", high: "Strongly agree" },
};

export interface ChoiceItem<K extends string = string> {
  key: K;
  question: string;
  /** Stored value to the label shown on its tap target, in display order. */
  options: { value: string; label: string }[];
}

const DEMOGRAPHIC_QUESTIONS: Record<(typeof DEMOGRAPHIC_ITEMS)[number], string> = {
  age_band: "How old are you?",
  handedness: "Which hand do you use for writing?",
  music_training: "How much musical training have you had?",
  gaming_frequency: "How often do you play video games?",
  vision: "How do you see the screen?",
};

const DEMOGRAPHIC_OPTION_LABELS: { [K in (typeof DEMOGRAPHIC_ITEMS)[number]]: Record<(typeof DEMOGRAPHIC_VALUES)[K][number], string> } = {
  age_band: { "18_24": "18 to 24", "25_34": "25 to 34", "35_44": "35 to 44", "45_plus": "45 or older", prefer_not_to_say: "Prefer not to say" },
  handedness: { right: "Right", left: "Left", both: "Both" },
  music_training: { none: "None", under_2y: "Under 2 years", "2_to_5y": "2 to 5 years", over_5y: "Over 5 years" },
  gaming_frequency: { never: "Never", few_per_year: "A few times a year", monthly: "Monthly", weekly: "Weekly", daily: "Daily" },
  vision: { none: "No correction", glasses: "Glasses", contacts: "Contact lenses" },
};

export const DEMOGRAPHIC_CHOICES: ChoiceItem[] = DEMOGRAPHIC_ITEMS.map((key) => ({
  key,
  question: DEMOGRAPHIC_QUESTIONS[key],
  options: DEMOGRAPHIC_VALUES[key].map((value) => ({ value, label: (DEMOGRAPHIC_OPTION_LABELS[key] as Record<string, string>)[value]! })),
}));

export const COMMENT_QUESTION = "Anything else you want to tell us?";
export const OPTIONAL_END_HINT = "Answer the first two questions to continue. The rest are optional.";
