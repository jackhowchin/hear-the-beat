/** FAKES for tests and for lane M6's first fake session. Never import these from real (non-test, non-fake) code paths. */
export { FakeClock } from "./fake-clock";
export { FakeLoggerSink } from "./fake-logger";
export { FakePhone, type FakePhoneOptions } from "./fake-phone";
export { FakeHapticPort } from "./fake-haptic-port";
export { FakeAudioPort } from "./fake-audio";
export { FakeGame } from "../app/game/fake-game";
export { FakeHeadTracker, type TiltScriptEntry } from "../app/head/fake-head-tracker";
