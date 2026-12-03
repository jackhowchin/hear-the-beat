/** Opening the microphone with all browser voice processing off, and verifying that it really is off. */
import type { Config } from "../../shared/config";

export interface MicSettingsReport {
  /** True only when echo cancellation, noise suppression and auto gain are all reported false. */
  ok: boolean;
  /** Processing the browser reports as still ON. This is a hard failure. */
  on: string[];
  /** Settings the browser did not report at all, so the check could not be made. */
  unverified: string[];
}

/** `getSettings()` of the track against what the config demands. */
export function verifyMicSettings(settings: Partial<MediaTrackSettings>): MicSettingsReport {
  const on: string[] = [];
  const unverified: string[] = [];
  const keys = ["echoCancellation", "noiseSuppression", "autoGainControl"] as const;
  for (const k of keys) {
    const v = settings[k];
    if (v === undefined) unverified.push(k);
    else if (v !== false) on.push(k);
  }
  return { ok: on.length === 0 && unverified.length === 0, on, unverified };
}

export class MicProcessingError extends Error {
  constructor(public readonly report: MicSettingsReport, public readonly settings: Partial<MediaTrackSettings>) {
    super(`Microphone processing is not off: still on [${report.on.join(", ")}], not reported [${report.unverified.join(", ")}]. Settings: ${JSON.stringify(settings)}`);
    this.name = "MicProcessingError";
  }
}

export function micConstraints(cfg: Config, deviceId: string | null): MediaStreamConstraints {
  const a = cfg.audio;
  return {
    audio: {
      ...(deviceId ? { deviceId: { exact: deviceId } } : {}),
      echoCancellation: a.micEchoCancellation,
      noiseSuppression: a.micNoiseSuppression,
      autoGainControl: a.micAutoGainControl,
      channelCount: a.micChannelCount,
    },
    video: false,
  };
}

/**
 * getUserMedia needs a secure context: https, or http on localhost / 127.0.0.1 (both count as secure). A page
 * opened by LAN IP over plain http has no `navigator.mediaDevices`.
 */
export function assertSecureMicContext(): void {
  if (typeof navigator === "undefined" || !navigator.mediaDevices?.getUserMedia || (typeof isSecureContext !== "undefined" && !isSecureContext)) {
    throw new Error("Microphone needs a secure context: open the app at http://127.0.0.1:<port> or http://localhost:<port> (or over https), not by LAN IP.");
  }
}

export interface OpenedMic {
  stream: MediaStream;
  track: MediaStreamTrack;
  settings: MediaTrackSettings;
  report: MicSettingsReport;
}

/** Opens the mic; the caller decides what to do with a failed `report` (the port throws `MicProcessingError`). */
export async function openMic(cfg: Config, deviceId: string | null): Promise<OpenedMic> {
  assertSecureMicContext();
  const stream = await navigator.mediaDevices.getUserMedia(micConstraints(cfg, deviceId));
  const track = stream.getAudioTracks()[0];
  if (!track) throw new Error("getUserMedia returned no audio track");
  const settings = track.getSettings();
  return { stream, track, settings, report: verifyMicSettings(settings) };
}
