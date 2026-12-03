/**
 * The operator page UI, built to fit one narrow screen with no scrolling: a header (participant, order group, the
 * segment in words and its state), a progress strip, status chips, at most three warning lines, the clap mic
 * meter, ONE large primary button ("Next: what next does") and the other commands only when they apply (pulse
 * the phone, "can you feel this?", pause or resume, redo, abort with two taps). Notes and the full status lines
 * sit behind two toggles. It talks the operator protocol through an `OperatorPageTransport`, so it works against
 * the hub and against the second-tab channel.
 *
 * No key handlers anywhere: nothing here is operated from the keyboard during a block, and the note box is
 * disabled while a block runs (keyboard noise reaches the mic). The quick-note buttons work at any time.
 */
import { DEFAULT_CONFIG } from "../shared/config";
import type { LinkStatus } from "../shared/ports";
import type { AppStatus, OperatorCommand } from "../shared/protocols/operator";
import type { OperatorPageTransport } from "../app/session/operator-transport";
import { clear, h } from "../app/ui/dom";
import { renderStatusChips, renderStatusPanel } from "../app/ui/status-panel";
import {
  EMPTY_PROGRESS,
  deriveAlerts,
  deriveChips,
  deriveCommands,
  deriveHeadline,
  deriveProgress,
  nextCommand,
  nextWaiting,
  recordProgress,
  type ProgressChip,
  type ProgressMemory,
} from "./console-model";
import { deriveOperatorView } from "./operator-model";

/** Tap-only notes, usable while a block runs. */
const QUICK_NOTES = ["participant spoke", "belt or phone moved", "participant distracted", "equipment problem"] as const;

const PROGRESS_WORD: Record<ProgressChip["state"], string> = { done: "done", current: "current", next: "up next", stopped: "stopped", pending: "pending" };

export function mountOperator(root: HTMLElement, transport: OperatorPageTransport): () => void {
  let app: AppStatus | null = null;
  let lastStatusAt: number | null = null;
  let link: LinkStatus = { name: "hub", state: "warn", detail: "connecting" };
  let mem: ProgressMemory = EMPTY_PROGRESS;
  let abortArmed = false;
  let armTimer: ReturnType<typeof setTimeout> | null = null;
  /** Parts that only change now and then are rebuilt only when their content changes (keeps hover text steady). */
  const drawn = new Map<string, string>();
  const redraw = (key: string, sig: unknown, draw: () => void): void => {
    const s = JSON.stringify(sig);
    if (drawn.get(key) === s) return;
    drawn.set(key, s);
    draw();
  };

  const el = {
    conn: h("span", { class: "badge warn", id: "conn" }),
    participant: h("span", { class: "oc-participant", id: "participant" }),
    group: h("span", { class: "oc-group", id: "group" }),
    phase: h("span", { class: "oc-stale", id: "phase" }),
    block: h("div", { class: "oc-segment", id: "block" }),
    blockState: h("span", { class: "badge", id: "block-state" }),
    progress: h("div", { class: "oc-progress", id: "progress", "aria-label": "Progress" }),
    chips: h("div", { id: "chips" }),
    notice: h("div", { class: "oc-alerts", id: "notice", role: "status" }),
    micBar: h("span", {}),
    mic: h("div", { class: "oc-mic", id: "mic" }),
    micText: h("span", { class: "oc-mic-text", id: "mic-text" }),
    felt: h("div", { class: "oc-felt", id: "felt", hidden: true }),
    next: h("button", { class: "primary oc-next", id: "btn-next", type: "button", onclick: () => send("next") }, "Next"),
    pulse: h("button", { id: "btn-pulse", type: "button", onclick: () => send("preflight") }, "Pulse phone"),
    pause: h("button", { id: "btn-pause", type: "button", onclick: () => send(view().block.paused ? "resume" : "pause") }, "Pause"),
    redo: h("button", { id: "btn-redo", type: "button", onclick: () => send("redo") }, "Redo"),
    abort: h("button", { class: "danger", id: "btn-abort", type: "button", onclick: () => onAbort() }, "Abort"),
    noteToggle: h("button", { class: "oc-toggle", id: "btn-note-toggle", type: "button", "aria-expanded": "false", onclick: () => toggle("notes") }, "Note"),
    detailToggle: h("button", { class: "oc-toggle", id: "btn-details", type: "button", "aria-expanded": "false", onclick: () => toggle("details") }, "Details"),
    notes: h("div", { class: "oc-drawer", id: "notes", hidden: true }),
    details: h("div", { class: "oc-drawer", id: "details", hidden: true }),
    detailExtra: h("div", { class: "oc-extra" }),
    lines: h("div", { id: "lines" }),
    note: h("input", { type: "text", id: "note", placeholder: "Note for the log", "aria-label": "Note" }) as HTMLInputElement,
    noteSend: h("button", { type: "button", id: "btn-note", onclick: () => sendNote() }, "Add note"),
  };
  el.mic.append(h("span", { class: "oc-mic-label" }, "mic"), h("div", { class: "oc-meter" }, el.micBar), el.micText);

  const view = () => deriveOperatorView(app, link, performance.now(), lastStatusAt);

  function send(cmd: OperatorCommand): void {
    transport.send({ type: "operator_cmd", cmd });
  }

  function sendNote(text?: string): void {
    const t = (text ?? el.note.value).trim();
    if (!t) return;
    transport.send({ type: "operator_note", text: t });
    if (text === undefined) el.note.value = "";
  }

  function toggle(which: "notes" | "details"): void {
    const panel = which === "notes" ? el.notes : el.details;
    const button = which === "notes" ? el.noteToggle : el.detailToggle;
    panel.hidden = !panel.hidden;
    button.setAttribute("aria-expanded", String(!panel.hidden));
    if (!panel.hidden) {
      const other = which === "notes" ? el.details : el.notes;
      const otherButton = which === "notes" ? el.detailToggle : el.noteToggle;
      other.hidden = true;
      otherButton.setAttribute("aria-expanded", "false");
    }
  }

  function disarm(): void {
    abortArmed = false;
    if (armTimer !== null) clearTimeout(armTimer);
    armTimer = null;
    render();
  }

  /** Abort needs two taps: a stray touch must not end a three-minute block. */
  function onAbort(): void {
    if (!abortArmed) {
      abortArmed = true;
      armTimer = setTimeout(disarm, DEFAULT_CONFIG.session.operatorAbortArmMs);
      render();
      return;
    }
    disarm();
    send("abort");
  }

  el.felt.append(
    h("button", { type: "button", id: "btn-felt-yes", class: "primary", onclick: () => answer(true) }, "Felt it"),
    h("button", { type: "button", id: "btn-felt-no", onclick: () => answer(false) }, "Did not feel it"),
  );
  function answer(felt: boolean): void {
    const pending = view().pulsePending;
    if (pending === null) return;
    transport.send({ type: "operator_preflight_answer", preflight_id: pending, felt });
  }

  el.notes.append(
    h("div", { class: "oc-quick" }, ...QUICK_NOTES.map((n) => h("button", { type: "button", onclick: () => sendNote(n) }, n))),
    h("div", { class: "oc-note-row" }, el.note, el.noteSend),
  );
  el.details.append(el.detailExtra, el.lines);

  root.classList.add("console");
  root.append(
    h("div", { class: "oc-head" },
      h("div", { class: "oc-id" }, el.participant, el.group, el.phase, el.conn),
      h("div", { class: "oc-seg-row" }, el.block, el.blockState),
    ),
    el.progress,
    el.chips,
    el.notice,
    el.mic,
    el.felt,
    el.next,
    h("div", { class: "oc-row" }, el.pulse, el.pause, el.redo, el.abort),
    h("div", { class: "oc-row oc-toggles" }, el.noteToggle, el.detailToggle),
    h("div", { class: "oc-panels" }, el.notes, el.details),
  );

  function render(): void {
    const v = view();
    const hl = deriveHeadline(app, v, mem);
    const cmds = deriveCommands(app, v);
    const nx = nextCommand(v.lines);

    el.conn.className = `badge ${v.connection.state}`;
    el.conn.textContent = v.connection.state === "ok" ? v.connection.name : `${v.connection.name}: ${v.connection.state === "warn" ? "connecting" : "down"}`;
    el.conn.title = `${v.connection.name}: ${v.connection.detail}`;
    el.participant.textContent = hl.participant;
    el.group.textContent = hl.group ?? "";
    el.group.hidden = hl.group === null;
    el.group.title = hl.groupSource === "rule" ? "order group by the participant number rule" : "order group read from the segments the app named";
    el.phase.textContent = v.stale ? "status stale" : "";
    el.phase.hidden = !v.stale;
    el.block.textContent = hl.segment;
    el.blockState.textContent = hl.state;
    el.blockState.className = `badge ${hl.stateKind}`;
    el.blockState.hidden = hl.state === "";

    redraw("progress", deriveProgress(app, mem), () => {
      clear(el.progress);
      for (const c of deriveProgress(app, mem)) {
        el.progress.append(
          h("span", { class: `oc-step step-${c.state}`, "data-segment": c.id, title: `${c.id}: ${PROGRESS_WORD[c.state]}${c.attempts > 1 ? `, attempt ${c.attempts}` : ""}` }, c.id.replace("_", " "), c.attempts > 1 ? h("sup", {}, `×${c.attempts}`) : null),
        );
      }
    });
    redraw("chips", deriveChips(v.lines), () => renderStatusChips(el.chips, deriveChips(v.lines)));
    const alerts = deriveAlerts(app, v);
    redraw("alerts", alerts, () => {
      clear(el.notice);
      for (const l of alerts.lines) {
        el.notice.append(h("div", { class: `oc-alert status-${l.state}`, title: `${l.name}: ${l.detail}` }, h("b", {}, l.name), ` ${l.detail}`));
      }
      if (alerts.more > 0) el.notice.append(h("div", { class: "oc-more" }, `+${alerts.more} more: see Details`));
    });
    el.notice.hidden = alerts.lines.length === 0;

    const peak = app?.mic ?? null;
    el.micBar.style.width = `${Math.round((v.mic?.peak ?? 0) * 100)}%`;
    el.mic.classList.toggle("clip", v.mic?.clipping ?? false);
    el.micText.textContent = peak ? `${peak.peak_dbfs.toFixed(0)} dBFS${peak.clipping ? " CLIP" : ""}` : "no level";

    el.felt.hidden = !cmds.felt;
    el.next.hidden = !cmds.next;
    (el.next as HTMLButtonElement).disabled = !cmds.nextEnabled;
    const waiting = nextWaiting(v.lines);
    el.next.textContent = waiting !== null ? `${waiting.charAt(0).toUpperCase()}${waiting.slice(1)}` : nx.label;
    el.next.title = el.next.textContent;
    el.next.classList.toggle("blocked", nx.blocked);
    el.next.classList.toggle("waiting", waiting !== null);
    el.pulse.hidden = !cmds.pulse;
    (el.pulse as HTMLButtonElement).disabled = !v.connected || v.block.running;
    el.pause.hidden = cmds.pause === null;
    el.pause.textContent = cmds.pause === "resume" ? "Resume" : v.block.running ? "Pause (ends block)" : "Pause";
    el.redo.hidden = !cmds.redo;
    el.abort.hidden = cmds.abort === null;
    el.abort.textContent = abortArmed ? "Tap again to abort" : (cmds.abort ?? "Abort");
    el.abort.classList.toggle("armed", abortArmed);

    (el.note as HTMLInputElement).disabled = v.block.running;
    (el.note as HTMLInputElement).placeholder = v.block.running ? "Typing is off while a block runs: use the quick notes" : "Note for the log";
    (el.noteSend as HTMLButtonElement).disabled = v.block.running;

    redraw("details", { lines: v.lines, phone: v.phone.label, mic: v.mic?.text ?? null, phase: v.phase, conn: v.connection }, () => {
      clear(el.detailExtra);
      el.detailExtra.append(
        h("div", {}, `phase: ${v.phase} · phone: ${v.phone.label}`),
        h("div", {}, `mic: ${v.mic ? v.mic.text : "no level yet"}`),
        h("div", {}, `${v.connection.name}: ${v.connection.detail}`),
      );
      renderStatusPanel(el.lines, v.lines);
    });
  }

  const offStatus = transport.onStatus((a) => {
    app = a;
    if (a) mem = recordProgress(mem, a);
    lastStatusAt = performance.now();
    render();
  });
  const offLink = transport.onLink((l) => {
    link = l;
    render();
  });
  const tick = setInterval(render, DEFAULT_CONFIG.session.operatorRefreshMs); // keeps the stale warning honest when nothing arrives
  render();
  return () => {
    offStatus();
    offLink();
    clearInterval(tick);
    clear(root);
  };
}
