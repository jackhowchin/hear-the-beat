/**
 * Every tunable of the rig. A number or string that changes behaviour lives here, with its unit in the
 * name. Nothing else in the repo may hold a magic number. Values marked "pilot" are starting guesses that
 * the pilot (4 to 5 Dec) decides; they are still defined here so changing them is a config change.
 *
 * Modules take a `Config` as a parameter (default `DEFAULT_CONFIG`) instead of importing constants, so a
 * test or a pilot run can pass a modified copy. The whole object is written to `session.json` and to the
 * `config_snapshot` event, so it must stay plain JSON (no functions, no undefined).
 */

export const CONFIG_VERSION = 1;

export interface TimingConfig {
  /** Inter-onset interval between beats (decision A7: 750 ms is 80 BPM). */
  beatIntervalMs: number;
  /** Beats at the start of each rhythm block flagged `in_analysis = false` (decision A10). Part of the block length. */
  leadInBeats: number;
  /** Length of one measured block, lead-in included. Beat count is derived: see `beatCountPerBlock`. */
  blockLengthMs: number;
  /**
   * The mic recording window starts at T0 and ends at T0 + `blockLengthMs` + this tail. That total is the
   * expected WAV length for the validator (`expectedWavFrames`).
   */
  recordTailMs: number;
  /**
   * T0 of a block is master "now" plus this. Picked by the session shell only. The participant sees the silent
   * "Starting in 3, 2, 1" during it (`session.countdownFromMs`), so keep the two equal.
   */
  t0LeadMs: number;
  /** Practice length per cue (decision A6: about 30 s with each cue plus the game). */
  practiceLengthMs: number;
  /** Beats in the cue-only, no-clap segment per modality (decision A11). */
  cueOnlyBeats: number;
}

export interface TiltConfig {
  /** Emit a tilt when abs(roll - neutral) exceeds this. */
  onDeg: number;
  /** Re-arm only when abs(roll - neutral) is below this. */
  offDeg: number;
  /** Consecutive frames above `onDeg` before a tilt is emitted. */
  consecutiveFrames: number;
  /** After an emit, no new tilt for this long, even if re-armed. */
  refractoryMs: number;
  /** A face dropout shorter than this holds the detector state (hand crossing the face). */
  dropoutHoldMs: number;
  /** Nominal webcam and tracker rate. The raw roll stream is expected near this. */
  nominalFrameRateHz: number;
  /** Key dispatched for a left tilt (positive roll sign convention: see docs/contracts.md). */
  leftKey: "ArrowLeft";
  rightKey: "ArrowRight";
  /** Frames averaged to set the per-participant neutral roll. */
  neutralCalibrationFrames: number;
  /** How long `calibrateNeutral` waits for enough face frames before giving up. */
  calibrationTimeoutMs: number;
  /** Frames kept for the rolling fps and face-lost share of the webcam status line (about two seconds at the nominal rate). */
  statsWindowFrames: number;
  /** The webcam line warns when more than this share of the recent frames had no face. */
  faceLostWarnShare: number;
  /** The webcam line fails when no frame arrived for this long while the tracker is up. */
  noFrameFailMs: number;
  /** Webcam size asked for (ideal, the browser may give another). */
  cameraWidthPx: number;
  cameraHeightPx: number;
}

export interface GameConfig {
  /** Fixed simulation step. The sim never depends on frame rate. */
  fixedStepHz: number;
  laneCount: number;
  /** Constant forward speed of the ball. No acceleration, no fail state. */
  speedUnitsPerSecond: number;
  laneWidthUnits: number;
  /** How far ahead of the player an obstacle spawns. */
  obstacleSpawnAheadUnits: number;
  obstacleLengthUnits: number;
  /** Time the ball takes to slide to the next lane. */
  laneChangeDurationMs: number;
  /** Guaranteed rate of obstacles that require a lane change (decision A3; pilot). */
  requiredChangesPerMinute: number;
  /** Chance that an obstacle blocks two of three lanes instead of only the player's current lane (pilot). */
  twoLaneObstacleProbability: number;
  /** Seed for every measured game block (decision A2: one fixed seed). */
  mainSeed: number;
  /** Seed for practice, different from `mainSeed`. */
  practiceSeed: number;
  /** Seed for scripted fakes and tests. */
  fakeSeed: number;
  /** The game line on the preflight screen warns when the render rate is below this. */
  fpsWarnBelow: number;
}

export interface HapticConfig {
  /**
   * SUBTRACTED from the phone start time: `start_at_client_ms = masterToClientMs(est, T0) - hapticPreAdvanceMs`,
   * so a motor that fires late is started earlier. Positive means the haptic cue is late and is started
   * earlier. 0 until the acoustic calibration measures it. After a recalibration the new value is the
   * applied value plus the measured residual (see `nextPreAdvanceMs`), never the residual alone.
   */
  hapticPreAdvanceMs: number;
  /**
   * The phone replies `pattern_ready` with ok = false and error "late" when the start is less than this far
   * ahead of the phone's clock at the moment it makes the player. The session shell aborts the block if the
   * phone is not ready by T0 minus this.
   */
  minStartLeadMs: number;
  /** Stretch applied to pattern event times if drift exceeds tolerance (S5-iOS). 1 means none. */
  hapticTimeScale: number;
  /** Clock sync probe interval (Android backup in-block, and the idle keep-alive for iOS). */
  clockSyncIntervalMs: number;
  /** Ping-pong probes before each block. The min-RTT probe is used. */
  preBlockSyncProbeCount: number;
  heartbeatIntervalMs: number;
  /** No heartbeat for this long and the app tab logs `phone_lost` (the hub relays frames and never logs). */
  heartbeatLossThresholdMs: number;
  /** Core Haptics cap on one continuous event. A longer continuous event is never used. */
  maxContinuousEventMs: number;
  /** Pulse shape (pilot): transient or short continuous event, intensity and sharpness 0 to 1. */
  pulseKind: "HapticTransient" | "HapticContinuous";
  pulseDurationMs: number;
  pulseIntensity: number;
  pulseSharpness: number;
  /** Preflight pulses before a haptic block ("can you feel this?"). */
  preflightPulseCount: number;
  preflightPulseSpacingMs: number;
  /** A probe with no pong after this long is given up on. */
  probeTimeoutMs: number;
  /** Extra wait for a preflight answer on top of the pulses' own length. */
  preflightGraceMs: number;
  /**
   * `startBlock` waits at least this long for `pattern_ready`, even when T0 minus the minimum lead has passed
   * (the phone's own "late" answer is a more useful result than a local timeout).
   */
  readyMinWaitMs: number;
  /** A clock estimate whose newest probe is older than this is refused for a block start. */
  maxEstimateAgeMs: number;
  /** The clock-sync estimator (`src/app/haptic/clock-sync.ts`). */
  clockSync: ClockSyncConfig;
}

export interface ClockSyncConfig {
  /** Samples older than this (by master midpoint, against the newest sample) are dropped. A 5 minute window covers a whole 3 minute block plus the sync before it. */
  windowMs: number;
  /** Time buckets for the min-RTT filter: the best probes are kept per bucket, so the kept set spans the window. */
  bucketMs: number;
  /** Inside a bucket keep probes whose RTT is within this of the bucket's best. */
  rttSlackMs: number;
  /** A whole bucket is dropped when its best RTT is more than this above the best RTT of the window. */
  bucketSlackMs: number;
  /** Fit a slope only when the kept samples span at least this long. */
  minDriftSpanMs: number;
  /** Fit a slope only with at least this many kept samples. */
  minDriftSamples: number;
  /** A fitted slope beyond this is physically implausible for two phone and laptop crystals: ignore it. */
  maxPlausibleDriftPpm: number;
  /** Hard cap on stored samples (a safety net, the window normally prunes first). */
  maxSamples: number;
}

export interface AudioConfig {
  clickLengthMs: number;
  /** Abrupt onset so the onset time is unambiguous. */
  clickAttackMs: number;
  clickToneHz: number;
  /** Linear gain 0 to 1. System volume is fixed and taped (decision D10). */
  clickGain: number;
  /** Masking noise plays in every block (decision A5); level set in the pilot. */
  maskingNoiseLevelDbfs: number;
  /** Frames per worklet chunk sent to the logger. */
  micChunkFrames: number;
  /**
   * Expected device rate. RECORDED for comparison only, never assumed: the actual `sampleRate` of the
   * context is what lands in the block meta and the WAV header.
   */
  expectedSampleRateHz: number;
  micChannelCount: 1;
  /** Wire and WAV sample format for the raw mic chunks. */
  micSampleFormat: "pcm_s16le" | "pcm_f32le";
  /** getUserMedia constraints, all off, asserted with getSettings(). */
  micEchoCancellation: false;
  micNoiseSuppression: false;
  micAutoGainControl: false;
  /** How often the ctx frame to master ms mapping is sampled and logged (`clock_audio`). */
  clockAudioSampleIntervalMs: number;
  /**
   * Output settle before T0 (problem seen in P75, 3 Dec): after about 30 s of silent output Chrome renders the
   * context on a timer instead of the device, and when sound starts again the context clock pauses while the
   * device restarts, so the frame-to-master mapping steps (84 to 89 ms in P75). The shell therefore starts the
   * masking noise at Next, polls the mapping every `outputSettlePollMs`, and picks T0 only once the mapping has
   * been steady for `outputSettleAgreeingPairs` consecutive sample pairs, all taken at least
   * `outputSettleMinRenderMs` after the noise started.
   */
  outputSettlePollMs: number;
  /** The noise must have been rendering this long before a mapping sample counts. P75's steps showed within 400 ms. */
  outputSettleMinRenderMs: number;
  /** Consecutive agreeing sample pairs needed (2 pairs = 3 samples). */
  outputSettleAgreeingPairs: number;
  /** Two samples agree when the master time between them and the context time between them differ by at most this. P75's steady jitter was 1.4 ms at most. */
  outputSettleToleranceMs: number;
  /** A sample whose output timestamp is older than this (master now minus `performanceTime`) means the output is not rendering: it does not count. */
  outputSettleMaxSampleAgeMs: number;
  /** No settled mapping within this long (from the start of polling): the block does not start, the operator presses Next again. */
  outputSettleTimeoutMs: number;
  /**
   * A recording whose gaps lose at most this much audio in total (all gaps together, no missing chunk) completes
   * with a warning instead of being redone. The chunk index keeps every chunk's true first frame, so the analysis
   * realigns. P75 B3 attempt 1 lost one 128-frame render quantum (2.9 ms at 44.1 kHz).
   */
  pcmGapToleratedMs: number;
  /** Onset = first sample where the pulse envelope crosses this fraction of its peak (decision D5). */
  calibrationOnsetFraction: number;
  /** Test-retest and drift tolerance for calibration medians and first-10 versus last-10 (ms). */
  calibrationToleranceMs: number;
  /** A calibration run is usable only when at least this share of the beats had a click pulse found, and the same for the phone's pulse. */
  calibrationMinFoundShare: number;
  /** Masking noise, click envelope, clap detector and calibration analysis (starting points for spikes S3 and S5). */
  dsp: AudioDspConfig;
}

export type NoiseColour = "white" | "pink" | "brown";

/** Values are starting points for spikes S3 and S5 on the real microphone, not measured facts. */
export interface AudioDspConfig {
  /** Colour of the masking noise. The level is `audio.maskingNoiseLevelDbfs` (RMS, dBFS). */
  maskingNoiseColour: NoiseColour;
  /** Length of the looped noise buffer. Long enough that the loop is not heard as a pattern. */
  noiseLoopSeconds: number;
  /** Equal-power crossfade that makes the noise loop seamless. */
  noiseLoopCrossfadeMs: number;
  /** Fade in and out of the masking noise at block start and stop (avoids a step). */
  noiseRampMs: number;
  /** The click decays exponentially to this level (dB re the peak) at its end, then ends on zero. */
  clickDecayEndDb: number;
  /** Seed of the noise generator, so the masking noise is the same on every run. */
  noiseSeed: number;
  /** Smoothing window of the rectified envelope. 1 sample = none. */
  envelopeWindowMs: number;
  /** Clap detector input high-pass (2nd order Butterworth, applied zero-phase) so motor buzz is not a clap. */
  clapHighpassHz: number;
  /** After a clap no new clap is accepted for this long (counted from the clap's onset). */
  clapRefractoryMs: number;
  /** A clap must reach this multiple of the median envelope (the noise floor). */
  clapThresholdOverFloor: number;
  /** ... and this absolute envelope level (full scale 1.0), so digital silence never yields claps. */
  clapMinPeak: number;
  /** The clap's peak is searched this long after the threshold crossing. */
  clapPeakSearchMs: number;
  /** The clap's onset is searched this far back from its peak. */
  clapOnsetLookbackMs: number;
  /** Calibration: the click is isolated from the motor with a high-pass at this frequency. */
  calClickHighpassHz: number;
  /** Calibration: the motor is isolated from the click with a low-pass at this frequency. */
  calHapticLowpassHz: number;
  /** Search window of beat k starts this fraction of the beat interval before its nominal frame ... */
  calWindowBeforeIoiFraction: number;
  /** ... and ends this fraction of the beat interval after it. */
  calWindowAfterIoiFraction: number;
  /** A pulse counts as present only if its peak is at least this multiple of the window's median envelope. */
  calMinPeakOverFloor: number;
  /** Pulses used for the first-versus-last drift figure. */
  calDriftPulseCount: number;
}

export interface LoggingConfig {
  /** The client flushes its queue at least this often. */
  flushIntervalMs: number;
  maxEventsPerBatch: number;
  maxRollRowsPerBatch: number;
  /** Unacked data older than this is resent. */
  resendAfterMs: number;
}

export interface ValidationConfig {
  /** WAV duration may differ from the block duration by this much. */
  wavLengthToleranceMs: number;
  /** A clock-sync gap above this inside a haptic block is flagged. */
  clockSyncMaxGapMs: number;
  /** The pre-block clock sync estimate used for a haptic start must have an RTT at or below this. */
  hapticSyncRttMaxMs: number;
  /** Head stream rate floor (S4 pass criterion). */
  headStreamMinRateHz: number;
  /**
   * `t` is monotonic per run and per source (`src`). Across sources an event may be logged after a later one,
   * because sources reach the logger with different latencies (a game event is stamped with its simulation time
   * but logged when the next frame runs). It may not be this far behind the latest `t` of its run.
   */
  eventBackdateMaxMs: number;
  /**
   * Consecutive `clock_audio` samples whose master-minus-context offset steps by more than this, from the last
   * sample before `block_start` (the mapping the shell used for `ctxT0_frame`) to `block_end`, give a
   * MAPPING_JUMP warning: the block's nominal beat frames are off by the step. Steady jitter is about 1.4 ms.
   */
  clockAudioStepWarnMs: number;
}

export interface PathsConfig {
  /** Session data root, inside the repo and git-ignored (decision T5). */
  dataRootDir: string;
}

export interface NetworkConfig {
  /** Static hosting and pages. */
  serverHttpPort: number;
  /** WebSocket hub. Equals `serverHttpPort`: the server upgrades on the one port, so the app connects to `location.host` + `wsPath` and the phone app is given the same address and port. */
  wsPort: number;
  wsPath: string;
  /** Vite dev server (mirrors vite.config.ts). */
  viteDevPort: number;
  /** Bumped when any wire message or the frame header changes. 2: segment ids, relay roles, start order. */
  protocolVersion: number;
}

export interface SessionConfig {
  /** Participant id format, e.g. P07. */
  participantIdPattern: string;
  participantCountPlanned: number;
  /**
   * The sync-clap prompt appears this many beat intervals after T0. A half beat puts the marked clap in the gap
   * between two cue beats, so it cannot be mistaken for a clap on the beat. Must stay below `timing.leadInBeats`.
   */
  syncClapAtBeats: number;
  /** How long the sync-clap prompt stays up, in beat intervals. */
  syncClapPromptBeats: number;
  /**
   * What the participant is told during a round, in beat intervals after T0 (static lines, never a countdown on the
   * beat, so they are not a visual rhythm cue). "Listen to the beat" shows until `joinPromptAtBeats`, then "Now clap
   * along" until `joinPromptUntilBeats`. Both are x.5 so a line change falls between two clicks, not on one (a
   * test pins this), and both stay near the lead-in (`timing.leadInBeats`): the first beats are not analysed, so the
   * participant is told to join early enough to be in time before the measured window.
   */
  joinPromptAtBeats: number;
  joinPromptUntilBeats: number;
  /** In a round with no cue (game alone) the "play the game" line shows this long after T0. */
  gamePromptMs: number;
  /** The silent "Starting in 3, 2, 1" shows in the last this-many ms before T0. Whole seconds, one digit per second. */
  countdownFromMs: number;
  /** The participant screen re-reads the clock this often while a countdown or a round's prompts are on screen. */
  promptRefreshMs: number;
  /** The app status for the operator is sent at most this often. */
  statusPublishIntervalMs: number;
  /** A setup action (head calibration, the vibration pulse) that has not answered after this long is given up on. */
  setupStepTimeoutMs: number;
  /** The flow waits at most this long for the server to confirm a document or a closed recording at a block's end. */
  loggerConfirmMs: number;
  /** A refusal ("next refused: ...") stays on the operator's status for this long. */
  refusalVisibleMs: number;
  /** The operator page's abort needs a second tap within this time (the first tap arms it). */
  operatorAbortArmMs: number;
  /** The operator page redraws this often so a stale link warning stays honest when no message arrives. */
  operatorRefreshMs: number;
}

export interface QuestionnaireConfig {
  /**
   * True (the default): a questionnaire follows every measured block B1 to B5, with the items of that block kind
   * (`docs/07_questionnaire_items.md`). False: only the two combined blocks get a form, with the original nine
   * items, exactly as sessions before contract v6 did. Logged in the config snapshot of `session.json`, and the
   * validator applies the per-block rules only when the snapshot says true (a snapshot without it means false).
   */
  afterEveryBlock: boolean;
}

export interface Config {
  configVersion: number;
  timing: TimingConfig;
  tilt: TiltConfig;
  game: GameConfig;
  haptic: HapticConfig;
  audio: AudioConfig;
  logging: LoggingConfig;
  validation: ValidationConfig;
  paths: PathsConfig;
  network: NetworkConfig;
  session: SessionConfig;
  questionnaire: QuestionnaireConfig;
}

export const DEFAULT_CONFIG: Config = {
  configVersion: CONFIG_VERSION,
  timing: {
    beatIntervalMs: 750,
    leadInBeats: 8,
    blockLengthMs: 60_000,
    recordTailMs: 1000,
    t0LeadMs: 3000,
    practiceLengthMs: 30_000,
    cueOnlyBeats: 20,
  },
  tilt: {
    onDeg: 12,
    offDeg: 6,
    consecutiveFrames: 3,
    refractoryMs: 300,
    dropoutHoldMs: 300,
    nominalFrameRateHz: 30,
    leftKey: "ArrowLeft",
    rightKey: "ArrowRight",
    neutralCalibrationFrames: 60,
    calibrationTimeoutMs: 10_000,
    statsWindowFrames: 60,
    faceLostWarnShare: 0.2,
    noFrameFailMs: 1500,
    cameraWidthPx: 640,
    cameraHeightPx: 480,
  },
  game: {
    fixedStepHz: 120,
    laneCount: 3,
    speedUnitsPerSecond: 12,
    laneWidthUnits: 2,
    obstacleSpawnAheadUnits: 27, // 2.25 s in view at 12 units/s (was 36, 3.0 s; was 60, 4.9 s). Second real session: 6 hits in 60 obstacles. Floor 16 (1.25 s). Tune in the pilot.
    obstacleLengthUnits: 2,
    laneChangeDurationMs: 150,
    requiredChangesPerMinute: 20,
    twoLaneObstacleProbability: 0.5,
    mainSeed: 1203,
    practiceSeed: 2204,
    fakeSeed: 7,
    fpsWarnBelow: 55,
  },
  haptic: {
    hapticPreAdvanceMs: 0,
    minStartLeadMs: 500,
    hapticTimeScale: 1,
    clockSyncIntervalMs: 1000,
    preBlockSyncProbeCount: 20,
    heartbeatIntervalMs: 1000,
    heartbeatLossThresholdMs: 3000,
    maxContinuousEventMs: 30_000,
    // Feel test 3.1 (2 Dec): of the short styles (transient, 60 ms continuous) none was felt clearly through
    // the belt, only the 400 ms pre-flight shape was. The Swift app mirrors these in `Config.longPulse*`.
    pulseKind: "HapticContinuous",
    pulseDurationMs: 400,
    pulseIntensity: 1,
    pulseSharpness: 0.5,
    preflightPulseCount: 3,
    preflightPulseSpacingMs: 750,
    probeTimeoutMs: 1000,
    preflightGraceMs: 2000,
    readyMinWaitMs: 1000,
    maxEstimateAgeMs: 30_000,
    clockSync: {
      windowMs: 300_000,
      bucketMs: 5000,
      rttSlackMs: 2,
      bucketSlackMs: 5,
      minDriftSpanMs: 10_000,
      minDriftSamples: 8,
      maxPlausibleDriftPpm: 500,
      maxSamples: 2000,
    },
  },
  audio: {
    clickLengthMs: 40,
    clickAttackMs: 2,
    clickToneHz: 1000,
    clickGain: 0.8,
    maskingNoiseLevelDbfs: -33,
    micChunkFrames: 4096,
    expectedSampleRateHz: 48_000,
    micChannelCount: 1,
    micSampleFormat: "pcm_s16le",
    micEchoCancellation: false,
    micNoiseSuppression: false,
    micAutoGainControl: false,
    clockAudioSampleIntervalMs: 1000,
    outputSettlePollMs: 50,
    outputSettleMinRenderMs: 500,
    outputSettleAgreeingPairs: 2,
    outputSettleToleranceMs: 3,
    outputSettleMaxSampleAgeMs: 50,
    outputSettleTimeoutMs: 3000,
    pcmGapToleratedMs: 10,
    calibrationOnsetFraction: 0.2,
    calibrationToleranceMs: 2,
    calibrationMinFoundShare: 0.9,
    dsp: {
      maskingNoiseColour: "pink",
      noiseLoopSeconds: 8,
      noiseLoopCrossfadeMs: 250,
      noiseRampMs: 100,
      clickDecayEndDb: -60,
      noiseSeed: 20261202,
      envelopeWindowMs: 0.5,
      clapHighpassHz: 800,
      clapRefractoryMs: 200,
      clapThresholdOverFloor: 6,
      clapMinPeak: 0.02,
      clapPeakSearchMs: 30,
      clapOnsetLookbackMs: 30,
      calClickHighpassHz: 500,
      calHapticLowpassHz: 300,
      calWindowBeforeIoiFraction: 0.25,
      calWindowAfterIoiFraction: 0.75,
      calMinPeakOverFloor: 5,
      calDriftPulseCount: 10,
    },
  },
  logging: {
    flushIntervalMs: 250,
    maxEventsPerBatch: 200,
    maxRollRowsPerBatch: 150,
    resendAfterMs: 2000,
  },
  validation: {
    wavLengthToleranceMs: 100,
    clockSyncMaxGapMs: 5000,
    hapticSyncRttMaxMs: 20,
    headStreamMinRateHz: 25,
    eventBackdateMaxMs: 250,
    clockAudioStepWarnMs: 10,
  },
  paths: {
    dataRootDir: "data",
  },
  network: {
    serverHttpPort: 8080,
    wsPort: 8080,
    wsPath: "/ws",
    viteDevPort: 5173,
    protocolVersion: 2,
  },
  session: {
    participantIdPattern: "^P[0-9]{2}$",
    participantCountPlanned: 16,
    syncClapAtBeats: 3.5,
    syncClapPromptBeats: 1.5,
    joinPromptAtBeats: 4.5,
    joinPromptUntilBeats: 9.5,
    gamePromptMs: 4000,
    countdownFromMs: 3000,
    promptRefreshMs: 100,
    statusPublishIntervalMs: 250,
    setupStepTimeoutMs: 30_000,
    loggerConfirmMs: 10_000,
    refusalVisibleMs: 8000,
    operatorAbortArmMs: 3000,
    operatorRefreshMs: 1000,
  },
  questionnaire: {
    afterEveryBlock: true,
  },
};

/** Beats in one block, lead-in included: block length divided by the beat interval, rounded down. */
export function beatCountPerBlock(cfg: Config): number {
  return Math.floor(cfg.timing.blockLengthMs / cfg.timing.beatIntervalMs);
}

/** Beats that count for analysis (block beats minus the lead-in). */
export function analysisBeatCount(cfg: Config): number {
  return beatCountPerBlock(cfg) - cfg.timing.leadInBeats;
}

/** Beats in a stretch of a given length at the configured interval (practice, calibration). */
export function beatCountForMs(cfg: Config, lengthMs: number): number {
  return Math.floor(lengthMs / cfg.timing.beatIntervalMs);
}

type DeepPartial<T> = { [K in keyof T]?: T[K] extends object ? DeepPartial<T[K]> : T[K] };

/** A modified copy for tests and pilot runs. Never mutates `DEFAULT_CONFIG`. */
export function createConfig(overrides: DeepPartial<Config> = {}): Config {
  const base = structuredClone(DEFAULT_CONFIG) as unknown as Record<string, unknown>;
  mergeInto(base, overrides as Record<string, unknown>);
  return base as unknown as Config;
}

function mergeInto(target: Record<string, unknown>, src: Record<string, unknown>): void {
  for (const [key, value] of Object.entries(src)) {
    if (value === undefined) continue;
    const current = target[key];
    if (typeof value === "object" && value !== null && !Array.isArray(value) && typeof current === "object" && current !== null) {
      mergeInto(current as Record<string, unknown>, value as Record<string, unknown>);
    } else {
      target[key] = value;
    }
  }
}
