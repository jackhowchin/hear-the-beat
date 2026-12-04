/** Reading a mic WAV and its min/max envelope, one entry per pixel column. Pure except `readWavFile`. */
import { promises as fsp } from "node:fs";
import { parseWavHeader, pcmBytesToFloat } from "../../src/shared/wav";

export interface Envelope {
  /** One value per column. NaN where the column has no samples (outside the recording). */
  min: Float32Array;
  max: Float32Array;
}

/**
 * Min and max of `samples[startIndex, endIndex)` split into `cols` equal columns. A column that would hold less than
 * one sample still reads the sample it falls on, so zooming in far enough shows the real samples. Indexes outside
 * the recording give NaN columns, never zero.
 */
export function minMaxEnvelope(samples: Float32Array, startIndex: number, endIndex: number, cols: number): Envelope {
  const min = new Float32Array(cols).fill(NaN);
  const max = new Float32Array(cols).fill(NaN);
  const span = endIndex - startIndex;
  if (cols <= 0 || !(span > 0)) return { min, max };
  for (let c = 0; c < cols; c++) {
    const lo = Math.floor(startIndex + (c * span) / cols);
    const hi = Math.max(lo + 1, Math.ceil(startIndex + ((c + 1) * span) / cols));
    const a = Math.max(0, lo);
    const b = Math.min(samples.length, hi);
    if (b <= a) continue;
    let mn = samples[a]!;
    let mx = mn;
    for (let i = a + 1; i < b; i++) {
      const v = samples[i]!;
      if (v < mn) mn = v;
      else if (v > mx) mx = v;
    }
    min[c] = mn;
    max[c] = mx;
  }
  return { min, max };
}

/** Largest absolute sample value. */
export function peakAbs(samples: Float32Array): number {
  let p = 0;
  for (let i = 0; i < samples.length; i++) {
    const v = Math.abs(samples[i]!);
    if (v > p) p = v;
  }
  return p;
}

export interface WavSamples {
  samples: Float32Array;
  sampleRate: number;
}

/** Decodes the WAV bytes (first channel). The data length is what the file holds, capped by the header when it is set. */
export function decodeWav(bytes: Uint8Array): WavSamples {
  const head = parseWavHeader(bytes);
  const available = bytes.byteLength - head.dataOffset;
  const declared = head.declaredDataBytes;
  const n = declared > 0 && declared < 0xffffffff ? Math.min(declared, available) : available;
  const payload = bytes.subarray(head.dataOffset, head.dataOffset + n);
  return { samples: pcmBytesToFloat(payload, head), sampleRate: head.sampleRate };
}

/** Read-only. */
export async function readWavFile(file: string): Promise<WavSamples> {
  return decodeWav(await fsp.readFile(file));
}
