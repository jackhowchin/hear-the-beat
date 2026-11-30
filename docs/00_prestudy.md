# Pre-study (submitted 2026-11-29): working reference

Source of truth for what the project is. This is the final plan the group submitted. Everything
else from before the submission (idea notes, option scans, related-work hunt, the paste draft) is
background and is archived in the group's course workspace, not here.

- Authority: [docs/source/DT2140_Group11_PreStudy_submitted.pdf](source/DT2140_Group11_PreStudy_submitted.pdf).
  If this file and the PDF disagree, the PDF wins and this file gets fixed.
- Sections 1 to 9 and 11 below follow the PDF. The PDF has no section 10 (numbering jumps from 9 to 11).
  Wording is kept as submitted; formatting is normalized. Section 10 does not exist in the original.
- The "At a glance" block and the "Ambiguities" block are added for engineering use and are not part
  of the submitted text.

---

## At a glance (added for engineering)

| Item | Value |
|---|---|
| Title | Hear the Beat or Feel It? Auditory vs. haptic cues in a multitasking exercise. |
| Course | DT2140, Group 11 |
| Design | Within-subjects. Independent variable: rhythm-cue modality (auditory vs haptic), plus task context (alone vs together) |
| Participants | Recruit 16 to 20, target 16, minimum 12 complete datasets |
| Blocks | 5 measured blocks of 2 to 3 min, after a short practice round: game alone (1), clapping alone (auditory, haptic), both together (auditory, haptic) |
| Session length | About 25 to 30 min |
| Order | Baselines first, then combined blocks. Half start with sound, half with vibration. Each participant keeps the same modality order in the clapping-alone and combined blocks |
| Beat | Steady, about 700 to 800 ms interval (to be checked in pilot) |
| Auditory cue | Click through headphones |
| Haptic cue | Strong vibration pulses from an Android phone strapped to the abdomen with a jogging belt, schedule sent over local Wi-Fi (WebSocket), fired with the browser Vibration API |
| Masking | Quiet masking noise in the headphones in both conditions, so the mic cannot hear the cue and the participant cannot hear the phone motor |
| Game | Open-source three-lane endless runner, modified: fixed seeded obstacle sequence, no fail state, one fixed difficulty at constant speed (chosen in pilot), timestamped logging |
| Steering | Head tilt left/right (roll), webcam + MediaPipe Face Landmarker, sent to the game as a left or right arrow keypress |
| Tilt rule | Counts only after a minimum angle followed by a short pause (filters rhythmic bobbing) |
| Clap capture | Microphone near the hands, peaks in the audio signal with a refractory period, compared to the beat with Dynamic Time Warping (DTW) |
| Video | Every session also recorded on video, so claps can be counted by hand to check detection |
| Logging | All events (beat times, clap times, head inputs, collisions, score) on one shared clock, saved as CSV. Latency of each output channel measured and corrected |
| Questionnaire | After each combined block: 1 to 7 ratings (ease of following the beat, intuitiveness of the cue, distraction from the game) and NASA-TLX. End of session: preferred modality and why |
| Outcomes | Clapping: DTW timing distance and evenness of gaps between claps. Game: tilts per minute and error rate. Subjective ratings. Dual-task cost vs the alone baselines |
| Pilot | 2 to 3 people, by 4 or 5 Dec |
| Fallback | If more than 5% of tilts are missed or falsely detected: tilt sensor (IMU) in a head-worn hat on a microcontroller, sending the same keypresses |
| Hard dates | Prototype testing and participant booking done 7 Dec. Sessions 9 to 11 Dec. Analysis 12 to 21 Dec. Report 22 Dec to 10 Jan |

### Setup diagram (rebuilt from Figure 1)

```mermaid
flowchart LR
  subgraph Laptop
    G[Runner game on screen]
    WC[Webcam + MediaPipe head tilt]
    MIC[Clap microphone]
    RE[Rhythm engine + logger]
  end
  HP[Headphones: click or masking noise]
  PH[Phone on abdomen: vibration pulses]
  WC -- left/right arrow key --> G
  RE -- auditory beat --> HP
  RE -. haptic beat, Wi-Fi WebSocket .-> PH
  MIC -- clap audio --> RE
```

---

## 1. Aims and delimitations

**Aim.** We investigate whether a steady rhythm delivered as sound or as vibration interferes less
with a concurrent screen-based visual-motor task. Participants clap along to a beat while playing a
mini-game steered with head tilts. We compare the two rhythm modalities on clapping timing (how
closely claps follow the beat, measured with Dynamic Time Warping, and how even the gaps between
claps are), on game performance (error rate and head-tilt frequency), and on subjective ratings
(ease, intuitiveness, distraction, NASA-TLX, and preference). Each task is measured alone and
together, so we can compute the dual-task cost.

We do not predict a winner. Earlier work points both ways: sound gave slightly better timing in a
rhythm game (Alvarez-Molina et al., 2024), while vibration performed better under heavy multitask
load (Burke et al., 2006). Our study extends this work by testing both cues in a clapping task
alongside a separate screen game.

**We will:**

- Build a prototype with a head-controlled game, clap detection, and two rhythm-delivery channels.
- Run a within-subjects experiment with 16 participants, with at least 12 complete datasets as the minimum.
- Measure each task alone and both together, at one constant game difficulty level.
- Collect game logs, clap recordings, and questionnaire ratings.

**We will not:**

- Test other cue types (such as visual rhythm cues) or other vibration locations.
- Test complex rhythms, tempo changes, or musicians as a separate group.
- Compare several difficulty levels.
- Study mobile or walking use, or learning across several sessions.
- Build a polished game. It only needs to demand visual attention and motor control.
- Claim our results apply to all haptic devices. They apply to a phone motor strapped to the abdomen.

## 2. Choice of modalities

**Compared (rhythm delivery):**

- **Auditory:** a steady beat through headphones.
- **Haptic:** the same beat as vibration from a phone strapped to the participant's abdomen with a jogging belt.

**Held constant:**

- **Visual output:** the game on the laptop screen.
- **Head-gesture input:** head tilts steer the game, tracked by webcam.
- **Audio input:** claps captured by a microphone.

**Why these two.** According to Multiple Resource Theory, two tasks interfere most when they draw on
the same mental resource, especially under high load (Wickens, 2008). Our game is visual-spatial,
so both an auditory and a tactile rhythm cue use a different perceptual channel from it. The theory
therefore predicts only a small difference between the two cues at the perceptual stage, while the
remaining interference is expected at the response and timing stage, where clapping and steering
compete. Whether the cues still differ in practice is an open question. Sound tends to give more
precise timing because the brain weights auditory information heavily for rhythm (Elliott et al.,
2010), and vibration matched sound only for simple rhythms over a large body area (Ammirante et al.,
2016). Vibration, however, keeps the auditory channel free and may hold up better under high
workload (Burke et al., 2006), although phone vibration is harder to feel during movement or
demanding tasks (Yoshida et al., 2023). Since the evidence conflicts, a direct comparison in a
controlled dual task is worthwhile.

**Why head tilts for game input.** The hands are busy clapping, and a left or right tilt maps
naturally onto switching lanes. We use tilts rather than nods because people tend to nod along to a beat.

**Strengths and weaknesses.** Sound is familiar and precise, but it can leak into the clap
microphone. Vibration is independent of the other channels, but phone motors are weak and vibration
is harder to feel during movement or a demanding task (Yoshida et al., 2023). We place the phone on
the abdomen, away from the clapping hands and arms, and use a strong vibration pattern to improve
detectability.

**Alternatives considered.** A visual rhythm cue would compete with the game for the same channel.
Wrist-worn haptics would interfere with clapping. Both are outside our scope.

## 3. Set up

**Overview.** The participant sits at a laptop wearing headphones, with a phone strapped to their
abdomen with a jogging belt. Both are worn in every condition, but only one delivers the beat at a
time: the headphones in the auditory condition, the phone in the haptic condition. The headphones
play quiet masking noise in both conditions. The participant watches the game on the laptop screen
and claps in front of it. The laptop's webcam tracks head tilt, and a microphone near the hands
records claps. See Figure 1 (rebuilt above as a diagram).

**Components and communication**

- **Game (laptop).** An open-source three-lane endless runner, modified to (a) follow a fixed seeded
  obstacle sequence, (b) have no fail state, so collisions only lower the score, (c) run at one
  fixed difficulty level at constant speed, chosen in the pilot so that it produces a measurable
  dual-task cost, and (d) log timestamped head inputs, collisions, missed obstacles, and score. We
  integrate the game with head tracking using an LLM-assisted workflow.
- **Head tracking.** The webcam feeds MediaPipe Face Landmarker, which gives facial landmarks from
  which we compute head tilt. A tilt counts only after a minimum angle followed by a short pause,
  and it is sent as a left or right arrow keypress to the game. Head-tilt frequency (tilts per
  minute) is derived from the logged inputs.
- **Rhythm engine.** Generates the beat at roughly 700 to 800 ms intervals (to be checked in the pilot).
  - *Auditory:* a click through headphones.
  - *Haptic:* the laptop sends the beat schedule to the phone over the local network (WebSocket),
    and a page on the phone fires strong vibration pulses with the Vibration API. This requires an
    Android phone, since iOS browsers do not support the Vibration API. Before each session the
    participant confirms they can feel the beat.
  - In both conditions, quiet masking noise plays in the headphones, so the microphone cannot hear
    the cue and the participant cannot hear the phone motor.
- **Clap detection.** A microphone near the participant's hands records the audio. Claps are
  extracted as peaks in the signal, with a short refractory period so one clap is not counted
  twice, and their times are compared with the beat signal using Dynamic Time Warping. Thresholds
  are tuned in the pilot. Each session is also recorded on video, so claps can be counted by hand
  to check the detection.
- **Logging.** All events (beat times, clap times, head inputs, collisions, score) are timestamped
  on one shared clock and saved as CSV. We measure the latency of each output channel and correct
  for it, so hardware delay does not appear as a modality effect.
- **Questionnaire.** After each combined block, participants rate on a 1 to 7 scale how easy the
  beat was to follow, how intuitive the cue felt, and how much it distracted them from the game,
  and complete the NASA-TLX. At the end of the session they say which modality they preferred and why.

**Conditions (each block 2 to 3 minutes)**

| Type | Blocks |
|---|---|
| Game alone | 1 block |
| Clapping alone | auditory, haptic (2 blocks) |
| Both together | auditory, haptic (2 blocks) |

Baselines come first, then the combined blocks. Half of the participants start with sound and half
with vibration, and each participant keeps the same modality order in the clapping-alone and
combined blocks. A short practice round comes first, and participants can take a break between
blocks. The screen shows only the game, with no visual rhythm cue. A full session lasts about 25 to 30 minutes.

**Interaction summary.** The participant claps to the beat they hear or feel while tilting their
head to steer through obstacles.

**Planned pilot (2 to 3 people, by 4 or 5 Dec).** We check for falsely detected claps and tilts,
whether the vibration is felt during the game, the tempo, the difficulty level, and the session length.

**Fallback.** If more than 5% of tilts are missed or falsely detected, we switch to a tilt sensor
(IMU) in a head-worn hat connected to a microcontroller, which sends the same keypresses.

## 4. Project plan

We will carry out the project in four main steps: building the prototype, running a pilot test,
conducting the user study, and analyzing the data for the final report.

In the first phase, we will build the prototype. This involves modifying the open-source runner
game, adding MediaPipe head-tilt tracking, setting up the beat generator for headphones and phone
vibration, implementing clap detection, and logging all events to CSV files. We will also measure
the output delay of both channels so hardware latency does not affect the comparison. At the same
time, we will start recruiting 16 to 20 participants, with the goal of getting at least 12 complete datasets.

In the second phase, we will conduct pilot testing and internal testing of the prototype. In the
pilot we will test to see if the idea works practically and technically without larger errors. If
the detectors miss or falsely detect more than 5% of head tilts, we will switch to our backup
method of tracking. Our goal is to have finished with the prototype testing and participant booking by 7th of December.

Third, we will conduct the actual sessions with users in the main experiment. Each session will
follow the same setup and lighting, with a short practice round, single-task baselines, dual-task
blocks, questionnaires, and video recordings so we can manually verify the clap detection if needed.

Finally, we will collect and analyse the findings, such as error-rates, clap timing, and
questionnaire answers. We will then write up the results and discussion for the finished report by January 10.

## 5. Responsibilities within the group

Each member leads one main part of the project so it is clear exactly who is responsible for each
part of the project. Even with these roles, members will freely help others with tasks that require
more people, such as finding participants, running experiment sessions, and reviewing the final report.

- Head of development, Jack: leads the technical implementation of the prototype and internal technical testing.
- Head of Experiment Conduct, Lakmi: manages participant recruitment and scheduling, prepares the
  testing space and consent/questionnaire materials, and coordinates the pilot tests and main user study.
- Head of Data Analysis, Jan: designs and runs the analysis pipeline, processing the game logs,
  audio clap peaks, and subjective questionnaire responses.
- Head of Report, Markus: oversees the structure, coherence, and writing of the pre-study and final
  project report, maintaining academic style and references, and managing final revisions before submission.

## 6. Time plan

Our timeline front-loads development and data collection so that all user experiments are completed
before the winter break, leaving mid-December through early January for thorough analysis and
writing. Across the full project, we estimate roughly 120 group hours in total.

| Project phase | Dates | Estimated time (group hours) | Main activity |
|---|---|---|---|
| Planning and pre-study | Until 29 Nov 2026 | 16 h | Literature review, project description, writing project plan |
| Development and internal testing + Recruiting participants | 30 Nov to 7 Dec 2026 | 30 h | Prototype implementation and internal testing, as well as recruiting participants |
| Conducting experiments | 9 to 11 Dec 2026 | 30 h | Running the controlled sessions and collecting performance logs and feedback |
| Data analysis | 12 to 21 Dec 2026 | 20 h | Cleaning logs, computing timing deviations and game error rates, and comparing modalities |
| Final report writing and review | 22 Dec 2026 to 10 Jan 2027 | 24 h | Drafting results and discussion, integrating sections, and final review |

## 7. Evaluation

There are three main parts where we are collecting data from the study sessions: the game, the
claps and an after-use questionnaire.

**Game.** The game logs every head tilt, collision and missed obstacle with a timestamp. From these
logs we get two measures for each block: how often participants tilt their head (tilts per minute)
and their error rate (collisions and missed inputs as a share of all obstacles). Tilt frequency
shows how actively participants steer, and the error rate shows how well they keep up with the
game. We compare the dual-task blocks with the game-alone baseline. This tells us how much clapping
to each rhythm cue costs in game performance. If one modality leads to fewer errors or steadier
steering, that cue interferes less with the visual-motor task.

**Claps.** A microphone near the participant's hands records the claps. We detect each clap as a
peak in the audio signal and compare the clap times with the beat. We use Dynamic Time Warping
(DTW) to measure how closely the clap sequence follows the beat, which also works when a
participant misses a beat or claps an extra time. We also look at how even the gaps between claps
are, since uneven clapping is a sign of strain. We compare the dual-task blocks with the
clapping-alone baseline. This shows how much the game disturbs rhythm-following with sound and with
vibration. The modality with the smaller drop in timing is the one that holds up better under distraction.

**Questionnaire.** After each combined block, participants fill in a short questionnaire about the
condition they just did. They rate on a 1 to 7 scale how easy the beat was to follow, how intuitive
the cue felt and how much it distracted them from the game. They also fill in the NASA-TLX to
measure perceived cognitive load. At the end of the session we ask which modality they preferred
and why. These answers show how each cue felt to use, which the performance data cannot show. For
example, two cues may give similar timing while one feels much more demanding. Together with the
game and clap data, this tells us not only which modality performs better, but also which one
participants would want to use.

## 8. Risk analysis

There are four main risks that could make our results unreliable. We describe each risk and how we will limit it:

**Head-tilt tracking.** The webcam tracking may miss tilts or register tilts the participant did
not intend, for example because of poor lighting, glasses, or participants bobbing their head to
the beat. The game errors would then come from the tracker rather than from the participant, and
the game data would be unusable. To limit this, a tilt only counts when it passes a minimum angle
and is followed by a short pause, which filters out small rhythmic movements. We keep the lighting
the same in every session and test the tracking in the pilot. If more than 5% of tilts are missed
or falsely detected, we switch to a tilt sensor in a hat.

**Clap detection.** The microphone may pick up sounds other than claps, such as speech, game
sounds or background noise, or it may miss quiet claps. This would make the timing data noisy or
wrong. To limit this, all game sound plays only through the headphones, and the microphone is
placed close to the participant's hands. We tune the detection threshold in the pilot and ignore
any sound that comes right after a detected clap. We also record each session on video, so we can
count claps by hand and check the detection.

**Vibration not felt.** A phone's vibration motor is weak, and vibration is harder to feel while
doing something demanding. If participants cannot feel the beat clearly, the haptic condition would
perform worse because of the hardware, not because of the modality itself. To limit this, we use a
strong vibration pattern and strap the phone tightly with a jogging belt, away from the clapping
hands and arms. Before each session the participant confirms they can feel the beat. We also check
in the pilot that the vibration can still be felt while playing the game.

**Order, learning and fatigue.** Participants may get better at the game and the clapping over the
session, or get tired toward the end. If all participants did the conditions in the same order,
these effects would be mixed up with the effect of modality or difficulty. To limit this, half of
the participants start with sound and half with vibration. Difficulty is the same in every block
and does not increase over time. Everyone does a short practice round first. The blocks last only 2
to 3 minutes, and participants can take a break between blocks.

## 9. Related work

Two tasks interfere most when they use the same mental resource, mainly under high load (Wickens,
2008). A review found that sound added to visual feedback worked best for a single task, and
vibration worked better with several tasks or a high workload (Burke et al., 2006). Phone vibration
is harder to feel when people walk or do a memory task (Yoshida et al., 2023).

How well two tasks combine depends on their similarity and on practice (Fischer and Plessow, 2015).
A memory task made tapping to a beat slightly less even, but only a little at 500 ms (Mudarris et al., 2025).

The brain weighs cues from different senses by their reliability, with a lean toward sound (Elliott
et al., 2010). Vibration matched sound for simple rhythms over a large area, but sound was better
for complex ones (Ammirante et al., 2016). A phone's small motor is probably the weak case. A
harder memory task raised workload and reaction times for sound and vibration alarms (Ferguson et al., 2021).

The closest studies lack our combination. In a rhythm game with 27 players, sound gave slightly
better timing than vibration (Alvarez-Molina et al., 2024). Lisini Baldi et al. (2020) used
vibration cues for walking pace during phone arithmetic, with 20 people and no sound condition.
Karuei and MacLean (2014) named a test under distraction as the next step for vibration pacing. We
found no study that compares sound and vibration for clapping during a separate screen game, with
both tasks measured. That is our gap.

## 11. References (Harvard)

Alvarez-Molina, K. et al. (2024) 'Can you feel the rhythm? Comparing vibrotactile and auditory
stimuli in the rhythm video game Jump'n'Rhythm', *Behaviour & Information Technology*, 43(11), pp.
2343-2360. doi:10.1080/0144929X.2023.2243525

Ammirante, P., Patel, A.D. and Russo, F.A. (2016) 'Synchronizing to auditory and tactile
metronomes: a test of the auditory-motor enhancement hypothesis', *Psychonomic Bulletin & Review*,
23(6), pp. 1882-1890. doi:10.3758/s13423-016-1067-9

Burke, J.L. et al. (2006) 'Comparing the effects of visual-auditory and visual-tactile feedback on
user performance: a meta-analysis', in *Proceedings of the 8th International Conference on
Multimodal Interfaces*, pp. 108-117. doi:10.1145/1180995.1181017

Elliott, M.T., Wing, A.M. and Welchman, A.E. (2010) 'Multisensory cues improve sensorimotor
synchronisation', *European Journal of Neuroscience*, 31(10), pp. 1828-1835.
doi:10.1111/j.1460-9568.2010.07205.x

Ferguson, J., Freeman, E. and Brewster, S. (2021) 'Investigating the effect of polarity in
auditory and vibrotactile displays under cognitive load', in *Proceedings of the 2021 International
Conference on Multimodal Interaction*, pp. 379-386. doi:10.1145/3462244.3479911

Fischer, R. and Plessow, F. (2015) 'Efficient multitasking: parallel versus serial processing of
multiple tasks', *Frontiers in Psychology*, 6, p. 1366. doi:10.3389/fpsyg.2015.01366

Karuei, I. and MacLean, K.E. (2014) 'Susceptibility to periodic vibrotactile guidance of human
cadence', in *2014 IEEE Haptics Symposium (HAPTICS)*, pp. 141-146. doi:10.1109/HAPTICS.2014.6775446

Lisini Baldi, T. et al. (2020) 'Wearable haptics for remote social walking', *IEEE Transactions on
Haptics*, 13(4), pp. 761-776. doi:10.1109/TOH.2020.2967049

Mudarris, M.A. et al. (2025) 'Cognitive and motor abilities predict auditory-cued finger tapping in
a dual task', *Frontiers in Neuroscience*, 19, p. 1553548. doi:10.3389/fnins.2025.1553548

Plummer, P. and Eskes, G. (2015) 'Measuring treatment effects on dual-task performance: a
framework for research and clinical practice', *Frontiers in Human Neuroscience*, 9, p. 225.
doi:10.3389/fnhum.2015.00225

Wickens, C.D. (2008) 'Multiple resources and mental workload', *Human Factors*, 50(3), pp. 449-455.
doi:10.1518/001872008x288394

Yoshida, K.T. et al. (2023) 'Cognitive and physical activities impair perception of smartphone
vibrations', *IEEE Transactions on Haptics*, 16(4), pp. 672-679. doi:10.1109/TOH.2023.3279201

---

## Ambiguities the submitted text leaves open (added for engineering)

These do not contradict the pre-study, they are gaps the build has to resolve. Each is carried into
[02_decisions.md](02_decisions.md) with a recommended default so the build is not blocked.

| # | Gap | Why it matters for the build |
|---|---|---|
| A1 | Order of the two baselines (game alone vs clapping alone) is not stated. | Session script and block order table. |
| A2 | "A fixed seeded obstacle sequence": the same sequence in every game block, or matched sequences of equal difficulty per block? | Memorization across the three game blocks vs full control. Changes the generator and the session plan. |
| A3 | "Collisions and missed inputs as a share of all obstacles" and "missed obstacles" are named but never defined. | Defines the game's obstacle types and what the error-rate numerator counts. |
| A4 | What does the screen show in the clapping-alone blocks (the game is not played)? | Needs a neutral screen so the visual context stays similar. |
| A5 | Is masking noise on and the phone worn in the game-alone and clapping-alone blocks too? Text says masking noise plays "in both conditions" (auditory, haptic). | Baselines should share the sensory environment of the combined blocks or the dual-task cost is confounded. |
| A6 | Length and content of the practice round. | Session script. |
| A7 | Which tempo exactly: 700 to 800 ms is "to be checked in the pilot". | One fixed value must exist in config before the first participant. |
| A8 | How a "missed or falsely detected tilt" is counted against ground truth for the 5% rule. | Needs a labelled check (video or scripted tilts) in the pilot, and raw roll angle logged. |
| A9 | What the questionnaire asks after the baseline blocks, if anything. | The text only specifies after each combined block and at the end. |
