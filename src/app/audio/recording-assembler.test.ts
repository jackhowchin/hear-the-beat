import { describe, expect, it } from "vitest";
import { decodePcmChunk, encodePcmChunk, isContiguous, type PcmChunk } from "../../shared/protocols/pcm";
import { RecordingAssembler } from "./recording-assembler";
import { decodePcmPayload } from "./wav-encode";

const SR = 48000;

/** A ramp whose value encodes its own frame number, so trimming and ordering errors are visible. */
function ramp(first: number, n: number): Float32Array {
  const x = new Float32Array(n);
  for (let i = 0; i < n; i++) x[i] = ((first + i) % 20000) / 20000;
  return x;
}

function make(opts: { start?: number; end?: number; chunk?: number; format?: "pcm_s16le" | "pcm_f32le" } = {}) {
  const chunks: PcmChunk[] = [];
  const a = new RecordingAssembler({
    segment: "CAL",
    attempt: 2,
    sampleRate: SR,
    chunkFrames: opts.chunk ?? 4096,
    format: opts.format ?? "pcm_f32le",
    channels: 1,
    startFrame: opts.start ?? 10_000,
    endFrame: opts.end ?? 10_000 + 48_000,
    onChunk: (c) => chunks.push(c),
  });
  return { a, chunks };
}

function feed(a: RecordingAssembler, from: number, to: number, batch = 1024): void {
  for (let f = from; f < to; f += batch) a.push(f, ramp(f, Math.min(batch, to - f)));
}

describe("RecordingAssembler framing", () => {
  it("anchors the first sample exactly at startFrame even when a batch spans it", () => {
    const { a, chunks } = make({ start: 10_500 });
    feed(a, 9_216, 60_000); // batches of 1024 starting before 10_500
    expect(chunks[0].header.first_frame).toBe(10_500);
    const first = decodePcmPayload(chunks[0].payload, "pcm_f32le");
    expect(first[0]).toBeCloseTo((10_500 % 20000) / 20000, 6);
    expect(a.stats.startShortfallFrames).toBe(0);
  });

  it("produces contiguous chunks with index +1 and total length exactly endFrame minus startFrame", () => {
    const { a, chunks } = make();
    feed(a, 8_192, 80_000);
    expect(a.done).toBe(true);
    expect(chunks.length).toBeGreaterThan(10);
    for (let i = 1; i < chunks.length; i++) expect(isContiguous(chunks[i - 1].header, chunks[i].header)).toBe(true);
    expect(chunks.reduce((s, c) => s + c.header.frame_count, 0)).toBe(48_000);
    expect(a.stats.totalFrames).toBe(48_000);
    expect(chunks[0].header.chunk_index).toBe(0);
    expect(chunks.every((c) => c.header.attempt === 2 && c.header.segment === "CAL" && c.header.sample_rate === SR)).toBe(true);
    const last = chunks[chunks.length - 1].header;
    expect(last.first_frame + last.frame_count).toBe(10_000 + 48_000);
  });

  it("full chunks are exactly chunkFrames; only the last may be shorter", () => {
    const { a, chunks } = make({ chunk: 4096 });
    feed(a, 10_000, 58_000);
    chunks.slice(0, -1).forEach((c) => expect(c.header.frame_count).toBe(4096));
  });

  it("round trips through the wire frame and the payload keeps the samples", () => {
    for (const format of ["pcm_f32le", "pcm_s16le"] as const) {
      const { a, chunks } = make({ format });
      feed(a, 10_000, 20_000);
      a.finish();
      const wire = decodePcmChunk(encodePcmChunk(chunks[1]));
      expect(wire.header).toEqual(chunks[1].header);
      const x = decodePcmPayload(wire.payload, format);
      const f0 = wire.header.first_frame;
      expect(x[7]).toBeCloseTo(((f0 + 7) % 20000) / 20000, format === "pcm_f32le" ? 6 : 3);
    }
  });

  it("never pads a gap: the short chunk, the jump in first_frame and the counters show it", () => {
    const { a, chunks } = make({ chunk: 4096 });
    feed(a, 10_000, 15_000);
    feed(a, 16_000, 30_000); // 1000 frames lost
    const i = chunks.findIndex((c, k) => k > 0 && !isContiguous(chunks[k - 1].header, c.header));
    expect(i).toBeGreaterThan(0);
    expect(chunks[i].header.first_frame - (chunks[i - 1].header.first_frame + chunks[i - 1].header.frame_count)).toBe(1000);
    expect(chunks[i - 1].header.frame_count).toBeLessThan(4096);
    expect(a.stats.gapCount).toBe(1);
    expect(a.stats.gapFrames).toBe(1000);
    expect(chunks[i].header.chunk_index).toBe(chunks[i - 1].header.chunk_index + 1);
  });

  it("drops repeated frames instead of duplicating them", () => {
    const { a, chunks } = make();
    feed(a, 10_000, 14_000);
    a.push(13_000, ramp(13_000, 2000)); // 1000 repeated, 1000 new
    a.finish();
    expect(a.stats.overlapFrames).toBe(1000);
    for (let k = 1; k < chunks.length; k++) expect(isContiguous(chunks[k - 1].header, chunks[k].header)).toBe(true);
    expect(a.stats.totalFrames).toBe(5000);
  });

  it("records a late start as a shortfall instead of pretending", () => {
    const { a } = make({ start: 10_000 });
    feed(a, 12_000, 20_000);
    expect(a.stats.firstFrame).toBe(12_000);
    expect(a.stats.startShortfallFrames).toBe(2_000);
  });

  it("ignores everything before the window and after the end", () => {
    const { a, chunks } = make({ start: 50_000, end: 50_100, chunk: 4096 });
    feed(a, 0, 49_000);
    expect(chunks).toHaveLength(0);
    feed(a, 49_000, 52_000);
    expect(chunks).toHaveLength(1);
    expect(chunks[0].header.frame_count).toBe(100);
    a.push(60_000, ramp(60_000, 128));
    expect(chunks).toHaveLength(1);
  });

  it("clips s16 at full scale and rejects a bad window", () => {
    const { a, chunks } = make({ format: "pcm_s16le", start: 0, end: 4, chunk: 4 });
    a.push(0, Float32Array.from([2, -2, 0.5, 0]));
    const x = new Int16Array(chunks[0].payload.buffer, chunks[0].payload.byteOffset, 4);
    expect(Array.from(x)).toEqual([32767, -32768, 16384, 0]);
    expect(() => new RecordingAssembler({ segment: "B1", attempt: 1, sampleRate: SR, chunkFrames: 4, format: "pcm_f32le", channels: 1, startFrame: 5, endFrame: 5, onChunk: () => {} })).toThrow(RangeError);
  });
});
