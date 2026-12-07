# Questionnaire items in the rig

Every question a participant answers in the app, on one page, for the experiment lead to review. The keys come
from `src/shared/forms.ts`, the wording from `src/app/ui/form-labels.ts`. If this page and the code disagree, the
code is what runs: fix one of them on purpose.

Wording status: all wording below is PLACEHOLDER except the six NASA-TLX item texts, which follow the standard
subscale definitions. The questionnaire lead (Lakmi) owns the wording and the exact NASA-TLX version; changing a
string in `form-labels.ts` does not change any key, scale or column.

Where answers go: each submitted form is logged as a `form_submitted` event (`answers` object) and written as one
row of `forms.csv` in the session folder (one column per key, plus `answers_json`). Nothing leaves the laptop.

## A. After each combined block (B4 and B5), all required

Asked twice per session, once after B4 and once after B5, so the same participant rates both cue types. The
participant cannot submit until all nine items are answered. Every item is a left-to-right slider with no default
position: the handle stays hidden until the participant presses, so there is no pre-set answer.

| Key | Wording (placeholder) | Scale and end labels | Owner |
|---|---|---|---|
| `rating_follow_beat` | It was easy to keep in time with the beat. | 1 to 7, "Strongly disagree" to "Strongly agree" | Lakmi |
| `rating_cue_intuitive` | The beat felt natural to follow. | 1 to 7, same labels | Lakmi |
| `rating_distraction` | The beat distracted me from the game. | 1 to 7, same labels | Lakmi |
| `tlx_mental` | Mental demand: how mentally demanding was the task? | 0 to 100 in steps of 5, "Very low" to "Very high" | Lakmi (standard TLX text) |
| `tlx_physical` | Physical demand: how physically demanding was the task? | 0 to 100, "Very low" to "Very high" | Lakmi (standard TLX text) |
| `tlx_temporal` | Temporal demand: how hurried or rushed was the pace of the task? | 0 to 100, "Very low" to "Very high" | Lakmi (standard TLX text) |
| `tlx_performance` | Performance: how successful were you in accomplishing what you were asked to do? | 0 to 100, "Perfect" to "Failure" (reversed anchors, scored in analysis) | Lakmi (standard TLX text) |
| `tlx_effort` | Effort: how hard did you have to work to accomplish your level of performance? | 0 to 100, "Very low" to "Very high" | Lakmi (standard TLX text) |
| `tlx_frustration` | Frustration: how insecure, discouraged, irritated, stressed and annoyed were you? | 0 to 100, "Very low" to "Very high" | Lakmi (standard TLX text) |

The three 1 to 7 ratings cover the follow-the-beat, intuitiveness and distraction questions from the evaluation
notes; the six TLX sliders cover NASA-TLX. The `forms.csv` rows for these have `form` = `post_block` and the
segment (`B4` or `B5`) and attempt they follow.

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

`segment`, `attempt`, `form`, the nine block items (A, in the order above), `preferred_modality`,
`preference_reason`, then the nine optional items (C): `rating_vibration_felt`, `rating_belt_comfort`,
`rating_click_volume`, `age_band`, `handedness`, `music_training`, `gaming_frequency`, `vision`, `comment`, and last
`answers_json` (written by the server). Older session folders have the shorter header; read the file by column
name. Written answers (`preference_reason`, `comment`) are stored on one line (line breaks become a space). The file is UTF-8 without a byte order mark: to read å, ä, ö correctly in Excel, import it as UTF-8 (or use `answers_json`, which keeps the exact text).

## Not in the app

The paper checklist and any consent or demographics on paper are outside the rig; this page lists only what the
app asks. The `demographics` form kind in the code is unused: the background items travel in the end form.
