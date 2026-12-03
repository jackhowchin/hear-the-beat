/**
 * The dry run: a scripted participant session through the real conductor against a rig of fakes in virtual
 * time. It plays the operator (next, answer the vibration check, redo, pause) and the participant (forms), and
 * returns everything the logger would have written, so tests and the folder writer can check it.
 *
 * It is dev tooling: it imports the fakes and is never loaded by the app.
 */
import { FORM_ITEMS } from "../../shared/forms";
import type { SegmentId } from "../../shared/ids";
import type { Ports } from "../../shared/ports";
import { SessionConductor, type ConductorSnapshot, type LoginRequest } from "./conductor";
import type { LinkSources } from "./status";
import { driveUntil, makeFakeRig, tick, type FakeRig, type RigOptions } from "./test-rig";

export const FAKE_SOURCES: LinkSources = {
  clock: { kind: "fake", why: "dry run" },
  logger: { kind: "fake", why: "dry run" },
  audio: { kind: "fake", why: "dry run" },
  haptic: { kind: "fake", why: "dry run" },
  game: { kind: "fake", why: "dry run" },
  head: { kind: "fake", why: "dry run" },
};

export interface DryRunOptions extends RigOptions {
  participantNo?: number;
  login?: Partial<LoginRequest>;
  /** Called on every step of the autopilot, before it acts. Return true to say "I handled this step". */
  hook?: (ctx: { conductor: SessionConductor; rig: FakeRig; snap: ConductorSnapshot }) => boolean | Promise<boolean>;
  /** Stop when this predicate is true instead of at `done`. */
  until?: (snap: ConductorSnapshot) => boolean;
  stepMs?: number;
}

export interface DryRunResult {
  rig: FakeRig;
  conductor: SessionConductor;
  /** Segments started, in order, as `B2#1`. */
  started: string[];
}

export const answersFor = (form: "post_block" | "end"): Record<string, number | string> =>
  form === "end"
    ? { preferred_modality: "hap", preference_reason: "the vibration was easier to follow while playing" }
    : Object.fromEntries(FORM_ITEMS.post_block.map((k, i) => [k, k.startsWith("rating_") ? 3 + (i % 3) : 20 + i * 5]));

export function userAgent(): string {
  return "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/146.0.0.0 Safari/537.36";
}

export async function startDryRun(opts: DryRunOptions = {}): Promise<{ rig: FakeRig; conductor: SessionConductor }> {
  const rig = await makeFakeRig(opts);
  const conductor = new SessionConductor({
    ports: rig.ports as Ports,
    sources: FAKE_SOURCES,
    cfg: rig.cfg,
    env: { userAgent: userAgent(), gitHash: null, laptop: "dry-run laptop", pageLoadIso: "2026-12-09T13:00:00.000Z" },
    stamp: () => "2026-12-09T13-02",
    iso: () => "2026-12-09T13:02:00.000Z",
    afterLogin: () => rig.haptic.connect(),
    wireHeadToGame: true,
  });
  return { rig, conductor };
}

/** Play the operator and the participant until the session is done (or `until` holds). */
export async function autopilot(rig: FakeRig, conductor: SessionConductor, opts: DryRunOptions = {}): Promise<string[]> {
  const stepMs = opts.stepMs ?? 250;
  const started: string[] = [];
  let lastKey = "";
  for (let guard = 0; guard < 5000; guard++) {
    const snap = conductor.snapshot();
    if (snap.state === "done" || opts.until?.(snap)) return started;
    if (opts.hook && (await opts.hook({ conductor, rig, snap }))) {
      await tick();
      continue;
    }
    if (snap.current) {
      const key = `${snap.current.spec.id}#${snap.current.attempt}`;
      if (key !== lastKey) {
        started.push(key);
        lastKey = key;
      }
    }
    if (snap.busy || snap.state === "block_running") {
      rig.clock.advance(stepMs);
      await tick();
      continue;
    }
    if (snap.form) {
      const r = conductor.submitForm(snap.form.kind, answersFor(snap.form.kind));
      if (!r.ok) throw new Error(`form refused: ${r.error}`);
      await tick();
      continue;
    }
    const pulse = conductor.pendingPulseId();
    if (pulse !== null) {
      conductor.handleOperator({ type: "operator_preflight_answer", preflight_id: pulse, felt: true });
      await tick();
      continue;
    }
    const r = conductor.command("next");
    if (r.rejected) throw new Error(`next refused in ${snap.state}: ${r.rejected}`);
    await tick();
  }
  throw new Error("the dry run did not finish");
}

/** Log in P07 (or the given number) and run the whole session. */
export async function runDryRun(opts: DryRunOptions = {}): Promise<DryRunResult> {
  const { rig, conductor } = await startDryRun(opts);
  const no = opts.participantNo ?? 7;
  const login = await conductor.login({ participant_id: `P${String(no).padStart(2, "0")}`, ...opts.login });
  if (!login.ok) throw new Error(`login failed: ${login.error}`);
  await tick();
  const started = await autopilot(rig, conductor, opts);
  await driveUntil(rig.clock, rig.logger.flush(), 100);
  return { rig, conductor, started };
}

export const segmentList = (started: readonly string[]): SegmentId[] => started.map((s) => s.split("#")[0] as SegmentId);
