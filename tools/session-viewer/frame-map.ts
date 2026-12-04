/**
 * Maps between sample positions in the WAV and AudioContext frames, using the server's chunk index. The WAV is never
 * padded over a lost chunk, so after a gap the WAV index lags the context frame by the frames lost. The viewer's time
 * axis is context time, so a gap does not shift the beat grid against the claps.
 */
export interface IndexChunk {
  first_frame: number;
  frame_count: number;
}

interface Piece {
  wavStart: number;
  ctxStart: number;
  length: number;
}

export class FrameMap {
  private readonly pieces: Piece[] = [];
  readonly totalFrames: number;

  /** `chunks` in recorded order. With none, `fallbackFirstFrame` and `fallbackLength` give a single piece. */
  constructor(chunks: readonly IndexChunk[], fallbackFirstFrame = 0, fallbackLength = 0) {
    let wav = 0;
    for (const ch of chunks) {
      const last = this.pieces[this.pieces.length - 1];
      if (last && last.ctxStart + last.length === ch.first_frame) last.length += ch.frame_count;
      else this.pieces.push({ wavStart: wav, ctxStart: ch.first_frame, length: ch.frame_count });
      wav += ch.frame_count;
    }
    if (this.pieces.length === 0 && fallbackLength > 0) {
      this.pieces.push({ wavStart: 0, ctxStart: fallbackFirstFrame, length: fallbackLength });
      wav = fallbackLength;
    }
    this.totalFrames = wav;
  }

  get firstCtxFrame(): number {
    return this.pieces[0]?.ctxStart ?? 0;
  }

  get lastCtxFrame(): number {
    const p = this.pieces[this.pieces.length - 1];
    return p ? p.ctxStart + p.length : 0;
  }

  /** Gaps as (context frame where the gap starts, frames lost). */
  gaps(): { atCtxFrame: number; lostFrames: number }[] {
    const out: { atCtxFrame: number; lostFrames: number }[] = [];
    for (let i = 1; i < this.pieces.length; i++) {
      const prev = this.pieces[i - 1]!;
      const end = prev.ctxStart + prev.length;
      out.push({ atCtxFrame: end, lostFrames: this.pieces[i]!.ctxStart - end });
    }
    return out;
  }

  /** Context frame of WAV sample `index` (fractions allowed). */
  wavToCtx(index: number): number {
    const p = this.pieceForWav(index);
    return p ? p.ctxStart + (index - p.wavStart) : NaN;
  }

  /** WAV sample index of a context frame, or null when that frame fell in a gap or outside the recording. */
  ctxToWav(frame: number): number | null {
    for (const p of this.pieces) {
      if (frame >= p.ctxStart && frame <= p.ctxStart + p.length) return p.wavStart + (frame - p.ctxStart);
    }
    return null;
  }

  /** The nearest WAV index for a context frame, clamped to the recording (used for window edges). */
  ctxToWavClamped(frame: number): number {
    const exact = this.ctxToWav(frame);
    if (exact !== null) return exact;
    if (this.pieces.length === 0) return 0;
    if (frame < this.firstCtxFrame) return 0;
    if (frame > this.lastCtxFrame) return this.totalFrames;
    for (let i = 1; i < this.pieces.length; i++) {
      const p = this.pieces[i]!;
      if (frame < p.ctxStart) return p.wavStart;
    }
    return this.totalFrames;
  }

  private pieceForWav(index: number): Piece | null {
    for (let i = this.pieces.length - 1; i >= 0; i--) {
      if (index >= this.pieces[i]!.wavStart) return this.pieces[i]!;
    }
    return this.pieces[0] ?? null;
  }
}
