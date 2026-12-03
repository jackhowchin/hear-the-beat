/**
 * Binary PCM chunk framing: one WebSocket BINARY frame per mic chunk, little endian.
 *
 *   offset size field
 *    0     4   magic          0x314d4350 (bytes 'P','C','M','1')
 *    4     1   version        2 (matches `network.protocolVersion` at the time of writing)
 *    5     1   segment        1..5 = B1..B5, 6..7 = PR1, PR2, 8..9 = CO_aud, CO_hap, 10 = CAL (`SEGMENT_NUMBERS`)
 *    6     1   attempt        1..255 (wire limit; the contract allows any integer of 1 or more)
 *    7     1   sample_format  1 = pcm_s16le, 2 = pcm_f32le
 *    8     4   chunk_index    0-based, +1 per chunk within one (segment, attempt)
 *   12     4   frame_count    samples per channel in this chunk
 *   16     8   first_frame    AudioContext frame of the chunk's first sample (uint64)
 *   24     4   sample_rate    actual context rate in Hz
 *   28     1   channels       1 (mono)
 *   29     3   reserved       zero
 *   32     ..  payload        frame_count * channels * bytesPerSample bytes
 *
 * The run is bound to the socket by `log_hello`, so it is not repeated here. Continuity rule: chunk n+1 has
 * `chunk_index + 1` and `first_frame` equal to the previous `first_frame + frame_count`. A violation is a
 * dropped chunk and the server records it as a gap (the WAV is never padded silently).
 */
import { SEGMENT_NUMBERS, segmentFromNumber, type Attempt, type SegmentId } from "../ids";
import type { CtxFrame } from "../time";

export const PCM_MAGIC = 0x314d4350;
export const PCM_FRAME_VERSION = 2;
export const PCM_HEADER_BYTES = 32;

export type PcmSampleFormat = "pcm_s16le" | "pcm_f32le";
const FORMAT_CODES: Record<PcmSampleFormat, number> = { pcm_s16le: 1, pcm_f32le: 2 };
export const BYTES_PER_SAMPLE: Record<PcmSampleFormat, number> = { pcm_s16le: 2, pcm_f32le: 4 };

export interface PcmChunkHeader {
  segment: SegmentId;
  attempt: Attempt;
  sample_format: PcmSampleFormat;
  chunk_index: number;
  frame_count: number;
  first_frame: CtxFrame;
  sample_rate: number;
  channels: number;
}

export interface PcmChunk {
  header: PcmChunkHeader;
  /** Raw sample bytes, `frame_count * channels * BYTES_PER_SAMPLE`. */
  payload: Uint8Array;
}

export function encodePcmChunk(chunk: PcmChunk): Uint8Array {
  const h = chunk.header;
  const expected = h.frame_count * h.channels * BYTES_PER_SAMPLE[h.sample_format];
  if (chunk.payload.byteLength !== expected) {
    throw new RangeError(`payload is ${chunk.payload.byteLength} bytes, header says ${expected}`);
  }
  if (!Number.isSafeInteger(h.first_frame) || h.first_frame < 0) throw new RangeError("first_frame must be a safe non-negative integer");
  if (!Number.isInteger(h.attempt) || h.attempt < 1 || h.attempt > 255) throw new RangeError("attempt must be 1..255");
  const out = new Uint8Array(PCM_HEADER_BYTES + chunk.payload.byteLength);
  const v = new DataView(out.buffer);
  v.setUint32(0, PCM_MAGIC, true);
  v.setUint8(4, PCM_FRAME_VERSION);
  v.setUint8(5, SEGMENT_NUMBERS[h.segment]);
  v.setUint8(6, h.attempt);
  v.setUint8(7, FORMAT_CODES[h.sample_format]);
  v.setUint32(8, h.chunk_index, true);
  v.setUint32(12, h.frame_count, true);
  v.setBigUint64(16, BigInt(h.first_frame), true);
  v.setUint32(24, h.sample_rate, true);
  v.setUint8(28, h.channels);
  out.set(chunk.payload, PCM_HEADER_BYTES);
  return out;
}

/** Throws `RangeError` on a malformed frame (wrong magic, version, length or enum). */
export function decodePcmChunk(bytes: Uint8Array): PcmChunk {
  if (bytes.byteLength < PCM_HEADER_BYTES) throw new RangeError("frame shorter than the 32 byte header");
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (v.getUint32(0, true) !== PCM_MAGIC) throw new RangeError("bad magic");
  if (v.getUint8(4) !== PCM_FRAME_VERSION) throw new RangeError(`unsupported frame version ${v.getUint8(4)}`);
  const segment = segmentFromNumber(v.getUint8(5));
  if (!segment) throw new RangeError(`unknown segment number ${v.getUint8(5)}`);
  const formatCode = v.getUint8(7);
  const sample_format = (Object.keys(FORMAT_CODES) as PcmSampleFormat[]).find((f) => FORMAT_CODES[f] === formatCode);
  if (!sample_format) throw new RangeError(`unknown sample format ${formatCode}`);
  const first = v.getBigUint64(16, true);
  if (first > BigInt(Number.MAX_SAFE_INTEGER)) throw new RangeError("first_frame exceeds 2^53");
  const header: PcmChunkHeader = {
    segment,
    attempt: v.getUint8(6),
    sample_format,
    chunk_index: v.getUint32(8, true),
    frame_count: v.getUint32(12, true),
    first_frame: Number(first) as CtxFrame,
    sample_rate: v.getUint32(24, true),
    channels: v.getUint8(28),
  };
  const expected = header.frame_count * header.channels * BYTES_PER_SAMPLE[sample_format];
  if (bytes.byteLength - PCM_HEADER_BYTES !== expected) {
    throw new RangeError(`payload is ${bytes.byteLength - PCM_HEADER_BYTES} bytes, header says ${expected}`);
  }
  return { header, payload: bytes.slice(PCM_HEADER_BYTES) };
}

/** True when `next` directly follows `prev` (no dropped chunk). */
export function isContiguous(prev: PcmChunkHeader, next: PcmChunkHeader): boolean {
  return next.chunk_index === prev.chunk_index + 1 && next.first_frame === prev.first_frame + prev.frame_count;
}
