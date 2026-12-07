/**
 * URL flags of the app and the operator page. A flag swaps a link without touching code:
 *
 *   ?fake=haptic,head       fake those links, real for the rest
 *   ?fake=all               fake every device link (logger, audio, haptic, game, head)
 *   ?operator=hub|tab|off   how the app reaches an operator page (default: hub with the real logger, tab with a fake one)
 *   ?short=1                short blocks for a demo (12 s blocks), recorded in session.json like any config
 *   ?forms=combined         questionnaires after the two combined blocks only (the original plan, the original nine items),
 *                           recorded in session.json as `questionnaire.afterEveryBlock` false. Default: a form after every block B1 to B5
 *   ?dock=1                 the operator panel as a collapsible bar inside this page, for one-computer use. Off by default:
 *                           the panel shows the clap microphone level, which a participant must never see
 *
 * Names accepted for a link: logger, audio (mic), haptic (phone), game, head (webcam, camera), all.
 */
import { createConfig, DEFAULT_CONFIG, type Config } from "../../shared/config";
import { PORT_KEYS, type PortKey } from "./status";

export type OperatorRoute = "hub" | "tab" | "off";

export interface Flags {
  fake: ReadonlySet<PortKey>;
  operator: OperatorRoute | "auto";
  short: boolean;
  /** `?forms=combined`: only the combined blocks get a questionnaire (config `questionnaire.afterEveryBlock` false). */
  formsCombinedOnly: boolean;
  /** Show the operator panel inside this page (`?dock=1`). */
  dock: boolean;
  /** Anything in the URL the app did not understand, for the status screen. */
  notes: string[];
}

const ALIASES: Record<string, PortKey | "all"> = {
  logger: "logger",
  audio: "audio",
  mic: "audio",
  haptic: "haptic",
  phone: "haptic",
  game: "game",
  head: "head",
  webcam: "head",
  camera: "head",
  all: "all",
};

/** The links that can be faked in a browser. The clock is always the real one. */
export const FAKEABLE: readonly PortKey[] = PORT_KEYS.filter((k) => k !== "clock");

export function parseFlags(search: string): Flags {
  const params = new URLSearchParams(search);
  const notes: string[] = [];
  const fake = new Set<PortKey>();
  for (const raw of (params.get("fake") ?? "").split(",").map((s) => s.trim().toLowerCase()).filter(Boolean)) {
    const hit = ALIASES[raw];
    if (hit === "all") FAKEABLE.forEach((k) => fake.add(k));
    else if (hit) fake.add(hit);
    else if (raw === "clock") notes.push("?fake=clock ignored: the clock is always real in the browser (use the dry run for virtual time)");
    else notes.push(`?fake=${raw} ignored: unknown link (known: logger, audio, haptic, game, head, all)`);
  }
  const op = params.get("operator");
  let operator: Flags["operator"] = "auto";
  if (op === "hub" || op === "tab" || op === "off") operator = op;
  else if (op !== null) notes.push(`?operator=${op} ignored (use hub, tab or off)`);
  const formsParam = params.get("forms");
  if (formsParam !== null && formsParam !== "combined") notes.push(`?forms=${formsParam} ignored (use combined)`);
  const dockParam = params.get("dock");
  if (dockParam !== null && dockParam !== "1") notes.push(`?dock=${dockParam} ignored (use 1)`);
  return { fake, operator, short: params.get("short") === "1", formsCombinedOnly: formsParam === "combined", dock: dockParam === "1", notes };
}

/** Demo timing for `?short=1`. Not a study value: the whole config is written to session.json, so it is on record. */
const SHORT_TIMING = { blockLengthMs: 12_000, practiceLengthMs: 6000, cueOnlyBeats: 8 } as const;

export function configFor(flags: Flags): Config {
  if (!flags.short && !flags.formsCombinedOnly) return DEFAULT_CONFIG;
  return createConfig({ ...(flags.short ? { timing: { ...SHORT_TIMING } } : {}), ...(flags.formsCombinedOnly ? { questionnaire: { afterEveryBlock: false } } : {}) });
}

/**
 * Where the operator bar inside the participant page loads the operator panel from, or null for no bar. It is the
 * ordinary operator page in an iframe, so it uses the same route a separate window would (the hub, or the
 * second-tab channel when the logger is fake) and there is no second copy of the operator code.
 */
export function operatorDockUrl(flags: Flags): string | null {
  if (!flags.dock) return null;
  const route = operatorRoute(flags);
  if (route === "off") return null;
  return route === "tab" ? "/operator.html?via=tab" : "/operator.html";
}

/** Resolve `auto`: with a fake logger there is no hub to relay through, so use the second-tab channel. */
export function operatorRoute(flags: Flags): OperatorRoute {
  if (flags.operator !== "auto") return flags.operator;
  return flags.fake.has("logger") ? "tab" : "hub";
}
