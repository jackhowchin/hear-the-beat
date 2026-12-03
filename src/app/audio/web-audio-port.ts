/**
 * `AudioPort` on ONE AudioContext: masking noise, the click schedule and the raw mic recording.
 *
 * Timing model (contracts.md, plan section 5): the session shell computes `ctxT0_frame` ONCE and the beat rows
 * once. This port schedules those frames with `start(frame / sampleRate)` and anchors the recording to the same
 * frame, so cue times and clap times share one sample clock. It never converts master time to frames again;
 * `mapping()` (from `getOutputTimestamp()`) is only sampled, logged as `clock_audio` and handed to the shell.
 *
 * What this port cannot know: the mic's input latency and the output latency are not subtracted anywhere.
 * They are constant offsets that the calibration measures on the real chain and that cancel because clap and
 * cue travel the same mic path.
 */
import { DEFAULT_CONFIG, type Config } from "../../shared/config";
import type { EventDraft } from "../../shared/events";
import type { Attempt, SegmentId } from "../../shared/ids";
import type { PcmChunk } from "../../shared/protocols/pcm";
import type { MicLevel } from "../../shared/protocols/operator";
import type { AudioBlockEnded, AudioBlockStart, AudioBlockStarted, AudioInfo, AudioPort, ClockPort, EventSink, LinkStatus, Unsubscribe } from "../../shared/ports";
import { ctxFrame, masterMs, type ClockMapping } from "../../shared/time";
import { generateClickSamples, generateMaskingNoise, scheduleClicks, type ClickSourceLike } from "./click";
import { levelOf } from "./level";
import { MIC_WORKLET_NAME, MIC_WORKLET_SOURCE } from "./mic-worklet-source";
import { MicProcessingError, openMic, type OpenedMic } from "./mic-input";
import { dspParamsFor, type AudioDspParams } from "./params";
import { RecordingAssembler } from "./recording-assembler";
import { recordingFrames } from "./recording-window";

/** Frames per worklet batch: a multiple of the 128 frame render quantum. */
const WORKLET_QUANTUM_FRAMES = 128;
const WORKLET_BATCH_QUANTA = 8;

export interface WebAudioPortOptions {
  clock: ClockPort;
  cfg?: Config;
  params?: Partial<AudioDspParams>;
  inputDeviceId?: string | null;
  outputDeviceId?: string | null;
}

export interface DeviceEntry {
  deviceId: string;
  label: string;
  groupId: string;
}

export interface AudioPortStats {
  contextState: string;
  sampleRate: number | null;
  /** Discontinuities in the mic stream since the last `startBlock` (or since init before the first one). */
  streamGaps: number;
  streamGapFrames: number;
  /** Gaps and shortfall of the recording in progress or of the last one. */
  blockGaps: number;
  blockGapFrames: number;
  blockStartShortfallFrames: number;
  chunkCount: number;
}

interface ActiveBlock {
  segment: SegmentId;
  attempt: Attempt;
  assembler: RecordingAssembler;
  endFrame: number;
  clickSources: ClickSourceLike[];
}

interface RunningNoise {
  gain: GainNode;
  source: AudioBufferSourceNode;
}

export class WebAudioPort implements AudioPort {
  private readonly cfg: Config;
  private readonly clock: ClockPort;
  private readonly params: AudioDspParams;
  private inputDeviceId: string | null;
  private outputDeviceId: string | null;

  private eventListeners = new Set<EventSink>();
  private chunkListeners = new Set<(c: PcmChunk) => void>();

  private ctx: AudioContext | null = null;
  private mic: OpenedMic | null = null;
  private micSource: MediaStreamAudioSourceNode | null = null;
  private workletNode: AudioWorkletNode | null = null;
  private workletUrl: string | null = null;
  private clickBuffer: AudioBuffer | null = null;
  private noiseBuffer: AudioBuffer | null = null;
  private info: AudioInfo | null = null;
  private outputLabel: string | null = null;
  private outputGroupId: string | null = null;

  private map: ClockMapping | null = null;
  private mapTimer: number | null = null;
  private active: ActiveBlock | null = null;
  /** The masking noise, from `startOutput` (or `startBlock`) until `stopBlock`/`stopOutput`. */
  private noise: RunningNoise | null = null;
  private lastAssemblerStats: RecordingAssembler["stats"] | null = null;
  private lastLevel: MicLevel | null = null;
  private streamNext: number | null = null;
  private streamGaps = 0;
  private streamGapFrames = 0;
  private lastError: string | null = null;

  constructor(opts: WebAudioPortOptions) {
    this.clock = opts.clock;
    this.cfg = opts.cfg ?? DEFAULT_CONFIG;
    this.params = dspParamsFor(this.cfg.audio, opts.params);
    this.inputDeviceId = opts.inputDeviceId ?? null;
    this.outputDeviceId = opts.outputDeviceId ?? null;
  }

  /* ---------- devices ---------- */

  /** Input and output devices. Labels are empty until the mic permission has been granted. */
  async listDevices(): Promise<{ inputs: DeviceEntry[]; outputs: DeviceEntry[] }> {
    const all = await navigator.mediaDevices.enumerateDevices();
    const pick = (kind: MediaDeviceKind): DeviceEntry[] => all.filter((d) => d.kind === kind).map((d) => ({ deviceId: d.deviceId, label: d.label, groupId: d.groupId }));
    return { inputs: pick("audioinput"), outputs: pick("audiooutput") };
  }

  /**
   * Choose the input and output device (null keeps the system default). When already initialised this builds a
   * NEW AudioContext, because latency figures are comparable only within one context run. Call it from a click.
   */
  async setDevices(devices: { inputDeviceId?: string | null; outputDeviceId?: string | null }): Promise<AudioInfo> {
    if (this.active) throw new Error("cannot change devices during a block");
    if (devices.inputDeviceId !== undefined) this.inputDeviceId = devices.inputDeviceId;
    if (devices.outputDeviceId !== undefined) this.outputDeviceId = devices.outputDeviceId;
    if (this.ctx) await this.teardown();
    return this.init();
  }

  /* ---------- init ---------- */

  async init(): Promise<AudioInfo> {
    if (this.info && this.ctx && this.ctx.state !== "closed") return this.info;
    this.lastError = null;
    const ctx = new AudioContext({ latencyHint: "interactive" });
    this.ctx = ctx;
    try {
      await this.resumeOrThrow(ctx);
      const sinkCtx = ctx as unknown as { setSinkId?: (id: string) => Promise<void> };
      if (this.outputDeviceId && sinkCtx.setSinkId) await sinkCtx.setSinkId(this.outputDeviceId);

      const sr = ctx.sampleRate;
      this.clickBuffer = this.toBuffer(ctx, generateClickSamples(this.cfg, sr, this.params), sr);
      this.noiseBuffer = this.toBuffer(ctx, generateMaskingNoise(this.cfg, sr, this.params), sr);

      this.mic = await openMic(this.cfg, this.inputDeviceId);
      if (!this.mic.report.ok) {
        this.lastError = new MicProcessingError(this.mic.report, this.mic.settings).message;
        throw new MicProcessingError(this.mic.report, this.mic.settings);
      }
      this.workletUrl = URL.createObjectURL(new Blob([MIC_WORKLET_SOURCE], { type: "text/javascript" }));
      await ctx.audioWorklet.addModule(this.workletUrl);
      const node = new AudioWorkletNode(ctx, MIC_WORKLET_NAME, {
        numberOfInputs: 1,
        numberOfOutputs: 1,
        channelCount: this.cfg.audio.micChannelCount,
        channelCountMode: "explicit",
        processorOptions: { batchFrames: WORKLET_QUANTUM_FRAMES * WORKLET_BATCH_QUANTA },
      });
      node.port.onmessage = (e: MessageEvent<{ firstFrame: number; samples: Float32Array }>) => this.onBatch(e.data.firstFrame, e.data.samples);
      this.micSource = ctx.createMediaStreamSource(this.mic.stream);
      this.micSource.connect(node);
      // The worklet's silent output goes through a muted gain to the destination so the graph pulls it.
      const mute = ctx.createGain();
      mute.gain.value = 0;
      node.connect(mute).connect(ctx.destination);
      this.workletNode = node;
      ctx.addEventListener("statechange", () => {
        if (ctx.state !== "running") this.lastError = `AudioContext ${ctx.state}`;
      });

      await this.readOutputDevice(ctx);
      this.sampleTick();
      this.info = {
        sample_rate: sr,
        device_label: this.outputLabel,
        mic_label: this.mic.track.label || null,
        mic_settings: { ...(this.mic.settings as Record<string, unknown>) },
      };
      return this.info;
    } catch (err) {
      this.lastError = err instanceof Error ? err.message : String(err);
      await this.teardown();
      throw err;
    }
  }

  private async resumeOrThrow(ctx: AudioContext): Promise<void> {
    if (ctx.state === "running") return;
    const timeout = new Promise<void>((_, reject) => this.clock.setTimeout(() => reject(new Error("AudioContext did not start: call init() from a click or key press")), 2000));
    await Promise.race([ctx.resume(), timeout]);
    const after = (ctx as { state: AudioContextState }).state;
    if (after !== "running") throw new Error(`AudioContext is ${after}`);
  }

  private toBuffer(ctx: AudioContext, data: Float32Array, sampleRate: number): AudioBuffer {
    const b = ctx.createBuffer(1, data.length, sampleRate);
    b.copyToChannel(data as Float32Array<ArrayBuffer>, 0);
    return b;
  }

  private async readOutputDevice(ctx: AudioContext): Promise<void> {
    try {
      const sink = (ctx as unknown as { sinkId?: unknown }).sinkId;
      const sinkId = typeof sink === "string" ? sink : this.outputDeviceId ?? "";
      const { outputs } = await this.listDevices();
      const dev = outputs.find((d) => d.deviceId === (sinkId || "default")) ?? outputs.find((d) => d.deviceId === "default") ?? outputs[0];
      this.outputLabel = dev?.label || null;
      this.outputGroupId = dev?.groupId ?? null;
    } catch {
      this.outputLabel = null;
      this.outputGroupId = null;
    }
  }

  /* ---------- mic stream ---------- */

  private onBatch(firstFrame: number, samples: Float32Array): void {
    if (this.streamNext !== null && firstFrame !== this.streamNext) {
      this.streamGaps += 1;
      this.streamGapFrames += Math.abs(firstFrame - this.streamNext);
    }
    this.streamNext = firstFrame + samples.length;
    this.lastLevel = levelOf(samples, this.clock.nowMs());
    this.active?.assembler.push(firstFrame, samples);
  }

  /* ---------- mapping ---------- */

  /**
   * Read `getOutputTimestamp()` now, keep it as the current mapping, log it as `clock_audio` and return it.
   * Null (and nothing logged) when the context gives no usable timestamp. The shell polls this while the output
   * settles; the 1 Hz background sampling calls it too.
   */
  sampleMapping(): ClockMapping | null {
    const ctx = this.ctx;
    if (!ctx || ctx.state === "closed") return null;
    const ts = ctx.getOutputTimestamp();
    if (ts.contextTime === undefined || ts.performanceTime === undefined || ts.performanceTime <= 0) return null;
    this.map = { ctx_frame: ctxFrame(Math.round(ts.contextTime * ctx.sampleRate)), master_ms: masterMs(ts.performanceTime), sample_rate: ctx.sampleRate };
    this.emit({ t: this.clock.nowMs(), src: "audio", ev: "clock_audio", block: this.active?.segment ?? null, attempt: this.active?.attempt ?? null, d: this.map });
    return this.map;
  }

  /** The background sampling, one `clock_audio` per `audio.clockAudioSampleIntervalMs`. */
  private sampleTick(): void {
    if (!this.ctx || this.ctx.state === "closed") return;
    this.sampleMapping();
    if (this.mapTimer !== null) this.clock.clearTimeout(this.mapTimer);
    this.mapTimer = this.clock.setTimeout(() => this.sampleTick(), this.cfg.audio.clockAudioSampleIntervalMs);
  }

  mapping(): ClockMapping | null {
    return this.map;
  }

  private emit(draft: EventDraft): void {
    for (const l of this.eventListeners) l(draft);
  }

  /* ---------- output (masking noise) ---------- */

  /**
   * Start the masking noise, faded in, ahead of a block. Chrome stops feeding the device after a stretch of silent
   * output and the context clock pauses when sound starts again, so the shell starts the noise first and reads
   * the mapping for T0 only once it is steady (mapping-settle.ts). Does nothing if the noise already plays.
   */
  startOutput(): void {
    const ctx = this.ctx;
    if (!ctx || !this.info || !this.noiseBuffer) throw new Error("audio not initialised: call init() first");
    if (ctx.state !== "running") throw new Error(`AudioContext is ${ctx.state}`);
    if (this.noise) return;
    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0, ctx.currentTime);
    gain.gain.linearRampToValueAtTime(1, ctx.currentTime + this.params.noiseRampMs / 1000);
    const source = ctx.createBufferSource();
    source.buffer = this.noiseBuffer;
    source.loop = true;
    source.connect(gain).connect(ctx.destination);
    source.start();
    this.noise = { gain, source };
  }

  /** Fade out and stop the noise when no block is running (a cancel before T0). A running block keeps its noise. */
  stopOutput(): void {
    if (this.active) return;
    this.fadeOutNoise();
  }

  private fadeOutNoise(): void {
    const n = this.noise;
    const ctx = this.ctx;
    this.noise = null;
    if (!n || !ctx || ctx.state === "closed") return;
    const now = ctx.currentTime;
    const end = now + this.params.noiseRampMs / 1000;
    try {
      n.gain.gain.cancelScheduledValues(now);
      n.gain.gain.setValueAtTime(n.gain.gain.value, now);
      n.gain.gain.linearRampToValueAtTime(0, end);
      n.source.stop(end);
    } catch {
      /* already stopped */
    }
  }

  /* ---------- block ---------- */

  async startBlock(args: AudioBlockStart): Promise<AudioBlockStarted> {
    const ctx = this.ctx;
    if (!ctx || !this.info || !this.clickBuffer || !this.noiseBuffer) throw new Error("audio not initialised: call init() first");
    if (this.active) throw new Error(`block ${this.active.segment} is still active: call stopBlock() first`);
    if (ctx.state !== "running") throw new Error(`AudioContext is ${ctx.state}`);
    const sr = ctx.sampleRate;
    const nowFrame = Math.floor(ctx.currentTime * sr);
    // Gaps are counted from here: the mic stream's start-up (the first quanta before the device delivers) is not a drop.
    this.streamGaps = 0;
    this.streamGapFrames = 0;
    if (args.ctxT0_frame <= nowFrame) throw new Error(`late: ctxT0_frame ${args.ctxT0_frame} is not after the current frame ${nowFrame}`);

    // Click schedule: the frames the shell gave, as context seconds on THIS context. Nothing else.
    const clicks = args.play_click ? scheduleClicks(ctx, this.clickBuffer, ctx.destination, args.beats) : { sources: [] as ClickSourceLike[], whens: [], late: [] };
    if (clicks.late.length > 0) {
      for (const s of clicks.sources) s.stop();
      throw new Error(`late: ${clicks.late.length} beat frames were already in the past (first k=${clicks.late[0].k})`);
    }

    // Masking noise through the whole block: the one `startOutput` started, or a new one faded in now.
    this.startOutput();

    const endFrame = args.ctxT0_frame + recordingFrames(this.cfg, args.spec, args.beats.length, sr);
    const assembler = new RecordingAssembler({
      segment: args.segment,
      attempt: args.attempt,
      sampleRate: sr,
      chunkFrames: this.cfg.audio.micChunkFrames,
      format: this.cfg.audio.micSampleFormat,
      channels: this.cfg.audio.micChannelCount,
      startFrame: args.ctxT0_frame,
      endFrame,
      onChunk: (chunk) => this.deliverChunk(chunk),
    });
    this.active = { segment: args.segment, attempt: args.attempt, assembler, endFrame, clickSources: clicks.sources };
    this.lastAssemblerStats = assembler.stats;

    const t = this.clock.nowMs();
    if (this.map) this.emit({ t, src: "audio", ev: "clock_audio", block: args.segment, attempt: args.attempt, d: this.map });
    if (args.play_click) {
      for (const b of args.beats) this.emit({ t, src: "audio", ev: "beat_scheduled", block: args.segment, attempt: args.attempt, d: b });
    }
    return {
      ctxT0_frame: args.ctxT0_frame,
      // The recorder trims the stream at this exact frame, so the first WAV sample is the block's T0 frame.
      wav_first_sample_ctx_frame: args.ctxT0_frame,
      sampleRate: sr,
      commanded_unit: args.play_click ? "ctx_frame" : null,
      beats: args.beats,
    };
  }

  /**
   * No `mic_chunk` event per chunk (about 2000 log lines a block for nothing): the PCM frame header and the
   * server's chunk index already carry `chunk_index` and `first_frame`, and the validator checks gaps there.
   */
  private deliverChunk(chunk: PcmChunk): void {
    for (const l of this.chunkListeners) l(chunk);
  }

  async stopBlock(): Promise<AudioBlockEnded> {
    const a = this.active;
    const ctx = this.ctx;
    if (!a || !ctx) {
      // No block (the start failed, or a cancel before T0): still stop a noise that `startOutput` began.
      this.fadeOutNoise();
      return { chunk_count: 0, total_frames: 0 };
    }
    // If the window has run out, give the last batches a moment to arrive (at most the record tail).
    if (Math.floor(ctx.currentTime * ctx.sampleRate) >= a.endFrame) {
      const deadline = this.clock.nowMs() + this.cfg.timing.recordTailMs;
      while (!a.assembler.done && this.clock.nowMs() < deadline) await new Promise<void>((r) => this.clock.setTimeout(r, 20));
    }
    a.assembler.finish();
    this.fadeOutNoise();
    // Cancel clicks that have not played (an early stop). Already-played one-shots ignore stop().
    for (const s of a.clickSources) {
      try {
        s.stop();
      } catch {
        /* already ended */
      }
    }
    this.active = null;
    return { chunk_count: a.assembler.stats.chunkCount, total_frames: a.assembler.stats.totalFrames };
  }

  micLevel(): MicLevel | null {
    return this.lastLevel;
  }

  onEvent(listener: EventSink): Unsubscribe {
    this.eventListeners.add(listener);
    return () => this.eventListeners.delete(listener);
  }

  onChunk(listener: (chunk: PcmChunk) => void): Unsubscribe {
    this.chunkListeners.add(listener);
    return () => this.chunkListeners.delete(listener);
  }

  stats(): AudioPortStats {
    const s = this.lastAssemblerStats;
    return {
      contextState: this.ctx?.state ?? "none",
      sampleRate: this.ctx?.sampleRate ?? null,
      streamGaps: this.streamGaps,
      streamGapFrames: this.streamGapFrames,
      blockGaps: s?.gapCount ?? 0,
      blockGapFrames: s?.gapFrames ?? 0,
      blockStartShortfallFrames: s?.startShortfallFrames ?? 0,
      chunkCount: s?.chunkCount ?? 0,
    };
  }

  status(): LinkStatus {
    const name = "audio";
    if (!this.ctx || !this.info || !this.mic) return { name, state: this.lastError ? "fail" : "warn", detail: this.lastError ?? "not initialised" };
    const st = this.stats();
    const s = this.mic.settings;
    const parts = [
      `mic "${this.mic.track.label}"`,
      `${st.sampleRate} Hz`,
      `echo/noise/agc ${s.echoCancellation}/${s.noiseSuppression}/${s.autoGainControl}`,
      `ctx ${st.contextState}`,
      `stream gaps ${st.streamGaps}`,
    ];
    if (this.lastError || st.contextState !== "running" || this.mic.track.readyState !== "live") {
      return { name, state: "fail", detail: [this.lastError ?? (this.mic.track.readyState !== "live" ? "mic track ended" : `context ${st.contextState}`), ...parts].join("; ") };
    }
    const warns: string[] = [];
    if (st.sampleRate !== this.cfg.audio.expectedSampleRateHz) warns.push(`rate ${st.sampleRate} differs from expected ${this.cfg.audio.expectedSampleRateHz}`);
    const inGroup = s.groupId;
    if (inGroup && this.outputGroupId && inGroup !== this.outputGroupId) warns.push("mic and headphones are on different devices (two clocks)");
    if (st.streamGaps > 0 || st.blockGaps > 0) warns.push(`dropped ${st.streamGaps} stream gaps (${st.streamGapFrames} frames)`);
    if (st.blockStartShortfallFrames > 0) warns.push(`last recording started ${st.blockStartShortfallFrames} frames late`);
    return { name, state: warns.length > 0 ? "warn" : "ok", detail: [...parts, ...warns].join("; ") };
  }

  /* ---------- teardown ---------- */

  private async teardown(): Promise<void> {
    if (this.mapTimer !== null) this.clock.clearTimeout(this.mapTimer);
    this.mapTimer = null;
    this.active?.assembler.finish();
    this.active = null;
    this.noise = null;
    try {
      this.mic?.stream.getTracks().forEach((t) => t.stop());
    } catch {
      /* ignore */
    }
    try {
      this.micSource?.disconnect();
      this.workletNode?.disconnect();
      if (this.workletNode) this.workletNode.port.onmessage = null;
    } catch {
      /* ignore */
    }
    if (this.workletUrl) URL.revokeObjectURL(this.workletUrl);
    this.workletUrl = null;
    const ctx = this.ctx;
    this.ctx = null;
    this.mic = null;
    this.micSource = null;
    this.workletNode = null;
    this.info = null;
    this.map = null;
    this.streamNext = null;
    if (ctx && ctx.state !== "closed") await ctx.close().catch(() => {});
  }

  dispose(): void {
    this.eventListeners.clear();
    this.chunkListeners.clear();
    void this.teardown();
  }
}
