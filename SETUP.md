# SETUP.md: install and start the rig (runbook for a coding agent)

Read this whole file before running anything. Follow it literally, in order. This file is for an AI coding agent that
has been opened in this folder by a teammate. The teammate is a student, not a developer: explain what you are doing in
one plain sentence before each step, and do not skip a checkpoint.

The study: "Hear the Beat or Feel It?", DT2140 Group 11. Sessions are on **9 and 10 December 2026**, with real
participants. One laptop runs the game, the head tracking (webcam), the rhythm engine, the clap-microphone recording and
the logging. An iPhone joins over the same Wi-Fi and delivers the vibration cue. Data integrity and privacy come before
speed.

## 0. The facts you must tell the human first (do not soften them)

1. **Any laptop, Mac or Windows, can run the rig. The iPhone app can only be installed from a Mac.** The app
   (BeatPulse, in `ios/`) needs Xcode, which exists only on macOS, plus a free Apple ID. Windows cannot install it.
   Consequences: (a) installing the app on a phone is done in person, on a Mac, with the phone and a USB cable;
   (b) a phone that already has the app works with ANY laptop: type the laptop's address into the app (step 6).
2. The free Apple ID signing has limits: the app **stops opening 7 days after it was installed** (install again, about
   two minutes, on a Mac), a phone can hold at most 3 such apps, and Developer Mode must be on in the phone.
3. **Windows is "supported, unverified".** Nobody has run the rig on Windows. Do not tell the human it works. Watch for the
   items in section 9 and make the human run the latency calibration (HUMAN_GUIDE.md, "Latency calibration").
4. Two sessions can run in parallel (two laptops, two phones). Each laptop runs its own server and its own data folder.
   Participant ids must not collide: see "Participant ids" in HUMAN_GUIDE.md.
5. Participants are real people. Never put participant data (anything inside `data/`, recordings, forms, names) into git,
   into chat, into a cloud-synced folder or into a public place. A participant id such as `P07` alone is fine to mention.

## 1. Detect the operating system

Run `node -p "process.platform"` if Node exists, otherwise look at the shell: a `$` prompt with `zsh` or `bash` means
macOS or Linux; a `PS C:\>` prompt means Windows PowerShell.

| Result | Meaning | Commands to use |
|---|---|---|
| `darwin` | macOS | zsh commands in the table below |
| `win32` | Windows | PowerShell commands in the table below (not Command Prompt) |
| anything else | Linux or other: not a target | Stop and ask the human. |

### Command table

| Task | macOS (zsh) | Windows (PowerShell) |
|---|---|---|
| Install Node 24 or newer | Official installer from https://nodejs.org (LTS) or `brew install node` | `winget install OpenJS.NodeJS.LTS` or the official installer. Then open a NEW PowerShell window. |
| Install Google Chrome | https://www.google.com/chrome or `brew install --cask google-chrome` | `winget install Google.Chrome` or the official installer |
| Check Node | `node -v` | `node -v` |
| Install packages | `npm install` | `npm install` (if PowerShell says "running scripts is disabled", use `npm.cmd install`, and `npm.cmd` for every npm command below) |
| Run with another port | `PORT=8091 npm run session` | `$env:PORT = 8091; npm run session` |
| Keep the laptop awake | `caffeinate -d` in a second terminal, leave it running | Settings > System > Power > Screen and sleep > Never (plugged in), or `powercfg /change standby-timeout-ac 0` and `powercfg /change monitor-timeout-ac 0` |
| Show the laptop address | `ipconfig getifaddr en0` (Wi-Fi is usually `en0`); `npm run doctor` also prints it | `ipconfig`, the "IPv4 Address" of the Wi-Fi adapter; `npm run doctor` also prints it |
| Open the participant page | `open -a "Google Chrome" http://127.0.0.1:8080/` | `Start-Process chrome "http://127.0.0.1:8080/"` |
| Fetch a page to test it | `curl -s -o /dev/null -w "%{http_code}\n" http://127.0.0.1:8080/` | `curl.exe -s -o NUL -w "%{http_code}\n" http://127.0.0.1:8080/` |
| Find what holds a port | `lsof -nP -iTCP:8080 -sTCP:LISTEN` | `netstat -ano \| findstr :8080` |
| Stop the server you started | Ctrl-C in its terminal, or `kill <pid>` of that exact process | Ctrl-C in its terminal, or `Stop-Process -Id <pid>` of that exact process |

Never run any of these as administrator unless the human says so.

## 2. Check the folder location

The folder must not be inside a cloud-synced folder (iCloud Drive, OneDrive, Dropbox, Google Drive): recordings of
participants would be uploaded. `npm run doctor` (step 5) warns about this. If it does, **stop and ask the human** to move
the whole folder, for example to `~/hear-the-beat` (macOS) or `C:\hear-the-beat` (Windows), and start again from there.
Moving a folder is the human's job: do not do it yourself.

## 3. Install the prerequisites

1. Run `node -v`. Needs **v24 or newer** (`package.json`, `engines.node`). If missing or older: **ask the human for
   permission**, then install it with the table above, and have the human open a new terminal. Verify with `node -v`.
2. Chrome: `npm run doctor` (step 5) reports whether it is installed. Chrome only. Not Safari, Edge or Firefox.
3. Ask the human to write down the Chrome version (`chrome://version`) and to switch off Chrome auto-update until the
   sessions are over. The version should not change between the pilot and the sessions.

## 4. Install the packages and the head-tracker model

```
npm install
npm run setup
```

- `npm install` needs the network. It reads `package-lock.json`. Do not run `npm update`, do not change any version.
- `npm run setup` fetches the MediaPipe face model into `public/mediapipe/`. **If `public/mediapipe/` is already in the
  folder (the zip normally contains it), it prints "nothing to do" and downloads nothing.** Otherwise it needs the network
  once (about 4 MB model, checked against a pinned SHA-256).

## 5. Check the machine

```
npm run doctor
```

It prints PASS, WARN or FAIL per check with a one-line fix, then a summary, and exits with code 1 if anything is FAIL.
It only reads, and it is safe to run while the server is running.

- Fix every FAIL using the line printed under it, then run it again. Repeat until there is no FAIL.
- Read every WARN to the human. A WARN is not a blocker but must be understood.
- It prints the **operator page address** and the **phone address** for this laptop: remember them for steps 7 and 8.
- It prints which participant ids are already used on this computer.
- Optionally run `npm run check` (typecheck and all tests, takes about a minute; it needs `git` installed, a bare Windows laptop often has none, so skip it there). It must end with every test passing. If
  it fails on a fresh unzipped folder, report the failing test names to the human and stop. Do not edit tests or code.

**CHECKPOINT A.** Tell the human: "doctor says N PASS, N WARN, 0 FAIL". Do not go on with a FAIL.

## 6. The phone (ask the human; you cannot do this)

Point the human to `HUMAN_GUIDE.md`, part "One-time setup per iPhone". Ask exactly this:

1. "Does this phone already have the BeatPulse app, installed less than 7 days ago?"
   - **Yes:** nothing to install. Go on.
   - **No:** it must be installed from a Mac with Xcode and the phone connected by cable. If this laptop is a Mac with
     Xcode, the human can do it now with `HUMAN_GUIDE.md`. If it is Windows, or has no Xcode: **stop and tell the human
     to find a Mac** (a teammate's) and do the install in person. You cannot work around this.
2. "Open the app. Does the top line say 'Haptics: supported' and the status 'Engine running'? Press the big orange
   'Pre-flight pulse'. Do you feel one strong buzz?" If not: Settings > Accessibility > Touch > Vibration on, Low Power
   Mode off.

A teammate without the owner's `ios/Local.xcconfig` (it is not in this folder) can still install: `ios/Signing.xcconfig`
includes it only if it exists. In Xcode, target BeatPulse, tab "Signing & Capabilities", tick "Automatically manage
signing", and choose the person's own Personal Team. If Xcode complains the bundle identifier is taken, add the person's
initials to the end of `se.kth.dt2140g11.beatpulse`. Xcode writes the chosen team into
`ios/BeatPulse.xcodeproj/project.pbxproj` of that copy. That is expected. It means that copy must not be handed on as a
zip without `npm run pack`, which refuses a folder with a team id in it.

Never ask for, type or store the human's Apple ID password.

## 7. Start the server

Start `npm run session` as a **long-running background process** (or in a second terminal tab that stays open) and keep
its output visible. Do not wait for it to exit: it does not exit.

```
npm run session
```

It must print `Rig server on port 8080`, the participant address, the operator address and `data directory: ...`.
The first start may bring up a firewall question from the operating system:

- macOS: "Do you want the application node to accept incoming connections?" The human must press **Allow**.
- Windows: "Windows Defender Firewall has blocked some features of Node.js": the human must tick **Private networks**
  and press **Allow access**.

If the human refused it, the phone and the operator device cannot connect. Fix it in the system's firewall settings
(ask the human to do this), then restart the server.

If the server prints `Refusing to start: git tracks files under the data directory`: **stop and ask the human.** Do not
delete or move anything. This means participant data is tracked by git; the human has to fix it.

Rules for the server:
- **One server per computer, on one port.** Before starting, `npm run doctor` shows whether the port is free. If a rig server
  is already running on the port, use it. Do not start a second one on the same port.
- Port 8080 is the default and the phone app is told port 8080. Use another port only for a rehearsal on a computer where
  8080 is taken, and tell the phone app the same port.
- Stop only the server **you** started, with Ctrl-C or by the process id you recorded. Never `killall node`.

Then test it. Both must print `200`:

```
curl -s -o /dev/null -w "%{http_code}\n" http://127.0.0.1:8080/
curl -s -o /dev/null -w "%{http_code}\n" http://127.0.0.1:8080/operator.html
```

(On Windows use `curl.exe` with `-o NUL`, see the table.)

**CHECKPOINT B.** Tell the human the two numbers and that the server is running.

## 8. Open the two pages (the human does the second one)

| Page | Where | Address | What it is for |
|---|---|---|---|
| **Participant page** | This laptop, in Chrome, full screen, in front. The participant's headphones and the clap microphone are plugged into this laptop | `http://127.0.0.1:8080/` | What the participant sees: the game, the instructions, the forms. The participant id is typed here. |
| **Operator page** | A **different** device (a phone or a second laptop) on the same Wi-Fi, in any browser | `http://<laptop address>:8080/operator.html` (printed by `npm run doctor` and by the server) | The experimenter's console: the Next button, the status of every link, notes. |

- You may open the participant page yourself with the command in the table. The operator page is opened by the human on the other device.
- The operator page must never be on the participant's screen: it shows the microphone level, which would be clap feedback.
- Do not open the operator page and the participant page as two tabs of one Chrome window: the hidden tab is throttled
  and the status panel goes red.
- Order: open the participant page first, then connect the phone, then open the operator page. The top right badge on
  the operator page must show a green badge `hub` in the top right.

## 9. Windows: what to watch for

Windows is unverified. If anything below goes wrong, report it to the human exactly and stop. Do not improvise fixes in
`src/`.

- **Firewall:** Node needs "Private networks" allowed on port 8080 (see step 7).
- **Chrome path:** `npm run doctor` looks in `Program Files`, `Program Files (x86)` and `%LOCALAPPDATA%`. If it says Chrome is
  missing but the human has it, it is installed somewhere unusual: stop and ask.
- **Audio device and sample rate:** headphones and the clap microphone must be the same device (Sound settings), with
  "Audio enhancements" off. The operator page's audio line shows the real sample rate and whether echo cancellation, noise
  suppression and auto gain are all `false`. Any other value, or "different devices (two clocks)", is a problem to report.
  A rate other than 48 kHz is recorded, not a fault.
- **PowerShell, not zsh:** use the right-hand column of the command table. `PORT=8091 npm run session` does not work
  in PowerShell.
- **No `caffeinate`:** use Power settings (table).
- **Script policy:** if `npm` is blocked by "running scripts is disabled", use `npm.cmd` (table), or ask the human before
  changing the PowerShell execution policy.
- **Latency calibration:** the human must tick "Run the latency calibration first" on the first and the last session
  of each day, and the result must be written down. Data from a Windows laptop without a calibration is not trustworthy.

## 10. Hand over to the human for the physical steps

The rest cannot be done by an agent. Point the human to `HUMAN_GUIDE.md` and walk through it one part at a time. At each
checkpoint below, ask for the result and do not go on until it is as stated.

| Checkpoint | Ask the human to do | Verify (ask for a screenshot or the exact text) |
|---|---|---|
| C1 Server | Operator page open on the other device | A green badge `hub` in the top right. |
| C2 Phone | Open BeatPulse, type the laptop address and port 8080, press Connect, allow "Local Network" | Under the fields: `Connected \| ARMED \| RTT x ms`, x under 20. On the operator page the Phone card says `ARMED` with the phone model. If the app says "Connected. Waiting for the laptop": the participant page is not open yet. |
| C3 Audio | Plug headphones and clap microphone into this laptop, same device for both; set input and output to it | Operator page: audio line shows the microphone name, `echo cancellation false`, `noise suppression false`, `auto gain false`, `stream gaps 0`. |
| C4 Camera | Allow the camera when Chrome asks (at the first Next press, "head neutral") | Webcam line shows `N fps`, N at least 25, face found. On a Mac with an iPhone nearby, choose the FaceTime camera in Chrome, not the iPhone. |
| C5 Vibration | In the vibration check press Pulse phone | The participant felt it, and the operator pressed "Felt it". |
| C6 Calibration (first and last session of the day, always on Windows) | Tick "Run the latency calibration first" | The operator page shows the pre-advance note; the human writes the number down. |
| C7 Dry run | Run one full session as a rehearsal with the id `P90` on the page `http://127.0.0.1:8080/?short=1` (12 second blocks) | `npm run validate -- data/<the folder>` (Windows PowerShell: `npm.cmd run validate -- data\<the folder>`) prints `PASS` on its first line. The human deletes the rehearsal folder afterwards (you do not). |

Everything the operator sees, presses and says during a participant is in `HUMAN_GUIDE.md` and, in more detail,
`docs/05_how_to_run.md` (status panel, buttons, validator) and `docs/06_guided_setup.md` (hardware checks, failure table).

## 11. When something fails

| Symptom | What to do |
|---|---|
| `node: command not found` or version too old | Step 3. Ask before installing. After installing, a NEW terminal window is needed. |
| `npm install` fails with network errors | Check the Wi-Fi, try again once. If it fails twice, report the last 20 lines to the human. |
| `npm install` fails with "EACCES" or permission errors | The folder is not writable or was unzipped somewhere protected. Stop and ask the human to move it to the home folder. Never use `sudo`. |
| doctor: `public/mediapipe` missing | `npm run setup` (network needed once). |
| doctor: port 8080 in use, "not the rig server" | Find the program with the command in the table. Tell the human what it is. Ask before closing it. Or use another port for a rehearsal. |
| doctor: port 8080 in use, "looks like the rig server" | A session server is probably already running. Use it. Do not start another. |
| doctor: Chrome not found | Install Chrome (ask first). |
| doctor: port 24678 in use | Another Vite dev server (`npm run dev`) or another rig server is running on this computer. The rig still starts but prints a websocket error. Close the other one before a real session (only the one you started). |
| doctor: no LAN address | Join the Wi-Fi. Run doctor again. |
| doctor: `data/` not writable | Folder permissions: ask the human to move the folder to the home folder. |
| doctor: git tracks files under data/ | **Stop and ask the human.** Do not delete anything. |
| Server: `EADDRINUSE` | Something holds the port. See above. Do not start a second server. |
| Server: `Refusing to start` | Read the message. If it is about git and `data/`: stop and ask. |
| Participant page white or "cannot load model" | `public/mediapipe/` incomplete: `npm run setup`, then reload. |
| Phone never says Connected | Same Wi-Fi? Guest or university Wi-Fi often isolates devices; a phone hotspot may too (untested). Firewall allowed for Node (step 7)? Local Network permission for BeatPulse on the phone (Settings > Privacy & Security > Local Network)? The right laptop address and port 8080? See `docs/06_guided_setup.md`, Part 7. Fallback is a small travel router that all devices join. |
| Operator status red | `docs/05_how_to_run.md`, "The status panel", has a row per line with the fix. |
| Validator FAIL | `docs/05_how_to_run.md`, "After the session". For `NON_MONOTONIC_TIME`, `SEQ_REPEAT` or `WAV_SIZE_MISMATCH`: stop, change nothing, tell the experiment lead. |
| Anything not listed | Stop, do not edit `data/`, keep the server's terminal output, tell the human what happened. |

## 12. DO NOT

- Do **not** edit anything in `ios/`, `src/app/audio/`, `src/app/haptic/` or `src/app/head/`. They worked on real hardware and
  the study depends on them exactly as they are.
- Do **not** change any code, test or config to make something pass. If a check fails, report it. (`CLAUDE.md` has the
  rules for people who change code. This file is for running the rig.)
- Do **not** commit, push or stage anything. If the folder is a git repository, leave git alone.
- Do **not** delete, move, rename or edit anything in `data/`. Do not run `git clean`. Do not "tidy up" session folders.
  Rehearsal folders are deleted by the human.
- Do **not** run two servers on one port. Do not `killall node`; stop only the process you started.
- Do **not** put participant data into git, into chat, into a synced or shared folder, or into an online service. That includes
  recordings (`.wav`), video, forms, notes about a participant, and the contents of `data/`. Do not upload `data/` anywhere.
- Do **not** open the operator page on the participant's screen.
- Do **not** install software, change firewall or system settings, or use administrator rights without asking the human first.
- Do **not** ask for, type or store the human's Apple ID or passwords.
- Do **not** change what is measured or how a session runs (tempo, block length, order, the words the participant sees,
  the vibration strength). Those are group decisions recorded in `docs/02_decisions.md`.
- Do **not** claim Windows works. Say "supported, unverified" and ask for the latency calibration.

## 13. Stop and ask the human

Stop and ask, in plain words, with what you saw, when:

- a doctor check is FAIL and the fix needs software installed, a setting changed or a folder moved;
- the folder is in a cloud-synced location;
- the server refuses to start, or git tracks `data/`;
- anything would delete, move or edit `data/`;
- the port is held by something that is not the rig;
- the phone cannot be installed because no Mac is at hand;
- the human wants a participant id that already exists in `data/`, or an id outside their computer's range;
- the validator says FAIL with `NON_MONOTONIC_TIME`, `SEQ_REPEAT`, `WAV_SIZE_MISMATCH` or `CUE_ONLY_BEAT_LOCKED`;
- the status panel shows audio stream gaps again and again;
- you are unsure whether something is allowed. Ask.

## 14. Finish: report to the human

End with a short report: what passed (with the doctor summary numbers), what is still for the human to do (phone,
calibration, rehearsal), the two addresses (operator page, phone entry), and a line starting "Not checked:" for what you
could not verify (for example: the phone, real claps, Windows behaviour, the room's Wi-Fi).
