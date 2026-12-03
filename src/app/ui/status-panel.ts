/** One line per link: a coloured dot, the name and the reason. Used on the setup screen and on the operator page. */
import type { LinkStatus } from "../../shared/ports";
import { clear, h } from "./dom";

const STATE_WORD = { ok: "OK", warn: "CHECK", fail: "PROBLEM" } as const;

export function renderStatusPanel(container: HTMLElement, lines: readonly LinkStatus[]): void {
  clear(container);
  container.classList.add("status-panel");
  for (const l of lines) {
    container.append(
      h(
        "div",
        { class: `status-line status-${l.state}`, "data-link": l.name },
        h("span", { class: "dot", "aria-hidden": "true" }),
        h("span", { class: "status-name" }, l.name),
        h("span", { class: "status-state" }, STATE_WORD[l.state]),
        h("span", { class: "status-detail" }, l.detail),
      ),
    );
  }
}

/** One chip of the compact operator console: a dot and a short label, plus the detail text when it is not ok. */
export interface StatusChip {
  key: string;
  label: string;
  state: LinkStatus["state"];
  detail: string;
}

/**
 * Compact form of the status panel for a narrow operator bar. An ok chip is a dot and a label only. A warn or fail
 * chip is highlighted and shows its detail inline (cut to one line, the full text on hover).
 */
export function renderStatusChips(container: HTMLElement, chips: readonly StatusChip[]): void {
  clear(container);
  container.classList.add("status-chips");
  for (const c of chips) {
    const showDetail = c.state !== "ok";
    container.append(
      h(
        "div",
        { class: `status-chip status-${c.state}`, "data-chip": c.key, title: `${c.label}: ${c.detail}` },
        h("span", { class: "dot", "aria-hidden": "true" }),
        h("span", { class: "chip-label" }, c.label),
        showDetail ? h("span", { class: "chip-detail" }, c.detail) : null,
      ),
    );
  }
}
