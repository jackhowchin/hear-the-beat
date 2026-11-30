# Decision log (v2, 2026-11-30)

Two kinds of entries. **Gaps (A)** are things the submitted pre-study leaves open. **Engineering
choices (D)** are how we build it. Each has a recommended default so the build is never blocked
waiting for an answer. Status values: `proposed` (recommendation, not yet agreed), `agreed`,
`parked` (deliberately postponed), `open` (needs a human answer).

Rule: anything that changes **what we measure or how a session runs** needs the group to agree and
gets written here before the code changes, so the report can state what changed and why. Anything
purely internal (file formats, module layout) Jack decides.

v1 folded in an independent design review of the v0 plan (marked (v1)). v2 records the owner's decisions of 2026-11-30 (marked (v2)).

## Deviation from the pre-study text

Two engineering choices can depart from the submitted wording:

- **D2, game base.** The pre-study says an "open-source three-lane endless runner, modified". The scout
  found no suitably licensed base worth adapting. We build a small deterministic runner of our own
  instead. The report should say "custom-built minimal runner" and cite the design reference.
  **Markus should know before he writes the method section.**
- **D6, phone.** The pre-study names an Android phone and the Vibration API. If the group has no
  Android and an iPhone path is taken instead (plan section 5b), the report names the exact device and
  its Taptic Engine. Only relevant if branch B is chosen on Wednesday.

## Agreed 2026-11-30 (v2)

| # | Decision | Status |
|---|---|---|
| T1 | Thursday has three tiers (must: one auditory and one haptic combined block end to end with a valid folder, the calibration numbers and a paper walk-through; should: all 5 blocks, counterbalancing, in-app forms, operator page; later: export tool, synthetic data, headless dry run) | agreed |
| T2 | Implementation starts Wednesday 2 Dec. Monday and Tuesday are planning and prep, no agents, because teacher feedback may still change the pre-study | agreed |
| T3 | The game is a gray-box three.js scene: ball, three lanes, boxes that turn red on hit with a hit counter, never stops | agreed |
| T4 | Closed-back wired headphones, Scarlett interface and the built-in mic are all available. Mic and headphones always on the same device. Built-in mic plus Mac headphone jack is the default, Scarlett is the fallback, S3 decides | agreed |
| T5 | `data/` lives inside the repo and is git-ignored | agreed |
| T6 | No interviews. Subjective data is forms only (3 ratings, NASA-TLX, preferred modality with a written "why"). Still recorded: mic audio during blocks and the session video for hand-checking claps (both from the pre-study), so consent wording must cover audio and video | agreed |
| T7 | Commit and push the planning docs to the private repo now | done |

## Open (answers needed Tuesday, decided Wednesday morning)

| # | Question | Recommendation | Who | Status |
|---|---|---|---|---|
| D6 (v2) | Which phone delivers vibration? A web page cannot vibrate an iPhone (iOS browsers have no Vibration API). Android is the zero-build path. An iPhone needs a script-runner app (Pythonista or Pyto, unverified end to end) or a native app (plan section 5b). | Jack asks the teammates on Tuesday. Android available: branch A. Only iPhones: spike S1-iOS first. Use one dedicated phone for all 16 participants either way, and name the model in `session.json`. | Jack, teammates | open |
| D7 (v2) | Phone and laptop network in the room: device-to-device traffic is probably blocked on eduroam (unverified). | First test the room's own Wi-Fi, which needs no code: serve any page from the laptop and open it on the phone. Only if that fails, buy or borrow a cheap travel router (a small box that makes its own private Wi-Fi) and bring it to every session. An iPhone hotspot probably also blocks client-to-client traffic on iOS 18 and later (unverified); an Android hotspot is untested. | Jack | open |
| D16 (v2) | Audio hardware. Mic input and headphone output must be on **one** device so one clock drives both. | Resolved by T4: built-in mic plus headphones in the Mac jack by default, Scarlett mic plus Scarlett headphones as the fallback, never mixed. Spike S3 decides. Name the hardware in `session.json`. | Jack | agreed |
| D13 | Questionnaire in the app or on paper? | **Paper for Thursday** (v1). In-app (ported thesis form component, 3 ratings plus NASA-TLX) is a should-have for the pilot if Lakmi sends the exact item wording and NASA-TLX version by Tuesday noon. | Lakmi, Jack | open |
| D12 (v2) | How is the session video recorded? (No interviews are recorded, T6.) | A separate camera on a tripod, started by the operator, with a marked sync clap at each block start visible in video and in the mic WAV. Pointing it at hands and lap instead of faces reduces personal data and still serves the pre-study's purpose, hand-checking claps. In-app recording is parked. Consent wording must cover audio and video. | Lakmi, Jack | open |

## Gaps in the pre-study (A)

| # | Gap | Recommended default | Status |
|---|---|---|---|
| A1 | Baseline order | B1 game alone, then clapping alone (first modality, then second), then combined (first modality, then second). | proposed |
| A2 | Obstacle sequence | The pre-study says "a fixed seeded sequence". Default: **one fixed seed used in every game block**, practice uses a different seed. The engine takes a seed per block, so matched-but-different sequences are a config change if the group prefers them (memorization risk versus full control). | proposed, group to confirm |
| A3 (v1) | What are "collisions", "missed inputs", "missed obstacles" | One obstacle type that blocks the player's current lane or two of three lanes, so **every obstacle requires a lane change**. The generator guarantees a fixed rate of required changes; each obstacle logs `requires_change`. Error rate = collisions divided by obstacles that required a change. "Extra tilts" (tilts minus required changes) is reported separately and exposes tracker false positives. A hit turns the box red and increments the hit counter; the game never stops. Without this, error rate and tilts per minute depend on how many random obstacles happened to miss the player. | proposed, Jan to confirm for the analysis |
| A4 | Screen in clapping-alone blocks | A neutral static screen (same background as the game, no obstacles), no visual rhythm cue and no clap feedback of any kind. | proposed |
| A5 | Masking noise and phone in baseline blocks | Masking noise plays in every block and the phone is worn in every block, so baselines share the sensory environment of the combined blocks. | proposed, group to confirm |
| A6 (v1) | Practice round | About 30 seconds with **each** cue (in the participant's order group) plus the game. Auditory-only practice would give sound extra familiarisation and leave the haptic-first group meeting vibration cold, which counterbalancing does not remove. | proposed |
| A7 | Tempo | 750 ms (80 BPM) until the pilot decides, held as one constant in config. | proposed |
| A8 | Counting missed or false tilts for the 5 percent rule | Hand-label from video during the pilot, compared against the raw roll stream re-run with candidate thresholds. | proposed |
| A9 | Questionnaire after baselines | None (the pre-study specifies only after combined blocks and at the end). | proposed |
| A10 | Lead-in before the measured window | 8 beats of cue only at the start of each rhythm block, flagged `in_analysis = false`. Not in the pre-study text, group to confirm. The crop window is part of the frozen DTW spec (A12). | proposed |
| A11 (v1) | Beat-locked false peaks | A **cue-only, no-clap** recording per modality (about 20 beats, participant still, the real rig worn) in setup. The detector must find zero peaks. The detector input is high-passed so the motor buzz is not scored as a clap. Otherwise click leakage or motor sound would count as a perfect clap and bias toward the leakier modality. | proposed |
| A12 (v1) | Clap-timing analysis spec | Needed before the pilot, owned by Jan: freeze the DTW variant (open-begin and open-end or crop to the analysis window, cost on onset times, normalised per matched pair, lead-in excluded). Make the **dual-task cost within each modality** (combined minus alone) the primary modality contrast, because a constant residual latency difference cancels there but **does not cancel in DTW on absolute timestamps**. Report asynchrony SD (or circular resultant length) and inter-clap-interval CV as offset-robust companions. | open, Jan |
| A13 (v1) | Pre-session consistency and demographics | A paper checklist (same lighting, fixed volume, belt and clothing layer, airplane mode and DND, video started, calibration run today) and a short demographics form including music and gaming experience. The pre-study promises the same setup and lighting in every session but has no checklist. | proposed, Lakmi owns, Jack supplies technical lines |

## Engineering choices (D)

| # | Choice | Recommendation and why | Status |
|---|---|---|---|
| D1 | How the beat is made | A generated **schedule** rendered by two channels (click via Web Audio, vibration via the phone). Not a pre-rendered WAV song: a WAV cannot drive the phone, and the schedule is the DTW reference with no kick detection needed. Jack can still choose or record the click sound (abrupt onset, 30 to 60 ms). | proposed |
| D2 (v1) | Game base | Build our own: a pure fixed-step simulation (seeded generator, three lanes, required-change obstacles, no fail state, constant speed) plus a thin gray-box **three.js** view (v2: ball, lanes, boxes that turn red on hit, hit counter; the reviewer's GPU worry is negligible for a scene this light and S6 still checks it). The only technically good open-source candidate (`DanielLin0516/SUBWAY-SURFERS`) has **no licence**, so it is all rights reserved without written permission. The licensed alternatives are weaker (frame-rate-dependent loops, global state, dated look) and stripping any base costs about as much as writing the small game. We use the unlicensed repo only as a structural reference; no code is copied. The "6 to 10 hours" in the scout's report was a human-with-Claude estimate; as an agent lane it is well under an hour plus review. | agreed (T3) |
| D3 | Log format | `events.ndjson` appended live with sequence numbers and acknowledgements, raw head-roll CSV, raw WAV per block, and derived CSVs generated later by a tool (Jan's side). Satisfies "saved as CSV". The thesis experiment used in-browser SQLite with whole-database checkpoints, crash-safe only to the last 15 s checkpoint. | proposed |
| D4 | Clap detection | **Offline** from the raw WAV, with a reference detector in `analysis/`. The participant screen shows nothing about claps. The operator page shows a level meter, never the participant screen (it would be visual clap feedback). | proposed |
| D5 (v1) | Latency handling | **Acoustic calibration on one timeline**: a headphone earcup and the phone motor both recorded by the clap mic on the real schedule through the real pipeline, onset defined as 20 percent of the pulse envelope peak, haptic pre-advance = measured onset difference. Input latency cancels because claps take the same path. Cue and clap times live on AudioContext frames, never on browser latency estimates. Residuals and test-retest go in `calibration.json`. The v0 loopback plus phone accelerometer method is dropped: it mixed three clocks and subtracted a latency nobody measured. We claim equal **physical onset by that definition**, not equal felt onset. | proposed |
| D8 | Stack | TypeScript, Vite, vitest, Node with `ws`, 2D canvas, MediaPipe Face Landmarker self-hosted. Same toolchain as the thesis experiment. | proposed |
| D9 | Counterbalancing | Pure planner: odd participant numbers start with sound, even with vibration, 8 per group at n=16. Tested, not hand-toggled. **Explicit override, logged**: a replacement for an excluded participant inherits that participant's group (v1). | proposed |
| D10 | Headphones and audio chain | Wired, closed-back only; Bluetooth banned (latency and jitter). One audio interface for mic and headphones (D16). System volume fixed and taped. | proposed |
| D11 | Head tilt detector | Roll from the eye-corner landmark line, neutral calibrated per participant, emit when `|roll - neutral| > T_on` for a few frames, re-arm only below `T_off` after a refractory period. Starting values: on at 12 degrees, off at 6, 3 consecutive frames, 300 ms refractory. A hand crossing the face drops the landmarks, so state is held through dropouts of about 300 ms and `face_found` is logged. Participants clap at chest height. Pitch (nodding) is ignored by construction. | proposed |
| D14 (v2) | Repo access and visibility | Private repo `jackhowchin/hear-the-beat`, planning docs pushed 2026-11-30. Add Lakmi, Jan and Markus as collaborators when Jack gives their GitHub usernames. Stays private until after sessions and consent paperwork; before it goes public check names and that no participant data or recordings were ever committed. | open (usernames) |
| D15 | AI use disclosure | Keep [03_ai_use_log.md](03_ai_use_log.md) current. Code is LLM-assisted as the pre-study states; report text is the group's own writing. | agreed (course policy) |
| D17 (v2) | Data handling | Session data in `data/` **inside the repo, git-ignored** (T5; never run `git clean -x`; Desktop is not iCloud-synced on the development laptop, checked), pseudonymised participant IDs, ID key stored separately, back up to an encrypted drive after each session. Recordings capture speech and faces, so a one-page data handling note and consent wording are needed with Lakmi: where recordings live, retention, deletion on withdrawal. | open, Lakmi |
| D18 (v1) | Operator interface | A minimal **operator page on a separate device** (phone or second laptop) from day one of the integrated rig: block controls and status (phone ARMED, mic level, block state). Hotkeys on the participant laptop are not used during blocks (keyboard noise reaches the mic). It is a should-have for Thursday, a must for the pilot. | proposed |
| D19 (v2) | Phone-agnostic haptic client | One small JSON protocol between the server and the phone (hello, arm, sync, schedule chunks, fired reports), so an Android web page, an iPhone script or a native app can be swapped without touching the rest. Android page is built first. | proposed |

## Parked (scope that would add to the pre-study, not for Thursday)

Making custom music, a song-based rhythm, or a game that "looks fun" beyond readable lanes and
obstacles all go against the pre-study's own "We will not: build a polished game, test complex
rhythms". Park them. In-app video recording, replay views, the CSV export tool, the synthetic session
generator and the headless CI dry run are also parked until after Thursday. A good-looking skin can be
a Thursday discussion topic, built after the pilot if the team still wants it.

## Known limitations to state in the report (not fixable now)

- Baselines always come before the combined blocks (pre-study section 3), so practice and fatigue are
  partly confounded with dual-task cost. The pre-study limits exposure with short blocks, a practice
  round and counterbalanced modality order. The report should say this plainly.
- Equal physical onset of the two cues is not equal felt onset: the motor onset heard by the mic and
  the vibration felt at the abdomen can differ by a few ms, and a phone motor ramps and rings down. No
  published latency figure exists for Android vibration, so ours is measured on our own hardware.
- Bone-conducted motor sound is only partly covered by masking noise. The masking level is set in the
  pilot by asking "can you hear the phone?" with the motor running.
