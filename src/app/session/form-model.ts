/**
 * The in-app questionnaire as data: which item keys, what scale, and whether a set of answers is complete and
 * in range. The KEYS come from `src/shared/forms.ts` (one constant for the view, the writer, the validator and
 * the analysis). Wording lives in `src/app/ui/form-labels.ts`. Pure, so the machine and the view share it.
 */
import {
  FORM_ITEMS,
  PREFERENCE_VALUES,
  RATING_ITEMS,
  RATING_SCALE,
  TLX_ITEMS,
  TLX_SCALE,
  type FormKind,
} from "../../shared/forms";

export type AnswerValue = number | string;
export type Answers = Record<string, AnswerValue>;

export interface FormCheck {
  ok: boolean;
  /** Required keys with no answer (a blank written reason counts as missing). */
  missing: string[];
  /** Keys with an answer that is out of range or the wrong type. */
  invalid: string[];
}

const inRange = (v: unknown, min: number, max: number): boolean => typeof v === "number" && Number.isFinite(v) && v >= min && v <= max;

function itemIsValid(key: string, v: unknown): boolean {
  if ((RATING_ITEMS as readonly string[]).includes(key)) return Number.isInteger(v) && inRange(v, RATING_SCALE.min, RATING_SCALE.max);
  if ((TLX_ITEMS as readonly string[]).includes(key)) return inRange(v, TLX_SCALE.min, TLX_SCALE.max);
  if (key === "preferred_modality") return (PREFERENCE_VALUES as readonly unknown[]).includes(v);
  if (key === "preference_reason") return typeof v === "string";
  return true;
}

const isBlank = (v: unknown): boolean => v === undefined || v === null || (typeof v === "string" && v.trim().length === 0);

/** Is a submitted form complete and in range? Used to gate the submit button and again by the machine. */
export function checkForm(form: FormKind, answers: Record<string, unknown>): FormCheck {
  if (form === "demographics") return { ok: true, missing: [], invalid: [] };
  const missing: string[] = [];
  const invalid: string[] = [];
  for (const key of FORM_ITEMS[form]) {
    const v = answers[key];
    if (isBlank(v)) missing.push(key);
    else if (!itemIsValid(key, v)) invalid.push(key);
  }
  return { ok: missing.length === 0 && invalid.length === 0, missing, invalid };
}

/** Keep only the keys of the form, trimming the written reason: what is logged and written to forms.csv. */
export function cleanAnswers(form: FormKind, answers: Record<string, unknown>): Answers {
  const out: Answers = {};
  if (form === "demographics") return out;
  for (const k of FORM_ITEMS[form]) {
    const v = answers[k];
    if (typeof v === "number") out[k] = v;
    else if (typeof v === "string") out[k] = k === "preference_reason" ? v.trim() : v;
  }
  return out;
}

/** Items of a form in display order. */
export const itemsOf = (form: Exclude<FormKind, "demographics">): readonly string[] => FORM_ITEMS[form];
