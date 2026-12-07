# Questionnaire items in the rig

Every question a participant answers in the app, on one page, for the experiment lead to review. The keys come
from `src/shared/forms.ts`, the wording from `src/app/ui/form-labels.ts`. If this page and the code disagree, the
code is what runs: fix one of them on purpose.

Wording status: all wording below is PLACEHOLDER except the six NASA-TLX item texts, which follow the standard
subscale definitions. The questionnaire lead (Lakmi) owns the wording and the exact NASA-TLX version; changing a
string in `form-labels.ts` does not change any key, scale or column.

Where answers go: each submitted form is logged as a `form_submitted` event (`answers` object) and written as one
row of `forms.csv` in the session folder (one column per key, plus `answers_json`). Nothing leaves the laptop.

## A. After each measured block (B1 to B5), all required

Contract v6. Since the config tunable `questionnaire.afterEveryBlock` is true by default, a form follows every
measured block, never practice, cue-only or calibration segments. Which items it holds depends on the block kind,
NASA-TLX first, then the beat items in this order:

| Block | Kind | Items (all required) | Count |
|---|---|---|---|
| B1 | `game_alone` | the six TLX items | 6 |
| B2, B3 | `clap_alone` | six TLX, then `rating_follow_beat`, `rating_cue_intuitive`, `rating_claps_match`, `rating_concentration` | 10 |
| B4, B5 | `combined` | six TLX, then the four above, then `rating_distraction`, `rating_attention_split`, `rating_steering_affected` | 13 |

The participant cannot submit until every item of that form is answered. Every item is a left-to-right slider with
no default position: the handle stays hidden until the participant presses, so there is no pre-set answer. The form
is one scrolling page. The 1 to 7 items sit under the heading "Following the beat" with the description "The following
section asks you questions on a scale of 1 to 7. Please read the questions carefully and mind the direction of the
rating." (Jan's wording: the directions differ between items). The combined-only items sit under the heading
"Distraction". Each submitted form is one `form_submitted` event whose segment says which block it follows.

With `questionnaire.afterEveryBlock` false (or the URL flag `?forms=combined`) the rig behaves as before v6: a form only
after B4 and B5, with the original nine items (the three ratings `rating_follow_beat`, `rating_cue_intuitive`,
`rating_distraction`, then the six TLX), ratings first. The flag is logged in the config snapshot of `session.json`.

| Key | Wording (placeholder) | Scale and end labels | Asked after | Owner |
|---|---|---|---|---|
| `tlx_mental` | Mental demand: how mentally demanding was the task? | 0 to 100 in steps of 5, "Very low" to "Very high" | B1 to B5 | Lakmi (standard TLX text) |
| `tlx_physical` | Physical demand: how physically demanding was the task? | 0 to 100, "Very low" to "Very high" | B1 to B5 | Lakmi (standard TLX text) |
| `tlx_temporal` | Temporal demand: how hurried or rushed was the pace of the task? | 0 to 100, "Very low" to "Very high" | B1 to B5 | Lakmi (standard TLX text) |
| `tlx_performance` | Performance: how successful were you in accomplishing what you were asked to do? | 0 to 100, "Perfect" to "Failure" (reversed anchors: low = good) | B1 to B5 | Lakmi (standard TLX text) |
| `tlx_effort` | Effort: how hard did you have to work to accomplish your level of performance? | 0 to 100, "Very low" to "Very high" | B1 to B5 | Lakmi (standard TLX text) |
| `tlx_frustration` | Frustration: how insecure, discouraged, irritated, stressed and annoyed were you? | 0 to 100, "Very low" to "Very high" | B1 to B5 | Lakmi (standard TLX text) |
| `rating_follow_beat` | It was easy to keep in time with the beat. | 1 to 7, "Strongly disagree" to "Strongly agree" | B2 to B5 | Lakmi |
| `rating_cue_intuitive` | The beat felt natural to follow. | 1 to 7, same labels | B2 to B5 | Lakmi |
| `rating_claps_match` | How well do you think your claps matched the beat? | 1 to 7, "Not well at all" to "Very well" | B2 to B5 | Lakmi, from Jan's form |
| `rating_concentration` | How much did you have to concentrate to follow the beat? | 1 to 7, "Did it without thinking" to "Had to give my full attention to it" | B2 to B5 | Lakmi, from Jan's form |
| `rating_distraction` | The beat distracted me from the game. | 1 to 7, "Strongly disagree" to "Strongly agree" | B4, B5 | Lakmi |
| `rating_attention_split` | How much of your attention went to following the beat compared to playing the game? | 1 to 7, "All my attention went to the game" to "All my attention went to following the beat" | B4, B5 | Lakmi, from Jan's form |
| `rating_steering_affected` | How much did following the beat affect your steering in the game? | 1 to 7, "Not at all" to "Very much" | B4, B5 | Lakmi, from Jan's form |

**Labels to confirm with Jan.** Two left-hand labels are cut off in the PDF of Jan's form and were reconstructed:
`rating_concentration` low "Did it without thinking" (the PDF shows "Did i") and `rating_attention_split` low "All my
attention went to the game" (the PDF shows "All"). Both are marked as reconstructions in `form-labels.ts`. The two
labels that start "Not" in the PDF (`rating_claps_match`, `rating_steering_affected`) were completed as "Not well at
all" and "Not at all".

**Direction of the items.** The 1 to 7 items do not all point the same way, which is why the form tells the
participant to mind the direction:

- `rating_follow_beat`, `rating_cue_intuitive`, `rating_distraction`: agreement, high = more of the thing named.
- `rating_claps_match`: high = clapped well. `rating_concentration`: high = needed a lot of attention.
  `rating_attention_split`: low = attention on the game, high = attention on the beat. `rating_steering_affected`:
  high = steering affected a lot.
- NASA-TLX in the rig: all six items run low = good, performance included (Perfect 0 to Failure 100). The raw mean
  shown in the session viewer is the plain mean of the six, see `docs/08_derived_metrics.md`.

### Jan's Google Forms: question to rig key

Jan's forms ("Game Alone", "Clapping Alone", "Game and Claps") are covered as follows. Nothing the rig already
collected was removed.

| Jan's form question | Rig key | Status | Note |
|---|---|---|---|
| What is your participant number? | none | not needed | The session and block already know it: `session.json` and the folder name. |
| Which modality gave you the beat in this last test? | none | not needed | The block plan fixes it per segment (`block_start` event, block meta `modality`). |
| NASA-TLX mental demand | `tlx_mental` | covered | Same dimension, 0 to 100 in steps of 5. The rig keeps its own wording. |
| NASA-TLX physical demand | `tlx_physical` | covered | As above. |
| NASA-TLX temporal demand | `tlx_temporal` | covered | As above. |
| NASA-TLX "How successful were you ..." | `tlx_performance` | covered, **opposite direction** | Jan's runs 0 = Very low to 100 = Very high (high = successful). The rig's runs Perfect (0) to Failure (100), the standard TLX (high = failure). If the two data sets are ever merged, flip one: `100 - x`. |
| NASA-TLX effort | `tlx_effort` | covered | As above. |
| NASA-TLX frustration | `tlx_frustration` | covered | As above. |
| How difficult was it for you to keep your claps in time with the beat? (1 to 7, Not to Very difficult) | `rating_follow_beat` | covered, **opposite polarity** | The rig asks "It was easy to keep in time with the beat." on an agreement scale. Convert with `8 - x` to compare with Jan's difficulty scale. No duplicate item was added. |
| How natural did it feel to clap along to the beat? | `rating_cue_intuitive` | covered | "The beat felt natural to follow." |
| How well do you think your claps matched the beat? | `rating_claps_match` | new (v6) | Asked after B2 to B5. |
| How much did you have to concentrate to follow the beat? | `rating_concentration` | new (v6) | Asked after B2 to B5. Left label reconstructed. |
| How much of your attention went to following the beat compared to playing the game? | `rating_attention_split` | new (v6) | Asked after B4 and B5 only (needs both the beat and the game). Left label reconstructed. |
| How much did following the beat affect your steering in the game? | `rating_steering_affected` | new (v6) | Asked after B4 and B5 only. |
| The beat distracted me from the game (the rig's own item, no counterpart in Jan's list) | `rating_distraction` | kept | Asked after B4 and B5 only, as before. |

Jan's "evaluation metrics" notes add nothing beyond the dodging metrics already built (reaction time, surplus input,
error rate, DTW, clap evenness `clap_sd_ms`): see `docs/08_derived_metrics.md`.

## B. End of the session, required (two items)

Asked once, on the last screen before "done". Submit stays disabled until both are answered.

| Key | Wording (placeholder) | Answer | Owner |
|---|---|---|---|
| `preferred_modality` | Which beat did you prefer to clap and play with? | One of three large buttons: `aud` "The sound in the headphones", `hap` "The vibration from the phone", `no_preference` "No preference" | Lakmi |
| `preference_reason` | Why? Please write a sentence or two. | Free text, must not be blank | Lakmi |

## C. End of the session, optional (nine items, added in contract v5)

Shown on the same end screen, below the two required items, under three small headings. The participant may skip
any of them, and Submit does not depend on them. They add about 90 seconds once, so the per-block burden does not
grow. A skipped item leaves an empty cell in `forms.csv` and no key in the logged answers. The first two required
items stay at the top of the page.

Cue comfort, 1 to 7 slider, "Strongly disagree" to "Strongly agree" (heading "About the cues (optional)"):

| Key | Wording (placeholder) | Owner |
|---|---|---|
| `rating_vibration_felt` | I could clearly feel the vibration. | Lakmi |
| `rating_belt_comfort` | The phone on my abdomen was comfortable. | Lakmi |
| `rating_click_volume` | The click sound was at a comfortable volume. | Lakmi |

Background, one large tap target per choice, no default (heading "About you (optional)"). Age band only: no name
and no exact age.

| Key | Question (placeholder) | Choices: stored value and label | Owner |
|---|---|---|---|
| `age_band` | How old are you? | `18_24` 18 to 24; `25_34` 25 to 34; `35_44` 35 to 44; `45_plus` 45 or older; `prefer_not_to_say` Prefer not to say | Lakmi |
| `handedness` | Which hand do you use for writing? | `right` Right; `left` Left; `both` Both | Lakmi |
| `music_training` | How much musical training have you had? | `none` None; `under_2y` Under 2 years; `2_to_5y` 2 to 5 years; `over_5y` Over 5 years | Lakmi |
| `gaming_frequency` | How often do you play video games? | `never` Never; `few_per_year` A few times a year; `monthly` Monthly; `weekly` Weekly; `daily` Daily | Lakmi |
| `vision` | How do you see the screen? | `none` No correction; `glasses` Glasses; `contacts` Contact lenses (matters for face tracking) | Lakmi |

Free text (heading "Anything else (optional)"):

| Key | Wording (placeholder) | Answer | Owner |
|---|---|---|---|
| `comment` | Anything else you want to tell us? | Free text, trimmed, up to 1000 characters | Lakmi |

## Column order of `forms.csv`

`segment`, `attempt`, `form`, the nine original block items (`rating_follow_beat`, `rating_cue_intuitive`,
`rating_distraction`, then the six `tlx_*`), `preferred_modality`, `preference_reason`, then the nine optional items
(C): `rating_vibration_felt`, `rating_belt_comfort`, `rating_click_volume`, `age_band`, `handedness`,
`music_training`, `gaming_frequency`, `vision`, `comment`, then the four v6 ratings `rating_claps_match`,
`rating_concentration`, `rating_attention_split`, `rating_steering_affected`, and last `answers_json` (written by the
server). A block form leaves the cells of items it does not ask empty (game alone has no rating cells at all). Older
session folders have the shorter header; read the file by column name. Written answers (`preference_reason`, `comment`) are stored on one line (line breaks become a space). The file is UTF-8 without a byte order mark: to read å, ä, ö correctly in Excel, import it as UTF-8 (or use `answers_json`, which keeps the exact text).

## Not in the app

The paper checklist and any consent or demographics on paper are outside the rig; this page lists only what the
app asks. The `demographics` form kind in the code is unused: the background items travel in the end form.
