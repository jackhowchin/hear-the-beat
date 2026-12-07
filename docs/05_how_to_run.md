# How to run a session

For a teammate who has not seen the code. To install and start the rig on a new computer first, read
[../SETUP.md](../SETUP.md) (for a coding agent) or [../HUMAN_GUIDE.md](../HUMAN_GUIDE.md) (for a person); they cover
Mac and Windows. This file is the reference for the session itself. It covers what to start, which page to open on which device, the
steps before a participant sits down, what each line of the status panel means, and how to read the validator.
It describes the rig as built and run on 2026-12-02. What has only been tried with stand-ins (no real phone,
no real claps, no real webcam face) is listed in [04_wednesday_runbook.md](04_wednesday_runbook.md) section 5.

## What runs where

| Device | What it runs | Address |
|---|---|---|
| The laptop (Mac, or Windows: supported but unverified) | The rig server (`npm run session`) and the **participant tab** in Chrome, full screen, the participant's headphones and the clap microphone plugged in here | `http://127.0.0.1:8080/` |
| A phone or a second laptop | The **operator page** in any browser | `http://<laptop address>:8080/operator.html` |
| The iPhone | The BeatPulse app (installed from Xcode, see [../ios/README.md](../ios/README.md)) | In the app, type the laptop address and port **8080** |

The laptop address is printed when the server starts (`operator page: http://192.168.1.20:8080/operator.html`).
`npm run doctor` prints it too, and so does `ipconfig getifaddr en0` on a Mac (Windows: `ipconfig`, the IPv4 Address of the Wi-Fi adapter). The laptop, the operator device and the iPhone must be on the same Wi-Fi,
and that Wi-Fi must let devices talk to each other (a hotspot or a guest network often does not; test it first).
There is one port: the pages and the WebSocket the phone and the pages use are both on 8080.

The operator page must never be on the participant's screen. It shows the microphone level, which would be
clap feedback.

**One-computer option (solo testing only).** Adding `?dock=1` to the participant address
(`http://127.0.0.1:8080/?dock=1`) embeds the operator panel as a collapsible bar on the right of the participant
page. It is off by default because the panel shows the clap microphone level. The bar hides completely while a
segment runs; an invisible button in the top right corner brings it back during a segment (for an abort) and it goes
away again when the segment ends. Using it in real participant sessions would change what the participant can see,
so that is a group decision (decision T16). Without `?dock=1`, use the second device as above.

**The phone and the participant tab.** The phone's clock partner is the participant tab in Chrome, not the Node server
(which only relays). Until that tab is open the phone shows "Connected. Waiting for the laptop" with RTT n/a. Do not
put the operator page and the participant page in two tabs of one Chrome window: the hidden tab is throttled and the
status panel goes red (unless you use the bar above).

## One time per machine

1. Node 24 or newer, Google Chrome (note its version; do not let it auto-update between the pilot and the sessions).
   Windows: `winget install OpenJS.NodeJS.LTS` and `winget install Google.Chrome`, then open a new PowerShell window.
2. `npm install`, then `npm run setup` (downloads the face model once, skipped when `public/mediapipe/` is already complete;
   afterwards the page works with Wi-Fi off). Then `npm run doctor` to check the machine.
3. `npm run check` should end with all tests passing.
4. `data/` is where every session folder is written. It is git-ignored. Never commit it, and never run `git clean -x`.

## Before the participant arrives

Do these in order. The paper checklist has the physical items (lighting, belt, volume tape).

1. Laptop on mains power, screen set to stay awake (Mac: `caffeinate -d` in a terminal is enough; Windows: Settings > System > Power > Screen and sleep > Never while plugged in, or `powercfg /change standby-timeout-ac 0` and `powercfg /change monitor-timeout-ac 0`), Do Not Disturb or a
   Focus on, system volume at the taped level, sound output and input set to the wired headphones and the clap
   microphone on **the same device** (the built-in jack, or the Scarlett for both; never one of each). macOS Mic Mode: Standard. Windows: turn Audio enhancements off for that device.
2. In a terminal: `npm run session` (Windows: PowerShell; to use another port, `$env:PORT = 8091; npm run session`). Leave it running. The first start asks whether Node may accept incoming connections: Allow (Windows: Private networks). If it refuses to start because `data/` is tracked by git, stop and ask.
3. Open the participant tab in Chrome at `http://127.0.0.1:8080/`, press the full-screen shortcut, and leave it in front
   (a hidden tab slows the browser's timers, and the panel says so). Allow the microphone when asked. Open this tab before connecting the phone (see above). The camera is not opened yet; it opens at the head neutral step.
4. On the operator device open `.../operator.html`. The top right badge should read `hub` and be green (hovering shows `hub: connected`).
5. On the iPhone: Settings > Accessibility > Touch > Vibration **on**, Auto-Lock Never, Focus on, then open BeatPulse,
   type the laptop address and port 8080, press Connect, and turn on Guided Access with Touch off. The operator page's
   Phone card should read `ARMED` with the phone model.
6. Check the status panel on the operator page (next section). Anything red must be fixed before you go on.
7. On the participant tab type the participant id (`P07`) and press Start. Tick **Run the latency calibration first**
   under "Resume, calibration or replacement" on the first session of the day and on the last (it adds a full length
   recording, about 1 minute, the same length as a block). Starting is also what lets the browser use the audio device.
8. The operator presses **Next** through the setup, in this order. Each press does one thing:
   1. head neutral: the first press of Next opens the camera and loads the face model. Chrome asks for camera permission here
      (macOS may ask too; on Windows check Settings > Privacy & security > Camera). On a Mac with an iPhone nearby, Chrome may pick the iPhone as the camera (Continuity): choose the
      FaceTime camera in Chrome's camera setting. The participant sits still and looks at the screen (about 2 seconds of face
      frames). If the camera cannot open, the operator note gives the reason (permission denied, no camera found, in use by another app);
   2. vibration check: press **Pulse phone**, ask "can you feel this?", then press **Felt it** or **Did not feel it**.
      No vibration block can start until it is confirmed. If the phone does not vibrate, see "Phone" below;
   3. calibration (only if ticked): one block length (60 s, 80 beats) of clicks and pulses. Put one headphone earcup against the clap
      microphone and the phone motor on or against the table next to it. The result is the haptic pre-advance;
      the operator page shows it in a note, and it applies to every later block of this session;
   4. `CO_aud` and `CO_hap`: 20 beats of click, then 20 beats of vibration, with the participant sitting still, the
      real rig worn and **no clapping**. The clap detector must find nothing. If the operator page shows a note
      "found N peak(s) in a no-clap segment", a click or buzz is leaking into the microphone: fix the headphone
      fit or the phone position and redo.
9. **Next** again goes to the preflight check, then the instructions, then the practice and the blocks.

## During the session

The operator presses **Next** between segments. The participant screens, the breaks and the forms follow by themselves.
The order is: practice (both cues, 30 s each, with the game), B1 game alone, B2 and B3 clapping alone, B4 and B5
clapping and game together, then the end form. A questionnaire follows each measured block, B1 to B5 (contract v6, see
"Questionnaire length and the switch" below); there is none after practice. Odd participant numbers start with
sound, even with vibration. The five measured blocks are **60 s** each (80 beats, the first 8 are lead-in and not
analysed); the recording is 61 s.

### Questionnaire length and the switch

The three extra forms (after B1, B2 and B3) and the four extra items on the combined forms (contract v6) lengthen the
session. Estimate, not measured: about 6 seconds per slider the first time and 4 to 8 seconds after that, so about
40 s after B1, 60 s after B2 and after B3, and 90 s after B4 and after B5, about 340 s in all against about 120 s for
the two original forms. That is **about 225 s (roughly 4 minutes, range 3 to 5) more per participant**: the visit
estimate of about 19 minutes becomes about 23 minutes, inside a 30 minute slot. Measure it on the first real session
(the time between `block_end` and the next `block_start` in `events.ndjson` includes the form and the break).

If sessions run too long, switch back to the original plan (forms after B4 and B5 only, the original nine items):
open the participant page with `?forms=combined` (for example `http://127.0.0.1:8080/?forms=combined`). The choice is
recorded in the config snapshot of `session.json` (`questionnaire.afterEveryBlock`), and the validator judges each
session by its own record: a session with the value false, or without it (every session before v6), needs only the B4
and B5 forms; a session with true needs a form after every measured block. To change the default for all sessions,
set `questionnaire.afterEveryBlock` in `src/shared/config/index.ts`. Decide before the first participant: do not mix the
two plans in one participant group if it can be avoided.

**If you use `?forms=combined`, use it on every page load of that session, including the reload after a crash.** A resume
writes the config of the page that resumed into `session.json` and builds the rest of the agenda from it. Starting with
`?forms=combined` and resuming without it (or the other way round) mixes the two plans inside one participant and makes
the validator judge the session by the last value it saw (`FORM_MISSING` errors on a session that was run correctly).
The safest practice is to leave the flag off for everyone, which is the default.

What the participant sees and hears in a round (draft wording, see decision T13):

- The soft masking noise starts when the operator presses Next (decision T20), so "Get ready" shows for about 0.6 s longer
  (a little less for a vibration block) while the audio clock settles, then the countdown begins.
- In the last 3 s before the beat starts, a silent "Starting in 3, 2, 1" (one digit per second, not on the beat grid).
  "Get ready" shows before that if the phone clock sync takes longer. Sit-still segments (cue-only, calibration) show
  "Please sit still and do not clap." instead.
- "Listen to the beat" until beat 4.5, then "Now clap along with the beat" (with ", and keep playing" when the game runs)
  until beat 9.5 (half a beat after a click, so a change of line is never on a click), then a clean screen. Game alone: "Play the game with your head" for the first 4 s. Same lines for sound
  and vibration. No line shown during a round contains a digit. Small static icons sit beside the lines: clapping hands for
  a clap line, a head with tilt arrows for a play line (both for "...and keep playing"), identical for sound and vibration
  (decision T19). Break screens show headphones or a phone and what to do next.
- The questionnaires are sliders (decision T18). Every slider starts unanswered (no thumb, "Not answered") and Submit stays
  disabled until every item of that form is answered; a press anywhere on a slider, or an arrow key, answers it. The form
  is one scrolling page (the participant scrolls to reach Submit). After B1 (game alone) it holds the six NASA-TLX items,
  after B2 and B3 (clapping alone) ten items, after B4 and B5 (combined) thirteen; the list is in
  `docs/07_questionnaire_items.md`.
- **One sync clap per session**, in the first practice round (PR1), about 3.5 beats after the beat starts, between two
  beats. It is a marker for lining up the separate video with the microphone recording (decision D12). The instructions
  screen tells the participant to clap once in that round. No analysis uses it. There is no sync clap in later segments.

The operator page is a one-screen console that never scrolls (it fits a 480 px wide side bar and a full window). Top: the
participant, the order group and the current segment in words, with its state. Below it a strip of segment chips (done,
current, pending; "done" is inferred from the order, so a reloaded page shows setup segments as pending), one chip per
link (green dot and name only when ok, the full text when yellow or red), the microphone level, then one large **Next**
button that says what it will do. **Details** opens every status line and **Note** opens the note box.

| Button | Does |
|---|---|
| Next | Starts the next segment or moves on. If it cannot, the red **next** line and the yellow notice say why. |
| Pause | Between segments only. During a block it **ends the block** (an abort), because a block cannot be frozen. |
| Abort | Two taps. During a block it stops it; the block is kept on disk as an incomplete attempt. When no block is running it ends the session. |
| Redo | After an abort or a failed block, Next starts the same block again as **attempt 2** (never overwrites). |
| Pulse phone | Pulses the phone for the vibration check. Setup and the preflight check only. |
| Quick notes and the note box | Written to the log with the block they were made in. The note box is off during a block (keyboard noise reaches the microphone); the quick buttons work any time. |

**Resume after a crash or a reload:** reload the participant tab, type the same id, tick "Resume an unfinished session
at", and press Start. The head neutral and vibration check are done again, then the session continues at the first block
that has no completed attempt. Nothing already on disk is overwritten: a repeated block is the next attempt, and
the analysis uses the last complete attempt. If the server was restarted, restart it with `npm run session` and
resume the same way.

**A crash while a form is open.** The form step is not re-entered on resume: the session continues at the break before the
next block, and the form that was open is never asked, so the validator reports `FORM_MISSING` for that block. The only
recovery in the rig is to resume at that block ("Resume an unfinished session at" that block), which records it again as
the next attempt and asks its form after it. If re-recording is not acceptable, note the participant id and block for the
analyst and have the participant answer that block's questions on paper. This is a known limit (decision T27).

## The status panel

The operator page lists one line per link, then the vibration check, what **Next** would do, and a yellow notice
with the last refusal. A link that is **fake** (a rehearsal flag was used) is never green. The participant tab
shows the same lines on the setup screen only, never during a segment.

| Line | Green means | If it is red or yellow |
|---|---|---|
| clock | The tab's own clock. | Nothing to do. |
| logger | `saving to the server`. | `not connected to the server, retrying`: is `npm run session` still running, and is the operator badge connected? Data stays queued and is sent when the link returns. `server refused or failed to write`: read the terminal running the server (disk full, folder problem); do not carry on. `audio ... was refused`: that block already exists from another page load; redo it as the next attempt. |
| audio | The microphone name, the actual sample rate, echo cancellation, noise suppression and auto gain all `false`, the context running, `stream gaps 0`. | Red `mic track ended` or `context suspended`: reload the tab and log in again (starting is the click the browser needs). Yellow `different devices (two clocks)`: set input and output to one device. Yellow rate differs from 48 kHz is recorded, not a fault. Any stream gaps: the block ends as not complete (`did not complete: pcm_gaps` in the notes) and Next redoes it as the next attempt. A single lost 128 frame piece of microphone data is enough; it is never padded. If it happens often, close other programs and keep the laptop on mains. |
| phone | `armed, engine running`, the model, the round trip time. | `no phone connected`: is the app open in the foreground with the right address and port 8080, and on the same Wi-Fi? `not armed` or `engine stopped`: bring the app to the front, press Connect, check Guided Access did not close it. A lost phone during a block ends that block. |
| game | `render N fps`. | Below 55 fps: close other apps, keep the laptop on mains. `no frame drawn`: the tab is hidden or the GPU stalled. |
| webcam | `N fps; face lost in X% of recent frames` with a face found. `camera not started yet` is normal until the head neutral step. | `no frames are arriving`: camera in use by another app, or not allowed. `face lost in more than 20%`: move the camera or the participant so the whole face is in frame, with the face lit. Below 25 fps is also yellow. |
| operator | `relayed by the hub`. | The operator page is not attached; open it. |
| tab | `visible and in front`. | Red: the participant tab is hidden; bring it to the front. A block cannot start. |
| vibration | `confirmed: the participant felt the pulse`. | Yellow until you pulse the phone and answer. If the participant did not feel it: check Settings > Accessibility > Touch > Vibration, Low Power Mode off, the phone against the body. |
| next | `press next to ...`. | Red `cannot ...: ...` names the link that blocks it. Fix that link; the line turns green by itself. |

## After the session

```
npx tsx tools/validate-session/cli.ts data/P07_2026-12-09T13-02
```

(Windows PowerShell: the same, with `data\P07_2026-12-09T13-02`.) The folder name is in `data/`. The first line is `PASS` or `FAIL`. Then every problem, one per line, as
`ERROR <class> <code>  <where>: <what>`, then warnings, then one line per block with its attempt, its WAV length
in frames and (for game blocks) the share of the time the face was lost and the head stream rate. The same report is
saved to `derived/validation.json`. The exit code is 0 for PASS and 1 for FAIL.

| Class | Meaning | Usual cause and what to do |
|---|---|---|
| MISSING | A file or a block that should exist does not. | A block was never run or never completed. Run it again (it becomes the next attempt) or note why. |
| INVALID | A value is wrong (beat count, WAV length or rate, form incomplete). | `WAV_LENGTH`: the recording is not the block length; redo the block. `FORM_INCOMPLETE`: transcribe or collect the form. |
| GAP | Data is missing inside a stream. | `PCM_GAP`: audio chunks were lost (a gap is never padded); redo the block. `SEQ_GAP`: events missing. `CLOCK_SYNC_GAP`: the phone's clock sync stopped for more than 5 s. `HEAD_RATE`: the head stream was below 25 Hz. |
| LINK | A device failed during a block. | `PHONE_LOST`, `NOT_ARMED`, `ENGINE_STOPPED`, `SYNC_RTT_HIGH`: the haptic cue cannot be trusted for that block. Redo it. |
| INTEGRITY | The record contradicts itself. | `CUE_ONLY_BEAT_LOCKED`: energy locked to the beat in a no-clap recording, so the cue leaks into the microphone. Fix the setup and rerun the cue-only segments. `NON_MONOTONIC_TIME`, `SEQ_REPEAT`, `WAV_SIZE_MISMATCH`: tell the group before touching anything. |

Findings are about the **last complete attempt** of each block. A block with an earlier aborted attempt is fine.
Warnings (`PCM_UNFINALIZED`, `WAV_RECOVERED`) mean the server repaired a file after a crash; they are
listed so the analysis knows.

## Rehearsing without the hardware

Add flags to the participant address: `http://127.0.0.1:8080/?fake=haptic,head` replaces those links with fakes (a
fake is amber, never green, and says so). Names: `logger`, `audio` (or `mic`), `haptic` (or `phone`), `game`, `head`
(or `webcam`), `all`. `?dock=1` embeds the operator bar (see "What runs where"). `?short=1` makes every block 12 seconds (it is recorded in `session.json`, so a short session
is never mistaken for a real one). `?operator=tab` lets a second tab of the same browser act as the operator page
(`operator.html?via=tab`). Rehearsal sessions land in `data/` like any other: delete the folder afterwards.

## If something looks wrong

Stop, do not edit anything in `data/`, and keep the terminal output of the server. The validator can be run on a
folder at any time, also while the server is running.
