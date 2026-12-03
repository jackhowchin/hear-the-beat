/**
 * Participant app entry. Builds the six ports from the URL flags (`compose.ts`), hands them to the session
 * conductor, and mounts the participant screens. This file only wires: the rules are in the state machine,
 * the order of a block is in `block-flow.ts`, and which link is real or fake is decided by the flags.
 */
import "./ui/styles.css";
import { SessionConductor } from "./session/conductor";
import { composePorts } from "./session/compose";
import { mountParticipant } from "./ui/participant-app";
import { mountOperatorDock } from "./ui/operator-dock";
import { operatorDockUrl, parseFlags } from "./session/flags";
import { h, clear } from "./ui/dom";

async function boot(): Promise<void> {
  const overlay = document.getElementById("overlay") as HTMLElement;
  const stage = document.getElementById("stage") as HTMLElement;
  overlay.append(h("section", { class: "screen center" }, h("p", { class: "lead" }, "Starting")));
  try {
    const composition = await composePorts({ location, stage, keyTarget: document });
    const conductor = new SessionConductor({
      ports: composition.ports,
      sources: composition.sources,
      cfg: composition.cfg,
      operator: composition.operator ?? undefined,
      afterLogin: composition.afterLogin,
      // A hidden tab has its timers throttled by the browser, which would put a block's timing off: say so, and block the start.
      extraLinks: () => [
        document.visibilityState === "visible"
          ? { name: "tab", state: "ok", detail: "visible and in front" }
          : { name: "tab", state: "fail", detail: "this tab is hidden, so the browser slows its timers: bring the participant tab to the front" },
      ],
      wireHeadToGame: composition.wireHeadToGame,
      env: {
        userAgent: navigator.userAgent,
        gitHash: (import.meta.env.VITE_GIT_HASH as string | undefined) ?? null,
        laptop: navigator.platform || null,
        pageLoadIso: new Date().toISOString(),
      },
    });
    clear(overlay);
    mountParticipant({ overlay, stage, conductor, notes: composition.notes });
    conductor.startPublishing();
    // One-computer use: the operator panel as a bar inside this page, so there is no second window to hide this one.
    const dockUrl = operatorDockUrl(parseFlags(location.search));
    if (dockUrl) {
      const dock = mountOperatorDock(dockUrl);
      // Hidden while any segment runs: the participant sees only the task.
      const sync = () => dock.setBlockRunning(conductor.snapshot().flow !== null);
      conductor.subscribe(sync);
      sync();
    }
    document.addEventListener("visibilitychange", () => conductor.refresh());
    window.addEventListener("beforeunload", () => conductor.dispose());
  } catch (e) {
    clear(overlay);
    overlay.append(h("section", { class: "screen" }, h("h1", {}, "The app could not start"), h("p", { class: "form-error" }, e instanceof Error ? e.message : String(e))));
  }
}

void boot();
