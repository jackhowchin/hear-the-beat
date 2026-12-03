# Hear the Beat or Feel It?

DT2140 (KTH) Group 11 study prototype: does a steady rhythm delivered as **sound** (headphone click)
or as **vibration** (phone on the abdomen) interfere less with a concurrent screen game steered by
**head tilt**, while the participant **claps** along? Within-subjects, 16 participants, each task
measured alone and together.

One laptop runs everything: the game, the head tracking, the rhythm engine, the clap-microphone
recording and the logging. A phone joins over local Wi-Fi to deliver the vibration cue.

## Status

The rig is built and has run a whole session end to end in a browser against the real server (2026-12-02): the
server, the logger, the microphone recording, the calibration, the game, the head tracker's link, the phone
protocol (with a stand-in phone) and the validator. What only the real hardware can prove is listed in
[docs/04_wednesday_runbook.md](docs/04_wednesday_runbook.md) section 5. Team test Thursday 2026-12-03, pilot 4 to
5 Dec, sessions 9 to 11 Dec.

## Commands

| Command | What it does |
|---|---|
| `npm install`, then `node tools/setup-mediapipe.mjs` | One time per machine: dependencies, then the head tracker's model files (needs the network once). |
| `npm run session` | Starts the rig server (pages, WebSocket hub, session folders in `data/`). Prints the addresses to open. |
| `npx tsx tools/validate-session/cli.ts data/<session folder>` | Checks a finished session folder. Prints PASS or FAIL and every problem. |
| `npm run check` | The gate: typecheck (src, tests, tools, dev pages) and all tests. |
| `npm run dev` | Vite alone, for the dev pages in `dev/` (no server, no logging). |
| `npx tsx tools/e2e-session.ts --server http://127.0.0.1:8080 --participant 7` | Plays a whole session through headless Chrome against a running server (see the header of the file). |
| `ios/Headless/run.sh` | Checks the phone protocol on the Mac with the app's own Swift code as a stand-in phone. |

How to run a real session, step by step: [docs/05_how_to_run.md](docs/05_how_to_run.md).

## Where things live

| Doc | What it is |
|---|---|
| [docs/00_prestudy.md](docs/00_prestudy.md) | The submitted pre-study as structured markdown. **Source of truth** for what the project is. PDF copy in [docs/source/](docs/source/). |
| [docs/01_engineering_plan.md](docs/01_engineering_plan.md) | What we build, how, in which order. Architecture, data contract, modules, spikes, schedule to Thursday. |
| [docs/02_decisions.md](docs/02_decisions.md) | Decision log: settled, open, and recommended defaults for the gaps in the pre-study. |
| [docs/03_ai_use_log.md](docs/03_ai_use_log.md) | Running disclosure of generative AI use, required by the course. |
| [docs/04_wednesday_runbook.md](docs/04_wednesday_runbook.md) | Implementation day launch sheet: prep tasks, wave order, a brief per build lane, the Thursday checklist. |
| [docs/05_how_to_run.md](docs/05_how_to_run.md) | How to run a session: what to start, which page on which device, the pre-session steps, the status panel, the validator. |
| [docs/06_guided_setup.md](docs/06_guided_setup.md) | Guided setup from a bare Mac to a finished participant session: Xcode, a free Apple ID, the iPhone, the hardware checks, running and validating. Written for a coding session to walk a person through. |
| [docs/contracts.md](docs/contracts.md) | The shared contracts between the parts of the rig (v3). |
| [CLAUDE.md](CLAUDE.md) | Rules for any coding agent working in this repo. |

## Ground rules

- The pre-study is the plan. Changes to what we measure or how we run sessions go through
  [docs/02_decisions.md](docs/02_decisions.md) first, so the report can say what changed and why.
- Raw signals are logged, derived values are computed later. We can re-analyse with new thresholds
  without re-running a participant.
- **No participant data in git, ever.** Recordings, logs and anything with a participant ID stay in
  `data/` (git-ignored) and are shared through the group's agreed channel only.
- Nothing in `docs/` is report text. The group writes the report itself (course AI policy).
