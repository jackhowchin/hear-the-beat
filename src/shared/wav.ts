/**
 * WAV header and PCM encode, pure and browser safe. One implementation for the server's block writer, the
 * validator and the audio lane's dev page.
 *
 * The header is always the canonical 44 bytes (RIFF, fmt 16, data). `pcm_s16le` uses format tag 1 and
 * `pcm_f32le` uses tag 3 (IEEE float). The server writes a provisional header with `dataBytes` 0 when a block
 * starts and rewrites it with the real sizes LAST, so a file whose header says 0 data bytes but is longer than
 * the header was never finalized (`parseWavHeader` reports the declared size, the caller compares).
 */
import { BYTES_PER_SAMPLE, type PcmSampleFormat } from "./protocols/pcm";

export const WAV_HEADER_BYTES = 44;
const FORMAT_TAG: Record<PcmSampleFormat, number> = { pcm_s16le: 1, pcm_f32le: 3 };
const BITS: Record<PcmSampleFormat, number> = { pcm_s16le: 16, pcm_f32le: 32 };
const UINT32_MAX = 0xffffffff;

export interface WavFormat {
  sampleRate: number;
  channels: number;
  sampleFormat: PcmSampleFormat;
}

const putAscii = (v: DataView, offset: number, s: string): void => {
  for (let i = 0; i < s.length; i++) v.setUint8(offset + i, s.charCodeAt(i));
};
const getAscii = (v: DataView, offset: number, n: number): string => {
  let s = "";
  for (let i = 0; i < n; i++) s += String.fromCharCode(v.getUint8(offset + i));
  return s;
};

/** The 44 byte header for `dataBytes` of sample data. Throws `RangeError` when the sizes do not fit a WAV. */
export function buildWavHeader(fmt: WavFormat, dataBytes: number): Uint8Array {
  if (!Number.isInteger(fmt.sampleRate) || fmt.sampleRate < 1) throw new RangeError("sampleRate must be a positive integer");
  if (!Number.isInteger(fmt.channels) || fmt.channels < 1 || fmt.channels > 65535) throw new RangeError("bad channel count");
  if (!Number.isInteger(dataBytes) || dataBytes < 0 || dataBytes + 36 > UINT32_MAX) throw new RangeError("data size does not fit a WAV");
  const bytesPerSample = BYTES_PER_SAMPLE[fmt.sampleFormat];
  const blockAlign = fmt.channels * bytesPerSample;
  const out = new Uint8Array(WAV_HEADER_BYTES);
  const v = new DataView(out.buffer);
  putAscii(v, 0, "RIFF");
  v.setUint32(4, 36 + dataBytes, true);
  putAscii(v, 8, "WAVE");
  putAscii(v, 12, "fmt ");
  v.setUint32(16, 16, true);
  v.setUint16(20, FORMAT_TAG[fmt.sampleFormat], true);
  v.setUint16(22, fmt.channels, true);
  v.setUint32(24, fmt.sampleRate, true);
  v.setUint32(28, fmt.sampleRate * blockAlign, true);
  v.setUint16(32, blockAlign, true);
  v.setUint16(34, BITS[fmt.sampleFormat], true);
  putAscii(v, 36, "data");
  v.setUint32(40, dataBytes, true);
  return out;
}

/** A whole WAV file: header plus the given little endian sample bytes. */
export function encodeWav(fmt: WavFormat, payload: Uint8Array): Uint8Array {
  const blockAlign = fmt.channels * BYTES_PER_SAMPLE[fmt.sampleFormat];
  if (payload.byteLength % blockAlign !== 0) throw new RangeError("payload is not a whole number of frames");
  const out = new Uint8Array(WAV_HEADER_BYTES + payload.byteLength);
  out.set(buildWavHeader(fmt, payload.byteLength), 0);
  out.set(payload, WAV_HEADER_BYTES);
  return out;
}

export interface ParsedWav extends WavFormat {
  /** Byte offset of the first sample. */
  dataOffset: number;
  /** The size the header declares. 0 or 0xFFFFFFFF with more bytes following means the header was never finalized. */
  declaredDataBytes: number;
  bytesPerFrame: number;
}

/** Throws `RangeError` when the bytes are not a PCM or float WAV this rig writes. Reads at most the first chunks. */
export function parseWavHeader(bytes: Uint8Array): ParsedWav {
  if (bytes.byteLength < WAV_HEADER_BYTES) throw new RangeError("shorter than a WAV header");
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (getAscii(v, 0, 4) !== "RIFF" || getAscii(v, 8, 4) !== "WAVE") throw new RangeError("not a RIFF/WAVE file");
  let pos = 12;
  let fmt: WavFormat | null = null;
  while (pos + 8 <= bytes.byteLength) {
    const id = getAscii(v, pos, 4);
    const size = v.getUint32(pos + 4, true);
    if (id === "fmt ") {
      if (size < 16 || pos + 8 + 16 > bytes.byteLength) throw new RangeError("fmt chunk too short");
      const tag = v.getUint16(pos + 8, true);
      const bits = v.getUint16(pos + 22, true);
      const sampleFormat = (Object.keys(FORMAT_TAG) as PcmSampleFormat[]).find((f) => FORMAT_TAG[f] === tag && BITS[f] === bits);
      if (!sampleFormat) throw new RangeError(`unsupported WAV format tag ${tag} with ${bits} bits`);
      fmt = { sampleFormat, channels: v.getUint16(pos + 10, true), sampleRate: v.getUint32(pos + 12, true) };
    } else if (id === "data") {
      if (!fmt) throw new RangeError("data chunk before fmt chunk");
      return { ...fmt, dataOffset: pos + 8, declaredDataBytes: size, bytesPerFrame: fmt.channels * BYTES_PER_SAMPLE[fmt.sampleFormat] };
    }
    pos += 8 + size + (size % 2);
  }
  throw new RangeError("no data chunk");
}

/** Convert float samples in -1..1 to little endian signed 16 bit bytes (clipped, rounded). */
export function floatToPcmS16Bytes(samples: Float32Array): Uint8Array {
  const out = new Uint8Array(samples.length * 2);
  const v = new DataView(out.buffer);
  for (let i = 0; i < samples.length; i++) {
    const s = Math.max(-1, Math.min(1, samples[i]!));
    v.setInt16(i * 2, Math.round(s < 0 ? s * 0x8000 : s * 0x7fff), true);
  }
  return out;
}

/** Decode little endian sample bytes of one channel (or interleaved, first channel taken) to floats in -1..1. */
export function pcmBytesToFloat(bytes: Uint8Array, fmt: WavFormat): Float32Array {
  const bps = BYTES_PER_SAMPLE[fmt.sampleFormat];
  const stride = bps * fmt.channels;
  const frames = Math.floor(bytes.byteLength / stride);
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const out = new Float32Array(frames);
  for (let i = 0; i < frames; i++) {
    out[i] = fmt.sampleFormat === "pcm_s16le" ? v.getInt16(i * stride, true) / 0x8000 : v.getFloat32(i * stride, true);
  }
  return out;
}
