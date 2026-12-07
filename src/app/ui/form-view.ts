/**
 * The in-app form: NASA-TLX and 1 to 7 ratings (all horizontal sliders with no default answer) after each measured block (the items depend on the block kind; the original three ratings and TLX after a combined block when `questionnaire.afterEveryBlock` is false), the preference and a written reason at
 * the end, followed by optional items (cue comfort, demographics, a comment) that the participant may skip. Item keys come from `src/shared/forms.ts`. The submit button stays disabled until `checkForm` passes,
 * and the conductor checks again, so an incomplete form cannot get through either way.
 */
import { COMFORT_ITEMS, COMMENT_ITEM, COMMENT_MAX_CHARS, LEGACY_RATING_ITEMS, PREFERENCE_VALUES, RATING_SCALE, TLX_ITEMS, TLX_SCALE, postBlockItems, type BlockFormKind } from "../../shared/forms";
import { checkForm, type Answers } from "../session/form-model";
import { clear, h } from "./dom";
import {
  COMFORT_LABELS,
  BLOCK_SECTIONS,
  COMMENT_QUESTION,
  DEMOGRAPHIC_CHOICES,
  DISTRACTION_SECTION_ITEMS,
  OPTIONAL_END_HINT,
  OPTIONAL_SECTION_HEADINGS,
  PREFERENCE_LABELS,
  PREFERENCE_QUESTION,
  PREFERENCE_REASON_QUESTION,
  RATING_LABELS,
  TLX_LABELS,
  TLX_MAJOR_EVERY,
  TLX_STEP,
  type ChoiceItem,
  type ScaleItem,
} from "./form-labels";
import { UNTOUCHED, pointerFraction, pressAt, setFromInput, tickFraction, tickValues, type SliderScale, type SliderState } from "./slider-state";
import { TEXT } from "./texts";

/** One step per rating point; TLX in steps of `TLX_STEP`. Ranges are the shared scale, so the saved numbers do not change. */
const RATING_SLIDER: SliderScale = { min: RATING_SCALE.min, max: RATING_SCALE.max, step: 1 };
const TLX_SLIDER: SliderScale = { min: TLX_SCALE.min, max: TLX_SCALE.max, step: TLX_STEP };

export interface FormViewOptions {
  form: "post_block" | "end";
  /** Which items a post-block form asks (contract v6). Null or absent: the original nine items, ratings first. */
  blockKind?: BlockFormKind | null;
  onSubmit: (answers: Answers) => { ok: true } | { ok: false; error: string };
}

export function renderForm(container: HTMLElement, opts: FormViewOptions): void {
  clear(container);
  const answers: Answers = {};
  const submit = h("button", { class: "primary", type: "button", disabled: true }, TEXT.submit);
  const hint = h("p", { class: "hint" }, opts.form === "end" ? OPTIONAL_END_HINT : TEXT.submitHint);

  const refresh = (): void => {
    const ok = checkForm(opts.form, answers, opts.blockKind ?? undefined).ok;
    (submit as HTMLButtonElement).disabled = !ok;
    hint.hidden = ok;
  };

  /**
   * One slider: a native range input (keyboard and screen-reader accessible) plus an explicit touched state, because
   * a native range always has a value and fires no event for a press exactly on its default. There is no default
   * answer: until the participant answers, the thumb is hidden and the readout says so.
   */
  const slider = (item: ScaleItem, scale: SliderScale, majorEvery: number | null): HTMLElement => {
    let state: SliderState = UNTOUCHED;
    const ticks = tickValues(scale);
    const input = h("input", {
      type: "range",
      class: "slider unanswered",
      min: scale.min,
      max: scale.max,
      step: scale.step,
      "aria-label": item.label,
      "aria-describedby": `${item.key}-low ${item.key}-high`,
      "aria-valuetext": TEXT.notAnswered,
    }) as HTMLInputElement;
    const readout = h("span", { class: "readout", "aria-hidden": "true" }, TEXT.notAnswered);

    const apply = (next: SliderState): void => {
      state = next;
      if (state.value === null) return;
      if (input.value !== String(state.value)) input.value = String(state.value);
      input.classList.remove("unanswered");
      input.setAttribute("aria-valuetext", String(state.value));
      readout.textContent = String(state.value);
      readout.classList.add("answered");
      answers[item.key] = state.value;
      refresh();
    };

    // The first press registers an answer even exactly at the default position, where the browser fires no event.
    // The browser then sets the value from the pointer itself, and its input event (if the value differs) wins.
    input.addEventListener("pointerdown", (e: PointerEvent) => {
      const box = input.getBoundingClientRect();
      apply(pressAt(state, pointerFraction(e.clientX, box.left, box.width, box.height / 2), scale));
    });
    input.addEventListener("input", () => apply(setFromInput(state, Number(input.value), scale)));

    const tickEls = ticks.map((v, i) => {
      const major = majorEvery !== null && i % majorEvery === 0;
      return h("span", { class: major ? "tick major" : "tick", style: `--f:${tickFraction(v, scale)}` }, majorEvery === null ? String(v) : null);
    });
    return h(
      "fieldset",
      { class: "item slider-item", "data-item": item.key },
      h("legend", {}, item.label),
      h("div", { class: "slider-readout" }, readout),
      h("div", { class: majorEvery === null ? "slider-wrap numbered" : "slider-wrap" }, input, h("div", { class: "ticks", "aria-hidden": "true" }, ...tickEls)),
      h("div", { class: "anchors" }, h("span", { id: `${item.key}-low` }, item.low), h("span", { id: `${item.key}-high` }, item.high)),
    );
  };

  /** An optional single-choice item: large tap targets, no default, one radio group per key. Skipping it leaves no answer. */
  const choiceGroup = (item: ChoiceItem): HTMLElement =>
    h(
      "fieldset",
      { class: "item", "data-item": item.key },
      h("legend", {}, item.question),
      h(
        "div",
        { class: "choices compact" },
        ...item.options.map((o) =>
          h(
            "label",
            { class: "choice-card" },
            h("input", {
              type: "radio",
              name: item.key,
              value: o.value,
              onchange: () => {
                answers[item.key] = o.value;
                refresh();
              },
            }),
            h("span", { class: "choice-text" }, o.label),
          ),
        ),
      ),
    );

  const sectionHeading = (text: string): HTMLElement => h("h2", { class: "form-section" }, text);

  const ratingSlider = (k: string): HTMLElement => slider(RATING_LABELS[k as keyof typeof RATING_LABELS], RATING_SLIDER, null);

  if (opts.form === "post_block" && opts.blockKind) {
    // One scrolling page: NASA-TLX first, then the 1 to 7 beat items, then (combined blocks only) the distraction items.
    const items = postBlockItems(opts.blockKind);
    for (const k of TLX_ITEMS) container.append(slider(TLX_LABELS[k], TLX_SLIDER, TLX_MAJOR_EVERY));
    const beat = items.filter((k) => k.startsWith("rating_") && !DISTRACTION_SECTION_ITEMS.includes(k));
    const distraction = items.filter((k) => DISTRACTION_SECTION_ITEMS.includes(k));
    if (beat.length > 0) {
      container.append(sectionHeading(BLOCK_SECTIONS.beat.heading), h("p", { class: "section-note" }, BLOCK_SECTIONS.beat.description));
      for (const k of beat) container.append(ratingSlider(k));
    }
    if (distraction.length > 0) {
      container.append(sectionHeading(BLOCK_SECTIONS.distraction.heading));
      for (const k of distraction) container.append(ratingSlider(k));
    }
  } else if (opts.form === "post_block") {
    // The original form (`questionnaire.afterEveryBlock` false): the three ratings, then NASA-TLX.
    for (const k of LEGACY_RATING_ITEMS) container.append(ratingSlider(k));
    for (const k of TLX_ITEMS) container.append(slider(TLX_LABELS[k], TLX_SLIDER, TLX_MAJOR_EVERY));
  } else {
    const choices = PREFERENCE_VALUES.map((v) =>
      h(
        "label",
        { class: `choice-card ${v}` },
        h("input", {
          type: "radio",
          name: "preferred_modality",
          value: v,
          onchange: () => {
            answers.preferred_modality = v;
            refresh();
          },
        }),
        h("span", { class: "choice-text" }, PREFERENCE_LABELS[v]),
      ),
    );
    const reason = h("textarea", {
      rows: 3,
      "aria-label": PREFERENCE_REASON_QUESTION,
      oninput: (e: Event) => {
        answers.preference_reason = (e.target as HTMLTextAreaElement).value;
        refresh();
      },
    });
    container.append(
      h("fieldset", { class: "item", "data-item": "preferred_modality" }, h("legend", {}, PREFERENCE_QUESTION), h("div", { class: "choices" }, ...choices)),
      h("fieldset", { class: "item", "data-item": "preference_reason" }, h("legend", {}, PREFERENCE_REASON_QUESTION), reason),
    );

    // Optional items, asked once at the end of the session. None of them is ever counted by `checkForm` as missing.
    container.append(sectionHeading(OPTIONAL_SECTION_HEADINGS.comfort));
    for (const k of COMFORT_ITEMS) container.append(slider(COMFORT_LABELS[k], RATING_SLIDER, null));
    container.append(sectionHeading(OPTIONAL_SECTION_HEADINGS.demographics));
    for (const item of DEMOGRAPHIC_CHOICES) container.append(choiceGroup(item));
    container.append(
      sectionHeading(OPTIONAL_SECTION_HEADINGS.comment),
      h(
        "fieldset",
        { class: "item", "data-item": COMMENT_ITEM },
        h("legend", {}, COMMENT_QUESTION),
        h("textarea", {
          rows: 3,
          maxlength: COMMENT_MAX_CHARS,
          "aria-label": COMMENT_QUESTION,
          oninput: (e: Event) => {
            answers[COMMENT_ITEM] = (e.target as HTMLTextAreaElement).value;
            refresh();
          },
        }),
      ),
    );
  }

  const error = h("p", { class: "form-error", role: "alert" });
  (submit as HTMLButtonElement).addEventListener("click", () => {
    const r = opts.onSubmit({ ...answers });
    error.textContent = r.ok ? "" : r.error;
  });
  container.append(hint, error, submit);
  refresh();
}
