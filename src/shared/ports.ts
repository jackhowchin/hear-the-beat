/**
 * Ports: the hooks. Every module talks to the others only through these small interfaces, so any one can be
 * replaced by a fake without touching the rest (ports and adapters). The real implementations live in their
 * lane's folder; the fakes live in `src/fakes/` and `src/app/game`, `src/app/head`. See docs/contracts.md,
 * "Swapping a port for a fake".
 *
 * Conventions:
 *  - Methods that need time take or return `MasterMs` / `CtxFrame` (time.ts). Nobody calls `performance.now()`
 *    directly outside the real `ClockPort`.
 *  - Modules emit `EventDraft`s through `onEvent`. Only the `LoggerPort` assigns `seq` and `run`.
 *  - `status()` is cheap, synchronous, and never throws. The preflight screen lists one line per port.
 *  - `dispose()` releases devices, sockets and timers and may be called twice.
 */
import type { BeatRow, BlockSpec, CommandedUnit } from "./blocks";
import type { EventDraft, LogEvent } from "./events";
import type { Attempt, SegmentId } from "./ids";
import type { ClientMs, ClockMapping, ClockSyncEstimate, CtxFrame, MasterMs } from "./time";
import type { HeadRollRow, DocPut, PcmGap, SegmentSeen } from "./protocols/logger";
import type { PcmChunk } from "./protocols/pcm";
import type { MicLevel } from "./protocols/operator";

export type LinkState = "ok" | "warn" | "fail";

/** One green or red line on the preflight screen. `detail` says why in plain words. */
export interface LinkStatus {
  /** Short stable name, e.g. "phone", "mic", "webcam". */
  name: string;
  state: LinkState;
  detail: string;
}

export type Unsubscribe = () => void;

export interface Port {
  status(): LinkStatus;
  dispose(): void;
}

/** What a port tells the session shell happened (a draft event, `block` and `attempt` set by the emitter). */
export type EventSink = (draft: EventDraft) => void;

/* ---------- clock ---------- */

export type TimerHandle = number;

/**
 * The master clock and timers. The real one wraps `performance.now()` and `setTimeout`; the fake one
 * (`FakeClock`) advances only when a test says so, which makes a whole fake session deterministic.
 */
export interface ClockPort extends Port {
  nowMs(): MasterMs;
  setTimeout(fn: () => void, delayMs: number): TimerHandle;
  clearTimeout(handle: TimerHandle): void;
}

/* ---------- game ---------- */

export interface GameStart {
  segment: SegmentId;
  attempt: Attempt;
  seed: number;
  /** Master time the game starts. The session shell picked it (T0 ownership). */
  t0_master_ms: MasterMs;
}

export type GameInput = "left" | "right";

/** The gray-box runner. The real one also listens to real `keydown` events; `input` is the same thing as code. */
export interface GamePort extends Port {
  start(args: GameStart): void;
  stop(): void;
  /** Same effect as the ArrowLeft or ArrowRight key. */
  input(dir: GameInput): void;
  onEvent(listener: EventSink): Unsubscribe;
}

/* ---------- head tracker ---------- */

export interface HeadTrackerStart {
  segment: SegmentId;
  attempt: Attempt;
}

export interface HeadTrackerPort extends Port {
  /** Set the per-participant neutral roll from the current face. Emits `neutral_set`. */
  calibrateNeutral(): Promise<{ neutral_deg: number }>;
  start(args: HeadTrackerStart): void;
  stop(): void;
  /** Tilt, neutral and face events. */
  onEvent(listener: EventSink): Unsubscribe;
  /** Every tracker frame, for `head_roll.csv`. Raw, never thinned. */
  onRoll(listener: (row: HeadRollRow) => void): Unsubscribe;
  /** The key the tracker emits for a tilt: the real one dispatches a `KeyboardEvent`, the fake calls this. */
  onKey(listener: (key: "ArrowLeft" | "ArrowRight") => void): Unsubscribe;
}

/* ---------- haptic ---------- */

export interface HapticBlockStart {
  segment: SegmentId;
  attempt: Attempt;
  /** Picked by the session shell, AFTER `syncClock` (the estimate must be fresh). */
  t0_master_ms: MasterMs;
  /** The beat rows the shell built once for the block; the pattern is built from them with `buildAhapPattern`. */
  beats: readonly BeatRow[];
}

export interface HapticStartResult {
  /** True when the phone accepted the pattern and has called `start(atTime:)`. False with error "late" when the lead was too short. */
  ok: boolean;
  /** The start time sent to the phone (its clock): T0 converted, pre-advance subtracted. Null on failure. */
  start_at_client_ms: ClientMs | null;
  /** The sync estimate used for this start, for `BlockMeta.haptic_sync_*`. Null on failure. */
  estimate: ClockSyncEstimate | null;
  error: string | null;
}

export interface PreflightResult {
  played: boolean;
  engine_running: boolean;
  error: string | null;
}

export interface HapticPort extends Port {
  /** True when the phone is connected, ARMED and its engine is running. */
  isReady(): boolean;
  /** Pulses the phone so the operator can ask "can you feel this?". */
  preflight(): Promise<PreflightResult>;
  /**
   * Run the ping-pong probes (t0 and t3 from `ClockPort.nowMs()`) and return the min-RTT estimate. The shell
   * calls this immediately BEFORE `pickT0`, then starts audio and haptic. `startBlock` uses the latest estimate
   * and fails with error "no clock estimate" when there is none.
   */
  syncClock(probeCount: number): Promise<ClockSyncEstimate>;
  /**
   * Send the block pattern with `start_at_client_ms = hapticStartAtClientMs(estimate, T0, preAdvance)` and
   * resolve when the phone answers `pattern_ready`. The phone calls `start(atTime:)` right away and reports
   * `pattern_started` at once, so the `haptic_pattern_started` event follows immediately, long before T0.
   * The shell aborts the block if this is not `ok` by T0 minus `haptic.minStartLeadMs`.
   */
  startBlock(args: HapticBlockStart): Promise<HapticStartResult>;
  stopBlock(): void;
  /**
   * The pre-advance in force (ms, SUBTRACTED from the phone start). Starts at `cfg.haptic.hapticPreAdvanceMs`;
   * after a calibration run the session shell sets the new value (`nextPreAdvanceMs`) and every later block
   * start uses it. The block meta records the value in force (`haptic_pre_advance_ms`).
   */
  preAdvanceMs(): number;
  setPreAdvanceMs(ms: number): void;
  /** phone_connected, phone_armed, clock_sync, haptic_pattern_started, engine_stopped, phone_lost, phone_preflight. */
  onEvent(listener: EventSink): Unsubscribe;
}

/* ---------- audio ---------- */

export interface AudioInfo {
  /** Actual context sample rate, never assumed. */
  sample_rate: number;
  device_label: string | null;
  mic_label: string | null;
  /** getSettings() of the mic track, so the processing-off assertion is visible. */
  mic_settings: Record<string, unknown>;
}

export interface AudioBlockStart {
  segment: SegmentId;
  attempt: Attempt;
  spec: BlockSpec;
  /** Picked by the session shell. Audio does not convert it: it only records it in events. */
  t0_master_ms: MasterMs;
  /**
   * T0 on the audio timeline, computed ONCE by the session shell from `audio.mapping()`. Audio schedules
   * the rows' frames as given and never converts master time to frames again, so the click, the beat rows
   * and the WAV anchor cannot disagree. The recording starts here and ends at
   * T0 + blockLengthMs + recordTailMs (`expectedWavFrames`).
   */
  ctxT0_frame: CtxFrame;
  /** Beat rows the shell built once for this block (`buildBeatSchedule`). Empty when there is no auditory cue. */
  beats: readonly BeatRow[];
  /** True: play the click. False: record only (haptic or no-cue block). */
  play_click: boolean;
}

export interface AudioBlockStarted {
  /** Echo of the given `ctxT0_frame`. */
  ctxT0_frame: CtxFrame;
  wav_first_sample_ctx_frame: CtxFrame;
  sampleRate: number;
  commanded_unit: CommandedUnit | null;
  /** The beat rows as scheduled, as the shell gave them. */
  beats: readonly BeatRow[];
}

export interface AudioBlockEnded {
  chunk_count: number;
  total_frames: number;
}

export interface AudioPort extends Port {
  /** Create the context and open the mic with processing off, asserted with getSettings(). */
  init(): Promise<AudioInfo>;
  /** The latest sampled mapping, or null before the first sample. */
  mapping(): ClockMapping | null;
  /**
   * Start the masking noise (faded in) BEFORE T0 is picked, so the output is already rendering on the device
   * when the shell reads the mapping for `ctxT0_frame`. Optional: a port without it (the fakes) has no output to
   * wake and the shell skips the settle. Calling it while the noise already plays does nothing.
   */
  startOutput?(): void;
  /** Fade out and stop the noise started by `startOutput` when no block follows (a cancel before T0). Safe any time. */
  stopOutput?(): void;
  /**
   * Read the output timestamp NOW, log it as `clock_audio` and return it (null when the context gives no usable
   * timestamp). The shell polls this while the output settles. Optional, like `startOutput`.
   */
  sampleMapping?(): ClockMapping | null;
  /** Start masking noise (or adopt the noise already started by `startOutput`), the click schedule (if any) and the recording for one block. */
  startBlock(args: AudioBlockStart): Promise<AudioBlockStarted>;
  /** End the recording and stop the noise and clicks. Also stops a noise started by `startOutput` when no block is active. */
  stopBlock(): Promise<AudioBlockEnded>;
  /** Mic level for the OPERATOR page only. Never shown on the participant screen. */
  micLevel(): MicLevel | null;
  /** beat_scheduled and clock_audio (one mapping sample per `audio.clockAudioSampleIntervalMs`). No per-chunk event: the PCM header carries it. */
  onEvent(listener: EventSink): Unsubscribe;
  /** Raw PCM chunks, frame-stamped, for the logger. */
  onChunk(listener: (chunk: PcmChunk) => void): Unsubscribe;
}

/* ---------- logger ---------- */

export interface LoggerStats {
  /** Events built but not yet acknowledged by the server. */
  pending_events: number;
  pending_chunks: number;
  acked_through_seq: number;
  connected: boolean;
}

export interface LoggerPort extends Port {
  /**
   * Open or resume the participant's session folder on the server, then bind this run. `segments_seen` lists
   * every (segment, attempt) already on disk (empty for a new folder), so a redo after a reload gets the next
   * attempt number and a resume never overwrites.
   */
  open(args: { participant_id: string; stamp: string; resume: boolean }): Promise<{ session_folder: string; segments_seen: readonly SegmentSeen[] }>;
  /** Assign the next `seq` and the run id, queue, send. Returns the finished event. */
  log(draft: EventDraft): LogEvent;
  logRoll(row: HeadRollRow): void;
  putDoc(doc: DocPut): Promise<void>;
  sendChunk(chunk: PcmChunk): void;
  /**
   * Finish a block's WAV. Resolves when the server wrote the header and reports the gaps found. `frames_written`
   * (optional, contracts v4) is the server's count; the shell keeps a recording with a tolerated gap only when it
   * equals the frames the audio port sent, so a recording missing its last chunks is never kept.
   */
  endPcm(args: { segment: SegmentId; attempt: Attempt; chunk_count: number; total_frames: number }): Promise<{ ok: boolean; gaps: PcmGap[]; frames_written?: number }>;
  /** Resolves when everything queued so far is acknowledged. */
  flush(): Promise<void>;
  stats(): LoggerStats;
}

/** Helper type for lanes that wire the whole rig. */
export interface Ports {
  clock: ClockPort;
  game: GamePort;
  head: HeadTrackerPort;
  haptic: HapticPort;
  audio: AudioPort;
  logger: LoggerPort;
}
