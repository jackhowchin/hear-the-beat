# Session viewer

A small read-only viewer for the session folders in `data/`, so the recorded data can be shown and checked in a
browser. It is a quick look, not the study analysis: every number it shows is derived from the raw logs and
recordings, and every page says so in its footer.

## Start

```
npx tsx tools/session-viewer/main.ts
```

Open http://127.0.0.1:8090/ in Chrome. Stop it with Ctrl-C. It binds to 127.0.0.1 only, never writes to `data/` (all
caches are in memory), runs at the lowest scheduling priority so it does not compete with a recording, and adds no
dependencies. It re-reads a session folder when its files change, so a session in progress shows up to date.
Detecting claps reads the WAVs, so the first load of a participant takes a second or two per block.

Tests: `npx vitest run tools/session-viewer`.

## Views

**Participants** (`#/`): one row per folder in `data/`, one column per segment (PR1, PR2, CO_aud, CO_hap, B1 to B5,
last complete attempt of each). The row header shows the validator verdict (read from `derived/validation.json`, or
the validator is run in memory when that file is missing) and the cue order. Cell fill and number follow the selector:
clap count, median clap offset, clap spacing SD, tilts per minute, hit share, face lost share, and the dodging numbers
(reaction time, reaction time from clear, dodge margin, surplus lane changes and tilts without effect, each as a count
and per minute, unattributed obstacles). Cells where a metric
does not apply say `n/a`. A left stripe, a glyph and the word in the cell carry the status (complete, incomplete or
aborted, missing); the dot in the corner is the cue (orange sound, violet vibration). The color scale starts at zero
(shares use a fixed 0 to 1). Click a row or cell to open that participant.

**Participant** (`#/p/<folder>?seg=B4`): header with the verdict, calibration result, session date and the form
ratings in one line, a segment picker, a quality line, then lanes on one shared time axis (wheel zooms at the
pointer, drag pans, buttons for zoom and fit):

- quality strip: PCM gaps (from the server's chunk index) and spans where the face was lost
- mic waveform: min and max of the WAV per pixel column, beat grid (lead-in beats grey, analysed beats in the cue
  color) and detected claps (hollow when in the lead-in, which no statistic uses)
- clap offset: each clap minus its nearest beat, in ms; below zero is early, above is late
- head roll (game segments): roll trace, tilt events, hits and the tilt threshold, drawn only when the head and game
  clocks can be placed on the audio timeline (see below); otherwise the lane says why it is left out

**Sound vs vibration** (`#/compare`): one line per participant from the sound block to the vibration block for clap
offset SD (clap-alone blocks B2 and B3) and tilts per minute (combined blocks B4 and B5). Axes start at zero and the
chart says `n = k`.

## What the numbers mean

- Audio timeline: seconds of AudioContext time since the first sample of the block's WAV. Beat times come from
  `*_beats.csv` (`ctx_frame_nominal`). If the chunk index shows a lost stretch, claps and the waveform are placed by
  context frame, so a gap does not shift them against the beat grid.
- Clap: onset found by the rig's own clap detector (`src/app/audio/dsp/clap-detector.ts`) with the thresholds saved in
  the session's config snapshot. Onset is where the envelope first reaches the configured share of the clap's peak.
- Analysed claps: claps from half a beat before the first analysed beat to half a beat after the last beat. Lead-in
  claps, including the single sync clap, are shown but never counted.
- Clap count: analysed claps in the block.
- Clap offset: clap onset minus the nearest nominal beat, in ms. Negative is early. The matrix shows the median; its
  color shows the size without the sign.
- Clap spacing SD: sample SD (n minus 1) of the time between consecutive analysed claps, in ms. Lower is more even.
  A missed clap makes one long interval and raises it.
- Clap offset SD (compare view): sample SD of the analysed clap offsets in one block.
- Tilts per minute: head tilt events (left plus right) in the block attempt, per minute of the block length.
- Hit share: collisions divided by obstacles that were passed or hit.
- Dodging numbers (reaction time, margin, surplus lane changes, tilts without effect, unattributed obstacles): each
  obstacle is matched to the lane change that avoided it using only the logged spawn lanes, lane changes and the
  pass or collision event; the rule, its limits and the alternatives are in `docs/08_derived_metrics.md`, and the
  code is `analyzeDodges` in `metrics.ts`. An obstacle that cannot be matched is counted in `unattributed obstacles`,
  never guessed. Every derived number in the viewer is defined in that file.
- Face lost share: head-roll rows with no face divided by all head-roll rows inside the block window (the validator's
  definition).
- Head lane alignment: head and game events carry master time (`performance.now()` of the tab). They are placed on the
  audio timeline with the logged `clock_audio` samples around the block: offset = median of
  (`master_ms` minus `ctx_frame / sample_rate`). If those samples are fewer than three, or their spread exceeds the
  validator's step limit, the lane is left out instead of guessing. The offset from the block's own T0 and
  `ctxT0_frame` is not used for this, because a step in the audio clock before T0 (validator warning
  `MAPPING_JUMP`) makes it wrong by that step; the chip in the quality line shows how far the two differ.
