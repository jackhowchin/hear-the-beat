# Guided setup and run (from a bare Mac to a finished participant session)

For installing and starting the rig on a new computer (Mac or Windows), [../SETUP.md](../SETUP.md) and
[../HUMAN_GUIDE.md](../HUMAN_GUIDE.md) come first; this file is the longer guide to the hardware checks. Written for a coding assistant session that walks the person running the rig through everything, in order,
asking for a result at every checkpoint. The person is not an iOS developer. It starts at "open Xcode" and ends at
"the validator says PASS on a real participant folder". Reference material it leans on:
[05_how_to_run.md](05_how_to_run.md) (the status panel, the operator buttons, the validator),
[../ios/README.md](../ios/README.md) (the iPhone app), [01_engineering_plan.md](01_engineering_plan.md) (why),
[02_decisions.md](02_decisions.md) (what is agreed), [contracts.md](contracts.md) (data formats).

## How the assistant should use this guide

1. Read this file, then 05 and the iOS README, before saying anything. Then go **one part at a time**.
2. Every **CHECKPOINT** line is a stop: ask the person for the result (a screenshot, a status line, a number)
   and do not go on until it is as stated. If it is not, use Part 7 and the status-panel table in 05.
3. Explain before you change anything, in plain words. Ask before installing software or changing a setting
   outside this folder. Never edit anything in `data/`.
4. Do not commit or push unless the person asks. Stage by path, never `git add -A`.
5. Anything that changes **what is measured or how a session runs** (tempo, block length, order, what the
   participant is told) goes into [02_decisions.md](02_decisions.md) first and needs the group's agreement.
   Tuning a threshold or a vibration strength after the pilot is allowed and lives in
   `src/shared/config/index.ts`.
6. Keep a short running log in the chat of what passed, with numbers. The person will paste it into the group's notes.
7. Writing rules for anything you write into the repo: no em dashes, plain sentences, engineering material only
   (the course forbids AI-written report text, see [03_ai_use_log.md](03_ai_use_log.md); add a line there for any
   substantial change you make).

## Part 0. What exists, and how far it has been proven

The rig, built on 2026-12-02: a laptop runs the head-tilt game, the click and masking noise, the clap microphone
recording, the logging and the session flow. An iPhone worn on the abdomen delivers the vibration cue through a small
app called BeatPulse (built here, installed from Xcode, never in the App Store). The laptop sends one vibration
pattern per block and the phone starts it once, so the beat-to-beat timing sits on the phone's own clock.

| Device | Runs | Address |
|---|---|---|
| Laptop (Mac; Windows is supported but unverified) | `npm run session` and the participant tab in Chrome, full screen. Headphones and clap mic plugged in here | `http://127.0.0.1:8080/` |
| Phone or second laptop | The operator page | `http://<laptop address>:8080/operator.html` |
| iPhone | BeatPulse, with the laptop address and port 8080 typed in | n/a |

**Proven so far** (stand-ins only, see the runbook section 5): 777 automated tests (state of 3 Dec evening); a full session
through the real server at the 60 s block length in headless Chrome, with a fake microphone, a fake camera and a headless
phone stand-in (the iPhone app's own protocol code, built for macOS), ending in a validator PASS with every
`output_settle` reporting `settled:true` after about 610 ms and one tolerated 128-frame recording gap (T21) logged live;
the iPhone app's own protocol code talking to the tab-side code over real sockets. The 3 Dec second-round changes (sliders,
icons, the one-screen console, the harder game, the output settle and the gap tolerance) have only been exercised this way.

**Never run on real hardware yet, and this guide is how it gets proven:** the real iPhone (Taptic Engine playback,
a future start time being honoured, the Local Network permission, Wi-Fi between devices), real claps and the leak
check, a real face and the tilt thresholds, the headphones and masking level, a real latency calibration, clock
drift between the audio device and the phone over a full block, the camera permission and the head-neutral step with a
real camera, the operator bar (`?dock=1`), the belt. Treat every one of these as unknown until
its checkpoint passes.

## Part 1. The Mac, once

1. **Free disk space.** Run `df -h /System/Volumes/Data` (Windows: `Get-PSDrive C`, the Free column). Each participant session writes about 10 recordings of
   17 to 35 MB; 16 participants need roughly 3 to 5 GB plus the video. Want at least **20 GB free**, or an external
   drive to copy sessions to after each one. The server stops loudly on a full disk, but do not find that out mid-session.
2. Node 24 or newer (`node -v`; Windows: `winget install OpenJS.NodeJS.LTS`, then a new PowerShell window), Google Chrome (note the version number; turn off its auto-update between the pilot
   and the sessions so the browser does not change under the data).
3. In the repo folder: `npm install`, then `npm run setup` (downloads the face model once, about 32 MB with the runtime files, and
   does nothing when `public/mediapipe/` is already complete; afterwards the page works with Wi-Fi off), then `npm run doctor`
   and `npm run check`.
4. macOS settings for sessions: Do Not Disturb or a Focus on, laptop on mains power, `caffeinate -d` running in a
   terminal so it never sleeps, Mic Mode set to **Standard** (menu bar, Mic Mode, while Chrome uses the microphone).
   Windows equivalents: Settings > System > Power > Screen and sleep > Never while plugged in (or `powercfg /change standby-timeout-ac 0`
   and `powercfg /change monitor-timeout-ac 0`), Focus on, and Audio enhancements off for the sound device (Settings > System > Sound).
5. First run of the server may bring up a macOS question "Do you want the application node to accept incoming network
   connections?". Answer **Allow**, or the phone cannot connect (System Settings > Network > Firewall). On Windows the question is "Windows Defender
   Firewall has blocked some features of Node.js": tick **Private networks** and press Allow access (Windows Security > Firewall & network protection > Allow an app through firewall).

**CHECKPOINT 1:** `npm run check` ends with all tests passing (664 at the time of writing) and at least 20 GB free.

## Part 2. Xcode, a free Apple ID and the iPhone

This is the part that needs the person's hands. Go slowly and ask what they see.

1. **Xcode.** Open Xcode once. If it offers to install components, let it finish. (Already installed on this Mac:
   Xcode 26.x.)
2. **A free Apple ID is enough.** Xcode > Settings (the shortcut is the command key and comma) > Accounts > the plus
   button > Apple ID > sign in with a normal Apple ID. A row called "(your name) (Personal Team)" appears. No payment
   and no Developer Program membership is needed. What the free account costs: a build stops launching **7 days**
   after it was installed, at most 3 apps per device. (The paid program removes the 7 days, and is not needed.)
3. **Connect the iPhone** with a cable, unlock it, tap **Trust This Computer**, enter the passcode. In Xcode,
   Window > Devices and Simulators: the phone should appear. The first time it says "preparing the device for
   development", which can take several minutes. Wait for it.
4. **Developer Mode on the phone.** Settings > Privacy & Security > Developer Mode > on, then it restarts, then confirm
   "Turn On" after the restart. The option only appears after Xcode has seen the phone once; if it is missing, do
   step 3 again.
5. **Open the project** (a Mac is required; Windows cannot do Part 2, so install the app from a teammate's Mac and then use the phone with any laptop): double-click `ios/BeatPulse.xcodeproj`. In the left list click the blue BeatPulse project, select the
   **BeatPulse** target (not the tests), tab **Signing & Capabilities**, tick "Automatically manage signing", and set
   **Team** to the Personal Team. If Xcode says the bundle identifier is not available, change the identifier
   `se.kth.dt2140g11.beatpulse` to something unique such as `se.kth.dt2140g11.beatpulse.<initials>`.
   Optional, so the team survives regenerating the project: copy `ios/Local.xcconfig.example` to
   `ios/Local.xcconfig` and put the Team ID in it (the file explains where to find it). It is git-ignored and is not part of the
   zip made by `npm run pack`. Without it, pick your own Personal Team in the Signing & Capabilities tab as described here.
6. **Run it.** At the top of the Xcode window choose the **iPhone** as the destination (not a Simulator) and press the
   play button, or the command key and R. Xcode builds and installs the app.
7. On the phone, the first launch may say "Untrusted Developer". Settings > General > VPN & Device Management > tap the
   Apple ID under Developer App > **Trust**. Open the app again.
8. **Phone settings, once:** Settings > Accessibility > Touch > **Vibration on**. Low Power Mode **off**. Settings > Display &
   Brightness > **Auto-Lock: Never**. A Focus (Do Not Disturb) on so no notification buzzes during blocks. Settings >
   Accessibility > Guided Access: **on**, and set a passcode (used later to stop it).
9. **Renewal.** A free build expires 7 days after install. Make it a habit: **reinstall on the morning of every
   session day** (cable, open the project, Run; about two minutes). The last full install before the sessions of
   9 to 11 Dec should be on or after 7 Dec, the freeze day.

**CHECKPOINT 2:** BeatPulse opens on the iPhone. The top line says "Haptics: supported" and the status "Engine running".
Pressing the big orange **Pre-flight pulse** gives one strong buzz that the person feels. (If the app says
"NOT supported" the phone is older than an iPhone 8. If there is no buzz, Vibration in Accessibility is off, or
Low Power Mode is on.)

## Part 3. Hardware checks, in order

These are the planned spikes (plan section 10). Run them in this order; the first two decide whether the iPhone
path stands. Write each number down.

### 3.1 Feel and strength through the belt (S1-iOS part 1)

Strap the phone to the abdomen with the jogging belt the way participants will wear it. In BeatPulse, for each
pulse style in the picker press **Single pulse** a few times, then play a short self-test. Rank how clear and
strong each feels, while sitting still and while moving the arms as in clapping. Style D (double pulse) exists only
in the app's self-test and is **not** available in the rig, so ignore it for the choice.

**Result on 2 Dec (first pass, styles A to C):** none of the short styles was felt clearly enough through the belt
(too short, not thick enough). Only the 400 ms continuous pre-flight pulse was felt. So style **E** was added to the app
(continuous, 400 ms, intensity 1, sharpness 0.5, the pre-flight shape) and the rig default was changed to match
(decision T11). Tempo is unchanged: 750 ms is 80 BPM. Re-do the feel test with style E as a beat (Self-test, then
Stop after 20 to 30 seconds), with the arms moving as in clapping.

The rig builds its own pattern from `src/shared/config/index.ts`, section `haptic`: `pulseKind`
(`HapticTransient` or `HapticContinuous`), `pulseDurationMs`, `pulseIntensity`, `pulseSharpness`. The defaults are now a
continuous pulse of 400 ms at intensity 1 and sharpness 0.5, which is style E in the app. A pulse must stay shorter than
the beat interval (a test checks it). If E turns out too long or too tiring, shorten `pulseDurationMs` (a 250 ms pulse
is the next thing to try) and keep E's other values. Remember the aim: a strong, unmistakable pulse, because the
pre-study's main risk is that the vibration is not felt during the game.

The app also has a **Rhythm demo** button: 30 s at 80 BPM, a kick on every beat, a double kick (two 250 ms pulses half a
beat apart) at the end of bars 4 and 10, and a break (two silent beats) in bar 7. It is a feel test only and never
the study cue: the pre-study says a steady beat and "we will not test complex rhythms" (see the parked list in
[02_decisions.md](02_decisions.md)).

**CHECKPOINT 3.1:** style E, as a beat, is felt clearly through the belt on every pulse, also with the arms moving.

### 3.2 Timing on the table (S1-iOS part 2, S5 for the phone)

**Not run as a separate step (decided 2 Dec):** the real calibration in 3.6 measures the same things (spread and
drift of the buzz onsets) through the real network path, without hand analysis. Run 3.2 only if 3.6 fails and the
fault has to be located. Note that the self-test now plays style E (the 400 ms pulse), so its timing is unmeasured too.

Put the phone flat on a table next to the laptop microphone. Run the BeatPulse **Self-test 240 beats at 750 ms** for
the full 3 minutes with the app in the foreground. Record the microphone raw (the audio test page below can do this)
and compare buzz onsets with the CSV the app wrote (the iOS README has the exact steps, `read_csv(path, comment="#")`).
Pass: a constant delay, the spread of onset times (standard deviation) about 10 ms or less, no drift trend, drift at
most 2 ms across the block. If the app logs "Engine stopped", copy the reason.

**CHECKPOINT 3.2:** numbers noted. If the spread is clearly over 10 ms, stop and tell the group; try another pulse
style first, then see the Android backup in the plan.

### 3.3 Network between laptop and phone (decision D7)

1. `npm run session`. It prints the laptop address and port 8080. Leave it running.
2. On the iPhone, in BeatPulse, type the laptop address and port 8080, press **Connect**, and allow the "find and connect
   to devices on your local network" question (if it was refused: Settings > Privacy & Security > Local Network > BeatPulse).
3. **Open the participant tab first** (`http://127.0.0.1:8080/`). The phone's clock partner is the participant tab in
   Chrome, not the Node server (which only relays), so until that tab is open the phone shows "Connected. Waiting for
   the laptop" with RTT n/a. Then the line under the fields must read **Connected | ARMED | RTT x ms**. Then open
   `http://127.0.0.1:8080/operator.html` in Chrome on the laptop, in a **separate window** from the participant tab (two
   tabs of one window throttle the hidden one and the status panel goes red): the Phone card must say `ARMED` with the
   phone model.
4. Repeat in **the room and on the network where sessions will really run**. At home proves little.

If the phone cannot connect: same Wi-Fi? A guest network or a university network often isolates devices from each
other; an iPhone Personal Hotspot probably does too (unverified). The fallback is a small travel router that makes a
private Wi-Fi network the laptop, the operator device and the phone all join, carried to every session. Also check the
macOS firewall (Part 1, step 5). In Guided Access with Touch off, remember the phone ignores taps; triple-click the
side button and enter the Guided Access passcode to end it.

**CHECKPOINT 3.3:** Connected | ARMED, and the round trip time under 20 ms (the validator rejects more).

### 3.4 Head tracking (S4)

`npm run dev`, then open `http://127.0.0.1:5173/dev/head-test.html` (use `127.0.0.1`, another program may hold
`localhost`). Press Start camera, then **Set neutral** while sitting still, with the face evenly lit.

1. Tilt the right ear toward the right shoulder: the roll must go **positive** and the right counter go up. If the sign is
   wrong, tell the assistant: `sourceMirrored` is set in the head tracker.
2. Press **Start run**, do 40 tilts, press **Stop run**, read the counts. Then a run of 40 head bobs (nodding or a
   quick wobble): they must count **0**.
3. Do it again while clapping at chest height, with and without glasses. Note the frame rate; below 25 fps is a warning.

Camera note: Chrome asks for camera permission at the first press of Next in the real session (the head-neutral step,
which now opens the camera and loads the face model itself), and on this page at Start camera; macOS may ask too. On a
Mac with an iPhone nearby, Chrome may pick the iPhone as the camera (Continuity): choose the FaceTime camera in
Chrome's camera setting (on Windows check Settings > Privacy & security > Camera). If the camera cannot open, the operator note gives the reason (permission denied, no camera
found, in use by another app).

Pass: at least 95 percent of tilts caught, 0 bobs counted, at least 25 fps, and a face-lost share that is small. If it
misses tilts or fires on bobs, download the roll CSV from the page and tune `tilt.onDeg`, `tilt.offDeg` and the
frame counts in config.

**CHECKPOINT 3.4:** the numbers above are noted.

### 3.5 Microphone, claps and click leakage (S3 and S5 for the audio chain)

`http://127.0.0.1:5173/dev/audio-test.html`. First set the headphones and the clap microphone to **the same device**
(the built-in jack for both, or the Scarlett for both; never one of each, that is two clocks) and Mic Mode to Standard.
Press **Enable audio and mic**: the status line must show echo cancellation, noise suppression and auto gain all
`false`, and no "two clocks" warning. Set the Mac's **input volume** (System Settings > Sound > Input) so that loud claps
stay below full scale: in the first real session (3 Dec) claps reached full scale in every clap block (up to 433 clipped
samples), which does not move the onset times much but loses the peak. Clap as loudly as a participant might and keep the
peak under about -6 dBFS.

1. **Record and list claps** with about 100 real claps at chest height. Compare the detected count to the real count.
   Pass: at least 98 percent recall and precision.
2. **Cue-only:** click at the normal volume with the headphones on, **no clapping**: zero detected peaks. Then the
   same with the earcup against the microphone.
3. **Drift:** earcup against the mic, **Calibration, click only**. Use 80 beats (one 60 s block, what the session
   calibration now plays) and also once at 240 beats (3 minutes) as a stress run. Pass: drift at most 2 ms, spread about
   10 ms or less. Then the full 3 minute recording: the page must say `PASS: no dropped chunks`.

If a chunk gap shows up here or in the rig, close other apps and keep the laptop on mains power; if it persists the
integration notes suggest trying `latencyHint: "playback"` in the audio context (untested).

**CHECKPOINT 3.5:** recall, precision, leak count and drift are noted.

### 3.6 The real calibration (S2)

Start a session (Part 4 steps 1 to 5) and tick **Run the latency calibration first**. Put one headphone earcup against
the clap microphone and the phone against the table next to it. It plays one block length (60 s, 80 beats) of clicks and pulses and writes
`calibration.json` in the session folder: the haptic pre-advance (the amount the phone is started earlier so that the
vibration and the click have the same physical onset), the spread and the drift. Run it **twice** in a row. Pass:
the two medians within 2 ms, spread about 10 ms or less, no drift trend. Run it again at the start and at the end of
every session day.

**CHECKPOINT 3.6:** both pre-advance values noted and within 2 ms of each other.

### 3.7 Everything together (S6) and a solo dry run

Run a whole session alone with `http://127.0.0.1:8080/?short=1` (12 second blocks, recorded as short in
`session.json`) to learn the flow, then once at full length: at least one auditory and one vibration combined block
with the game, head tracking, microphone and phone all real. A full-length session is now about 12 minutes of rounds
plus setup (estimate, not measured; the whole visit is estimated at about 23 minutes with consent, belt fitting, video,
debrief and the five questionnaires). Note the participant sees the draft round lines and a "Starting in 3, 2, 1" countdown, and the sync clap
happens once, in the first practice round. Watch the operator panel the whole time: game at 55 fps
or more, webcam at 25 fps or more, no audio gaps, the phone staying ARMED. Then run the validator (Part 5).

**CHECKPOINT 3.7:** the validator says PASS, or every finding is understood and written down. Delete rehearsal
folders from `data/` afterwards.

## Part 4. Running a participant

The status panel, the buttons and the redo and resume rules are in [05_how_to_run.md](05_how_to_run.md), which is the
reference during a session. In short:

1. Paper pre-session checklist (the group owns it): same lighting, headphone fit, belt tightness and clothing layer,
   volume taped, consent signed, demographics form.
2. `caffeinate -d` running (Windows: sleep set to Never), laptop on mains, `npm run session` running, Chrome with the participant tab full screen
   in front at `http://127.0.0.1:8080/`, camera and microphone allowed.
3. Operator page open on the second device. Every line of the status panel green. iPhone on: Vibration on, Auto-Lock
   Never, Focus on, BeatPulse connected and ARMED, then **Guided Access on with Touch off**.
4. Type the participant id (`P07`) on the participant tab, Start. Tick **Run the latency calibration first** on the
   first and last session of the day. Odd participant numbers start with sound, even with vibration; a replacement
   for an excluded participant inherits that participant's group through the override box.
5. Operator presses **Next** through setup (head neutral, vibration check with "can you feel this?", optional
   calibration, the two cue-only recordings), then practice and the five blocks. A questionnaire follows each measured
   block (B1 to B5) by itself, then the end form.
6. Participant leaves. Run the validator on the new folder. Copy the folder to the backup drive, and note the
   result and any odd event for that participant.

## Part 5. After every session

```
npx tsx tools/validate-session/cli.ts data/P07_2026-12-09T13-02
```

First line `PASS` or `FAIL`; see the problem classes in 05. A FAIL on one block usually means redo that block (it becomes
attempt 2, nothing is overwritten) while the participant is still there, so validate **before they leave** when time
allows. Then:

- Copy `data/<folder>` to an encrypted external drive. Keep the participant-ID key separate from the data.
- Never commit anything from `data/`, never run `git clean -x`, never put recordings in a synced or shared folder
  except the group's agreed channel.
- Check free disk space again.

## Part 6. What the pilot should decide (tuning, all in `src/shared/config/index.ts`)

| Setting | Config | Starting value | Decided by |
|---|---|---|---|
| Tempo | `timing.beatIntervalMs` | 750 ms | Pilot (changing it needs the group, it changes what is measured) |
| Vibration strength and shape | `haptic.pulseKind`, `pulseDurationMs`, `pulseIntensity`, `pulseSharpness` | continuous, 400 ms, 1, 0.5 | Feel test 3.1 and the pilot question "could you feel it during the game?" |
| Masking noise level | `audio.maskingNoiseLevelDbfs` | -33 dBFS (was -30; if the 400 ms buzz becomes audible, return to -30) | Pilot: "can you hear the phone?" with the motor running |
| Tilt thresholds | `tilt.onDeg`, `offDeg`, frame counts | 12 and 6 degrees, 3 frames | Spike 3.4 and the 5 percent missed-or-false rule from the video |
| Game difficulty | `game.obstacleSpawnAheadUnits`, `speedUnitsPerSecond`, `requiredChangesPerMinute` | 27 units ahead (2.25 s in view at 12 units per second; was 36, 3.0 s, then 60, 4.9 s; decisions T17 and T22), 12, 20 | Pilot: in the game-alone block, expect roughly 15 to 30 percent of obstacles hit for the developer (3 to 6 of 20) and about 20 percent for new participants; the dual-task blocks should be clearly higher but not near 100 percent. Floor 16 units (1.25 s): do not go below it. Shorter view distance is the main lever |
| Audio output settle | `audio.outputSettle*` | 500 ms minimum render, 2 agreeing samples within 3 ms, 3 s timeout (decision T20) | Hardware run: each block start in `events.ndjson` follows `clock_audio` lines 50 ms apart and then `output_settle` with `settled: true` (about 610 ms); no `MAPPING_JUMP` warning from the validator |
| Tolerated recording gap | `audio.pcmGapToleratedMs` | 10 ms (decision T21) | Watch for `PCM_GAP_TOLERATED` warnings; one is fine, several in one session means look at CPU load and other apps |
| Questionnaire after every block | `questionnaire.afterEveryBlock` (URL flag `?forms=combined` sets it to false) | true | Group: true adds about 4 minutes per participant (docs/05); false is the original plan, forms after B4 and B5 only |
| Block length | `timing.blockLengthMs` | 60000 ms | Group to confirm (deviation: the pre-study says 2 to 3 minutes; decided by Jack on 3 Dec, decision T12) |

A tuned value is recorded automatically in `session.json` (the config snapshot), so the analysis always knows what
was used. Freeze the build on **Mon 7 Dec**: after that nothing changes except a fix to a broken thing.

## Part 7. When something is wrong

| Symptom | Likely cause and fix |
|---|---|
| Xcode: "Failed to register bundle identifier" | Change the bundle identifier to a unique one (Part 2, step 5). |
| Xcode: the phone is "busy" or "preparing" | Wait a few minutes with the cable in and the phone unlocked; reconnect once. |
| Xcode: "Developer Mode disabled" | Part 2 step 4. The switch only appears after Xcode has seen the phone. |
| App says "Untrusted Developer" or will not open | Part 2 step 7. If it worked last week and now will not open, the 7 days passed: press Run again from Xcode. |
| BeatPulse "Haptics: NOT supported" | A Simulator, or an iPhone older than an 8. |
| Pre-flight gives no buzz | Settings > Accessibility > Touch > Vibration off, or Low Power Mode on. The app cannot detect this. |
| Phone never reaches "Connected" | Same Wi-Fi, device isolation on the network, macOS or Windows firewall for Node, Local Network permission, the right address and port 8080. Fallback: travel router. |
| Phone drops out in the middle of a block | The block ends as not complete; redo it. Keep the app in front, Guided Access on, screen never locking. |
| `engine_stopped: audio session interrupted` then `phone_lost` in the log between blocks | Seen three times in the first real session (3 Dec), each time between blocks. The app left the foreground or iOS took the audio session (a notification, a touch, the screen). BeatPulse reconnects, but check the Phone card says ARMED before pressing Next. Do not touch the phone during a session: Guided Access with Touch off and a Focus on. |
| Block meta says `completed: false` with `pcm_gaps` | A recording had a missing stretch of audio. A gap of one Web Audio render quantum (128 frames, 2.9 ms) happened once in each of two full sessions. Gaps up to the tolerance in the config no longer force a redo (decision T21); a bigger gap still does. |
| Webcam below 25 fps or face lost often | Light on the face, the whole face in frame, close other camera apps, laptop on mains. |
| Audio gaps ("stream gaps" above 0) | Other programs, power saving, an unplugged laptop; reload the tab and log in again. |
| Validator FAIL | See the class table in 05. `NON_MONOTONIC_TIME`, `SEQ_REPEAT` or `WAV_SIZE_MISMATCH`: stop and tell the group before touching anything. |
| Anything else | Stop, do not edit `data/`, keep the terminal output of the server, and write down what happened. |

## Part 8. Known limits and open items (be honest about these)

- **Everything marked "never run on real hardware" in Part 0** is unproven until its checkpoint.
- Audio input underruns (a lost 128-frame piece of microphone data in the first seconds) appeared in 4 of 22
  short recordings in headless tests, none in the five full-length blocks. The shell marks such a block
  incomplete and the operator redoes it. If it shows on the real laptop, report it.
- No published figure exists for the Taptic Engine's onset delay or whether a future `start(atTime:)` is honoured
  exactly: the calibration measures it, which is why 3.2 and 3.6 matter.
- `calibration.json` is rewritten on each page load and does not merge calibrations from an earlier page load of the
  same session (the raw `CAL*.wav` recordings stay on disk).
- The post-block form wording, the seven rating items (two left-hand labels reconstructed from Jan's form, to confirm
  with him) and the NASA-TLX scale are placeholders until the group sends the exact text (`src/app/ui/texts.ts`, `src/app/ui/form-labels.ts`). Paper forms remain the fallback.
- Consent wording must cover the audio and the video recordings; how the session video is recorded and where it
  lives is still the group's decision (see the decisions log, D12 and D17).
- A live "your clap was caught" confirmation on screen is not built. It is planned for after the real microphone test
  gives clap levels, and would show only for the one sync clap, never while rhythm clapping.
- The wording the participant sees during a round (the lines and the countdown) is draft; the experiment-conduct lead
  owns the final text.
- Resume cannot tell whether a post-block form was already submitted.
- The Android web page backup was not built; it is only needed if the iPhone spikes fail.

## Part 9. Where things are

| Need | Look at |
|---|---|
| What the study is | `docs/00_prestudy.md` |
| Why the rig is built this way, spikes, risks | `docs/01_engineering_plan.md` |
| What is agreed, open, parked | `docs/02_decisions.md` |
| Data formats and who owns each side | `docs/contracts.md`, code in `src/shared/` |
| Running a session, the status panel, the validator | `docs/05_how_to_run.md` |
| The iPhone app | `ios/README.md`, code in `ios/BeatPulse/` |
| Server, logging | `src/server/`, `src/app/logging/`, `tools/validate-session/` |
| Audio, head, game, haptic port | `src/app/audio/`, `src/app/head/`, `src/app/game/`, `src/app/haptic/` |
| Session flow, screens, operator page | `src/app/session/`, `src/app/ui/`, `src/operator/` |
| Test pages for one link at a time | `dev/head-test.html`, `dev/audio-test.html`, `dev/game-test.html`, `dev/haptic-test.html` |
| A full rehearsal with fakes | `http://127.0.0.1:8080/?fake=all&short=1` (see 05, "Rehearsing without the hardware") |
