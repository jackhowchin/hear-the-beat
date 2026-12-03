/**
 * Static line icons for the participant screens, so it is obvious what to do at a glance. The text always stays the
 * primary signifier: every icon is hidden from screen readers and sits beside a sentence that says the same thing.
 *
 * Rules (checked in `icons.test.ts`):
 *  - completely static: no animation, transition, pulse or blink, so an icon can never act as a rhythm cue;
 *  - monochrome in the current text colour, about the size of the line it sits beside;
 *  - the same icons in the sound and the vibration conditions: which icons a round line gets depends on the line
 *    only, never on the modality, so they cannot favour one cue;
 *  - no text inside, so no digit can be drawn on a round screen.
 */
import type { BlockSpec } from "../../shared/blocks";
import { TEXT } from "./texts";

export const ICON_NAMES = ["clap", "head", "headphones", "phone"] as const;
export type IconName = (typeof ICON_NAMES)[number];

/** Shapes on a 24 by 24 grid, stroked in the current colour. */
const SHAPES: Record<IconName, string> = {
  clap:
    '<rect x="3.4" y="8.5" width="6.2" height="13" rx="3.1" transform="rotate(18 6.5 15)"/>' +
    '<rect x="14.4" y="8.5" width="6.2" height="13" rx="3.1" transform="rotate(-18 17.5 15)"/>' +
    '<path d="M12 1.5v2.6M6.2 3.4l1.6 2.2M17.8 3.4l-1.6 2.2"/>',
  head:
    '<circle cx="12" cy="11" r="3.4"/>' +
    '<path d="M6.6 22c0-3 2.4-5.4 5.4-5.4s5.4 2.4 5.4 5.4"/>' +
    '<path d="M7 4.6C4.6 5.4 3.2 7.4 3.2 10M1.7 8.6 3.2 10.6 5 9"/>' +
    '<path d="M17 4.6c2.4.8 3.8 2.8 3.8 5.4M22.3 8.6 20.8 10.6 19 9"/>',
  headphones:
    '<path d="M4 16v-4a8 8 0 0 1 16 0v4"/>' +
    '<rect x="2.8" y="14" width="4.4" height="7" rx="1.8"/>' +
    '<rect x="16.8" y="14" width="4.4" height="7" rx="1.8"/>',
  phone: '<rect x="6.5" y="1.8" width="11" height="20.4" rx="2.4"/><path d="M10.5 18.6h3"/>',
};

/** The icon as one `<svg>` string. Static markup built here, never from user input. */
export function iconMarkup(name: IconName): string {
  return (
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" width="1em" height="1em" aria-hidden="true" focusable="false" ' +
    'fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">' +
    SHAPES[name] +
    "</svg>"
  );
}

/** A span holding one icon, for the participant screens. */
export function iconElement(name: IconName): HTMLElement {
  const span = document.createElement("span");
  span.className = "icon";
  span.setAttribute("aria-hidden", "true");
  span.dataset.icon = name;
  span.innerHTML = iconMarkup(name);
  return span;
}

/** A row of icons, or null when there are none. */
export function iconRow(names: readonly IconName[], cls: string): HTMLElement | null {
  if (names.length === 0) return null;
  const row = document.createElement("span");
  row.className = cls;
  row.setAttribute("aria-hidden", "true");
  for (const n of names) row.append(iconElement(n));
  return row;
}

/** Icons for an in-round line. A function of the line alone, so both conditions get the same ones. */
export function promptIcons(line: string | null): IconName[] {
  switch (line) {
    case TEXT.clapOnce:
    case TEXT.clapAlong:
      return ["clap"];
    case TEXT.clapAlongAndPlay:
      return ["clap", "head"];
    case TEXT.playGame:
      return ["head"];
    default:
      return [];
  }
}

/** Icons for what comes next on a break screen: the cue first, then what to do. */
export function segmentIcons(spec: BlockSpec): IconName[] {
  const cue: IconName[] = spec.modality === "aud" ? ["headphones"] : spec.modality === "hap" ? ["phone"] : spec.modality === "both" ? ["headphones", "phone"] : [];
  if (spec.kind === "cue_only" || spec.kind === "calibration") return cue;
  const out: IconName[] = [...cue];
  if (spec.hasClaps) out.push("clap");
  if (spec.hasGame) out.push("head");
  return out;
}
