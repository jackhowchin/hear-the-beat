# Wednesday runbook (implementation day, 2026-12-02)

Purpose: when the build starts, nothing is left to decide except which phone, and every lane can be
launched from a written brief. Read [00_prestudy.md](00_prestudy.md), [01_engineering_plan.md](01_engineering_plan.md)
and [02_decisions.md](02_decisions.md) first. If anything here contradicts them, the plan wins and this
file gets fixed.

## 0. Tuesday prep (no agents, no code)

| # | Task | Why | Result goes to |
|---|---|---|---|
| 1 | (Now optional, T8) Android backup: does anyone have an Android phone with Chrome we could borrow? | Only needed if the iPhone spike fails | decisions D6 |
| 2 | Check the room network: run `python3 -m http.server 8000` on the laptop, open `http://<laptop-ip>:8000` from a phone on the room's Wi-Fi. Repeat in the room where sessions will actually run. | Decides whether a travel router is needed | decisions D7 |
| 3 | Plug the headphones into the Mac's jack, confirm they work, confirm the Mac's built-in mic is selected, set macOS Mic Mode to Standard (not Voice Isolation). Keep the Scarlett ready. | Audio option 1, with option 2 as the fallback | plan section 5 |
| 4 | Teacher feedback: if it changes anything in the pre-study, update `docs/00_prestudy.md` and the decisions first. | The pre-study is the source of truth | docs |
| 5 | Ask Lakmi for the exact questionnaire wording (three 1 to 7 items, NASA-TLX version, preference question) and the consent wording draft. | In-app form is a should-have; paper is the fallback | decisions D13 |
| 6 | Phone prep once it is in hand: charge, airplane mode with Wi-Fi on, screen timeout to maximum, battery saver off, Do Not Disturb on, Chrome updated and noted. | Section 5 platform rules | session.json later |

## 1. Wednesday morning: three inputs, then go

1. **Phone branch.** Decided (T8): **iPhone first**, the native BeatPulse app. M5a (the self-test app)
   launches in Wave 0 beside M0; its on-device run is spike S1-iOS. The Android web page is built only
   if that spike fails.
2. **Network.** Room Wi-Fi works: use it. Does not work: use a travel router for every session and
   rerun the check.
3. **Teacher feedback** folded into the docs.

## 2. Launch order

Agents share one working tree, so lanes own disjoint folders. **Agents do not commit.** The orchestrator
reviews each lane and commits by path. Each agent reports with a "Not checked" line.

**Wave 0: M0 Scaffold and contracts** (one agent, before anything else; about an hour).
Gate: `npm run check` green, every event in the plan's vocabulary typed, dependencies installed in
one go (typescript, vite, vitest, ws, three, @mediapipe/tasks-vision pinned), the stubs for game,
tracker and phone present, contracts doc matches the code. **Jack reads the contracts file (10
minutes) before Wave 1.** Optional: a fresh independent review of the contracts before the lanes fork,
because one hour here prevents a day of reconciling incompatible parts.

**Wave 1: in parallel after M0 merges** (M1, M2, M3, M4, M6 against stubs, and M5 per the branch).

**Wave 2: integration.** M6 wires the real lanes, validator run on a real two-block session, calibration
runner, dry run.

**Wave 3: Jack on the real rig:** S1, S3, S5, S4 as time allows, solo dry run of the two combined
blocks, fix list for Thursday.

Suggested model and effort per lane (adjust if a lane struggles): all lanes Sonnet at high effort,
except long open builds that run past about 30 minutes, which get xhigh. A hard architecture or
security-style question inside a lane may be escalated to a stronger model for one narrow decision.

## 3. Rules every agent follows

- Read the three docs and your lane brief. Do not read the whole repo; read the contracts in
  `src/shared` and your own folder.
- Docs win over code. If a doc is wrong, stop and report it instead of silently deviating.
- All tunables live in `src/shared/config/`. No magic numbers elsewhere.
- Stay inside your lane's folders. Need a change in `src/shared`? Report it, do not edit it, unless
  you are M0.
- Pure cores get unit tests first. Never weaken or delete a test to get green.
- No participant data, recordings or secrets in the repo. `data/` stays git-ignored.
- Do not commit or push. Leave the working tree for review.
- End the report with: what you built, how you checked it, **Not checked**, and any contract changes
  you need.

## 4. Lane briefs

Each brief is: goal, owns, contracts to honour, done condition, do not touch, report.

### M0 Scaffold and contracts
- **Goal:** the repo skeleton and every shared contract the other lanes build against.
- **Owns:** `package.json`, `tsconfig.json`, `vite.config.ts`, vitest config, `.github/workflows/check.yml`,
  `src/shared/**`, `docs/contracts.md`, fakes under `src/app/game`, `src/app/head` and `src/fakes` (including a fake phone).
- **Contracts to produce:** event types for the whole vocabulary in plan section 6 (with `run_id`,
  `attempt`, `seq`, `t`, `t_sim_ms`); config (tempo 750 ms, lead-in 8 beats, block length, tilt
  thresholds, seeds, paths); session plan types; the haptic client protocol (plan section 5b); the
  logger protocol with seq and ack; frame-anchored WAV block metadata; T0 ownership (the session shell
  picks master now plus 2 s); the beat schedule type.
- **Done:** `npm run check` (typecheck plus tests) green locally and in CI; a smoke test; the
  contracts doc matches the types; stubs let M6 run a fake session.
- **Report:** the list of contracts and anything ambiguous you resolved, so Jack can review.

### M1 Server and logging
- **Goal:** the Node server and crash-safe logging.
- **Owns:** `src/server/**`, `src/app/logging/**`, `tools/validate-session/**`.
- **Build:** static hosting of the app, phone and operator pages; WebSocket hub; logger client with
  queue and ack; append-only `events.ndjson` writer; binary PCM chunk stream to a WAV with the header
  written last; session folder creation under `data/`; clock-sync responder; run-id sanitizer and
  path-traversal guard; validator with the checks in plan section 6 and exit codes (0 pass, 1 problems).
- **Done:** an integration test where a simulated client sends a fake two-block session, the folder
  matches the contract and the validator passes; a deliberately broken folder (missing block,
  non-monotonic time in one run, short WAV) fails with named problems; killing the server mid-block
  leaves earlier data intact; refuses to run if `data/` is tracked by git.

### M2 Audio
- **Goal:** the click, masking noise and raw mic recording on one AudioContext.
- **Owns:** `src/app/audio/**`.
- **Build:** pure beat schedule generator (tempo, N, lead-in, `in_analysis` flag); click engine
  scheduled sample-accurately with an abrupt-onset click; masking noise; mic recorder using an
  AudioWorklet with echoCancellation, noiseSuppression and autoGainControl off (asserted with
  `getSettings()`), device chosen by `deviceId`, actual `sampleRate` stored, first sample anchored to a
  context frame number, chunks streamed with index and frame counter; WAV writer; calibration runner
  (earcup plus phone recorded on the same mic, onset at 20 percent of the pulse envelope, median, SD,
  drift, cue-only segment) and its onset detector.
- **Done:** unit tests for the schedule and the WAV writer; in the browser a 3 minute recording with no
  dropped chunks; the calibration runner prints median, SD and drift on a loopback test.

### M3 Head tracking
- **Goal:** webcam to left/right key events, with the raw roll logged.
- **Owns:** `src/app/head/**`, self-hosted MediaPipe files under `public/mediapipe/`.
- **Build:** MediaPipe Face Landmarker wrapper (self-hosted, version pinned, works with Wi-Fi off);
  roll from the outer eye corners (landmarks 33 and 263) in pixel coordinates; neutral calibration;
  a **pure** tilt detector (on at 12 degrees, off at 6, 3 consecutive frames, 300 ms refractory,
  state held through dropouts of about 300 ms, all values from config); dispatch of real `ArrowLeft`
  and `ArrowRight` keydown events; raw roll stream (`t`, roll, `face_found`, frame time); debug overlay
  off by default.
- **Done:** detector tests on synthetic traces (clean tilts, rhythmic bobbing, slow drift, glitches,
  dropouts); live check on a person: 40 scripted tilts and 40 bobs counted, frame rate reported.

### M4 Game
- **Goal:** the gray-box runner.
- **Owns:** `src/app/game/**`.
- **Build:** a pure fixed-step simulation (120 Hz) with a seeded generator, three lanes, constant
  speed, no fail state, a guaranteed rate of required lane changes with `requires_change` on each
  obstacle, a hit counter, `obstacle_spawn`, `obstacle_passed`, `collision`, `lane_change` events with
  both `t` and `t_sim_ms`; a thin three.js view (ball rolling, lanes, gray boxes, a box turns red on
  hit, hit count HUD, no textures or audio); accepts real `keydown` events.
- **Done:** golden determinism test (same seed plus scripted input gives a byte-identical event list);
  a test that no input sequence ends the game; constant speed asserted; 60 fps in the browser with
  nothing else running.

### M5 Haptic client (iPhone first, decision T8)
- **Goal:** the iPhone plays the beat as vibration, on time, from one start call per block.
- **Owns:** `ios/**` (the BeatPulse app) and the tab-side haptic port and clock-sync estimator in
  `src/app/haptic/**`. The Node hub only relays haptic frames (built by M1 in `src/server/**`).
- **Stage 1 (M5a, no network, runs before the contracts exist):** the app skeleton, the pattern
  builder, the engine wrapper and a self-test screen so the pulses can be felt and measured on the real
  phone. This is spike S1-iOS.
- **Stage 2 (M5b, after M0):** the WebSocket client, the clock-sync client (min-RTT ping-pong on the
  monotonic clock), `block_pattern` handling with `start(atTime:)`, `pattern_started` and
  `engine_stopped` reports, a preflight pulse, ARMED state and heartbeat. Server half: the sync
  estimator and the `block_pattern` sender with the pre-advance from `calibration.json`.
- **Contracts to honour:** the protocol in plan section 5b; `haptic_pattern_started` in the event
  vocabulary.
- **Done:** estimator tests with simulated jitter and drift; pattern builder tests; on the real phone a
  3 minute run at the real IOI where the pattern starts at the requested time and the app reports it.
  The acoustic onset SD and drift are measured by Jack in S2 and S5.
- **Backup (only if S1-iOS fails):** the Android web page and per-beat schedule chunks, as described in
  plan section 5.

### M6 Session shell
- **Goal:** one command runs the whole session.
- **Owns:** `src/app/session/**`, `src/operator/**`, `src/app/main.ts`.
- **Build:** the pure session state machine (setup, preflight, instructions, practice with both cues,
  B1 to B5, end form); the counterbalancing planner (odd participant numbers start with sound, even
  with vibration, explicit logged override); screens (login with id format check and resume, break,
  neutral clap-alone screen, sync-clap prompt, end); the post-block form ported from the thesis
  data-array design (three 1 to 7 items, NASA-TLX, preference with a written reason) behind one shared
  constant of item keys; the minimal operator page on a separate device (next, pause, abort, redo,
  note; phone ARMED, mic level, block state; never on the participant screen); `npm run session`.
- **Done:** planner tests (balanced over participants 1 to 16, override logged); a scripted run through
  all blocks against the stubs produces a folder the validator passes; resume and redo produce attempt 2.

### M7 Analysis starter (Jan leads)
- **Owns:** `analysis/**`.
- **Build:** clap detector (high-passed input, refractory), onset detector for the calibration
  recordings, DTW per the frozen spec (decisions A12), asynchrony SD and inter-clap-interval CV, tilt
  re-detector from the raw roll stream, CSV export, synthetic session generator.
- **Done:** runs on a synthetic session and on pilot data; detector recall and precision against hand
  counts reported.

## 5. End of Wednesday: the Thursday must tier

Status after the integration pass (2026-12-02). "Run for real" means it ran in headless Chrome against the real
server, with a stand-in for what has no stand-in on the Mac; the stand-ins are named. `tools/e2e-session.ts` repeats it.

- [x] **Verified for real, with stand-ins.** A whole session (setup, calibration, cue-only, practice, B1 to B5, the forms,
      the end) runs through the real server, the real logger client, the real microphone recorder (a fake
      microphone device), the real tab-side phone port (the Swift app's own protocol code as a headless phone),
      the real game, and the real operator page. It includes full length 180 s blocks, an abort with a redo
      (attempt 2) and a reload with a resume. The head tracker is the real MediaPipe code for the link check and
      the roll stream, but a fake in the whole session, because the fake camera has no face and the neutral
      calibration needs one.
- [x] The session folder has the beat schedule, raw roll, game events, the phone events and the raw mic WAV
      for every block, and the validator prints PASS on a folder from that run (181 s recordings of 7 982 100
      frames at 44.1 kHz, no gaps, a redo as attempt 2, a resume as run r2). What the stand-ins cannot make
      green, and why:
      - the cue-only clap detector finds peaks (9 and 10 in one run): the fake microphone plays a test beep, so it
        is not a leak;
      - the fake microphone has no claps and the fake camera has no face (so the head tracker is a fake in the whole
        session, and a real tracker in headless Chrome ran at 20 Hz, below the 25 Hz the validator wants);
      - with a FAKE phone (`?fake=haptic`) the validator reports `CLOCK_SYNC_GAP`, because the fake does not probe
        during a block; with the real phone port it does not;
      - one 128 frame hole in the first seconds of about one recording in four in headless Chrome with fake devices
        (an input underrun: the shell marks that block not complete and the operator redoes it; see
        [05_how_to_run.md](05_how_to_run.md)). None in the five 181 s blocks of the full run.
- [x] `calibration.json` is written by the calibration and cue-only segments with the pre-advance in force and the
      next pre-advance, the cue-only peak counts, and the test-retest verdict. With a fake microphone playing a
      synthetic click and motor train it holds the numbers (median, SD, drift) and a haptic-minus-click residual
      equal to the synthetic offset.
- [ ] **Only the owner's hardware can prove:** the real iPhone (Core Haptics onset latency, `start(atTime:)` honoured,
      Local Network permission, Guided Access, Wi-Fi between the devices), real claps in the microphone (the clap
      detector's recall, the sync clap, the leak check with the earcup and the belt worn), a real face in the webcam
      (neutral calibration, tilt thresholds, 30 fps, face lost share while clapping), the closed-back headphones and
      the masking noise level, the real calibration numbers (a real calibration has never run: the one that did
      used a synthetic train), and the clock drift between the audio device and the phone over 180 s.
- [ ] The paper checklist and forms are printed for the walk-through.

If not met: cut in this order, operator page, in-app form, game polish. Never cut raw logging, the
frame-anchored WAV, the acoustic calibration, the validator, the haptic channel or the planner.
