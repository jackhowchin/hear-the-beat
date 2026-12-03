/**
 * The T0 flow for one segment (a practice, measured, cue-only or calibration segment), exactly per
 * docs/contracts.md and plan section 5b:
 *
 *   0. the masking noise starts at once (`audio.startOutput`), so the output device is running before T0 exists,
 *   1. haptic segments: `syncClock` (the estimate must be fresh),
 *   1b. the output settles: the mapping is polled until it is steady (mapping-settle.ts). Chrome parks a context
 *      whose output was silent for about 30 s and its clock pauses when sound resumes, so a mapping read before
 *      that would put every frame of the block off by the pause (84 and 89 ms in session P75). A settle that
 *      times out does NOT stop the block: it proceeds with the latest mapping and the operator is warned,
 *   2. THEN `pickT0` (the session shell, and only it: master now plus `t0LeadMs`),
 *   3. `ctxT0_frame` once from the settled mapping, the beat rows built once,
 *   4. `block_start`, then audio and haptic start together; the haptic must be ready by T0 minus
 *      `haptic.minStartLeadMs` or the block is aborted, not started badly,
 *   5. the game starts with T0, the head tracker starts at T0 (game segments only),
 *   6. the marked sync clap inside the lead-in, in the first practice round only (`hasSyncClap`),
 *   7. at T0 + length the cue and game stop, the mic keeps recording for `recordTailMs`, then the WAV is closed,
 *      its length and gaps checked, and `block_end` is logged. Block meta is written at start and at the end.
 *      A loss within `audio.pcmGapToleratedMs` keeps the block, flagged (`pcm_gap_tolerated`, meta `pcm_gap_frames`).
 *
 * Time comes only from the `ClockPort`, so a whole block runs in virtual time against the fakes.
 */
import { DEFAULT_CONFIG, type Config } from "../../shared/config";
import type { BlockMeta, BlockSpec, CommandedUnit } from "../../shared/blocks";
import type { EventDraft } from "../../shared/events";
import type { Attempt } from "../../shared/ids";
import type { BlockState } from "../../shared/protocols/operator";
import type { AudioBlockEnded, AudioBlockStarted, HapticStartResult, Ports, TimerHandle } from "../../shared/ports";
import { buildBeatSchedule, expectedWavFrames } from "../../shared/schedule";
import { masterMsToCtxFrame, pickT0, type ClockMapping, type ClockSyncEstimate, type MasterMs } from "../../shared/time";
import { mappingStepMs, settledMapping, settleParams, type SettleSample } from "../audio/mapping-settle";
import { assessPcmGaps, type GapVerdict } from "../audio/pcm-gaps";
import { hasSyncClap, needsClick, needsHaptic, segmentBeatCount, segmentLengthMs } from "./agenda";

export interface FlowSnapshot {
  state: BlockState;
  /** Null until T0 is picked. */
  t0: MasterMs | null;
  lengthMs: number;
  /** The sync-clap prompt is up. */
  syncClap: boolean;
}

export interface FlowDeps {
  ports: Ports;
  cfg?: Config;
  /** Log an event through the logger (which assigns seq and run). */
  log: (draft: EventDraft) => void;
  onSnapshot?: (s: FlowSnapshot) => void;
  /**
   * Refuse a recording whose length is off by more than `validation.wavLengthToleranceMs` (the validator does the
   * same). True by default. Off only for a fake audio port, whose chunk timers drift in real time: a fake mic is
   * not a recording, so the mismatch is reported as a warning instead.
   */
  enforceWavLength?: boolean;
}

export interface FlowArgs {
  spec: BlockSpec;
  attempt: Attempt;
  seed: number | null;
}

export interface FlowResult {
  /** The segment ran to its end and its recording is whole. */
  completed: boolean;
  /** Why it did not complete (an abort reason or a failure), else null. */
  reason: string | null;
  /** True once `block_start` was logged (T0 was picked). */
  started: boolean;
  meta: BlockMeta | null;
  /** Things the operator should know even when the block completed. */
  warnings: string[];
}

export interface FlowHandle {
  done: Promise<FlowResult>;
  /** Ask the block to stop. Safe to call any time and more than once; the first reason wins. */
  abort(reason: string): void;
}

const msg = (e: unknown): string => (e instanceof Error ? e.message : String(e));

export function runSegment(deps: FlowDeps, args: FlowArgs): FlowHandle {
  const cfg = deps.cfg ?? DEFAULT_CONFIG;
  const { ports, log } = deps;
  const { clock, audio, haptic, game, head, logger } = ports;
  const { spec, attempt, seed } = args;
  const withHaptic = needsHaptic(spec);
  const withClick = needsClick(spec);
  const lengthMs = segmentLengthMs(spec, cfg);
  const nBeats = segmentBeatCount(spec, cfg);
  const unit: Exclude<CommandedUnit, "client_ms"> = withClick ? "ctx_frame" : "pattern_ms";

  let cancel: string | null = null;
  /** Set as the flow goes, so the last-resort handler knows what to stop. */
  let outputStarted = false;
  let audioAsked = false;
  let hapticAsked = false;
  let blockStartLogged = false;
  const wakers = new Set<() => void>();
  const timers = new Set<TimerHandle>();
  const warnings: string[] = [];
  let snapshot: FlowSnapshot = { state: "ready", t0: null, lengthMs, syncClap: false };

  const setSnapshot = (patch: Partial<FlowSnapshot>): void => {
    snapshot = { ...snapshot, ...patch };
    deps.onSnapshot?.(snapshot);
  };

  const abort = (reason: string): void => {
    if (cancel !== null) return;
    cancel = reason;
    for (const w of [...wakers]) w();
  };

  /** Resolves true at the target master time, false if the block was cancelled first. */
  const sleepUntil = (target: number): Promise<boolean> =>
    new Promise((resolve) => {
      if (cancel !== null) return resolve(false);
      const delay = target - clock.nowMs();
      if (delay <= 0) return resolve(true);
      let handle: TimerHandle | undefined;
      const finish = (v: boolean): void => {
        if (handle !== undefined) {
          clock.clearTimeout(handle);
          timers.delete(handle);
        }
        wakers.delete(wake);
        resolve(v);
      };
      const wake = (): void => finish(false);
      wakers.add(wake);
      handle = clock.setTimeout(() => finish(cancel === null), delay);
      timers.add(handle);
    });

  const ev = (d: EventDraft): void => log(d);
  const base = () => ({ t: clock.nowMs(), block: spec.id, attempt });

  /** Stop the noise `startOutput` began when no block recording took it over (a stop before T0). */
  const stopEarlyOutput = (): void => {
    if (!outputStarted || audioAsked) return;
    outputStarted = false;
    try {
      audio.stopOutput?.();
    } catch {
      /* the context is gone; nothing plays */
    }
  };

  interface SettleOutcome {
    settled: boolean;
    /** The settled mapping, or on a timeout the latest sample (null if the port gave none). */
    mapping: ClockMapping | null;
    waitedMs: number;
    samples: number;
    lastStepMs: number | null;
  }

  /**
   * Poll `audio.sampleMapping` every `outputSettlePollMs` until `settledMapping` accepts the last samples, or
   * `outputSettleTimeoutMs` has passed since the loop began. Null when the block was cancelled meanwhile.
   */
  const settleOutput = async (outputStartMs: number): Promise<SettleOutcome | null> => {
    const params = settleParams(cfg.audio);
    const samples: SettleSample[] = [];
    const deadline = clock.nowMs() + cfg.audio.outputSettleTimeoutMs;
    for (;;) {
      if (cancel !== null) return null;
      const m = audio.sampleMapping!();
      const at = clock.nowMs();
      if (m) samples.push({ mapping: m, takenAtMs: at });
      const n = samples.length;
      const lastStepMs = n >= 2 ? mappingStepMs(samples[n - 2]!.mapping, samples[n - 1]!.mapping) : null;
      const settled = settledMapping(samples, outputStartMs, params);
      if (settled) return { settled: true, mapping: settled, waitedMs: at - outputStartMs, samples: n, lastStepMs };
      if (at >= deadline) return { settled: false, mapping: n > 0 ? samples[n - 1]!.mapping : null, waitedMs: at - outputStartMs, samples: n, lastStepMs };
      if (!(await sleepUntil(Math.min(at + cfg.audio.outputSettlePollMs, deadline)))) return null;
    }
  };

  const run = async (): Promise<FlowResult> => {
    /* ---- before T0: nothing has been written, so a failure here is not a block_start ---- */
    const notStarted = (reason: string): FlowResult => {
      stopEarlyOutput();
      setSnapshot({ state: "aborted" });
      return { completed: false, reason, started: false, meta: null, warnings };
    };

    if (withHaptic && !haptic.isReady()) return notStarted("haptic_not_ready: the phone is not armed or its engine is not running");
    if (!audio.mapping()) return notStarted("audio_not_ready: no audio clock mapping yet (the audio port has not started)");

    // 0. The noise first, so the device is rendering (and any clock pause is over) before the mapping is read.
    const canSettle = typeof audio.startOutput === "function" && typeof audio.sampleMapping === "function";
    let outputStartMs = clock.nowMs();
    if (canSettle) {
      try {
        audio.startOutput!();
      } catch (e) {
        return notStarted(`audio_not_ready: ${msg(e)}`);
      }
      outputStarted = true;
      outputStartMs = clock.nowMs();
    }

    let estimate: ClockSyncEstimate | null = null;
    if (withHaptic) {
      try {
        estimate = await haptic.syncClock(cfg.haptic.preBlockSyncProbeCount); // 1. sync, BEFORE T0 is picked
      } catch (e) {
        return notStarted(`clock_sync_failed: ${msg(e)}`);
      }
      if (cancel !== null) return notStarted(cancel);
    }

    // 1b. Wait for a steady mapping. A timeout proceeds with the latest one, flagged: never block a session here.
    let settledFrom: ClockMapping | null = null;
    if (canSettle) {
      const r = await settleOutput(outputStartMs);
      if (r === null) return notStarted(cancel ?? "abort");
      settledFrom = r.mapping;
      ev({ ...base(), src: "sys", ev: "output_settle", d: { settled: r.settled, waited_ms: r.waitedMs, samples: r.samples, last_step_ms: r.lastStepMs } });
      if (!r.settled) {
        warnings.push(
          `output_settle: the audio clock mapping did not settle within ${cfg.audio.outputSettleTimeoutMs} ms (last step ${r.lastStepMs === null ? "unknown" : `${r.lastStepMs.toFixed(1)} ms`}); T0 was taken from the latest mapping, check MAPPING_JUMP in the validator and redo the block if it shows a step`,
        );
      }
    }
    const mapping = settledFrom ?? audio.mapping();
    if (!mapping) return notStarted("audio_not_ready: no audio clock mapping");

    /* ---- T0, the frame, the rows: once ---- */
    const t0 = pickT0(clock.nowMs(), cfg); // 2. the session shell alone picks T0
    const ctxT0 = masterMsToCtxFrame(mapping, t0); // 3. computed once, from the mapping
    const rows = nBeats > 0 ? buildBeatSchedule(cfg, { T0_master_ms: t0, ctxT0_frame: ctxT0, sampleRate: mapping.sample_rate, nBeats }, unit) : [];
    setSnapshot({ state: "countdown", t0 });
    blockStartLogged = true;

    ev({
      ...base(),
      src: "sys",
      ev: "block_start",
      d: {
        kind: spec.kind,
        modality: spec.modality,
        seed,
        T0_master_ms: t0,
        ctxT0_frame: ctxT0,
        ioi_ms: cfg.timing.beatIntervalMs,
        n_beats: rows.length,
        lead_in_beats: rows.length > 0 ? cfg.timing.leadInBeats : 0,
      },
    });

    let audioStarted: AudioBlockStarted | null = null;
    let hapticResult: HapticStartResult | null = null;
    let ended: AudioBlockEnded | null = null;
    /** Frames lost within the tolerance; null when the recording is whole (the meta key is then absent). */
    let gapFrames: number | null = null;

    const buildMeta = (completed: boolean): BlockMeta => ({
      block: spec.id,
      attempt,
      kind: spec.kind,
      modality: spec.modality,
      seed,
      T0_master_ms: t0,
      ctxT0_frame: ctxT0,
      sampleRate: audioStarted?.sampleRate ?? mapping.sample_rate,
      wav_first_sample_ctx_frame: audioStarted?.wav_first_sample_ctx_frame ?? ctxT0,
      ioi_ms: cfg.timing.beatIntervalMs,
      n_beats: rows.length,
      lead_in_beats: rows.length > 0 ? cfg.timing.leadInBeats : 0,
      block_length_ms: lengthMs,
      commanded_unit: rows.length > 0 ? unit : null,
      haptic_pre_advance_ms: withHaptic ? haptic.preAdvanceMs() : 0,
      haptic_time_scale: withHaptic ? cfg.haptic.hapticTimeScale : 1,
      haptic_start_at_client_ms: hapticResult?.start_at_client_ms ?? null,
      haptic_sync_offset_ms: hapticResult?.estimate?.client_minus_master_ms ?? estimate?.client_minus_master_ms ?? null,
      haptic_sync_rtt_ms: hapticResult?.estimate?.rtt_ms ?? estimate?.rtt_ms ?? null,
      completed,
      wav_frames: ended?.total_frames ?? null,
      ...(gapFrames !== null ? { pcm_gap_frames: gapFrames } : {}),
    });

    /** A logger call that needs the server: never wait forever on a link that is down (the data stays queued). */
    const bounded = <T>(p: Promise<T>, what: string): Promise<T> =>
      new Promise<T>((resolve, reject) => {
        const h = clock.setTimeout(() => reject(new Error(`${what} was not confirmed within ${cfg.session.loggerConfirmMs / 1000} s (it stays queued and is sent when the link returns)`)), cfg.session.loggerConfirmMs);
        p.then(
          (v) => {
            clock.clearTimeout(h);
            resolve(v);
          },
          (e: unknown) => {
            clock.clearTimeout(h);
            reject(e instanceof Error ? e : new Error(String(e)));
          },
        );
      });

    const putDoc = (doc: Parameters<typeof logger.putDoc>[0]): Promise<void> =>
      bounded(logger.putDoc(doc), `the ${doc.kind} document`).catch((e: unknown) => {
        warnings.push(`could not write ${doc.kind}: ${msg(e)}`);
      });

    const stopOutputs = (): void => {
      for (const h of timers) clock.clearTimeout(h);
      timers.clear();
      if (spec.hasGame) {
        game.stop();
        head.stop();
      }
      if (withHaptic && hapticAsked) haptic.stopBlock();
      setSnapshot({ syncClap: false });
    };

    /** Stop everything, write the abort record, close the recording. The meta goes first: the server names the WAV from it. */
    const abortBlock = async (reason: string): Promise<FlowResult> => {
      stopOutputs();
      let wavFrames: number | null = null;
      if (audioAsked) {
        try {
          ended = await audio.stopBlock();
          wavFrames = ended.total_frames;
        } catch (e) {
          warnings.push(`could not stop the recording: ${msg(e)}`);
        }
      }
      ev({ ...base(), src: "sys", ev: "block_abort", d: { reason } });
      const meta = { ...buildMeta(false), wav_frames: wavFrames };
      await putDoc({ kind: "block_meta", segment: spec.id, attempt, body: meta });
      if (audioAsked && ended) {
        try {
          await bounded(logger.endPcm({ segment: spec.id, attempt, chunk_count: ended.chunk_count, total_frames: ended.total_frames }), "the recording");
        } catch (e) {
          warnings.push(`could not close the recording: ${msg(e)}`);
        }
      }
      setSnapshot({ state: "aborted" });
      return { completed: false, reason, started: true, meta, warnings };
    };

    /* ---- 4. audio and haptic start together ---- */
    audioAsked = true;
    const audioP = audio
      .startBlock({ segment: spec.id, attempt, spec, t0_master_ms: t0, ctxT0_frame: ctxT0, beats: withClick ? rows : [], play_click: withClick })
      .then(
        (r) => ({ ok: true as const, r }),
        (e: unknown) => ({ ok: false as const, error: msg(e) }),
      );

    const hapticP: Promise<HapticStartResult | null> = withHaptic
      ? new Promise<HapticStartResult>((resolve) => {
          hapticAsked = true;
          let settled = false;
          const deadlineMs = t0 - cfg.haptic.minStartLeadMs;
          const h = clock.setTimeout(() => {
            if (settled) return;
            settled = true;
            resolve({ ok: false, start_at_client_ms: null, estimate: null, error: `the phone was not ready by T0 minus ${cfg.haptic.minStartLeadMs} ms` });
          }, Math.max(0, deadlineMs - clock.nowMs()));
          timers.add(h);
          haptic.startBlock({ segment: spec.id, attempt, t0_master_ms: t0, beats: rows }).then(
            (r) => {
              if (settled) return;
              settled = true;
              clock.clearTimeout(h);
              resolve(r);
            },
            (e: unknown) => {
              if (settled) return;
              settled = true;
              clock.clearTimeout(h);
              resolve({ ok: false, start_at_client_ms: null, estimate: null, error: msg(e) });
            },
          );
        })
      : Promise.resolve(null);

    const [a, h] = await Promise.all([audioP, hapticP]);
    hapticResult = h;
    if (!a.ok) return abortBlock(`audio_failed: ${a.error}`);
    audioStarted = a.r;
    if (h && !h.ok) return abortBlock(`haptic_not_ready: ${h.error ?? "the phone refused the pattern"}`);
    if (audioStarted.ctxT0_frame !== ctxT0) return abortBlock(`audio_anchor_mismatch: audio echoed frame ${audioStarted.ctxT0_frame}, the shell gave ${ctxT0}`);
    if (cancel !== null) return abortBlock(cancel);

    void putDoc({ kind: "block_meta", segment: spec.id, attempt, body: buildMeta(false) });
    if (rows.length > 0) void putDoc({ kind: "beats", segment: spec.id, attempt, rows });

    /* ---- 5. the game starts with T0 ---- */
    if (spec.hasGame) game.start({ segment: spec.id, attempt, seed: seed ?? cfg.game.mainSeed, t0_master_ms: t0 });

    if (!(await sleepUntil(t0))) return abortBlock(cancel ?? "abort");
    setSnapshot({ state: "running" });
    if (spec.hasGame) head.start({ segment: spec.id, attempt });

    /* ---- 6. the sync clap, inside the lead-in ---- */
    if (hasSyncClap(spec)) {
      const ioi = cfg.timing.beatIntervalMs;
      const showAt = t0 + cfg.session.syncClapAtBeats * ioi;
      const hideAt = showAt + cfg.session.syncClapPromptBeats * ioi;
      const show = clock.setTimeout(() => {
        ev({ ...base(), src: "ui", ev: "sync_clap", d: { marker: 1 } });
        setSnapshot({ syncClap: true });
      }, Math.max(0, showAt - clock.nowMs()));
      const hide = clock.setTimeout(() => setSnapshot({ syncClap: false }), Math.max(0, hideAt - clock.nowMs()));
      timers.add(show);
      timers.add(hide);
    }

    /* ---- 7. the end: cue and game at T0 + length, the mic for the tail ---- */
    if (!(await sleepUntil(t0 + lengthMs))) return abortBlock(cancel ?? "abort");
    if (spec.hasGame) {
      game.stop();
      head.stop();
    }
    if (withHaptic) haptic.stopBlock();
    setSnapshot({ syncClap: false });
    if (!(await sleepUntil(t0 + lengthMs + cfg.timing.recordTailMs))) return abortBlock(cancel ?? "abort");

    // The flags stay set until stopBlock has returned, so a throw inside it still reaches the cleanup in the catch handler.
    ended = await audio.stopBlock();
    audioAsked = false;
    outputStarted = false; // stopBlock stops the noise
    let failure: string | null = null;
    try {
      const pcm = await bounded(logger.endPcm({ segment: spec.id, attempt, chunk_count: ended.chunk_count, total_frames: ended.total_frames }), "the recording");
      if (!pcm.ok) {
        // A few lost frames (one render quantum) are kept, flagged; a missing chunk or a larger loss is a redo.
        const verdict: GapVerdict = assessPcmGaps(pcm.gaps, audioStarted.sampleRate, cfg.audio.pcmGapToleratedMs);
        const allWritten = pcm.frames_written !== undefined && pcm.frames_written === ended.total_frames;
        if (verdict.kind === "tolerated" && !allWritten) {
          failure = `pcm_gaps: ${pcm.gaps.length} small gap(s), but the server wrote ${pcm.frames_written ?? "an unknown number of"} frames of the ${ended.total_frames} sent`;
        } else if (verdict.kind === "tolerated") {
          gapFrames = verdict.missingFrames;
          ev({ ...base(), src: "sys", ev: "pcm_gap_tolerated", d: { missing_frames: verdict.missingFrames, gap_count: verdict.gapCount, tolerated_frames: verdict.toleratedFrames } });
          warnings.push(`pcm_gap_tolerated: the recording lost ${verdict.missingFrames} frames in ${verdict.gapCount} gap(s), within the ${verdict.toleratedFrames} tolerated; the block is kept and flagged`);
        } else if (verdict.kind === "failed") {
          failure = `pcm_gaps: the recording has ${pcm.gaps.length} gap(s) or a missing chunk (${verdict.why})`;
        } else {
          failure = "pcm_gaps: the server refused the recording but reported no gap";
        }
      }
    } catch (e) {
      failure = `pcm_unconfirmed: ${msg(e)}`;
    }
    const expected = expectedWavFrames(cfg, audioStarted.sampleRate, lengthMs);
    const tolerance = Math.round((cfg.validation.wavLengthToleranceMs / 1000) * audioStarted.sampleRate);
    if (failure === null && Math.abs(ended.total_frames - expected) > tolerance) {
      const text = `wav_length: ${ended.total_frames} frames recorded, ${expected} expected (tolerance ${tolerance})`;
      if (deps.enforceWavLength === false) warnings.push(`${text}; not enforced with a fake audio port`);
      else failure = text;
    }

    const completed = failure === null;
    const t = clock.nowMs();
    ev({ t, src: "sys", ev: "block_end", block: spec.id, attempt, d: { completed, duration_ms: t - t0 } });
    const meta = buildMeta(completed);
    await putDoc({ kind: "block_meta", segment: spec.id, attempt, body: meta });
    setSnapshot({ state: completed ? "ended" : "aborted" });
    return { completed, reason: failure, started: true, meta, warnings };
  };

  const done = run().catch(async (e: unknown): Promise<FlowResult> => {
    // A bug or a port that threw must not leave the rig half running, nor the recording open.
    for (const h of timers) clock.clearTimeout(h);
    timers.clear();
    const reason = `flow_error: ${msg(e)}`;
    try {
      game.stop();
      head.stop();
      if (hapticAsked) haptic.stopBlock();
      if (audioAsked) {
        const ended = await audio.stopBlock();
        await logger.endPcm({ segment: spec.id, attempt, chunk_count: ended.chunk_count, total_frames: ended.total_frames });
      }
      if (blockStartLogged) log({ ...base(), src: "sys", ev: "block_abort", d: { reason } });
    } catch {
      /* nothing more can be done; the reason below reaches the operator */
    }
    try {
      stopEarlyOutput();
    } catch {
      /* nothing more can be done; the reason below reaches the operator */
    }
    setSnapshot({ state: "aborted", syncClap: false });
    return { completed: false, reason, started: blockStartLogged, meta: null, warnings };
  });

  return { done, abort };
}
