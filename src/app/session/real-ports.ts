/**
 * The real implementations of the links, each behind a lazy import so a fake session never loads three.js,
 * MediaPipe or the audio worklet code, and a lane whose module fails to load shows up as ONE red line on the
 * status screen (with the reason) instead of a blank page.
 *
 * To swap in a different real class for a link, change only its function here.
 */
import type { Config } from "../../shared/config";
import type { AudioPort, ClockPort, GamePort, HapticPort, HeadTrackerPort, LoggerPort } from "../../shared/ports";
import type { HubConnection } from "./hub-connection";

export interface RealFactories {
  audio(a: { clock: ClockPort; cfg: Config }): Promise<AudioPort>;
  haptic(a: { clock: ClockPort; cfg: Config; hub: HubConnection }): Promise<HapticPort>;
  logger(a: { clock: ClockPort; cfg: Config; hub: HubConnection; url: string }): Promise<LoggerPort>;
  game(a: { clock: ClockPort; cfg: Config; stage: HTMLElement | null }): Promise<GamePort>;
  head(a: { cfg: Config; keyTarget: EventTarget }): Promise<HeadTrackerPort>;
}

export const realPorts: RealFactories = {
  audio: async ({ clock, cfg }) => {
    const m = await import("../audio");
    return new m.WebAudioPort({ clock, cfg });
  },
  haptic: async ({ clock, cfg, hub }) => {
    const m = await import("../haptic");
    return new m.TabHapticPort({ clock, cfg, transport: hub.hapticTransport() });
  },
  logger: async ({ clock, cfg, hub, url }) => {
    const m = await import("../logging/logger-client");
    // The logger client opens the one app socket; the hub connection shares it with the haptic port and the operator status.
    return new m.LoggerClient({ url, clock, cfg, socketFactory: hub.socketFactory });
  },
  game: async ({ clock, cfg, stage }) => {
    const m = await import("../game");
    return new m.ThreeGame({ clock, cfg, container: stage });
  },
  head: async ({ cfg, keyTarget }) => {
    const m = await import("../head/mediapipe-head-tracker");
    return new m.MediaPipeHeadTracker({ cfg, keyTarget });
  },
};
