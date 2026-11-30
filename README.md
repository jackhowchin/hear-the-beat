# Hear the Beat or Feel It?

DT2140 (KTH) Group 11 study prototype: does a steady rhythm delivered as **sound** (headphone click)
or as **vibration** (phone on the abdomen) interfere less with a concurrent screen game steered by
**head tilt**, while the participant **claps** along? Within-subjects, 16 participants, each task
measured alone and together.

One laptop runs everything: the game, the head tracking, the rhythm engine, the clap-microphone
recording and the logging. A phone joins over local Wi-Fi to deliver the vibration cue.

## Status

Planning complete as of 2026-11-30, no application code yet. Implementation starts Wednesday 2026-12-02
(see [docs/04_wednesday_runbook.md](docs/04_wednesday_runbook.md)). Target: a working end-to-end rig for the
team to test together on Thursday 2026-12-03, pilot by 4 to 5 Dec, sessions 9 to 11 Dec.

## Where things live

| Doc | What it is |
|---|---|
| [docs/00_prestudy.md](docs/00_prestudy.md) | The submitted pre-study as structured markdown. **Source of truth** for what the project is. PDF copy in [docs/source/](docs/source/). |
| [docs/01_engineering_plan.md](docs/01_engineering_plan.md) | What we build, how, in which order. Architecture, data contract, modules, spikes, schedule to Thursday. |
| [docs/02_decisions.md](docs/02_decisions.md) | Decision log: settled, open, and recommended defaults for the gaps in the pre-study. |
| [docs/03_ai_use_log.md](docs/03_ai_use_log.md) | Running disclosure of generative AI use, required by the course. |
| [docs/04_wednesday_runbook.md](docs/04_wednesday_runbook.md) | Implementation day launch sheet: prep tasks, wave order, a brief per build lane, the Thursday checklist. |
| [CLAUDE.md](CLAUDE.md) | Rules for any coding agent working in this repo. |

## Ground rules

- The pre-study is the plan. Changes to what we measure or how we run sessions go through
  [docs/02_decisions.md](docs/02_decisions.md) first, so the report can say what changed and why.
- Raw signals are logged, derived values are computed later. We can re-analyse with new thresholds
  without re-running a participant.
- **No participant data in git, ever.** Recordings, logs and anything with a participant ID stay in
  `data/` (git-ignored) and are shared through the group's agreed channel only.
- Nothing in `docs/` is report text. The group writes the report itself (course AI policy).
