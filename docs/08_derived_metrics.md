# Derived metrics in the session viewer

Every number the session viewer (`tools/session-viewer/`) shows is computed from the raw logs and recordings after the
fact. Nothing here changes what the rig logs. The viewer is a quick look, not the study analysis: the group's own
analysis may define things differently, and where it does, this file is the place to compare definitions.

Code: `tools/session-viewer/metrics.ts` (pure functions, unit tests in `metrics.test.ts`), the matrix columns in
`tools/session-viewer/shared-logic.ts` (`METRICS`). Times in the game and head events are master time (ms,
`performance.now()` of the tab). Times of claps and beats are audio time. Per block, "block length" is the logged
`block_length_ms` (60 000 ms by default).

## Clap timing (blocks with claps: CO_aud, CO_hap, B2 to B5, and the practice blocks)

Uses the clap detector from `src/app/audio/dsp` on the block WAV and the beat times from `*_beats.csv`. A clap is
"analysed" when it lies between half a beat before the first analysed beat and half a beat after the last beat; lead-in
claps, including the sync clap, never count.

| Key | Definition | Unit | Log inputs | Known limits | Asked for by |
|---|---|---|---|---|---|
| `clap_count` | Analysed claps in the block | count | WAV, `*_beats.csv` | A missed or doubled detection changes it by one | Original viewer |
| `median_offset_ms` | Median of (clap onset minus nearest beat), negative is early | ms | same | Nearest-beat assignment: an offset beyond half a beat is assigned to the neighbouring beat | Original viewer |
| `typical_miss_ms` | Median of the absolute offset to the nearest beat | ms | same | Hides direction | Original viewer |
| `offset_sd_ms` | Sample SD (n minus 1) of the analysed clap offsets. Shown in the compare view, not in the matrix | ms | same | Needs at least two claps | Original viewer |
| `clap_sd_ms` | Sample SD of the intervals between consecutive analysed claps: the evenness of the clapping | ms | same | A missed clap makes one double-length interval and raises it | Jan (evenness of clapping), already existed |

## Game and head (blocks with the game: practice, B1, B4, B5)

| Key | Definition | Unit | Log inputs | Known limits | Asked for by |
|---|---|---|---|---|---|
| `tilts_per_min` | Head tilt events (`tilt_left` plus `tilt_right`) divided by block length | per min | head events | Counts events, not whether they were needed (see surplus metrics below) | Original viewer; Jan (tilting frequency) |
| `hit_share` | `collision` events divided by obstacles resolved (`obstacle_passed` plus `collision`) | share | game events | Obstacles still ahead when the block ends are not counted | Original viewer; error rate |
| `face_lost_share` | Head-roll rows with no face divided by all head-roll rows inside the block window | share | `head_roll.csv` | The validator uses the same definition | Original viewer |

## Dodging: reaction time, margin, surplus changes, tilts without effect

Asked for by Jan (data analyst, evaluation notes): reaction time per obstacle as a workload measure, and unnecessary
or nervous input. Inputs: `obstacle_spawn` (blocked lanes, the player's lane), `obstacle_passed`, `collision`,
`lane_change` (from and to lane, key) and `tilt_left` / `tilt_right`, all of one block attempt, in log order.

How the game makes this possible: the generator guarantees that every obstacle needs exactly one lane change from the
lanes an ideal player can be in (`src/app/game/generator.ts`), so a change that is not needed shows up as surplus. A
`lane_change` carries the time of the key press; the key follows the tilt that caused it by under a millisecond in the
real logs. Pressing toward the wall while already in the edge lane logs a tilt but no `lane_change` (sim.ts).
Several obstacles can be in flight at once: obstacles spawn every 3 s, and the flight time from spawn to the player is
the logged spawn-to-resolution time (4.9 s in the first pilot session with 60 units ahead, 2.9 s with 36 units, 2.25 s
with the current 27 units), so the longer the flight, the more overlap.

### The attribution rule

Obstacles are judged in spawn order. For obstacle k, S is its `obstacle_spawn` time and R is the time of its
`collision` or `obstacle_passed` event, the moment its front edge reaches the player. The simulation's verdict (hit or
passed) is final. A `lane_change` is a candidate for obstacle k when it comes after S and before R, leaves a lane that
k blocks and enters a lane that k leaves free. (1) If k was passed and has candidates, the last candidate is the dodge:
reaction time is its time minus S, margin is R minus its time, and more than one candidate marks k ambiguous. If the
dodge took two presses starting in the player's spawn lane and passing through a blocked lane, and the first press is
not already another obstacle's dodge, the first press starts the clock and the second one sets the margin. (2) If k was
passed with no candidate and the player was already in a free lane at S, the last `lane_change` before S counts as an
anticipatory dodge (reaction time negative, margin defined) when it left a lane k blocks for a free one and is not
already the dodge of an earlier obstacle, came after the previous obstacle appeared, and was made no more than 4000 ms before S (`ANTICIPATORY_MAX_LEAD_MS`, about one spawn interval; an older press stays surplus, so a stale move cannot turn into a 20 second margin); this is how a change made before the obstacle appeared, or for the next
obstacle while the current one was still ahead, is credited to the obstacle it serves. Otherwise no input was
needed (`not_required`). (3) A hit has no dodge, reaction time or margin. (4) An obstacle with no resolution before the
block ended is `unresolved`. (5) Anything else, such as a spawn event without blocked lanes or a pass from a blocked lane
with no lane change out of it, is `unattributed` and counted, never guessed. The analysis is done per block attempt
(events of other blocks are never mixed in), so a press from the previous block is not an anticipation.

Alternatives considered: (a) a time-window rule ("every change between the previous obstacle's resolution and this
one's belongs to this one"): simple, but it credits a change made for the next obstacle to the current one and makes
the first press of a two-press dodge look surplus; (b) matching each change to the obstacle with the nearest spawn
time: breaks when several are in flight. The state rule above was chosen because it uses only the blocked lanes and
lanes in the log, so every outcome can be checked by hand from the same events.

### The metrics

| Key | Definition | Unit | Known limits |
|---|---|---|---|
| `reaction_median_ms` | Median over reactive dodges (not anticipatory) of: time of the first input of the dodge minus spawn time. This is Jan's definition: time on screen to the dodging input | ms | Includes planning and, when an earlier obstacle is still ahead, waiting. In the 60-unit session it is about 3 s for that reason |
| `reaction_clear_median_ms` | Same input, timed from the later of the spawn and the previous obstacle's resolution (the moment the way was clear) | ms | Equals `reaction_median_ms` when obstacles do not overlap (the current 27-unit setting). Negative for a single obstacle when the player acted before the previous one resolved |
| `margin_median_ms` | Median over all identified dodges (reactive and anticipatory) of: R minus the time of the dodge press. How long before the obstacle reached the player the input happened. Per obstacle it is null for a hit, an unresolved or an unattributed obstacle | ms | Measured at the key press. The ball takes `laneChangeDurationMs` (150 ms) to slide and the sim looks at the nearest lane, so a press under about 75 ms before R is a hit and the margin of a dodge that just worked is a little optimistic |
| `surplus_changes` | `lane_change` events that serve no obstacle: double presses, wrong-way moves, a move into an obstacle, a move out and back, an unneeded move | count | Anticipatory attribution is by state, so a lucky bounce into a safe lane cannot be told from a deliberate early move. Presses toward an unresolved obstacle at the block end are `pending` and not counted |
| `surplus_changes_per_min` | `surplus_changes` divided by block length | per min | |
| `ineffective_tilts` | `tilt_left` / `tilt_right` events with no `lane_change` of the same direction within 50 ms (one to one; a tilt may be logged up to 5 ms after its lane change, `TILT_MATCH_LEAD_MS`). In practice a tilt toward the wall in the edge lane | count | A tilt with no lane change for any other reason (for example the sim not running) is counted too |
| `ineffective_tilts_per_min` | `ineffective_tilts` divided by block length | per min | |
| `unattributed_obstacles` | Obstacles the rule could not attribute. 0 means every obstacle has an outcome | count | The uncertainty indicator for the numbers above; see also the counts below |

"Nervous input" in Jan's wording is the sum of `surplus_changes` and `ineffective_tilts` (the two sets cannot overlap,
since a tilt without effect makes no lane change). The viewer shows them separately.

The analysis object (`analyzeDodges` in `metrics.ts`) also carries, per block: obstacles, reactive, anticipatory, hit,
not required, unresolved, unattributed, ambiguous, pending changes and shared changes (one change that is the dodge of
two obstacles). `dodgeCounts` returns them. The matrix shows only the key numbers above.

Checked on the two pilot sessions (P75, P78): no obstacle was unattributed. In P75 (60 units ahead) the median reaction
from spawn is 2.5 to 3.0 s in B1, B4 and B5 but 0.6 to 1.1 s from the clear moment, and the margin is about 2 s. In P78 (36 units ahead)
the two reaction numbers are equal.

## NASA-TLX raw mean (blocks B1 to B5, from the questionnaire)

Read from `forms.csv`, not from the logs: the answers the participant gave on the form after the block (the last row if
the block was redone). Shown in the matrix as the metric "NASA-TLX raw mean" (fixed 0 to 100 scale, column cells for B1
to B5 only) and, per block, in the participant view's forms line.

| Key | Definition | Unit | Known limits |
|---|---|---|---|
| `tlx_raw_mean` | Plain mean of the six `tlx_*` answers (`tlx_mental`, `tlx_physical`, `tlx_temporal`, `tlx_performance`, `tlx_effort`, `tlx_frustration`), each 0 to 100. Null unless all six are present | 0 to 100 | The raw (unweighted) TLX, no pairwise weighting. All six rig items run low = good, `tlx_performance` included (Perfect 0 to Failure 100), so no item is reversed. Jan's Google Form runs the performance item the other way (high = successful): flip one of the two with `100 - x` before merging data sets. A session before v6 has a form only after B4 and B5, so B1 to B3 show "no value" |

## Not rebuilt on purpose

Error rate: `hit_share` above. Clap evenness: `clap_sd_ms` above (and `offset_sd_ms` in the compare view).
