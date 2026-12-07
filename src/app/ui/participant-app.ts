/**
 * The participant screens: plain, large, calm. One overlay over the game stage. The stage shows only during a
 * game segment; every other screen covers it with the same background, so a clap-alone round is a neutral, static
 * screen with nothing to react to. No mic level, no clap feedback, no link status during a segment.
 */
import type { SessionConductor, LoginRequest } from "../session/conductor";
import { derivedOrderGroup } from "../../shared/plan";
import { BLOCK_IDS, PRACTICE_IDS, type SegmentId } from "../../shared/ids";
import { clear, h } from "./dom";
import { renderForm } from "./form-view";
import { iconRow, promptIcons } from "./icons";
import { screenFor, screenKey, type Screen } from "./screens";
import { renderStatusPanel } from "./status-panel";
import { TEXT } from "./texts";

export interface ParticipantAppOptions {
  overlay: HTMLElement;
  stage: HTMLElement;
  conductor: SessionConductor;
  /** Notes from the composition root (unknown flags and so on), shown on the setup screens only. */
  notes: readonly string[];
}

export function mountParticipant(opts: ParticipantAppOptions): () => void {
  const { overlay, stage, conductor } = opts;
  let key = "";
  let body: HTMLElement | null = null;
  let loginBusy = false;

  let ticker: ReturnType<typeof setInterval> | null = null;

  /** The in-round line, with the icons its wording calls for beside it (a function of the line alone, so the same in both conditions). */
  const promptEl = (text: string): HTMLElement =>
    h("div", { class: "round-prompt", "aria-live": "polite", "data-line": text }, iconRow(promptIcons(text), "icons"), h("span", { class: "prompt-text" }, text));

  function renderLogin(sc: Extract<Screen, { kind: "login" }>): HTMLElement {
    const id = h("input", { id: "participant-id", type: "text", inputmode: "text", autocomplete: "off", placeholder: "P07", maxlength: 3, "aria-label": "Participant id" });
    const resume = h("input", { id: "resume", type: "checkbox" });
    const resumeAt = h("select", { id: "resume-at", "aria-label": "Resume at" }, h("option", { value: "" }, "first block not completed"), ...[...PRACTICE_IDS, ...BLOCK_IDS].map((s) => h("option", { value: s }, s)));
    const force = h("input", { id: "force-resume", type: "checkbox" });
    const calibration = h("input", { id: "include-cal", type: "checkbox" });
    const replaces = h("input", { id: "replaces", type: "number", min: 1, max: 99, placeholder: "participant number", "aria-label": "Replaces participant number" });
    const groupSel = h("select", { id: "override-group", "aria-label": "Order group" }, h("option", { value: "aud_first" }, "sound first"), h("option", { value: "hap_first" }, "vibration first"));
    const reason = h("input", { id: "override-reason", type: "text", placeholder: "reason, for the log", "aria-label": "Override reason" });
    (replaces as HTMLInputElement).addEventListener("input", () => {
      const n = Number((replaces as HTMLInputElement).value);
      if (Number.isInteger(n) && n >= 1) (groupSel as HTMLSelectElement).value = derivedOrderGroup(n);
    });
    const error = h("p", { class: "form-error", id: "login-error", role: "alert" }, sc.error ?? "");
    const start = h("button", { class: "primary", id: "login-submit", type: "submit" }, "Start");
    const form = h(
      "form",
      {
        class: "login",
        onsubmit: (e: Event) => {
          e.preventDefault();
          if (loginBusy) return;
          const req: LoginRequest = { participant_id: (id as HTMLInputElement).value.trim().toUpperCase() };
          if ((resume as HTMLInputElement).checked) {
            req.resume = true;
            const at = (resumeAt as HTMLSelectElement).value;
            if (at) req.resume_at = at as SegmentId;
            if ((force as HTMLInputElement).checked) req.force_resume = true;
          }
          if ((calibration as HTMLInputElement).checked) req.include_calibration = true;
          const inherits = Number((replaces as HTMLInputElement).value);
          if ((replaces as HTMLInputElement).value.trim() !== "") {
            req.override = { inherits_from_participant_no: inherits, order_group: (groupSel as HTMLSelectElement).value as "aud_first" | "hap_first", reason: (reason as HTMLInputElement).value };
          }
          loginBusy = true;
          (start as HTMLButtonElement).disabled = true;
          // The click is the user gesture the audio context needs: login starts it synchronously.
          void conductor.login(req).then((r) => {
            loginBusy = false;
            (start as HTMLButtonElement).disabled = false;
            if (!r.ok) error.textContent = r.error;
          });
        },
      },
      h("label", { for: "participant-id" }, "Participant id"),
      id,
      h("details", {}, h("summary", {}, "Resume, calibration or replacement"),
        h("label", { class: "inline" }, resume, " Resume an unfinished session at ", resumeAt),
        h("label", { class: "inline" }, force, " Force a resume past blocks that are not complete"),
        h("label", { class: "inline" }, calibration, " Run the latency calibration first (full length)"),
        h("div", { class: "override" }, h("span", {}, "This participant replaces number "), replaces, groupSel, reason),
      ),
      error,
      start,
    );
    return h("section", { class: "screen login-screen" }, h("h1", {}, TEXT.title), h("h2", {}, TEXT.loginHeading), h("p", { class: "hint" }, TEXT.loginHint), form);
  }

  function build(sc: Screen): HTMLElement {
    switch (sc.kind) {
      case "login":
        return renderLogin(sc);
      case "setup": {
        const panel = h("div", { class: "panel", "data-role": "links" });
        const el = h(
          "section",
          { class: "screen setup-screen" },
          h("h1", {}, sc.heading),
          h("p", { class: "lead", "data-role": "message" }, sc.message),
          h("ul", { class: "steps", "data-role": "steps" }),
          panel,
          h("div", { class: "notes", "data-role": "notes" }, ...opts.notes.map((n) => h("p", { class: "hint" }, n))),
        );
        return el;
      }
      case "instructions":
        return h("section", { class: "screen" }, h("h1", {}, sc.heading), ...sc.paragraphs.map((p) => h("p", { class: "lead" }, p)), h("p", { class: "hint" }, sc.foot));
      case "break":
        return h(
          "section",
          { class: "screen" },
          h("h1", {}, sc.heading),
          h("p", { class: "lead" }, sc.line),
          sc.next ? h("p", { class: "next" }, iconRow(sc.nextIcons, "icons next-icons"), h("span", {}, h("strong", {}, `${TEXT.upNext}: `), sc.next)) : null,
        );
      case "get_ready":
        return h("section", { class: "screen center" }, h("p", { class: "huge" }, sc.line));
      case "game":
      case "neutral":
        return h("section", { class: `screen ${sc.kind}`, "data-screen": sc.kind });
      case "form": {
        const holder = h("div", { class: "form" });
        renderForm(holder, {
          form: sc.form,
          blockKind: sc.blockKind,
          onSubmit: (answers) => conductor.submitForm(sc.form, answers),
        });
        return h("section", { class: "screen form-screen" }, h("h1", {}, sc.heading), holder);
      }
      case "end":
        return h("section", { class: "screen center" }, h("h1", {}, TEXT.endHeading), h("p", { class: "lead" }, sc.line));
    }
  }

  /** Update the parts of a screen that change without rebuilding it (setup progress, the sync-clap prompt). */
  function update(sc: Screen, el: HTMLElement): void {
    if (sc.kind === "setup") {
      const msg = el.querySelector('[data-role="message"]');
      if (msg) msg.textContent = sc.message;
      const steps = el.querySelector('[data-role="steps"]');
      if (steps) {
        clear(steps);
        for (const r of sc.rows) steps.append(h("li", { class: `${r.done ? "done" : ""} ${r.active ? "active" : ""}`.trim() }, `${r.done ? "Done: " : ""}${r.label}`));
      }
      const links = el.querySelector<HTMLElement>('[data-role="links"]');
      if (links) renderStatusPanel(links, sc.links);
    }
    if (sc.kind === "get_ready") {
      const line = el.querySelector(".huge");
      if (line && line.textContent !== sc.line) line.textContent = sc.line;
    }
    if (sc.kind === "game" || sc.kind === "neutral") {
      const has = el.querySelector<HTMLElement>(".round-prompt");
      if (sc.prompt && !has) el.append(promptEl(sc.prompt));
      else if (sc.prompt && has && has.dataset.line !== sc.prompt) has.replaceWith(promptEl(sc.prompt));
      else if (!sc.prompt && has) has.remove();
    }
  }

  function render(): void {
    const sc = screenFor(conductor.snapshot());
    const k = screenKey(sc);
    if (k !== key || !body) {
      key = k;
      clear(overlay);
      body = build(sc);
      overlay.append(body);
      overlay.dataset.screen = sc.kind;
      overlay.classList.toggle("transparent", sc.kind === "game");
      stage.style.visibility = sc.kind === "game" ? "visible" : "hidden";
      if (sc.kind === "login") (body.querySelector("#participant-id") as HTMLInputElement | null)?.focus();
    }
    update(sc, body);
    // The countdown digits and the round's lines change with time, not only with state: re-read the clock while they are up.
    const timed = sc.kind === "get_ready" || sc.kind === "game" || sc.kind === "neutral";
    if (timed && ticker === null) ticker = setInterval(render, conductor.snapshot().cfg.session.promptRefreshMs);
    else if (!timed && ticker !== null) {
      clearInterval(ticker);
      ticker = null;
    }
  }

  const off = conductor.subscribe(render);
  render();
  return () => {
    off();
    if (ticker !== null) clearInterval(ticker);
    ticker = null;
  };
}
