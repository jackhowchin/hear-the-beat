/**
 * Which screen the participant sees, as a pure function of the conductor's snapshot. Nothing here reads a
 * port, a clock or the DOM, so the rules are tested without a browser. The rules that matter:
 *  - a clap-alone screen is neutral: same background as the game, no obstacles, no rhythm cue and no clap feedback
 *    of any kind, and the mic level never reaches this side;
 *  - the text on screen is one short line at a time (`round-prompts.ts`): the silent "Starting in 3, 2, 1" before
 *    T0, then "listen", then "now clap along", then a clean screen. Nothing during a round contains a digit;
 *  - the link status panel shows during setup and preflight only, never during a segment.
 */
import type { BlockFormKind } from "../../shared/forms";
import type { SegmentId } from "../../shared/ids";
import type { LinkStatus } from "../../shared/ports";
import type { ConductorSnapshot } from "../session/conductor";
import type { SetupStepId } from "../session/agenda";
import { segmentIcons, type IconName } from "./icons";
import { countdownLine, roundPrompt } from "./round-prompts";
import { TEXT, describeSegment } from "./texts";

export interface SetupRow {
  id: SetupStepId;
  label: string;
  done: boolean;
  active: boolean;
}

export type Screen =
  | { kind: "login"; error: string | null }
  | { kind: "setup"; heading: string; message: string; rows: SetupRow[]; links: LinkStatus[] }
  | { kind: "instructions"; heading: string; paragraphs: readonly string[]; foot: string }
  | { kind: "break"; heading: string; line: string; next: string | null; nextIcons: readonly IconName[] }
  | { kind: "get_ready"; line: string }
  | { kind: "game"; prompt: string | null }
  | { kind: "neutral"; prompt: string | null }
  | { kind: "form"; form: "post_block" | "end"; after: SegmentId | null; blockKind: BlockFormKind | null; heading: string }
  | { kind: "end"; line: string };

const breakScreen = (heading: string, line: string, next: string | null = null, nextIcons: readonly IconName[] = []): Extract<Screen, { kind: "break" }> => ({ kind: "break", heading, line, next, nextIcons });

const SETUP_LABELS: Record<SetupStepId, string> = {
  head_neutral: "Head position",
  vibration: "Phone vibration",
  CAL: "Latency calibration",
  CO_aud: "Sound check (sit still)",
  CO_hap: "Vibration check (sit still)",
};

export function screenFor(s: ConductorSnapshot): Screen {
  switch (s.state) {
    case "login":
      return { kind: "login", error: s.loginError };
    case "setup":
    case "preflight": {
      const rows: SetupRow[] = s.setup.required.map((id) => ({ id, label: SETUP_LABELS[id], done: s.setup.done.includes(id), active: s.setup.nextStep === id }));
      const message = s.state === "preflight" ? TEXT.settingUp : s.busy === "head_neutral" ? TEXT.headCalibration : TEXT.setupWait;
      return { kind: "setup", heading: TEXT.setupHeading, message, rows: s.state === "preflight" ? rows.map((r) => ({ ...r, active: false })) : rows, links: s.links };
    }
    case "instructions":
      return { kind: "instructions", heading: TEXT.instructionsHeading, paragraphs: TEXT.instructions, foot: TEXT.instructionsFoot };
    case "break": {
      const spec = s.upcoming ?? (s.lastEnded && !s.lastEnded.completed ? s.lastEnded.spec : null);
      return breakScreen(TEXT.breakHeading, TEXT.breakLine, spec ? describeSegment(spec) : null, spec ? segmentIcons(spec) : []);
    }
    case "block_running": {
      const cur = s.current;
      if (!cur) return breakScreen(TEXT.breakHeading, TEXT.breakLine);
      if (cur.aborting) return breakScreen(TEXT.pausedHeading, TEXT.pausedLine);
      const f = s.flow;
      // A cue-only or calibration segment: the participant sits still, so the line says that instead of a countdown.
      const still = cur.spec.kind === "cue_only" || cur.spec.kind === "calibration";
      if (!f || f.state === "ready" || f.state === "countdown") {
        return { kind: "get_ready", line: countdownLine({ still, msToT0: f && f.t0 !== null ? f.t0 - s.now : null, cfg: s.cfg }) };
      }
      if (f.state === "aborted" || f.state === "ended") return breakScreen(TEXT.pausedHeading, TEXT.pausedLine);
      const prompt = roundPrompt({ spec: cur.spec, elapsedMs: f.t0 === null ? 0 : s.now - f.t0, syncClap: f.syncClap, cfg: s.cfg });
      return cur.spec.hasGame ? { kind: "game", prompt } : { kind: "neutral", prompt };
    }
    case "post_block_form":
    case "end_form":
      return s.form
        ? { kind: "form", form: s.form.kind, after: s.form.after, blockKind: s.form.blockKind, heading: s.form.kind === "end" ? TEXT.formHeadingEnd : TEXT.formHeadingPostBlock }
        : breakScreen(TEXT.breakHeading, TEXT.breakLine);
    case "done":
      return { kind: "end", line: s.endedAs === "aborted" ? TEXT.endAborted : TEXT.endLine };
  }
}

/** A stable key: the DOM is rebuilt only when it changes, so a half-filled form is never wiped by a status update. */
export function screenKey(sc: Screen): string {
  switch (sc.kind) {
    case "form":
      return `form:${sc.form}:${sc.after ?? "-"}`;
    case "game":
    case "neutral":
      return sc.kind;
    default:
      return sc.kind;
  }
}
