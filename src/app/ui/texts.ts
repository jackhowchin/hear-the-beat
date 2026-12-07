/**
 * Participant-facing wording, in one place. DRAFT wording: the study protocol and the questionnaire lead own the
 * final text, so this file is the only one to edit when it arrives. Plain sentences, no jargon, no timing hints.
 */
import type { BlockSpec, Modality } from "../../shared/blocks";

export const TEXT = {
  title: "Hear the Beat or Feel It?",
  loginHeading: "Start a session",
  loginHint: "The researcher enters the participant number here.",
  setupHeading: "Getting everything ready",
  setupWait: "Please wait while the researcher sets things up.",
  headCalibration: "Please sit upright, look straight at the screen and keep your head level.",
  settingUp: "Almost ready.",
  instructionsHeading: "Before we start",
  instructions: [
    "You will do a few short rounds. In some you play a simple game by tilting your head left and right. In some you clap along with a beat. In some you do both at once.",
    "The beat comes either as a sound in your headphones or as a vibration from the phone on your belt. Clap in time with it, as steadily as you can.",
    "A soft noise plays in your headphones the whole time, even when there is no beat. That is on purpose.",
    "In the first practice round you will be asked to clap once. That is only a marker. After that, clap along with the beat until the round ends.",
    "Each round starts with a short countdown. Between rounds you can rest, and the researcher will start the next round when you are ready.",
  ] as readonly string[],
  instructionsFoot: "The researcher will tell you when to begin.",
  getReady: "Get ready",
  startingIn: "Starting in",
  stillAndQuiet: "Please sit still and do not clap.",
  /** Lines shown inside a round, one at a time. None may contain a digit (`round-prompts.test.ts` checks it). */
  listen: "Listen to the beat",
  clapOnce: "Clap once now",
  clapAlong: "Now clap along with the beat",
  clapAlongAndPlay: "Now clap along with the beat, and keep playing",
  playGame: "Play the game with your head",
  pausedHeading: "One moment, please",
  pausedLine: "The researcher will continue shortly.",
  breakHeading: "Rest",
  breakLine: "Take a moment. The researcher will start the next round.",
  upNext: "Next",
  formHeadingPostBlock: "A few questions about the last round",
  formHeadingEnd: "A few last questions",
  submit: "Submit",
  submitHint: "Answer every question to continue.",
  /** Shown beside a slider until the participant has answered it. */
  notAnswered: "Not answered",
  endHeading: "Thank you",
  endLine: "That was the last round. Please wait for the researcher.",
  endAborted: "The session has ended. Please wait for the researcher.",
} as const;

const cueWord = (m: Modality | "both" | null): string => (m === "aud" ? "the sound in your headphones" : m === "hap" ? "the vibration from the phone" : "the beat");

/** What the participant is about to do, from the segment alone. */
export function describeSegment(spec: BlockSpec): string {
  const practice = spec.kind === "practice" ? "Practice: " : "";
  if (spec.kind === "cue_only") return "Sit still and do not clap.";
  if (spec.kind === "calibration") return "Sit still and do not clap.";
  if (spec.hasGame && spec.hasCue) return `${practice}Play the game and clap along with ${cueWord(spec.modality)}.`;
  if (spec.hasGame) return `${practice}Play the game with your head. There is nothing to clap to.`;
  return `${practice}Clap along with ${cueWord(spec.modality)}. Nothing happens on the screen.`;
}
