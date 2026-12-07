/**
 * The in-app questionnaire as data: which item keys, what scale, and whether a set of answers is complete and
 * in range. The KEYS come from `src/shared/forms.ts` (one constant for the view, the writer, the validator and
 * the analysis). Wording lives in `src/app/ui/form-labels.ts`. Pure, so the machine and the view share it.
 */
import {
  COMFORT_ITEMS,
  COMMENT_ITEM,
  COMMENT_MAX_CHARS,
  DEMOGRAPHIC_ITEMS,
  DEMOGRAPHIC_VALUES,
  FORM_ITEMS,
  FORM_OPTIONAL_ITEMS,
  PREFERENCE_VALUES,
  postBlockItems,
  RATING_ITEMS,
  RATING_SCALE,
  TLX_ITEMS,
  TLX_SCALE,
  type BlockFormKind,
  type FormKind,
} from "../../shared/forms";

export type AnswerValue = number | string;
export type Answers = Record<string, AnswerValue>;

export interface FormCheck {
  ok: boolean;
  /** Required keys with no answer (a blank written reason counts as missing). */
  missing: string[];
  /** Keys with an answer that is out of range or the wrong type (an optional item left blank is not invalid). */
  invalid: string[];
}

const inRange = (v: unknown, min: number, max: number): boolean => typeof v === "number" && Number.isFinite(v) && v >= min && v <= max;

function itemIsValid(key: string, v: unknown): boolean {
  if ((RATING_ITEMS as readonly string[]).includes(key)) return Number.isInteger(v) && inRange(v, RATING_SCALE.min, RATING_SCALE.max);
  if ((TLX_ITEMS as readonly string[]).includes(key)) return inRange(v, TLX_SCALE.min, TLX_SCALE.max);
  if (key === "preferred_modality") return (PREFERENCE_VALUES as readonly unknown[]).includes(v);
  if (key === "preference_reason") return typeof v === "string";
  if ((COMFORT_ITEMS as readonly string[]).includes(key)) return Number.isInteger(v) && inRange(v, RATING_SCALE.min, RATING_SCALE.max);
  if ((DEMOGRAPHIC_ITEMS as readonly string[]).includes(key)) return (DEMOGRAPHIC_VALUES[key as keyof typeof DEMOGRAPHIC_VALUES] as readonly unknown[]).includes(v);
  if (key === COMMENT_ITEM) return typeof v === "string" && v.trim().length <= COMMENT_MAX_CHARS;
  return true;
}

/** Required keys of a form: for a post-block form the list of its block kind (the original nine without one). */
const requiredItems = (form: Exclude<FormKind, "demographics">, blockKind?: BlockFormKind): readonly string[] =>
  form === "post_block" ? postBlockItems(blockKind) : FORM_ITEMS[form];

const isBlank = (v: unknown): boolean => v === undefined || v === null || (typeof v === "string" && v.trim().length === 0);

/**
 * Is a submitted form complete and in range? Used to gate the submit button and again by the machine. Optional
 * items count only when answered: a blank one is skipped, a filled one must be in range. For a post-block form,
 * `blockKind` picks the required items (contract v6); without it the original nine items are required.
 */
export function checkForm(form: FormKind, answers: Record<string, unknown>, blockKind?: BlockFormKind): FormCheck {
  if (form === "demographics") return { ok: true, missing: [], invalid: [] };
  const missing: string[] = [];
  const invalid: string[] = [];
  for (const key of requiredItems(form, blockKind)) {
    const v = answers[key];
    if (isBlank(v)) missing.push(key);
    else if (!itemIsValid(key, v)) invalid.push(key);
  }
  for (const key of FORM_OPTIONAL_ITEMS[form]) {
    const v = answers[key];
    if (!isBlank(v) && !itemIsValid(key, v)) invalid.push(key);
  }
  return { ok: missing.length === 0 && invalid.length === 0, missing, invalid };
}

/** A written answer as one line: line breaks become a space, then trimmed. A multi-line cell would defeat the duplicate-row check in forms.csv. */
const oneLine = (v: string): string => v.replace(/[\r\n]+/g, " ").trim();

/**
 * Keep only the keys of the form, trimming the written reason and the comment (each kept to one line): what is
 * logged and written to forms.csv. A skipped optional item (absent or blank) is left out, so its csv cell stays empty.
 */
export function cleanAnswers(form: FormKind, answers: Record<string, unknown>, blockKind?: BlockFormKind): Answers {
  const out: Answers = {};
  if (form === "demographics") return out;
  for (const k of requiredItems(form, blockKind)) {
    const v = answers[k];
    if (typeof v === "number") out[k] = v;
    else if (typeof v === "string") out[k] = k === "preference_reason" ? oneLine(v) : v;
  }
  for (const k of FORM_OPTIONAL_ITEMS[form]) {
    const v = answers[k];
    if (isBlank(v)) continue;
    if (typeof v === "number") out[k] = v;
    else if (typeof v === "string") out[k] = k === COMMENT_ITEM ? oneLine(v) : v;
  }
  return out;
}

/** Items of a form in display order. */
export const itemsOf = (form: Exclude<FormKind, "demographics">, blockKind?: BlockFormKind): readonly string[] => requiredItems(form, blockKind);
