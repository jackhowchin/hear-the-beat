# Engineering plan (v3, 2026-12-02)

v3 (2 Dec): the iPhone is the first-choice haptic client (native Swift app BeatPulse, one pattern per
block started once, section 5b). The Android web page is a backup only. No teacher feedback arrived,
so the pre-study is unchanged.

Status: ready to implement from Wednesday 2026-12-02; the day-by-day launch sheet is in
[04_wednesday_runbook.md](04_wednesday_runbook.md). v1 folded in an independent design review of v0
(timing model rewritten, Thursday redefined, contract gaps closed). v2 adds the owner's decisions:
Thursday tiers agreed, gray-box three.js game, audio hardware, data folder inside the repo, and a
phone-agnostic haptic client (superseded by v3: iPhone first, Android as a backup). Claims marked
**[verify]** are assumptions that a spike in section 10 must confirm or kill. What is settled and what
needs a human is in [02_decisions.md](02_decisions.md).

The scientific plan is in [00_prestudy.md](00_prestudy.md) and is not reopened here. This document
answers one question: **what do we have to build so that the data we collect is trustworthy, and in
what order?**

---

## 1. What "up and running on Thursday" means

Thursday 2026-12-03 is a working session with the team, not a polished release. Three tiers, so a
slip costs polish and never data quality.

**Must (the measured vertical slice):**

1. `npm run session` starts the rig on Jack's laptop.
2. One **auditory combined block** and one **haptic combined block** run end to end: head tilt steers
   the game, claps are recorded, the click or the phone vibration delivers the beat.
3. Each block produces a session folder with: the beat schedule, raw head-roll stream, game events,
   phone fire log, the **raw mic WAV**, all on the clocks defined in section 5.
4. The validator reads that folder and prints PASS (or a list of problems).
5. The acoustic latency calibration (section 5) has been run and its numbers are in `calibration.json`.
6. A paper walk-through of the whole session with the team: instructions, forms, checklist.

**Should (a must for the pilot on 4 to 5 Dec):** the full session state machine with practice and all
5 blocks in the counterbalanced order, in-app 1 to 7 ratings and NASA-TLX (paper stays the fallback),
the minimal operator page (section 7).

**Later (after Thursday, before the 7 Dec freeze):** CSV export tool and synthetic session generator
(Jan), headless dry run, calibration test-retest across days, resume and redo polish.

Be honest about the limit: tuning (tilt thresholds, clap detection, difficulty, vibration strength,
masking level) needs real people and cannot be done in one day. Thursday proves the **rig and the
data**, the pilot proves the **parameters**. The critical path is not code, it is the phone, the
network and the physical spikes (section 10), so those start first.

## 2. Design rules

1. **Log raw, derive later.** Store the raw head-roll stream, the raw mic WAV, the beat schedule and
   the game events. Tilt counts, clap peaks, DTW and error rates are computed offline and can be
   recomputed with new thresholds without rerunning a participant.
2. **Two named timelines, one mapping.** The **audio timeline** (AudioContext frames) carries the cue
   times, the mic samples and therefore the claps. The **master timeline** (`performance.now()` of the
   laptop tab) carries game, head, phone and UI events. The mapping between them is sampled and
   logged. The precision-critical pair (cue onset versus clap) lives entirely on the audio timeline.
3. **Measure the cues where the claps are measured.** Latency calibration records both cues and the
   claps on the same clap microphone, so input latency cancels and nothing depends on a browser's
   reported latency estimate (section 5).
4. **Deterministic stimulus.** The game and the beat schedule are pure functions of a seed and a
   config. Same seed plus same inputs gives byte-identical event lists. A golden test enforces it.
5. **Central config, no magic numbers.** Tempo, thresholds, block length, seeds, key mappings and
   file layout live in `src/shared/config/`. Anything that changes at runtime is logged.
6. **Docs are the contract.** If code and docs disagree, stop and fix one of them on purpose.
7. **Crash-safe by default.** Append-only event log with sequence numbers and acknowledgements, audio
   streamed in chunks, so a crash loses at most the current block.
8. **Pure cores, thin shells.** Tilt detector, beat scheduler, session planner, game sim, clock
   estimator and WAV encoder are pure functions with unit tests. Browser APIs sit in thin wrappers.

## 3. System overview

```
                       ┌────────────────────── laptop (Chrome + Node) ───────────────────────┐
  webcam ──► MediaPipe ──► tilt detector ──► ArrowLeft/Right ──► game sim ──► participant screen
                       │        │ raw roll ~30 Hz                    │ events                 │
  clap mic ──► AudioWorklet ──► raw PCM chunks (frame-stamped) ─┐    │                        │
                       │                                         ▼    ▼                        │
  headphones ◄── Web Audio: click + masking noise        logger client ──ws──► Node server ──► data dir
                       │                                              ▲   │                    │
                       │   beat schedule chunks + clock sync (ws, router)  │ operator page (own device)
                       └───────────────────────────┬──────────────────┴────┘
                                                   ▼
                                       iPhone app BeatPulse (Core Haptics)
```

Four programs, one repo:

| Program | Runs on | Job |
|---|---|---|
| **App** (`src/app`) | Laptop, Chrome, one full-screen tab | Game, head tracking, audio engine (click, masking, mic recording), session state machine, logger client |
| **Server** (`src/server`) | Laptop, Node | Serves the app, the phone page and the operator page, WebSocket hub, clock-sync responder, writes the session folder, validator |
| **Haptic client** (`ios/`, backup `src/phone`) | The phone: the BeatPulse iPhone app (section 5b); an Android Chrome page only as a backup | Clock sync, receives one pattern per block, starts it on time, reports the start, ARMED and engine state, preflight pulse |
| **Operator page** (`src/operator`) | Operator's own phone or laptop | Block controls, status (phone armed, mic level, block state), notes. Never on the participant's screen |

Stack: TypeScript, Vite, vitest, Node 24 with `ws`, **three.js** for the game view (gray-box, see
section 8). MediaPipe Tasks Vision (Face Landmarker) with the WASM and model **self-hosted**, version pinned.

## 4. The sound question: schedule-driven click, not a pre-rendered song

Decision (recommended): the beat is a **schedule** (a list of beat times from tempo, block length
and a lead-in), and each channel renders that same schedule:

- Auditory: a short click sample scheduled sample-accurately with Web Audio (`start(when)`).
- Haptic: the same schedule sent to the phone, which fires a vibration pulse at each time.

Why not a ready-made WAV of a song: (1) a WAV cannot drive the phone, so the haptic condition needs
a schedule anyway, and two sources of truth is how modality effects sneak in; (2) the schedule **is**
the reference for DTW, nobody has to detect kicks in audio to know when the beat was; (3) changing
tempo after the pilot is a config change, not a re-render; (4) the pre-study specifies a steady
metronome-like beat, not music.

What Jack the musician can still do cheaply: choose or record the click **sound**. It needs an
**abrupt onset** (1 to 5 ms attack, any decay, roughly 30 to 60 ms long) so the onset time is
unambiguous, and it must not be fatiguing over a block (60 s since 3 Dec, 3 min in the original plan). Also the masking noise colour. About 20
minutes, no architecture change. Making real music or a song is out of scope (see the pre-study's
"We will not" list and the scope note in the decisions log).

Claps are **detected offline** from the raw WAV (peak detection with refractory period, as the
pre-study says, with the detector input high-passed so the motor buzz is not a clap). The live app
shows nothing about claps to the participant. The operator page shows a level meter (section 7).

## 5. Clock and timing model

Everything that matters scientifically is the time difference between a cue and a clap, so latency
honesty is the core engineering job. v0 had this wrong (it spread the chain over three clocks and
subtracted a latency nobody had measured). v1 puts the whole chain on one timeline.

**Audio timeline.** One `AudioContext` plays the click and masking noise and records the mic through
an AudioWorklet. The click is scheduled at context time `ctxT0 + k*IOI`. The WAV's first sample is
anchored to a **context frame number** (`currentFrame` in the first worklet `process()` call), and the
actual `sampleRate` is stored, never assumed. Cue times and clap times are therefore on the same
sample clock with no browser latency estimate in between.

**One audio device for mic and headphones.** Mic input and headphone output must sit on the **same
physical device**, so one crystal drives both. Separate input and output devices can drift several ms
over a block (60 s since 3 Dec, 3 min in the original plan) and Chrome bridges them with resampling. Hardware on hand: closed-back wired
headphones, a Focusrite Scarlett interface, and the MacBook's built-in mic. Options, in order of
preference:

1. **Built-in mic plus the headphones in the Mac's headphone jack.** One clock, no extra hardware,
   portable for whoever runs sessions. Default. Needs macOS Mic Mode set to Standard.
2. **Scarlett mic input plus headphones on the Scarlett.** One clock, a better mic closer to the
   hands. The fallback if spike S3 shows the built-in mic fails (recall, leakage, processing).
3. Never mix them (built-in mic with Scarlett headphones, or the reverse): two clocks.

Spike S3 picks between 1 and 2 with real claps. Set the device sample rate to 48 kHz and the lowest
buffer size the interface allows (it is the buffer size, not a bitrate, that sets latency). Chrome
chooses its own buffer, so this does not make latency zero. The calibration measures whatever it is,
and constant is all we need. Hardware names go into `session.json`. If one device is ever impossible,
calibrate at full block length and compare first-10 versus last-10 offsets.

**Master timeline.** `performance.now()` of the single app tab, millisecond floats. Used for game,
head, phone and UI events, where tens of ms do not matter (tilts per minute, error rate). The mapping
audio frame to master ms is sampled periodically (`getOutputTimestamp()`) and logged **[verify]**.

**Run, attempt, T0.** Every page load is a **run** with `run_id` and its own clock origin (a reload
resets `performance.now`). Every block start is an **attempt** (a redo gives attempt 2). The session
shell picks `T0` for a block as master "now + 2 s" and each channel converts it with its logged
mapping. Nobody else picks T0.

**Haptic path.** (The iPhone path in section 5b sends one pattern per block and starts it once; the
rest of this paragraph is the Android backup design.) Phone and laptop clocks differ and drift against each other (several ms per 3
minutes). NTP-style ping-pong over the WebSocket gives an offset (min-RTT filtered), re-estimated
about once per second; every probe is logged. The laptop sends the schedule in **rolling chunks**
(next 8 beats, every few seconds) translated with the current offset, so drift is re-targeted, not
accumulated. On the phone, schedule with a coarse `setTimeout` to about 15 ms before the target,
then spin-wait on `performance.now()`. The phone reports the actual time of each `vibrate()` call.
Fallback if timing fails: one `vibrate([on, off, ...])` pattern per chunk, timed by Android itself
(pattern length limits are implementation-defined, so chunk it) **[verify]**.

**Latency calibration (primary method, replaces the v0 loopback plus accelerometer):**

1. Put a headphone earcup against the clap mic and the phone motor against the mic or the table next
   to it.
2. Fire a full-length block (about 3 minutes at the real IOI) of clicks (earcup) and pulses (phone)
   on the **real schedule** through the **real pipeline**.
3. Detect both onsets **in the same mic WAV**. Define onset as the first sample where the envelope
   crosses 20 percent of that pulse's peak, identically for both cues.
4. Haptic pre-advance = median(onset_haptic minus onset_click), applied when scheduling the phone so
   the two cues are equal in **physical onset by this definition**. Input latency cancels because the
   claps take the same path through the mic.
5. Store mean, SD, first-pulse outlier and drift (first 10 versus last 10) in `calibration.json`.
6. Run it at the start and the end of every test day, and twice on Thursday, as a test-retest check
   (pass: medians within 2 ms).
7. **Cue-only, no-clap segment** per modality (20 beats, participant still, the real rig worn): the
   detector must find zero peaks. Otherwise a click leaking from the cups or the motor buzz conducted
   to the mic would be scored as a perfect clap.

What not to claim in the report: that the cues are equal "at the body". Claim equal physical onset by
the stated definition, and state the residual felt-versus-heard difference as a limitation. Nobody
has published a latency figure for Android vibration (estimate 20 to 80 ms with a ring-down of 50 ms
or more), so it is measured, not assumed.

**Analysis consequences (for Jan, M7).** A constant residual latency difference does **not** cancel
in DTW on absolute timestamps; it shows up in every matched pair and would read as a modality effect.
So: (1) the primary modality contrast is the **dual-task cost** within each modality (combined minus
alone), where a constant offset cancels; (2) freeze the DTW variant before the pilot (open-begin and
open-end or a crop to the analysis window, cost on onset times, normalised per matched pair, lead-in
excluded); (3) report two offset-robust companions: asynchrony SD (or circular resultant length) and
inter-clap-interval CV. Mean asynchrony needs the calibration spread stated alongside it.

**Platform rules that bite if forgotten** (from the feasibility research):

- Mic: `getUserMedia` with `echoCancellation`, `noiseSuppression`, `autoGainControl` all `false`,
  verified with `getSettings()` and a real clap test. Select the intended mic by `deviceId` (a headset
  may take over the input). Check that macOS "Mic Mode" is Standard, not Voice Isolation **[verify in S3]**.
- Do not force `sampleRate`. Write the actual rate into the WAV header, header written last.
- Everything on the participant side lives in **one browser tab**, full screen, laptop on mains
  power, so there is one `performance.now()` timebase and no background throttling.
- Pin the Chrome version on laptop and phone, log versions, turn off auto-update. Chrome's Local
  Network Access rules are changing (prompt shipped in Chrome 142, WebSocket gating planned from about
  Chrome 147). A laptop-hosted plain-http page talking to the same LAN is not gated by the documented
  rule, but never host the phone page on a public origin.
- (Android backup only) `navigator.vibrate` needs **sticky user activation**: after any page load nothing vibrates until
  someone taps. The phone page has a **tap-to-arm** step and reports ARMED or NOT ARMED to the operator.
- Wake Lock and DeviceMotion need a secure context and a plain-http LAN page is not one. v1 does not
  rely on either: maximum screen timeout, battery saver off, pinned screen, and the accelerometer is
  dropped. A full-screen touch-swallowing overlay stops belt contact from tapping the screen.
- Phone notifications vibrate. Phone in airplane mode with Wi-Fi on, no SIM data, accounts not syncing;
  test whether Do Not Disturb also blocks web `vibrate()` **[verify in S1]**. Same on the laptop: macOS
  Focus on, so no system sound lands in the headphones. System volume and output device fixed and noted.
- Keep the laptop awake and the tab visible (`caffeinate`); the clock stops during OS sleep.
- Self-host MediaPipe: `@mediapipe/tasks-vision` (pin the exact version with `npm view`), its wasm
  folder and `face_landmarker.task`. Test with Wi-Fi switched off.
- Clapping puts a hand in front of the face and landmarks drop out then. The tilt detector holds its
  state through short dropouts (about 300 ms) and logs `face_found`. Participants clap at chest or lap
  height, mic there too. The validator reports `face_lost` time per block, and the pilot compares it
  between game-alone and combined blocks, because raised hands would otherwise read as dual-task cost.

## 5b. The haptic client: iPhone first (v3, 2026-12-02)

Decision T8: the haptic cue comes from an **iPhone running a small native Swift app, BeatPulse** (folder
`ios/`), built with Core Haptics and installed from Xcode with a free Apple ID, never through the App
Store. The Android web page described in section 5 is a **backup only**, built only if the iPhone
spike (S1-iOS) fails. A web page cannot vibrate an iPhone (Safari and every iOS browser use WebKit,
which has no Vibration API), which is why the iPhone needs its own app.

**Design: one pattern per block, started once.** The laptop builds the block's pattern from the same
beat schedule the click uses: an AHAP-style dictionary (Core Haptics' own JSON pattern format) of
about 80 `HapticContinuous` events (60 s block since 3 Dec; 240 at the original 180 s) of 400 ms (the shape is a config value, see decision T11; the short
transient and 60 ms shapes were too weak through the belt) with times in seconds relative
to the block start. It sends it in one message before the block. The app turns it into a
`CHHapticPattern`, makes one player and starts it with one `start(atTime:)` call. After the start,
beat-to-beat timing sits on the haptic engine's own clock, so Wi-Fi jitter between beats does not
exist. There are no rolling chunks. One `HapticContinuous` event is capped at 30 s by Core Haptics, so
a long continuous event is never used.

**Start alignment.** The phone cannot know laptop time, and the start offset would otherwise differ
from block to block (that would not cancel in the dual-task cost). The master clock is the app tab's
`performance.now()`, so the **tab** is the protocol server: the Node hub only relays haptic frames
between phone and tab and never writes events. Before each block the tab and the phone run the
NTP-style ping-pong from section 5 (monotonic phone clock, `ProcessInfo.systemUptime`, min-RTT
filter), then the session shell picks T0. The tab sends `start_at_client_ms` = T0 converted to the
phone's clock **minus** the calibrated pre-advance (a late motor must start earlier). The app
converts it to engine time (it samples `engine.currentTime` and uptime together), calls
`start(atTime:)` right after building the player and reports `pattern_started` at once. If the lead
is below a minimum it answers `late` and the block is aborted, not started badly.

**What is and is not logged.** Core Haptics has no per-event callback, so there is no per-beat
`fired` time on iOS. The block record is the start record plus the nominal beats; the real onsets are
measured acoustically by the section 5 calibration. `vibrate_fired` in the event vocabulary becomes
one `haptic_pattern_started` event per block for iOS (the Android backup would still log per beat).

**Drift.** The engine clock and the laptop audio clock can drift apart over a block (60 s since 3 Dec, 3 min in the original plan). Spike S5-iOS
measures the first 10 versus the last 10 onsets. If the drift exceeds 2 ms, the event times are
stretched by the measured ratio (one config constant, `haptic_time_scale`) and the calibration
re-run.

**Engine lifecycle.** `playsHapticsOnly = true`, `isAutoShutdownEnabled = false`, `stoppedHandler` and
`resetHandler` restart the engine and report `engine_stopped {reason}` to the server. A block whose
engine stopped mid-block is flagged invalid by the validator.

**Keeping the phone clean during a session** (checked against Apple documentation and forum reports,
not yet on our hardware):

- Foreground app, Auto-Lock set to Never, `isIdleTimerDisabled = true`.
- **Guided Access with Touch turned off**, so the belt cannot tap the screen (the iPhone equivalent of
  the Android touch overlay).
- Settings > Accessibility > Touch > Vibration must be **on**. When it is off Core Haptics is silent
  without an error and nothing in code can detect it. So every haptic block is preceded by a
  **preflight pulse** and the operator asks "can you feel this?".
- Do Not Disturb or a Focus on; notifications off. Airplane mode with Wi-Fi turned back on
  **[verify that Wi-Fi stays joined after a restart]**.
- Local Network permission granted once, in the foreground, at setup. The app declares
  `NSLocalNetworkUsageDescription` and `NSAllowsLocalNetworking` (plain `ws://` to the laptop's LAN
  address). If `URLSessionWebSocketTask` shows timing trouble, switch to `NWConnection`.
- An iPhone Personal Hotspot probably blocks client-to-client traffic on iOS 18 and later
  (unverified), so it cannot be the network. The room Wi-Fi test (decision D7) or a travel router
  decides.

**Distribution.** Xcode 26 with a free Apple ID; the Mac needs Developer Mode switched on on the
phone (Settings > Privacy & Security). A free-account build and its profile expire after 7 days and
are renewed by running the app from Xcode again. Install the final build on freeze day (Mon 7 Dec),
which covers the sessions of 9 to 11 Dec. `ios/Local.xcconfig` holds the team ID and is git-ignored.

**Protocol** (JSON over WebSocket; the same hub serves any client):

| Direction | Message | Meaning |
|---|---|---|
| client to server | `hello {client, model, os, app_version}` with `client` one of `ios-native`, `android-web` | Identify and log the device (exact iPhone model goes into `session.json`) |
| client to server | `arm {armed}` | iOS: engine running, app in the foreground, ready. Android: tap-to-arm done |
| both | `sync_ping` and `sync_pong` with timestamps | Clock offset estimation (min-RTT filtered), run before every block and about once per second inside a block |
| server to client | `block_pattern {block, attempt, ahap, start_at_client_ms}` | The whole block's pattern and when to start it, in the client's clock, pre-advance applied |
| client to server | `pattern_started {block, attempt, engine_time_s, uptime_ms, requested_start_ms}` | The record of the one start call |
| client to server | `engine_stopped {reason}` | The haptic engine stopped; the block is invalid |
| client to server | heartbeat | Loss detection, `phone_lost` after a gap |
| server to client | `schedule {block, attempt, beats}` | **Android backup only**: rolling chunk of beat times |
| client to server | `fired {block, k, t_client_ms}` | **Android backup only**: per-beat fire time |

**Evidence status.** Researched 2026-12-02 from Apple documentation, forum reports and app-store
listings, nothing run on hardware yet. No published figure exists for Taptic Engine onset latency or
jitter, and Apple does not state outright that a future `start(atTime:)` time is honoured, so both
are measured in S1-iOS and S2. Existing iPhone apps (Haptics Explorer, Haptics Simulator, Haptic
Feedback Tryout, HapticSync, TACT) have no network or remote trigger and cannot be the receiver; they
are useful as manual feel tests (load a pattern, loop it, strap the phone on). Pythonista and Pyto
could reach Core Haptics through an Objective-C bridge, but no working example exists and Xcode is
already installed, so they are not used.

The report names the exact iPhone model and iOS version and does not say "phone vibration motor"
generically: a Taptic Engine is a different actuator from a typical Android motor. Use **one
dedicated phone for all 16 participants** so the motor is identical across participants.

## 6. Data contract (what Jan and the analysis will read)

Session folder, default location `data/` **inside the repo, git-ignored** (the ignore rule is in
`.gitignore` and the validator refuses to run if `data/` is tracked). Never run `git clean -x` here.
The folder is not in an iCloud-synced location on the development laptop (checked); check the same on
any other machine that runs sessions. One folder per participant session.

```
P07_2026-12-09T13-02/
  session.json            participant no, order group, config snapshot (all constants), seeds, git hash, Chrome versions, hardware names (mic, headphones, phone model)
  calibration.json        latency measurements, pre-advance applied, test-retest history
  events.ndjson           raw, append-only, one JSON object per line (source of truth)
  head_roll.csv           run_id, t_ms, roll_deg, face_found, frame_t_ms    (raw stream, ~30 Hz)
  blocks/
    B1_game_alone.json    block meta: type, modality, attempt, seed, ctxT0_frame, T0_master_ms, IOI, N, lead_in, sampleRate, wav_first_sample_ctx_frame
    B2_beats.csv          k, ctx_frame_nominal, t_master_nominal_ms, t_commanded_frame_or_ms, in_analysis
    B2_clap_alone_aud.wav  raw mono PCM, written from streamed chunks, header last
  forms.csv               per block and end-of-session answers (paper transcription or in-app)
  derived/                regenerated by tools, never hand-edited: tilts, game events, validation report
```

`events.ndjson` line shape (every line):

```json
{"seq": 4821, "run": "r2", "t": 123456.78, "src": "game", "ev": "collision", "block": "B4", "attempt": 1, "t_sim_ms": 61204, "d": {"lane": 1, "obstacle": 17}}
```

`seq` is per run; the client keeps a queue and the server acknowledges, so a dropped socket resends
instead of losing events. Game events carry both `t` (master) and `t_sim_ms` (sim time).

Event vocabulary (initial, owned by `src/shared/events.ts`):

| src | ev | data |
|---|---|---|
| sys | `run_start`, `session_start`, `session_end`, `block_start`, `block_end`, `block_abort`, `config_snapshot` | run id, block id, attempt, seed, T0 |
| audio | `beat_scheduled`, `clock_audio` | k, ctx frame, mapped master ms (`clock_audio` about once per second). No per-chunk event: the PCM frame header carries chunk index and first frame |
| phone | `phone_connected`, `phone_armed`, `clock_sync`, `vibrate_fired`, `phone_lost` | offset, rtt, drift estimate, phone-reported fire time |
| head | `tilt_left`, `tilt_right`, `neutral_set`, `face_lost`, `face_found` | roll at emit, dwell |
| game | `obstacle_spawn`, `obstacle_passed`, `collision`, `lane_change`, `score` | id, lane, `requires_change`, score |
| ui | `form_submitted`, `break_start`, `break_end`, `sync_clap`, `operator_note` | payload |

The raw roll stream is why the 5 percent missed-or-false tilt check can be re-run later with other
thresholds against the hand-labelled video.

Validator (`tools/validate-session`) checks at least: expected blocks present and complete, using the
last complete attempt per block; timestamps monotonic **per run and source** (and no event more than `validation.eventBackdateMaxMs` behind the latest of its run, because sources reach the logger with different latencies); beat count equals the plan; WAV
length matches block duration within tolerance; no clock-sync gap above a threshold; no `phone_lost`
or `NOT ARMED` in a haptic block; head stream rate above a floor and `face_lost` share reported;
forms complete; config snapshot and hardware names present; no beat-locked peaks in the cue-only segment.

## 7. Session flow, operator page and checklist

State machine (pure, tested): `setup → preflight → instructions → practice → B1 … B5 → end form → done`.

- **Setup** (operator): participant number, mic check, phone connected **and ARMED**, vibration check
  ("can you feel this?", required before haptic blocks), head neutral calibration, camera check,
  cue-only segments.
- **Order groups**: odd participant numbers start with sound, even with vibration, each keeps that
  order in clapping-alone and combined blocks (pre-study section 3). The planner takes an **explicit
  override** and logs it: a replacement for an excluded participant inherits that participant's group.
- **Blocks** (default, decisions A1): B1 game alone, B2 clap alone (first modality), B3 clap alone
  (second modality), B4 both (first modality), B5 both (second modality). A form after B4 and B5 as the
  pre-study says; end-of-session preference question.
- **Practice covers both cues**, about 30 seconds each in the participant's order, plus the game
  (decisions A6). Auditory-only practice would favour sound.
- **Always on**: masking noise in the headphones and the phone worn in every block, so baselines share
  the sensory environment of the combined blocks (decisions A5).
- **Clap-alone screen**: a neutral static screen, no visual rhythm cue, no clap feedback of any kind.
- **Sync clap**: one marked clap per session, in the first practice round (changed 3 Dec, decision T14; it was one per block), visible in the video and in the mic WAV.
- **Resume**: login supports "resume P07 at block N"; a redo makes attempt 2; analysis uses the last
  complete attempt.
- **Operator page** (separate device, minimal): next, pause, abort, redo, note; status for phone
  ARMED, mic level, block state. The mic level meter must **never** be on the participant's screen
  because it would be visual clap feedback, which the pre-study forbids. Operator controls are not
  arrow keys and are not typed during blocks (keyboard noise reaches the mic).
- **Paper pre-session checklist** (Lakmi owns, Jack supplies the technical lines): same lighting,
  system volume fixed and taped, headphone fit, belt tightness and clothing layer, phone armed and in
  airplane mode with Wi-Fi on, DND and Focus on, video started, laptop on mains and awake, tab full
  screen, calibration run today, demographics form including music and gaming experience.

## 8. The game

Deliberately stupid simple, a gray-box three.js scene: a ball rolling forward along a flat track with
three lanes, gray boxes coming toward it, and left/right input moving the ball between lanes. When
the ball hits a box the box turns red and a hit counter goes up; the game never stops or resets. No
textures, no models, no audio, no menus, a plain HUD with the hit count. A small pure simulation
(fixed 120 Hz time step, seeded generator, constant speed) is separate from the thin three.js view,
and the sim accepts real `keydown` events (so the IMU-hat fallback can send the same keys). A scene
this light costs the GPU almost nothing; spike S6 still checks it next to MediaPipe. The build is
well under an hour of agent time for lane M4 plus review.

**Obstacle design (decisions A3, tightened).** The generator guarantees a **fixed rate of required lane
changes**: an obstacle always blocks the player's current lane or two of the three lanes. Every
obstacle logs `requires_change`. Error rate = collisions divided by obstacles that required a change.
"Extra tilts" (tilts minus required changes) is reported separately and also exposes tracker false
positives. Difficulty is one knob pair in config: speed and required-change rate, chosen in the pilot.
Without this, tilts per minute and the error rate would depend on how many random obstacles happened
to miss the player's lane.

## 9. Modules, interfaces and done conditions

Built as independent lanes so agents can work in parallel while the team studies. A lane is done only
when its **checkable done condition** passes. Each lane gets a brief with its files, the contracts it
honours and a "not checked" line in its report.

| Lane | Owns | Done condition (checkable) |
|---|---|---|
| **M0 Scaffold and contracts** (first, about 1 to 2 h) | skeleton, tsconfig, vitest, CI (typecheck + tests), `src/shared`: event types, config, `run_id`/attempt, T0 ownership, seq/ack protocol, frame-anchored WAV meta, session plan types, stub implementations of game, tracker and phone so M6 can start on day one | `npm run check` green in CI; every event in the vocabulary typed; contract doc updated |
| **M1 Server and logging** | `src/server`, logger client with queue and ack, NDJSON writer, binary PCM chunk stream, validator, port of the thesis log endpoint guards | A simulated client sends a fake session, folder matches the contract, validator PASSES, a deliberately broken folder FAILS; kill the server mid-block and earlier data is intact |
| **M2 Audio** | beat schedule generator, click engine, masking noise, mic recorder (worklet, raw PCM, processing off), WAV writer, calibration runner and onset detector | Unit tests for schedule and WAV; in browser: 3 min recording without dropped chunks, calibration prints median, SD and drift |
| **M3 Head tracking** | MediaPipe wrapper (self-hosted), roll estimate, neutral calibration, pure tilt detector, key dispatch, raw roll stream | Detector tests on synthetic traces (clean tilts, bobs, drift, dropouts); live: scripted 40 tilts and 40 bobs counted |
| **M4 Game** | pure sim, generator with required-change rate, gray-box three.js view (ball, lanes, boxes that turn red on hit, hit counter), input | Golden determinism test; never a game over; constant speed; stable 60 fps in the integrated rig |
| **M5 Haptic client** | the protocol in section 5b; the BeatPulse iPhone app in `ios/` (stage 1 self-test, then network, clock sync, `block_pattern` start, preflight pulse); server-side clock-sync estimator and block pattern sender; the Android page only if the iPhone spike fails | Estimator tests with simulated jitter and drift; pattern builder tests; on the real phone: 3 min at the real IOI, the pattern starts when requested, acoustically measured onset SD |
| **M6 Session shell** | state machine, planner with override, screens, resume, form (ported thesis component), minimal operator page | Planner tests (balanced for participants 1 to 16, override logged); a scripted run through all blocks against the stubs produces a valid folder |
| **M7 Analysis starter** (Jan leads, after the contract lands) | `analysis/`: clap detector (high-pass), onset-fraction detector for calibration, DTW per the frozen spec, tilt re-detector from raw roll, CSV export, synthetic session generator | Runs on synthetic and pilot data; detector recall and precision against hand counts reported |

Order: M0 first. M1, M2, M3, M4 in parallel after the contracts exist. **M5 starts after the Android
or iPhone decision (section 5b) and a first S1 on the real phone and network**; its server half
(estimator, schedule chunks) can start earlier. M6 starts on day one against stubs and integrates as
real lanes land. M7 starts when M0 lands the contract.

## 10. Spikes: the cheapest experiments, ordered by how likely they are to kill the design

Spikes are throwaway code that answers one question. Run before building on the assumption.

| # | Question | How | Pass criterion |
|---|---|---|---|
| S1 | Does the phone link work and hold in the **real room**, on plain http? | Page from the laptop LAN IP via the actual router, tap-to-arm, vibrate every 750 ms for a full 3 min block, max screen timeout, touch overlay, belt contact, airplane mode, DND on and off, reload behaviour | Every pulse fires, stays armed, screen stays on, notifications do not vibrate, path works in the room |
| S2 | By how much does vibration arrive after the click, with what jitter? | The section 5 calibration, 3 min at the real IOI | Onset SD at or below about 10 ms, no drift trend, first-pulse outlier only within the lead-in. If it fails: spin-wait tuning, then chunked patterns |
| S3 | Can the mic hear claps through masking noise with a click playing, with processing off, and does the cue leak? | Raw WAV, 100 real claps, plus a cue-only no-clap segment per modality, high-passed detector, macOS Mic Mode checked | Recall and precision at or above 98 percent, **zero** peaks in the cue-only segments |
| S4 | Can head roll be turned into reliable left/right events while clapping? | 30 fps roll, 40 scripted tilts, 40 bobs, real clapping at chest height, with and without glasses | At least 95 percent of tilts caught, zero bobs counted, at least 25 fps, face-lost share reported |
| S5 | Drift and jitter of the audio chain on the actual sound card | Calibration at full block length, first 10 versus last 10 onsets | Drift at most 2 ms over the block |
| S6 | Does everything running together hold up? | Game plus tracking plus audio plus mic plus WebSocket for 3 min | 60 fps game, no audio underruns, tracker at least 25 fps, no clock gaps |
| S1-iOS | Does the BeatPulse self-test play 240 strong pulses at 750 ms from one start call on the real iPhone? | Run the app from Xcode, phone on the belt and on a table beside the laptop mic, 3 min at the real IOI, compare the logged nominal beats with the acoustic onsets | Every pulse felt clearly through the belt, onset SD at or below about 10 ms, drift at most 2 ms, screen stays on. If it fails: try other pulse styles, then an Android backup |

S1 and S2 are the most likely to change the design and are on the critical path. **Jack needs to run
the physical parts of S1, S2, S3 and S5 himself** with the phone in the room; agents build the probes.
The room-network check (can the laptop and phone reach each other on the room's Wi-Fi) comes first and
needs no code: serve any page from the laptop and open it on the phone.

## 11. Schedule to Thursday (capacity-aware)

Implementation starts **Wednesday 2 Dec**; Monday and Tuesday are planning and prep, no agents. The
Wednesday launch sheet, with a brief per lane, is [04_wednesday_runbook.md](04_wednesday_runbook.md).
That leaves one working day for the Thursday must tier, so the plan leans on parallel lanes and on
having every decision made before the first agent starts.

| Day | Jack does | Agents do |
|---|---|---|
| **Mon 30 Nov** | Review the plan, answer decisions (done in this round) | Research, audit, review, repo and docs (done) |
| **Tue 1 Dec** | Prep only: ask teammates for an Android, check the room network, confirm audio hardware, handle teacher feedback and any pre-study change, get Lakmi's form wording | None |
| **Wed 2 Dec** | Decide Android or iPhone, review the contracts, launch the waves, S1 and S3 on the real rig, evening dry run of the two combined blocks | M0, then M1 to M4 and M6 (against stubs) in parallel, M5 after the phone decision, integration, fixes |
| **Thu 3 Dec** | Run the team through it, collect problems, agree parameters to tune | Fix list from the session |
| **Fri 4 to Sat 5 Dec** | Pilot with 2 to 3 people (Lakmi coordinates) | Parameter tuning, thresholds, difficulty |
| **by Mon 7 Dec** | Freeze the build, participant booking done | None |

If the phone arrives late the fallback for Thursday is the auditory combined block end to end plus
the haptic spike results. Cut order if Wednesday evening the must tier is not met: operator page,
in-app form (use paper), game visuals beyond the gray-box. **Never cut:** raw logging, the
frame-anchored WAV, the acoustic calibration, the validator, the haptic channel, the counterbalancing planner.

## 12. Risks and what we do about them

| Risk | Likelihood | Effect | Handling |
|---|---|---|---|
| Haptic latency artifact masquerading as a modality effect | Medium | Core comparison confounded | Acoustic calibration on one timeline, pre-advance, residuals logged, dual-task cost as the primary contrast, limitation stated |
| Phone link: sticky activation, sleep, touch through the belt, notifications, or no Android available | High if unprepared | Haptic condition invalid | Tap-to-arm with ARMED shown to the operator, touch overlay, airplane mode, S1 in the real room |
| Network in the room (device-to-device traffic likely blocked on eduroam, unverified) | High | Phone cannot reach laptop | Test the room's own Wi-Fi first (needs no code). If it fails, a cheap travel router carried to every session. An iPhone hotspot probably also blocks client-to-client traffic (iOS 18 and later, unverified); an Android hotspot is untested |
| Browser processes the mic or macOS Mic Mode flattens claps | High if forgotten | Clap data unusable | Constraints off and asserted, Mic Mode checked, S3 on raw WAV |
| Beat-locked false peaks (click leak, motor buzz) scored as perfect claps | Medium | Bias toward the leakier modality | Cue-only no-clap segment per modality, high-pass, validator flag |
| Audio device drift | Medium | A few ms over a block | One sound card for in and out, S5 |
| Head tilt unreliable, hands crossing the face while clapping | Medium to high | Game errors are tracker errors, only in combined blocks | State held through dropouts, `face_found` logged, chest-height clapping, S4, IMU-hat fallback decided by the pilot |
| Laptop under load | Medium | Dropped frames or glitches | Gray-box three.js is very light, S6 checks it beside MediaPipe, MediaPipe delegate chosen in S4 |
| Crash mid-session, reload resets the clock | Medium | Lost or unusable session | `run_id`, attempts, resume, seq and ack |
| Time and capacity (exams, one developer) | High | Thursday slips | Three-tier Thursday, cut order, lanes run unattended, freeze on 7 Dec |
| Recordings of speech and faces | Certain | GDPR and consent | One-page data note with Lakmi, data outside synced folders, pseudonymised IDs, key stored separately |

## 13. Verification strategy

- **Unit tests on every pure core** (tilt detector, beat scheduler, planner, game sim, clock
  estimator, WAV encoder, DTW).
- **Golden determinism test** for the game and the beat schedule.
- **Validator** run on every session folder, including a deliberately broken folder it must reject.
- **External checks, not just our own tests:** hand count of claps and tilts from video against the
  detectors, the acoustic calibration against the logged schedule, a stopwatch check that a 60 s
  block lasts 60 s (3 min in the original plan), the cue-only segment, calibration test-retest.
- **Later:** synthetic session generator so analysis can be built before real data exists, and a
  headless dry run in CI.

## 14. What we port from the thesis experiment, and what we change

Audited from the bachelor-thesis repo (read-only). Copy the patterns, not the drone domain.

| Port | From the thesis | Change for this study |
|---|---|---|
| Doc set and rules | Numbered docs, "docs win over code", an agent-instructions file, build plan with a deliverable per step, a regression-test doc | Spec written before code (docs 00 to 03). Deduplicate the agent-instructions text when ported |
| Bootstrap | scripts (`dev`, `typecheck`, `test`, `check`), strict `tsconfig`, Vite, vitest, one smoke test, `src/config` no-magic-numbers rule | Add CI that runs `check` |
| Log endpoint | Vite middleware with run-id sanitizer and path-traversal guard | A real Node server not tied to `vite dev`; keep the sanitizer and guard |
| Logger | Event table with type and payload, metadata, forms tables | **Real-time `t` on every event** (the thesis stored only an integer 20 Hz tick). Append-only NDJSON with seq and ack instead of whole-database overwrite |
| Crash safety | Checkpoint every 15 s, final save | Append as we go; a failed save is loud (the thesis swallowed final-save errors) |
| Session controller | Promise-per-screen flow in `main.ts` | Explicit state enum, block-complete marker, resume and abort (the thesis had none) |
| Post-block form | Data-array form design, 1 to 7 buttons, submit gated on completion | One shared constant for item keys and reverse-scored items used by view, writer, validator and analysis (the thesis hard-coded them in three places and they drifted) |
| Static screens | Login, main menu with DEV toggle, transition, end | Login adds id format check and resume; no duplicate-id block on resume |
| Validator | `validate-log.mjs` with MISSING, INVALID, GAP, LINK, INTEGRITY classes, exit codes, subprocess test | Timestamp monotonicity per run, beat counts, WAV length, clock gaps, cue-only peaks |
| Determinism | Seeded RNG, golden-seed test, `gen-golden` script | Same for game spawns and the beat schedule |

Skipped on purpose: replay views, the drone simulation, ranking, WebGazer, 3D assets, the stale inspect scripts.

## 15. Repo layout (proposed)

```
src/shared/     contracts: events, config (all tunables), clocks, session plan types
src/server/     static host, ws hub, persistence, validator, clock-sync responder
src/app/        game/, head/, audio/, session/, logging/
src/phone/      phone page
src/operator/   operator page
tools/          validate-session, calibrate-report
analysis/       python, owned by Jan (clap detector, DTW, CSV export, synthetic generator)
tests/          unit and integration
docs/           this folder
```

## 16. Open questions

All carried into [02_decisions.md](02_decisions.md) with a recommended default. The ones that block
the build on Tuesday are marked there.
