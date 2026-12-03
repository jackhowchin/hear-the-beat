/**
 * FAKE. An `AudioPort` with no AudioContext and no mic. It keeps a linear ctx-frame/master mapping (frame 0 at
 * master 0, at the expected sample rate), emits `beat_scheduled` for each click, and streams silent frame-stamped
 * PCM chunks on virtual-clock timers, so the logger and validator paths see realistic chunk continuity.
 */
import { DEFAULT_CONFIG, type Config } from "../shared/config";
import type { EventDraft } from "../shared/events";
import type { Attempt, SegmentId } from "../shared/ids";
import type { PcmChunk } from "../shared/protocols/pcm";
import type { MicLevel } from "../shared/protocols/operator";
import type { AudioBlockEnded, AudioBlockStart, AudioBlockStarted, AudioInfo, AudioPort, ClockPort, EventSink, LinkStatus, TimerHandle, Unsubscribe } from "../shared/ports";
import { ctxFrame, masterMs, type ClockMapping } from "../shared/time";

export class FakeAudioPort implements AudioPort {
  private readonly cfg: Config;
  private readonly clock: ClockPort;
  private eventListeners = new Set<EventSink>();
  private chunkListeners = new Set<(c: PcmChunk) => void>();
  private map: ClockMapping | null = null;
  private timer: TimerHandle | null = null;
  private active: { segment: SegmentId; attempt: Attempt; nextChunk: number; nextFrame: number } | null = null;
  private chunkCount = 0;
  private framesTotal = 0;

  constructor(opts: { clock: ClockPort; cfg?: Config }) {
    this.clock = opts.clock;
    this.cfg = opts.cfg ?? DEFAULT_CONFIG;
  }

  async init(): Promise<AudioInfo> {
    const rate = this.cfg.audio.expectedSampleRateHz;
    this.map = { ctx_frame: ctxFrame(0), master_ms: masterMs(0), sample_rate: rate };
    return { sample_rate: rate, device_label: "FAKE output", mic_label: "FAKE mic", mic_settings: { echoCancellation: false, noiseSuppression: false, autoGainControl: false } };
  }

  mapping(): ClockMapping | null {
    return this.map;
  }

  private emit(draft: EventDraft): void {
    for (const l of this.eventListeners) l(draft);
  }

  async startBlock(args: AudioBlockStart): Promise<AudioBlockStarted> {
    if (!this.map) await this.init();
    const map = this.map!;
    // The session shell computed ctxT0_frame once; audio never converts master time again.
    const ctxT0 = args.ctxT0_frame;
    const t = this.clock.nowMs();
    this.emit({ t, src: "audio", ev: "clock_audio", block: args.segment, attempt: args.attempt, d: map });
    if (args.play_click) {
      for (const b of args.beats) this.emit({ t, src: "audio", ev: "beat_scheduled", block: args.segment, attempt: args.attempt, d: b });
    }
    this.active = { segment: args.segment, attempt: args.attempt, nextChunk: 0, nextFrame: ctxT0 };
    this.chunkCount = 0;
    this.framesTotal = 0;
    this.scheduleChunk((args.t0_master_ms - t) > 0 ? args.t0_master_ms - t : 0);
    return {
      ctxT0_frame: ctxT0,
      wav_first_sample_ctx_frame: ctxT0,
      sampleRate: map.sample_rate,
      commanded_unit: args.play_click ? "ctx_frame" : null,
      beats: args.beats,
    };
  }

  /** The recording starts at T0, so the first chunk lands one chunk length after it. */
  private scheduleChunk(untilT0Ms = 0): void {
    const a = this.active;
    if (!a) return;
    const frames = this.cfg.audio.micChunkFrames;
    const rate = this.map!.sample_rate;
    this.timer = this.clock.setTimeout(() => {
      if (!this.active) return;
      const chunk: PcmChunk = {
        header: { segment: a.segment, attempt: a.attempt, sample_format: this.cfg.audio.micSampleFormat, chunk_index: a.nextChunk, frame_count: frames, first_frame: ctxFrame(a.nextFrame), sample_rate: rate, channels: this.cfg.audio.micChannelCount },
        payload: new Uint8Array(frames * this.cfg.audio.micChannelCount * (this.cfg.audio.micSampleFormat === "pcm_s16le" ? 2 : 4)),
      };
      for (const l of this.chunkListeners) l(chunk);
      a.nextChunk += 1;
      a.nextFrame += frames;
      this.chunkCount += 1;
      this.framesTotal += frames;
      this.scheduleChunk();
    }, untilT0Ms + (frames / rate) * 1000);
  }

  async stopBlock(): Promise<AudioBlockEnded> {
    if (this.timer !== null) this.clock.clearTimeout(this.timer);
    this.timer = null;
    this.active = null;
    return { chunk_count: this.chunkCount, total_frames: this.framesTotal };
  }

  micLevel(): MicLevel | null {
    return { t_master_ms: this.clock.nowMs(), peak_dbfs: -60, rms_dbfs: -70, clipping: false };
  }

  onEvent(listener: EventSink): Unsubscribe {
    this.eventListeners.add(listener);
    return () => this.eventListeners.delete(listener);
  }

  onChunk(listener: (chunk: PcmChunk) => void): Unsubscribe {
    this.chunkListeners.add(listener);
    return () => this.chunkListeners.delete(listener);
  }

  status(): LinkStatus {
    return { name: "audio", state: "ok", detail: "FAKE audio, silent mic" };
  }

  dispose(): void {
    if (this.timer !== null) this.clock.clearTimeout(this.timer);
    this.eventListeners.clear();
    this.chunkListeners.clear();
  }
}
