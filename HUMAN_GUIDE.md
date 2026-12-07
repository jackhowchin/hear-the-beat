# Human guide: running the experiment sessions

For a team member who is going to run participants (sessions on **9 and 10 December 2026**). You do not need to know how
to code. If you opened this folder in an AI coding assistant, it will read `SETUP.md` and ask you to do the physical steps
below. You can also follow this guide alone.

The study is "Hear the Beat or Feel It?" (DT2140, Group 11). A participant plays a head-tilt game on a laptop and claps
along to a steady beat. The beat comes either as a click in the headphones or as a vibration from an iPhone worn on the
belt. The laptop records everything. You are the **operator**: you press Next, watch the status lines and look after the
participant.

## Read this first: what works where

- **Any laptop, Mac or Windows, can run the rig.**
- **The iPhone app can only be put on a phone from a Mac** that has Xcode (a free program from Apple), using a USB cable
  and a free Apple ID. A Windows laptop cannot do that. So: installing the app on a phone happens **in person, on a Mac**.
- **A phone that already has the app works with any laptop.** You type the laptop's address into the app.
- The app **stops opening 7 days after it was installed**. Re-installing takes about two minutes on a Mac. For sessions on
  9 and 10 December, install on **7 December or later**.
- **Windows is "supported, unverified"**: nobody has run the rig on Windows yet. If you use a Windows laptop, do the
  latency calibration (below) and tell the experiment lead what you saw.
- Everything the experiment lead owns stays with them: consent wording, the participant's instructions, what the questionnaires say.

## What you need

- A laptop (Mac or Windows) with Google Chrome, a webcam and a power cable. At least **20 GB** of free disk space.
- Wired **headphones** (with a cable) and a **clap microphone**. Both must be plugged into the **same** device (for
  example both into the laptop's headphone jack, or both into the same audio interface). Never one of each.
- The **iPhone** with the BeatPulse app, and the **jogging belt** that holds it against the abdomen.
- A **second device** for the operator page (your phone, a tablet or another laptop) on the **same Wi-Fi** as the laptop
  and the iPhone. Many university and guest Wi-Fi networks stop devices from talking to each other: test this early.
- A **quiet room** with the same lighting for every participant, and tape to mark the volume.
- Paper: the group's session checklist, the consent forms, a list of participant ids.

## Participant ids (read before the first session)

An id is `P` and two digits: `P01` to `P99`. You type it on the participant page. It decides two things: the **order**
(odd numbers start with sound, even numbers start with vibration) and the **name of the data folder**
(`data/P07_2026-12-09T13-02` means P07, started 9 Dec at 13:02).

When two laptops run at the same time, **each laptop gets its own range of ids**, so two different people never get the
same id:

- Computer 1 uses **P01 to P08**.
- Computer 2 uses **P09 to P16**.
- Each range has four odd and four even ids, so the two orders stay balanced.
- The experiment lead can change this. Ask before the first session and write the answer on this page.

Rules: never reuse an id, not even after a failed or aborted session (take the next number and write down why). Keep a paper list
of "id, who, date" that is **separate** from the data. Rehearsals use **P90 to P99** so they never mix with real
participants. `npm run doctor` shows which ids already exist on a computer.

## One time per laptop

1. **Put the folder in a safe place.** Unzip it into your home folder, for example `~/hear-the-beat` on a Mac or
   `C:\hear-the-beat` on Windows (after "Extract All" check that `C:\hear-the-beat` holds `package.json` directly, not another `hear-the-beat` folder inside it). **Not** in Desktop, Documents, iCloud Drive, OneDrive, Dropbox or Google Drive: those
   can upload the recordings of participants to the cloud.
2. **Install Node.js 24** from https://nodejs.org (version 24 is the one this rig was tested on; a newer one should work, an older one will not; accept the defaults). Then close and
   reopen your terminal (Mac: the Terminal app. Windows: PowerShell).
3. **Install Google Chrome** if you do not have it. Write down its version (type `chrome://version` in Chrome) and switch off
   automatic updates until the sessions are over.
4. In the terminal, go into the folder and install:
   - Mac: `cd ~/hear-the-beat` then `npm install`
   - Windows: `cd C:\hear-the-beat` then `npm install` (if PowerShell says "running scripts is disabled", type `npm.cmd install` and use `npm.cmd` instead of `npm` below)
5. `npm run setup` (it does nothing if the head-tracker files are already in the folder, which is normal for the zip).
6. `npm run doctor`. **You should see:** a list of PASS lines, a summary with `0 FAIL`, and a line `Ready.` Fix
   every FAIL using the line printed under it. Read every WARN.
7. `npm run doctor` also prints two addresses. Write them down:
   - **Operator page address**, like `http://192.168.1.20:8080/operator.html`. You open it on the other device.
   - **Phone address**, like `192.168.1.20`, with port `8080`. You type it into the app.
   The laptop's address can change when it joins a different Wi-Fi: run `npm run doctor` again in the session room.
8. Keep the laptop awake and quiet during sessions:
   - Mac: plug in the power, turn on Do Not Disturb, and in a second terminal window run `caffeinate -d` and leave it open. In the menu bar set Mic Mode to **Standard** while Chrome uses the microphone.
   - Windows: plug in the power, Settings > System > Power > Screen and sleep > **Never** while plugged in, turn on Do Not Disturb (Focus).
9. Sound settings: set both the output (headphones) and the input (clap microphone) to the **same** device. Set the input volume so
   that a loud clap stays below the top of the meter. Put tape on the volume setting you chose.

## One time per iPhone

Skip to "Use a phone that already has the app" if the phone already has it (installed less than 7 days ago).

### Install the app (needs a Mac with Xcode)

1. On the Mac: install **Xcode** from the App Store (free, large) and open it once so it finishes installing its parts.
2. In Xcode: Settings (command and comma) > Accounts > the plus button > **Apple ID**, sign in with a normal Apple ID. A
   row "(your name) (Personal Team)" appears. No payment is needed.
3. Connect the iPhone to the Mac with a cable. Unlock it. Tap **Trust This Computer** and enter the passcode. In Xcode,
   Window > Devices and Simulators: the phone should appear. The first time it says it is preparing the phone, which can take a few
   minutes.
4. On the phone: Settings > Privacy & Security > **Developer Mode** > on (iOS 16 or newer; on iOS 15 there is no such switch and you can skip this step). The phone restarts. After the restart confirm
   **Turn On**. (The switch only appears after Xcode has seen the phone once.)
5. On the Mac: double-click `ios/BeatPulse.xcodeproj` in this folder. In Xcode click the blue **BeatPulse** project on the left, select the
   **BeatPulse** target (not the tests), open the tab **Signing & Capabilities**, tick **Automatically manage signing** and
   choose **your own Personal Team** as Team. You do not need any other file for this. (The project owner keeps a private
   file with their own team id. It is not in this folder and you do not need it.)
   If Xcode says the bundle identifier is not available, add your initials to the end of `se.kth.dt2140g11.beatpulse`.
6. At the top of the Xcode window choose **your iPhone** (not a Simulator) and press the **play** button. Xcode builds and installs the app.
   Xcode writes your team into the project file of your copy. That is fine, but do not hand this folder on to anyone as it
   is: use `npm run pack` (the owner does this) which checks for it.
7. On the phone, if it says "Untrusted Developer": Settings > General > VPN & Device Management > tap your Apple ID
   under Developer App > **Trust**. Open the app again.
8. **You should see:** the top line "Haptics: supported", the status "Engine running". Press the big orange **Pre-flight pulse**: you
   feel one strong buzz. No buzz means Settings > Accessibility > Touch > **Vibration** is off or Low Power Mode is on.

Limits of a free Apple ID: the app stops opening after 7 days (press play again from Xcode to renew it), and one phone holds at
most 3 such apps.

### Use a phone that already has the app

Nothing to install. Open the app and type the laptop's address (see "One time per laptop", step 7) and port `8080` into the two
fields at the top, later, in "Before each participant".

### Phone settings (every phone, once)

- Settings > Accessibility > Touch > **Vibration: on**. Low Power Mode **off**.
- Settings > Display & Brightness > **Auto-Lock: Never**.
- Turn on a **Focus** (Do Not Disturb) so no notification buzzes during a block.
- Settings > Accessibility > Guided Access: on, and set a passcode (you use it to end Guided Access).
- Put a piece of tape or a label on each phone that says which laptop it belongs to ("Computer 1", "Computer 2"), so the
  phones are never swapped.

## Latency calibration (first and last session of each day, and always on Windows)

The laptop measures how long the click and the vibration take to reach the microphone, and starts the phone earlier by that
amount. It runs as the first step of a session when you tick **Run the latency calibration first** on the participant page.
Put one headphone earcup against the clap microphone and the phone's motor on or against the table next to the microphone. It
takes about one minute. Write the number on the operator page down. If you are on a Windows laptop, run it on **every** first
session of the day and tell the experiment lead the numbers.

## Before each participant

Do these in order. Tick them on the paper checklist.

1. Laptop plugged in, `caffeinate -d` running (Mac) or sleep set to Never (Windows), Do Not Disturb on, volume at the taped level, headphones and microphone on the same device.
2. In the terminal, in the rig folder: `npm run session`. Leave the window open and do not close it.
   **You should see:** `Rig server on port 8080` and the addresses. The first time, the computer asks if Node may accept
   incoming connections: press **Allow** (Windows: tick **Private networks**, then Allow access). If you pressed Don't allow by
   mistake, the phone cannot connect: change it in the firewall settings and start again.
   If it says `Refusing to start`, stop and ask the experiment lead.
3. Open **Chrome** on the laptop at `http://127.0.0.1:8080/`, press the full-screen shortcut and leave this window in front. Allow the microphone
   when asked. **You should see:** the setup screen of the study, not the game yet.
4. On the **other device** open the operator page address from step 7 above. **You should see:** a green badge `hub` in the top right. Never
   put the operator page on the participant's screen: it shows the clap microphone level.
5. On the **iPhone**: Vibration on, Auto-Lock Never, Focus on. Open BeatPulse, type the laptop's address and port `8080`, press **Connect**. The
   first time it asks to find devices on your local network: **Allow**. **You should see:** the line `Connected | ARMED | RTT x ms`
   with x under 20. (If it says "Connected. Waiting for the laptop", the participant page in Chrome is not open yet.) Then turn on
   **Guided Access** with **Touch off**, so the belt cannot tap the screen.
6. Look at the status panel on the operator page. **Every line must be green** before you go on. The table in
   `docs/05_how_to_run.md` ("The status panel") says what each red or yellow line means and how to fix it.
7. Check the room: same lighting as for every participant, the belt and the headphones ready, the volume tape in place.
8. Consent is signed (the experiment lead owns the consent materials and the wording).

## Running a participant

1. Participant sits down, headphones on, belt on with the phone against the abdomen, face visible to the webcam.
2. On the participant page type the id (for example `P07`, from **your computer's range**) and press **Start**. On the first and last session
   of the day tick **Run the latency calibration first** (see above).
3. You press **Next** on the operator page, one press at a time. In this order:
   1. **Head neutral:** the camera opens (Chrome asks for permission the first time) and the participant sits still and looks at the screen for
      about 2 seconds. On a Mac with an iPhone nearby choose the FaceTime camera in Chrome's camera setting.
   2. **Vibration check:** press **Pulse phone** and ask "can you feel this?". Press **Felt it** or **Did not feel it**. No vibration block
      can start before it is confirmed.
   3. **Calibration** (only if ticked).
   4. **Two sit-still recordings** (20 beats of click, then 20 beats of vibration, no clapping). The participant sits still and does not clap.
   5. Then the preflight check, the instructions on screen, the practice and the five blocks. The screens, the breaks and
      the questionnaires follow by themselves. You press **Next** between segments.
4. Watch the operator page. If a line turns red during a block, the block ends as not complete. Press **Redo**: it is run again as
   "attempt 2" and nothing is overwritten.
5. Do not touch the phone during a session. Do not type in the note box during a block (the keyboard reaches the microphone). The quick note buttons are fine.
6. If something goes wrong and you must stop: **Abort** (two taps). The block is kept on disk as an incomplete attempt.
7. The participant's whole visit is estimated at about 23 minutes with consent, belt fitting, debrief and the questionnaire after each of the five blocks (estimate, not measured); the rounds alone are about 12 minutes. If it runs too long, open the participant page with `?forms=combined` to ask the questionnaires after the two combined blocks only.

If the page is closed by accident or the laptop restarts: start `npm run session` again, open the participant page, type the **same** id, tick
**Resume an unfinished session at** and press **Start**. Nothing already on disk is overwritten. Two rules: (1) open the page with
the **same address** as before (if the session was started with `?forms=combined`, keep that on the resume too; the default needs
nothing); (2) if the page closed **while a questionnaire was open**, that questionnaire is not asked again after the resume: resume
at **that block** (it is recorded again and its questionnaire follows), or tell the analyst which participant and block are missing.

## After each participant

1. In a **new** terminal window (leave the server running), in the rig folder, run the validator on the new folder in `data/`
   (the folder name starts with the id, for example `P07_2026-12-09T13-02`):
   - Mac: `npm run validate -- data/P07_2026-12-09T13-02`
   - Windows: `npm.cmd run validate -- data\P07_2026-12-09T13-02`
2. **You should see** `PASS` as the first line. If it says `FAIL`, read the lines below it. Often the fix is to redo one block while the
   participant is still there, so validate **before they leave** when you can. The meaning of each problem is in
   `docs/05_how_to_run.md` ("After the session"). If it names `NON_MONOTONIC_TIME`, `SEQ_REPEAT`, `WAV_SIZE_MISMATCH` or
   `CUE_ONLY_BEAT_LOCKED`, change nothing and tell the experiment lead.
3. Write down on paper: the id, the result of the validator, and anything odd (a redo, a red line, the participant felt no vibration).
4. The data is in the rig folder's `data/` folder, one folder per session. Do not rename, move or edit anything in it.

## End of the day

1. Make sure no session is running. Run the validator on every session folder of the day.
2. **Copy** the session folders from `data/` to the **group's agreed channel** (the experiment lead tells you which: for example an
   encrypted drive or the group's private shared storage). Copy means copy, not move. Do not leave the copy on a public or
   shared link, and do not send recordings by email or chat.
3. **Never put anything from `data/` into git or GitHub.** `data/` is excluded on purpose. Do not run `git add` on it.
4. Keep the copy on the laptop until the experiment lead confirms the copy opened correctly.
5. Keep the participant-id list (who is which id) **separate** from the data.
6. Check free disk space. Each session writes roughly 200 to 350 MB.
7. Re-install the app on the phone if it is older than 5 days (needs a Mac).

## When something breaks

| Symptom | What to do |
|---|---|
| Xcode: "Failed to register bundle identifier" | Add your initials to the end of the bundle identifier (step 5 of "Install the app"). |
| Xcode: the phone is "busy" or "preparing" | Wait a few minutes with the cable in and the phone unlocked, reconnect once. |
| Xcode: "Developer Mode disabled" | Turn it on in the phone settings (step 4). The switch only appears after Xcode has seen the phone. |
| App says "Untrusted Developer", or will not open | Trust it (step 7). If it worked last week and not now, 7 days have passed: press play from Xcode again. |
| App says "Haptics: NOT supported" | The phone is older than an iPhone 8, or you are in the Simulator. |
| Pre-flight pulse gives no buzz | Settings > Accessibility > Touch > Vibration is off, or Low Power Mode is on. |
| Phone never reaches "Connected" | Same Wi-Fi for laptop and phone? Guest or university Wi-Fi often blocks devices from each other: try another network or ask the experiment lead about the travel router. Did you press Allow for Node and for "Local Network"? The right laptop address and port 8080 (run `npm run doctor` again)? Is the participant page open in Chrome? |
| Phone drops out in the middle of a block | The block ends as not complete: press Redo. Keep the app in front, Guided Access on. Do not touch the phone. |
| Operator page does not open on the other device | Same Wi-Fi? Firewall allowed for Node? The address is the laptop's, with `:8080/operator.html`. |
| Webcam below 25 fps, or face often lost | Light on the face, the whole face in frame, close other programs that use the camera, laptop on mains power. |
| Audio gaps ("stream gaps" above 0) | Close other programs, laptop on mains power, reload the participant page and log in again (same id, Resume). |
| `Refusing to start` or `port in use` when starting the server | A server is probably already running in another window: use it. Otherwise ask the experiment lead. |
| Anything else | Stop. Do not edit anything in `data/`. Keep the terminal output of the server. Write down what happened and tell the experiment lead. |

More detail: `docs/05_how_to_run.md` (every status line and button) and `docs/06_guided_setup.md` (hardware checks and a longer
failure table).
