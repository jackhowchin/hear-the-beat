/**
 * Turns the worklet's raw sample batches into PCM chunks per `protocols/pcm.ts`. PURE (no Web Audio), so the
 * framing is unit tested.
 *
 * - The recording covers context frames [startFrame, endFrame): batches are trimmed at both ends, so the first
 *   sample of the WAV is exactly `startFrame` (the block's `ctxT0_frame`) whenever the batch that spans it
 *   arrived, and the length is exactly `expectedWavFrames`.
 * - Every chunk carries `chunk_index` (+1 each) and `first_frame` (the context frame of its first sample).
 * - A discontinuity in the input (frames lost between batches) is NEVER padded: the partial chunk is flushed
 *   short, the next chunk starts at its true frame, and the jump in `first_frame` is the gap the server records.
 *   Gaps and their size are counted here as well, for the operator's dropped-chunk counter.
 */
import { BYTES_PER_SAMPLE, type PcmChunk, type PcmSampleFormat } from "../../shared/protocols/pcm";
import type { Attempt, SegmentId } from "../../shared/ids";
import { ctxFrame } from "../../shared/time";

export interface AssemblerOptions {
  segment: SegmentId;
  attempt: Attempt;
  sampleRate: number;
  chunkFrames: number;
  format: PcmSampleFormat;
  channels: number;
  /** First frame of the recording (the block's `ctxT0_frame`). */
  startFrame: number;
  /** One past the last frame (`ctxT0_frame + expectedWavFrames`). */
  endFrame: number;
  onChunk: (chunk: PcmChunk) => void;
}

export interface AssemblerStats {
  chunkCount: number;
  totalFrames: number;
  /** Discontinuities seen in the input, and how many frames each one lost in total. */
  gapCount: number;
  gapFrames: number;
  /** Input frames dropped because a batch repeated frames already seen. */
  overlapFrames: number;
  /** Frame of the first recorded sample; null before any data. */
  firstFrame: number | null;
  /** How far the first recorded sample is after `startFrame` (0 when the window was captured from its first frame). */
  startShortfallFrames: number;
}

export function encodeSamples(samples: Float32Array, format: PcmSampleFormat): Uint8Array {
  const out = new Uint8Array(samples.length * BYTES_PER_SAMPLE[format]);
  const v = new DataView(out.buffer);
  if (format === "pcm_f32le") {
    for (let i = 0; i < samples.length; i++) v.setFloat32(i * 4, samples[i], true);
  } else {
    for (let i = 0; i < samples.length; i++) {
      const c = Math.max(-1, Math.min(1, samples[i]));
      v.setInt16(i * 2, Math.round(c < 0 ? c * 32768 : c * 32767), true);
    }
  }
  return out;
}

export class RecordingAssembler {
  private readonly o: AssemblerOptions;
  private readonly buf: Float32Array;
  private filled = 0;
  private bufFirstFrame = 0;
  /** Next input frame expected; null until the first sample is taken. */
  private nextIn: number | null = null;
  private nextChunkIndex = 0;
  private finished = false;
  readonly stats: AssemblerStats = { chunkCount: 0, totalFrames: 0, gapCount: 0, gapFrames: 0, overlapFrames: 0, firstFrame: null, startShortfallFrames: 0 };

  constructor(options: AssemblerOptions) {
    if (options.channels !== 1) throw new RangeError("only mono recording is supported");
    if (!(options.endFrame > options.startFrame)) throw new RangeError("endFrame must be after startFrame");
    this.o = options;
    this.buf = new Float32Array(options.chunkFrames);
  }

  get done(): boolean {
    return this.finished;
  }

  /** The frame after the last one taken so far (the recording is complete when this reaches `endFrame`). */
  get nextExpectedFrame(): number | null {
    return this.nextIn;
  }

  /** Give the assembler a batch of mono samples whose first sample is context frame `firstFrame`. */
  push(firstFrame: number, samples: Float32Array): void {
    if (this.finished) return;
    let f = firstFrame;
    let s = samples;
    if (f + s.length <= this.o.startFrame) return;
    if (f < this.o.startFrame) {
      s = s.subarray(this.o.startFrame - f);
      f = this.o.startFrame;
    }
    if (f >= this.o.endFrame) {
      this.finish();
      return;
    }
    let reachedEnd = false;
    if (f + s.length >= this.o.endFrame) {
      s = s.subarray(0, this.o.endFrame - f);
      reachedEnd = true;
    }
    if (this.nextIn === null) {
      this.stats.firstFrame = f;
      this.stats.startShortfallFrames = f - this.o.startFrame;
    } else if (f > this.nextIn) {
      this.flush();
      this.stats.gapCount += 1;
      this.stats.gapFrames += f - this.nextIn;
    } else if (f < this.nextIn) {
      const skip = this.nextIn - f;
      this.stats.overlapFrames += Math.min(skip, s.length);
      if (skip >= s.length) {
        if (reachedEnd) this.finish();
        return;
      }
      s = s.subarray(skip);
      f = this.nextIn;
    }
    let pos = 0;
    while (pos < s.length) {
      if (this.filled === 0) this.bufFirstFrame = f + pos;
      const take = Math.min(this.o.chunkFrames - this.filled, s.length - pos);
      this.buf.set(s.subarray(pos, pos + take), this.filled);
      this.filled += take;
      pos += take;
      if (this.filled === this.o.chunkFrames) this.flush();
    }
    this.nextIn = f + s.length;
    if (reachedEnd) this.finish();
  }

  /** Emit the partial chunk, if any. */
  flush(): void {
    if (this.filled === 0) return;
    const samples = this.buf.slice(0, this.filled);
    const chunk: PcmChunk = {
      header: {
        segment: this.o.segment,
        attempt: this.o.attempt,
        sample_format: this.o.format,
        chunk_index: this.nextChunkIndex++,
        frame_count: this.filled,
        first_frame: ctxFrame(this.bufFirstFrame),
        sample_rate: this.o.sampleRate,
        channels: this.o.channels,
      },
      payload: encodeSamples(samples, this.o.format),
    };
    this.stats.chunkCount += 1;
    this.stats.totalFrames += this.filled;
    this.filled = 0;
    this.o.onChunk(chunk);
  }

  /** Flush and refuse further input. */
  finish(): void {
    if (this.finished) return;
    this.flush();
    this.finished = true;
  }
}
