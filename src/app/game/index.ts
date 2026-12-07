/** Lane M4: the runner (egg-thrower look, see decision T23). `ThreeGame` is the real `GamePort`; the rest is the pure core. */
export { ThreeGame, type ThreeGameOptions } from "./runner";
export { GameSim, runScript, type GameEventDraft, type GameSnapshot, type ObstacleSnapshot, type ScriptedInput } from "./sim";
export { planObstacle, type ObstaclePlan } from "./generator";
export { mulberry32 } from "./prng";
export { summarizeGame, errorRate, type GameSummary } from "./stats";
