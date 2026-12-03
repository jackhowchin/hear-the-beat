/**
 * The operator bar inside the participant page (`?dock=1`), for running everything from one window on one
 * computer. It is the ordinary operator page in an iframe, so it talks to the app by the same route a separate
 * window would use and shares no state with the participant screens. The participant area shrinks to make room
 * (`body.dock-open`), and the button on the bar collapses it to a small tab.
 *
 * While a segment runs the bar is hidden completely, so the participant sees only the task. The operator's way
 * back in during a segment (an abort) is an invisible button in the top right corner; the bar then overlays the
 * page without resizing it, and goes away again when the segment ends.
 *
 * Off by default: the operator panel shows the clap microphone level, which a participant must never see.
 */
import { h } from "./dom";

export type DockMode = "open" | "collapsed" | "hidden";

export function dockMode(s: { blockRunning: boolean; peek: boolean; open: boolean }): DockMode {
  if (s.blockRunning && !s.peek) return "hidden";
  return s.open ? "open" : "collapsed";
}

export interface OperatorDock {
  /** Tell the bar whether a segment is running (the conductor's snapshot has a flow). */
  setBlockRunning(running: boolean): void;
  dispose(): void;
}

export function mountOperatorDock(url: string): OperatorDock {
  const state = { blockRunning: false, peek: false, open: true };

  const frame = h("iframe", { class: "dock-frame", src: url, title: "Operator" });
  const toggle = h("button", {
    class: "dock-toggle",
    type: "button",
    onclick: () => {
      if (state.blockRunning) state.peek = false;
      else state.open = !state.open;
      render();
    },
  }, "Hide operator");
  const dock = h("aside", { class: "operator-dock", "aria-label": "Operator" }, toggle, frame);
  const corner = h("button", {
    class: "dock-corner",
    type: "button",
    tabindex: -1,
    "aria-label": "Operator",
    onclick: () => {
      state.peek = true;
      state.open = true;
      render();
    },
  });

  function render(): void {
    const mode = dockMode(state);
    dock.classList.toggle("collapsed", mode === "collapsed");
    dock.classList.toggle("away", mode === "hidden");
    corner.hidden = mode !== "hidden";
    // During a segment the bar overlays the page instead of resizing it, so the participant's view never changes.
    document.body.classList.toggle("dock-open", mode === "open" && !state.blockRunning);
    toggle.textContent = mode === "collapsed" ? "Show operator" : "Hide operator";
  }

  document.body.append(dock, corner);
  render();
  return {
    setBlockRunning(running: boolean): void {
      state.blockRunning = running;
      if (!running) state.peek = false;
      render();
    },
    dispose(): void {
      dock.remove();
      corner.remove();
      document.body.classList.remove("dock-open");
    },
  };
}
