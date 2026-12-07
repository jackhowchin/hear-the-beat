# Contracts (v6, 2026-12-07)

The shared contracts of the rig. They live in `src/shared/` and are the only thing the lanes agree on.
Code in a lane may change freely behind them. A contract changes only through this page (see "Changing a
contract"). Plan section references are to [01_engineering_plan.md](01_engineering_plan.md). If this page
and the types ever disagree, stop and fix one of them on purpose.

## Two timelines, one logged mapping

| Timeline | Unit and type | What lives on it |
|---|---|---|
| Audio | AudioContext frames, `CtxFrame` | Click onsets, mic samples, so claps. The WAV's first sample is anchored to a frame. |
| Master | `performance.now()` ms of the app tab, `MasterMs` | Game, head, phone and UI events, and the `t` of EVERY event. A phone event's `t` is when the tab received the frame. |
| Client | The phone's monotonic ms, `ClientMs` | Only inside the haptic protocol. Converted with `ClockSyncEstimate`. |

The brands stop a frame count being passed as milliseconds. `ClockMapping` (`ctx_frame`, `master_ms`,
`sample_rate`) is sampled from `getOutputTimestamp()` and logged as `clock_audio`. **T0 ownership:** the
session shell (M6) alone calls `pickT0(now, cfg)` (master now plus `t0LeadMs`, 3000 since 3 Dec). Audio, haptic and game
convert the T0 they are given. The sample rate is always the actual one, never `expectedSampleRateHz`.

**Beat rows are built once.** For each block the session shell computes `ctxT0_frame` once from
the settled mapping (see "Changes in v4": the masking noise starts first and the mapping is polled until it is
steady) and builds the beat rows once (`buildBeatSchedule`, unit by modality). Audio schedules those
frames as given and never converts master time again; the phone pattern is built from the same rows
(`buildAhapPattern`). `t_sim_ms` is 0 at the block's `T0_master_ms`.

**Recording window.** The mic recording starts at T0 and ends at `T0 + blockLengthMs + recordTailMs`. That
length (`expectedWavFrames`) is what the validator expects of the WAV, within `wavLengthToleranceMs`. The sync
clap is made once per session, in the first practice round only, 3.5 beats after T0, inside the lead-in.

## The contracts, files and owners

| Contract | File | Producer | Consumer |
|---|---|---|---|
| Config (every tunable, unit in the name) | `config/index.ts` | M0 sets, pilot tunes | everyone, as a `Config` parameter |
| Event vocabulary and builder | `events.ts` | every lane emits drafts | M1 logger and validator, M7 |
| Logger protocol, `HeadRollRow`, `DocPut` | `protocols/logger.ts` | M6 app logger client | M1 server |
| Binary PCM frame | `protocols/pcm.ts` | M2 mic recorder | M1 WAV writer |
| Haptic protocol (the TAB is its server) | `protocols/haptic.ts` | M5 tab-side HapticPort, M5 phone app | M5 |
| Hub roles and relay routing | `protocols/hub.ts` | M1 hub | M1, M5, M6 |
| Operator protocol | `protocols/operator.ts` | M6 operator page and app | M1 hub, M6 |
| Time, mapping, T0 | `time.ts` | M2 samples the mapping | all |
| Blocks, beat rows, block meta | `blocks.ts` | M6 | M1, M2, M5, M7 |
| Reference beat schedule | `schedule.ts` | M0 (M2 may wrap it, not fork the maths) | M2 click, M5 pattern, M7 DTW |
| Session plan, `session.json`, `calibration.json` | `plan.ts` | M6, M2 | M1, M5, M7 |
| Folder layout, run-id sanitizer, path guard | `paths.ts` | M0 | M1 writes, M6, M7 |
| Ports | `ports.ts` | each lane implements its own | M6 wires them |
| Form item keys | `forms.ts` | M6 form view | M1 validator, M7 |
| Fixtures: one sample of every event and message | `samples/` | M0 | any lane's tests |

## Key shapes

**Event line** (`events.ndjson`): `{ seq, run, t, src, ev, block, attempt, d }`. `seq` starts at 0 for each
run and rises by exactly 1. `seq` is log order, not time order: `t` is monotonic per run AND source, and across
sources an event may be logged a little after a later one (a game event keeps its simulation time `T0 + t_sim_ms`
but is logged when the next frame runs). The validator allows `validation.eventBackdateMaxMs` (250) of that. `run` is `r<number>` (one per page load). `block` is a segment id: `B1` to `B5`,
`PR1`, `PR2` (practice), `CO_aud`, `CO_hap` (cue-only, no clap) or `CAL` (calibration), or null outside a
segment. `attempt` is any integer of 1 or more (1, then one more per redo or restart, including after a page
reload; the PCM header limits it to 255), or null. The tab emits every event; the hub never writes one. **Game events also carry
`t_sim_ms` at the top level, next to `t`.** Vocabulary: sys (9, v4 added `output_settle` and `pcm_gap_tolerated`), audio (3, but `mic_chunk` is no longer
emitted, see v3), phone (8), head (5), game (5), ui (6). iOS uses `haptic_pattern_started` and `engine_stopped`; `vibrate_fired` is the Android backup.
Obstacles log `blocked_lanes`, `player_lane` and `requires_change` (decision A3).

**Logger protocol.** `open_session`, then `log_hello`. On resume the server picks the existing folder and
ignores `stamp`. `session_opened.segments_seen` lists every `{segment, attempt, completed}` on disk, so a redo
after a reload gets the next attempt number; `LoggerPort.open` hands it to the shell as `{session_folder,
segments_seen}` (empty for a new folder). The first run to write a (segment, attempt) owns it: any write
from another run is refused with `log_error` code `attempt_exists` and nothing is overwritten. A `log_error` that
is about one write carries `ref`: `{kind: "doc", id}` for a `put_doc` or `{kind: "pcm", segment, attempt}` for the
PCM stream of one attempt, so the client rejects exactly that write (never parse it out of `message`). `events` batches carry contiguous seqs. The server
keeps `next_seq` per run: equal appends, below is skipped as a duplicate, above sends `resend_request`.
`ack.next_seq` means everything below it is on disk, and the client drops those. Head roll rows
(`roll_batch`, acked by `batch`), whole documents (`put_doc`, acked by `id`) and PCM (acked by chunk index)
follow the same pattern. `pcm_end` makes the server write the WAV header last and report gaps. After a server restart `next_seq`,
`next_roll_batch` and `next_chunk` come from disk, and a partial last line of `events.ndjson` is truncated first.

**One hub socket per tab.** The tab opens ONE WebSocket to the server (`HubConnection`, `src/app/session/`).
The logger client owns the handshake (`open_session` is the first text frame, which is what tells the hub this is
the app); the tab-side haptic transport and the operator status share that socket and send nothing until the
logger has announced it. The app connects to `location.host` plus `network.wsPath`; `network.wsPort` equals
`serverHttpPort` (the server upgrades on its one port) and is the port the phone app is given.

**Operator protocol.** Commands: `next`, `pause`, `resume`, `abort`, `redo` and `preflight` (pulse the phone for
the "can you feel this?" check, valid in setup and the preflight check only). `AppStatus` carries
`preflight_pending: {preflight_id} | null` (the pulse waiting for the operator's answer, which comes back as
`operator_preflight_answer` with that id) and `notice: string | null` (the last refusal in plain words, shown for
`session.refusalVisibleMs`). Neither is parsed out of a link line.

**Forms.** `put_doc` `form_row` carries `form`: `post_block` (after a measured block B1 to B5, or after B4 and B5 only when
`questionnaire.afterEveryBlock` is false, see "Changes in v6"; with its `segment` and `attempt`),
`end` (segment and attempt null) or `demographics`. The server writes the kind as given and refuses a `post_block`
row without a segment. The `end` answers may also carry optional items (see "Changes in v5").

**PCM frame**: 32 byte little-endian header (magic `PCM1`, version 2, segment number 1 to 10, attempt, sample format,
`chunk_index`, `frame_count`, `first_frame` uint64, `sample_rate`, channels) then raw samples. Chunk n+1 must
start at `first_frame + frame_count` of chunk n. A violation is recorded as a gap, never padded. The PCM header and the server's chunk index are the ONLY record of
chunk index and first frame: the tab logs no `mic_chunk` event per chunk (about 2000 lines a block), and the
validator's `PCM_GAP` check reads the server's `<prefix>.pcm_index.ndjson`, never the event log. The event log keeps
one `clock_audio` per `audio.clockAudioSampleIntervalMs` (1000).

**Haptic path and clock owner** (plan section 5b). Master time is the tab's `performance.now()`, so the TAB's
`HapticPort` is the protocol server: it runs the clock sync (t0 and t3 from `ClockPort.nowMs()`), sends the
pattern, and emits every phone event itself, including `phone_lost`. The Node hub only RELAYS haptic frames
verbatim between phone and tab by connection role (`hub.ts`: role from the first message, `hubRoute`), never
parses them for meaning and never writes events. The hub's one own message to the tab is `phone_link
{connected}`; it replays the phone's last `hello` and `arm` to a tab that attaches later. Messages: client
sends `hello`, `arm`, `sync_pong`, `pattern_ready`, `pattern_started`, `engine_stopped`, `heartbeat`,
`preflight_result`, and (Android only) `fired`. The tab sends `welcome`, `sync_ping`, `block_pattern {ahap,
start_at_client_ms, event_count}`, `stop_pattern`, `preflight_pulse`, and (Android only) `schedule`. Either side
may ping. The AHAP type has no `Metadata`; build it with `buildAhapPattern`.

**Haptic start order and sign.** The shell runs `syncClock`, THEN `pickT0`, then starts audio and haptic. The tab
sends `start_at_client_ms = masterToClientMs(est, T0) - hapticPreAdvanceMs` (`hapticStartAtClientMs`): a motor
that fires late has a positive pre-advance and is started earlier. The phone builds the player; if the start is
less than `minStartLeadMs` ahead it replies `pattern_ready {ok: false, error: "late"}`. Otherwise it calls
`start(atTime:)` once, right away, replies `pattern_ready` ok and sends `pattern_started` (with
`engine_time_s`, `engine_start_at_s`, `uptime_ms`, `requested_start_ms`) immediately, so
`haptic_pattern_started` is logged shortly after the send, not at the first beat. The shell aborts the block if
the phone is not ready by T0 minus `minStartLeadMs`. Block meta records `haptic_start_at_client_ms`,
`haptic_sync_offset_ms` and `haptic_sync_rtt_ms`; the validator rejects an RTT above `hapticSyncRttMaxMs`.

**Calibration and cue-only in the shell.** `CAL`, `CO_aud` and `CO_hap` run through the same `runSegment` T0 flow
as every block (events, block meta, beats, the closed WAV, abort); the audio lane's `runCalibration` and
`runCueOnly` do the analysis on the recording of that flow (their `record` hook). After a usable calibration run
the shell sets the new pre-advance on the haptic port (`HapticPort.setPreAdvanceMs`, `nextPreAdvanceMs`), so every
later block start uses it, and block meta records the value in force (`haptic_pre_advance_ms`). A run is usable
when at least `audio.calibrationMinFoundShare` (0.9) of the beats had a click pulse and a phone pulse found;
otherwise the `CAL` step is not complete and is redone. `calibration.json` (`CalibrationRecord`) is rewritten after
every `CAL` and cue-only segment of the page load: the runs, `haptic_pre_advance_ms`, `test_retest_pass` and
`cue_only_peaks` (clap-detector peaks per no-clap segment, zero is the pass value). Runs of an earlier page load of
the same session are not merged (their raw `CAL*.wav` files stay on disk).

**Calibration bookkeeping.** `CalibrationRun.pre_advance_applied_ms` is the pre-advance in force while the run was
recorded; `haptic_minus_click_median_ms` is the residual measured with it applied. The new pre-advance is
applied plus residual (`nextPreAdvanceMs`), so a recalibration never double counts. `OnsetStats.median_ms` is the
median of (detected onset frame minus `ctx_frame_nominal`), the round-trip output latency, comparable only
within one AudioContext run.

**Blocks** (decision A1): B1 game alone, B2 and B3 clap alone (first and second modality), B4 and B5 both.
`blocksForOrderGroup` is the one table. Odd participant numbers are `aud_first`, even `hap_first`
(`derivedOrderGroup`). Files per attempt, in `blocks/`: `<prefix>_<kind>_<modality>.json` and `.wav`, and
`<prefix>_beats.csv`, where prefix is `B2` for attempt 1 and `B2_a2` for attempt 2. Cue-only and calibration
segments use the id alone: `CO_aud.json`, `CO_aud.wav`, `CO_aud_beats.csv`, `CAL.json`, `CAL.wav`. A segment's
`modality` is `aud`, `hap`, `both` (calibration) or null. Block meta keeps the
plan's names `ctxT0_frame`, `sampleRate`, `wav_first_sample_ctx_frame`, `T0_master_ms`.

**Beat schedule**: `buildBeatSchedule(cfg, {T0_master_ms, ctxT0_frame, sampleRate})` returns rows
`{k, ctx_frame_nominal, t_master_nominal_ms, commanded, in_analysis}`. `k` is zero based, beat 0 is at T0,
the block length includes the lead-in (60000 / 750 = 80 beats since 3 Dec, the first 8 not in analysis, so 72 analysed).

**Safety helpers**: `sanitizeRunId` accepts only `r<number>` and returns null otherwise. `safeJoin` checks
each path segment (letters, digits, dot, underscore, hyphen, no `..`, no leading dot) and throws
`PathSafetyError`. The server adds a realpath check on top before touching the disk.

## Rules a lane must honour

- No magic numbers: take every tunable from `Config`. A missing tunable is a contract change.
- Emit `EventDraft`s through your port's `onEvent`. Only the logger assigns `seq` and `run`.
- The mic level goes to the operator page only, never the participant screen.
- Never discard raw roll rows or raw PCM. Never pad a PCM gap silently.
- Pause means abort inside a block: the operator `pause` command is valid between segments only; during a block
  it ends the block with `block_abort` (reason "pause") and the redo is a new attempt.
- Parsers (`parseLogEvent`, `parseLoggerClientMsg`, ...) check the discriminator and required keys only.
  Field types are checked by the compiler for producers, and by the validator (M1) for files.

## Changing a contract

1. Open the change here first: what changes, who produces, who consumes, and the new `protocolVersion` if a
   wire message or the PCM header changes.
2. Edit the type, its required-key table (`EVENT_DATA_KEYS`, `*_KEYS`), its sample in `samples/` and this
   page in one change. The compiler rejects a catalog event without a name or a sample, and a key table that
   names a key the type does not have.
3. Run `npm run check`. Tell the lanes that consume it. Lanes other than M0 do not edit `src/shared` in
   parallel with a running lane: report the need instead.
4. A change to what we measure or how a session runs also goes into [02_decisions.md](02_decisions.md).

## Swapping a port for a fake (or a real one)

`ports.ts` defines `ClockPort`, `GamePort`, `HeadTrackerPort`, `HapticPort`, `AudioPort`, `LoggerPort`. Each
has `status()` returning `LinkStatus {name, state: ok | warn | fail, detail}`, one line on the preflight
screen, and `dispose()`. The session shell takes a `Ports` object and never constructs a real implementation
itself, so a swap is a different object at the composition point.

```ts
const clock = new FakeClock();
const ports: Ports = {
  clock,
  logger: new FakeLoggerSink(),
  audio: new FakeAudioPort({ clock }),
  haptic: new FakeHapticPort({ clock }),   // wraps a FakePhone that speaks the real protocol
  game: new FakeGame({ clock }),
  head: new FakeHeadTracker({ clock, script: [{ at_ms: 2500, dir: "left" }] }),
};
```

To replace one fake with your real lane code, implement the same interface and change that one line. Fakes
use the `ClockPort` for all timing, so a whole block runs in virtual time: `clock.advance(ms)` drives it.
`tests/fake-block.test.ts` is the worked example (one combined haptic block, ordered events, contiguous PCM,
phone start at T0). Fakes live in `src/fakes/`, `src/app/game/fake-game.ts` and
`src/app/head/fake-head-tracker.ts`, and must not be imported by real code paths. To test a new component
alone, write a fake of its neighbour against the port, not a mock of its internals.

## Decisions M0 made where the docs were silent

1. `t_sim_ms` is top level (the text of plan section 6 says events carry it beside `t`; its JSON example puts
   it inside `d`).
2. Block length includes the lead-in. `k` starts at 0.
3. The mic is recorded in every block including B1, so every block has a WAV. Raw data cannot be recovered
   later, and a quiet B1 gives a noise floor. B1 has no beats file (no cue).
4. Practice is two segments, `PR1` and `PR2` (first cue plus game, second cue plus game), loggable like blocks.
5. Roll sign: positive roll means the head tilts to the participant's right and emits `ArrowRight`.
6. Additions to the vocabulary and protocols (all small): events `phone_preflight`, `operator_command`;
   messages `welcome`, `pattern_ready`, `stop_pattern`, `preflight_pulse`, `preflight_result`, `open_session`,
   `put_doc`, `pcm_end` and the pcm acks.
7. `HapticPort.startBlock` resolves on `pattern_ready`; `haptic_pattern_started` follows at once (see v2 changes).
8. The reference beat schedule lives in `src/shared/schedule.ts` so click, pattern and analysis share one
   implementation.
9. The server has one port: `serverHttpPort` and `wsPort` are both 8080 (changed in v3; it was 8080 and 8081).

## Changes in v2 (independent contract review, 2026-12-02)

Must-fix:
1. **Haptic control path.** The hub relays, the tab is the protocol server and emits all phone events
   (`hub.ts` new; haptic.ts, events.ts header, config comment, operator protocol updated). Why: master time can
   only be stamped by the tab, so sync and logging cannot live in Node. `operator_status` now carries only the
   app status, which includes the phone status and port links.
2. **Pre-advance sign.** Subtracted from the phone start (`hapticStartAtClientMs`); a late motor starts earlier.
   `CalibrationRun.pre_advance_applied_ms` added, `nextPreAdvanceMs` defined. The fake used to add it.
   Test `fake-block.test.ts` fails if the sign flips.
3. **Segment ids** `CO_aud`, `CO_hap`, `CAL` (PCM numbers 8 to 10), block kinds `cue_only` and `calibration`,
   modality `both`, `cueOnlySpec`, `calibrationSpec`. `protocolVersion` and the PCM frame version are 2.
4. **No overwrite on redo.** `segments_seen`, `attempt_exists`, attempt is any integer of 1 or more.
5. **Start order and record.** `minStartLeadMs` (500), `pattern_ready` "late", `pattern_started` at once with
   `engine_start_at_s`, `haptic_pattern_started` carries it too, block meta `haptic_start_at_client_ms`,
   `haptic_sync_offset_ms`, `haptic_sync_rtt_ms`, config `validation.hapticSyncRttMaxMs` (20).

Should-fix: `buildAhapPattern` and `patternTimeMs` (no `Metadata`), beat rows built once with `ctxT0_frame`
passed to audio (`AudioBlockStart.ctxT0_frame`), recording window and `expectedWavFrames`
(`timing.recordTailMs` 1000), form item keys in `forms.ts`, `OnsetStats.median_ms` definition, and the
documented rules on `t_sim_ms`, pause, server restart and resume.

Shared-file changes outside these lanes' areas that M3 and M4 should know about: none touch head or game events,
`HeadTrackerPort`, `GamePort`, or head and game config. `SegmentId` is wider (three more members),
`block_start.d.modality` also allows `both`, and `network.protocolVersion` is 2.

## Changes in v3 (integration pass, 2026-12-02)

1. `LoggerPort.open` returns `{session_folder, segments_seen}` (was `{session_folder}`); `FakeLoggerSink` returns an
   empty `segments_seen`. `SegmentSeen` lives in `protocols/logger.ts` (server and machine import it).
2. The tab has ONE hub socket (see "One hub socket per tab").
3. Operator protocol: `OperatorCommand` gains `preflight`; `AppStatus` gains `preflight_pending` and `notice`.
   The operator page uses them instead of reading the "vibration" and "message" link lines.
4. `log_error` has an optional `ref` (`LogErrorRef`); the `[doc:N]` and `[pcm:...]` text prefixes are gone.
5. `network.wsPort` is 8080, the same as `serverHttpPort`. The Swift app's default port and its fixture follow.
6. `form_row` carries `form`.
7. `mic_chunk` is no longer emitted (the type stays so an old log still parses). Gaps are found from the PCM index.
8. Lane tunables moved into `src/shared/config/`: `audio.dsp` (masking noise, click decay, envelope, clap detector,
   calibration analysis), `audio.calibrationMinFoundShare`, `tilt.calibrationTimeoutMs`, `tilt.statsWindowFrames`,
   `tilt.faceLostWarnShare`, `tilt.noFrameFailMs`, `tilt.cameraWidthPx`, `tilt.cameraHeightPx`, `game.fpsWarnBelow`,
   `haptic.probeTimeoutMs`, `haptic.preflightGraceMs`, `haptic.readyMinWaitMs`, `haptic.maxEstimateAgeMs`,
   `haptic.clockSync` (the estimator), and `session.syncClapAtBeats`, `syncClapPromptBeats`,
   `statusPublishIntervalMs`, `setupStepTimeoutMs`, `loggerConfirmMs`, `refusalVisibleMs`. Defaults are the old
   values, so nothing measured changes; all of them are written to `session.json` with the rest of the config.
9. `HapticPort` gains `preAdvanceMs()` and `setPreAdvanceMs(ms)`; `CalibrationRecord` gains `cue_only_peaks`;
   the test-retest verdict compares the implied pre-advance (`nextPreAdvanceMs`) of the last two runs.
10. Event time: the validator's "monotonic `t`" rule is per run and source plus a back-date limit across sources
    (`validation.eventBackdateMaxMs`), not per run. Found in the first real run: game events are stamped with
    simulation time and logged a frame later, so they land behind head and phone events. The game keeps its exact
    stamp (deterministic, pinned by golden tests); the log is not re-sorted.
11. The conductor re-logs the phone's current `phone_connected` and `phone_armed` when logging starts at login (the
    hub replays them while the session folder is still opening, before there is a log to write them to).
12. `network.protocolVersion` stays 2: tab and server always come from one checkout, and the phone's protocol did
    not change.

## Changes in v4 (audio clock step, 2026-12-03)

Found in session P75: `master_ms - ctx_frame / sample_rate` stepped by +84 ms at CO_aud and +89 ms at B5, the two
blocks that followed more than 30 s of silent output. Chrome stops feeding the output device after a stretch of
silent output (the mic worklet reaches the destination only through a gain of 0); when the masking noise starts,
the context clock pauses while the device restarts. The old flow read the mapping for `ctxT0_frame` before the
noise started, so every beat frame of those blocks (beat rows, DTW reference, phone start) was off by the pause.

1. `AudioPort` gains three OPTIONAL methods: `startOutput()` starts the masking noise (same level and fade) before
   T0 is picked; `stopOutput()` stops it when no block follows; `sampleMapping()` reads `getOutputTimestamp()` now,
   logs it as `clock_audio` and returns it. `startBlock` adopts a noise that `startOutput` started instead of
   starting a second one; `stopBlock` also stops that noise when no block is active. The 1 Hz `clock_audio` sampling
   stays. A port without these methods (the fakes) skips the settle, so the fakes did not change. Producer: the
   audio lane (`WebAudioPort`). Consumer: the session shell (`block-flow.ts`).
2. Block flow order: noise at Next, then the phone clock sync (vibration segments), then the settle loop (poll every
   `audio.outputSettlePollMs`; settled when the last `outputSettleAgreeingPairs` sample pairs agree within
   `outputSettleToleranceMs`, every sample fresh within `outputSettleMaxSampleAgeMs` and read at least
   `outputSettleMinRenderMs` after the noise started; a repeated, frozen timestamp is no agreement), THEN `pickT0`
   and `ctxT0_frame` from the settled mapping. A settle that does not finish within `outputSettleTimeoutMs` does
   not stop the block: T0 is taken from the latest sample, the block is flagged and the operator is told. A pause
   or abort during the settle stops the noise and starts nothing. In the normal case Next to T0 is about 600 ms longer
   for a sound block (500 + 2 x 50, plus timer slack: 614 ms measured in headless Chrome), and for a vibration block
   600 ms minus the sync time (rounded up to the 50 ms poll), never less than 100 ms. The participant sees "Get
   ready" that much longer; the countdown itself is unchanged.
3. New event `sys/output_settle` `{settled, waited_ms, samples, last_step_ms}`, logged before `block_start` by a
   shell whose port supports the settle.
4. Tolerated PCM gap: when the server reports gaps that are all forward (no missing chunk) and lose at most
   `audio.pcmGapToleratedMs` in total, and the server wrote every frame the port sent, the block completes,
   flagged: new event `sys/pcm_gap_tolerated` `{missing_frames, gap_count, tolerated_frames}` before `block_end`,
   new OPTIONAL block meta key `pcm_gap_frames` (absent when the recording is whole). The WAV is never padded:
   realign on the chunk index's `first_frame`. A missing chunk or a larger loss still fails the block (redo).
   `LoggerPort.endPcm` returns an optional `frames_written` (the server's count, from `pcm_done`) for that check.
5. Validator: `MAPPING_JUMP` (warning) when consecutive `clock_audio` samples step by more than
   `validation.clockAudioStepWarnMs`, from the last sample before `block_start` to `block_end`;
   `PCM_GAP_TOLERATED` (warning) when the chunk index confirms the meta's `pcm_gap_frames`, else the gaps stay
   `PCM_GAP` errors. A config snapshot older than v4 is judged with today's defaults for these two values.
6. New config: `audio.outputSettle*` (six values), `audio.pcmGapToleratedMs`, `validation.clockAudioStepWarnMs`.

## Changes in v5 (optional end-of-session items, 2026-12-04)

Additive only. Nothing that was required changes, no event shape changes, and the phone protocol and the iOS
fixtures are untouched (`protocolVersion` stays 2; `tools/export-protocol-fixtures.ts` output does not change).

1. `end` form answers may carry nine OPTIONAL keys, asked once at the end of the session: `rating_vibration_felt`,
   `rating_belt_comfort`, `rating_click_volume` (integers 1 to 7, same scale as the ratings), `age_band`,
   `handedness`, `music_training`, `gaming_frequency`, `vision` (one of the stored values in
   `DEMOGRAPHIC_VALUES`), and `comment` (text, trimmed, at most `COMMENT_MAX_CHARS` characters). Wording is a
   placeholder owned by the questionnaire lead; the list of every item is in [07_questionnaire_items.md](07_questionnaire_items.md).
2. `forms.ts` gains `DEMOGRAPHIC_ITEMS`, `DEMOGRAPHIC_VALUES`, `COMFORT_ITEMS`, `COMMENT_ITEM`, `COMMENT_MAX_CHARS`,
   `OPTIONAL_END_ITEMS` and `FORM_OPTIONAL_ITEMS`. `FORM_ITEMS` and `missingFormItems` are unchanged: they mean
   REQUIRED items, so a submission without any extra is still complete and an old session folder still validates.
3. `FORMS_CSV_COLUMNS` has the nine keys APPENDED after `preference_reason`; every earlier column keeps its
   position. A skipped item leaves its cell empty (and its key out of `answers_json`). A `forms.csv` written
   before v5 has the shorter header and is read by column name, so readers must not assume the new columns exist.
4. The `FormKind` `demographics` stays unused: the age band and the other background items travel in the `end` form,
   so the state machine, the agenda and the `form_row` kinds are unchanged. A filled-in item must be in range
   (`checkForm` rejects an out-of-range one); a blank one is simply left out.
5. Privacy: an age band only, no name, no exact age. The answers stay in the local session folder like all other
   data.

## Changes in v6 (a questionnaire after every measured block, 2026-12-07)

Additive only. The phone protocol and the iOS fixtures are untouched: `protocolVersion` stays 2 and the output of
`tools/export-protocol-fixtures.ts` does not change (its test passes). No event shape changes: still one
`form_submitted` per form, with `form` `post_block` and the block in the event's `block`; the `form_row` shape is
unchanged.

1. New config group `questionnaire` with one tunable, `afterEveryBlock` (default true). It is part of the config
   snapshot in `session.json` and the `config_snapshot` event. True: a form follows every measured block B1 to B5
   (never practice, cue-only or calibration). False: forms only after the two combined blocks with the original nine
   items, exactly as before v6. The URL flag `?forms=combined` sets it to false for one session.
2. `blocks.ts`: `blocksForOrderGroup(group, formsAfterEveryBlock = true)` sets `formAfter` accordingly. The planner
   passes the config value.
3. `forms.ts` adds `LEGACY_RATING_ITEMS` (the original three), `NEW_RATING_ITEMS` (`rating_claps_match`,
   `rating_concentration`, `rating_attention_split`, `rating_steering_affected`, integers 1 to 7), `RATING_ITEMS` (all
   seven), `BlockFormKind`, `POST_BLOCK_ITEMS_BY_KIND`, `blockFormKind(kind)` and `postBlockItems(kind?)`. Required items per
   block kind: game alone, the six TLX; clap alone, six TLX plus `rating_follow_beat`, `rating_cue_intuitive`,
   `rating_claps_match`, `rating_concentration`; combined, those ten plus `rating_distraction`, `rating_attention_split`,
   `rating_steering_affected`. `FORM_ITEMS.post_block` stays the ORIGINAL nine items and is what applies without a
   block kind. `missingFormItems(form, answers, blockKind?)` takes the kind.
4. `FORMS_CSV_COLUMNS` has the four new keys APPENDED after the v5 optional end items; every earlier column keeps its
   position. A form that does not ask an item leaves its cell empty (the key is also absent from `answers_json`). A
   `forms.csv` written before v6 has the shorter header and is read by column name.
5. State machine: a post-block form agenda step carries an optional `blockKind` (present only when the flag is true),
   and the conductor snapshot's `form` carries it (null when absent). The submit check and `cleanAnswers` use it.
6. Validator: per-block forms and their keys are required only when the session's own config snapshot says
   `questionnaire.afterEveryBlock` is true. A snapshot without the value (every session before v6) or with false keeps the
   original rule: a form with the original nine keys after B4 and B5. The validator reads the value from the session's
   `session.json`, never from today's default.
7. The wording of the new items is a placeholder owned by the questionnaire lead; two left-hand labels are
   reconstructions to confirm (see [07_questionnaire_items.md](07_questionnaire_items.md)).
