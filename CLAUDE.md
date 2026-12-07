# Agent instructions for this repo

**To run or set up the experiment, read `SETUP.md` first.** The rules below are for changing the code.

Study prototype for DT2140 Group 11 ("Hear the Beat or Feel It?"). One laptop runs a head-tilt game,
a rhythm engine (headphone click or phone vibration), clap-mic recording and logging. Participants
are real people: data integrity and privacy come before speed.

Read first, in order: `docs/00_prestudy.md` (what the study is, source of truth),
`docs/01_engineering_plan.md` (how we build it), `docs/02_decisions.md` (settled and open choices),
`docs/04_wednesday_runbook.md` (lane briefs). Docs win over code. If a doc looks wrong, stop and say
so instead of deviating quietly.

Rules:
- Log raw signals, derive later. Never throw away the raw roll stream or the raw mic audio.
- Cue times and clap times live on the audio timeline (AudioContext frames). Game, head, phone and UI
  events live on the master timeline (`performance.now()`). The mapping is logged.
- Deterministic stimulus: the game and the beat schedule are pure functions of a seed and config.
- All tunables in `src/shared/config/`. No magic numbers anywhere else.
- Pure cores (tilt detector, schedule, planner, sim, clock estimator, WAV, DTW) have unit tests first.
  Never weaken or delete a test to make it pass.
- Stay in your lane's folders. Changes to `src/shared` contracts go through the contracts doc.
- No participant data, recordings, keys or `.env` files in git. `data/` is git-ignored.
- Do not commit or push unless the person running you asks. Stage by path, never `git add -A`.
- The course forbids AI-written report text. Docs here are engineering material, not report text.
  Add a line to `docs/03_ai_use_log.md` for each substantial AI-assisted change.
- End every task report with a "Not checked" line.

Commands: `npm run check` (typecheck and tests, the gate), `npm run typecheck`, `npm run test`, `npm run dev` (Vite), `npm run session` (the rig server), `npx tsx tools/validate-session/cli.ts <folder>` (the validator); how to run a session: `docs/05_how_to_run.md`. Contracts: `docs/contracts.md`, code in `src/shared/`; fakes in `src/fakes/`.
