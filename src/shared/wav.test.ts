import { describe, expect, it } from "vitest";
import { buildWavHeader, encodeWav, floatToPcmS16Bytes, parseWavHeader, pcmBytesToFloat, WAV_HEADER_BYTES } from "./wav";

const FMT = { sampleRate: 48_000, channels: 1, sampleFormat: "pcm_s16le" } as const;

describe("wav", () => {
  it("builds the canonical 44 byte header", () => {
    const h = buildWavHeader(FMT, 96_000);
    expect(h.byteLength).toBe(WAV_HEADER_BYTES);
    const v = new DataView(h.buffer);
    expect(new TextDecoder().decode(h.slice(0, 4))).toBe("RIFF");
    expect(v.getUint32(4, true)).toBe(36 + 96_000);
    expect(v.getUint16(20, true)).toBe(1);
    expect(v.getUint32(24, true)).toBe(48_000);
    expect(v.getUint32(28, true)).toBe(96_000);
    expect(v.getUint16(32, true)).toBe(2);
    expect(v.getUint16(34, true)).toBe(16);
    expect(v.getUint32(40, true)).toBe(96_000);
  });

  it("round-trips through parseWavHeader for both sample formats", () => {
    for (const sampleFormat of ["pcm_s16le", "pcm_f32le"] as const) {
      const fmt = { sampleRate: 44_100, channels: 1, sampleFormat };
      const bps = sampleFormat === "pcm_s16le" ? 2 : 4;
      const wav = encodeWav(fmt, new Uint8Array(10 * bps));
      const p = parseWavHeader(wav);
      expect(p).toMatchObject({ ...fmt, dataOffset: 44, declaredDataBytes: 10 * bps, bytesPerFrame: bps });
    }
  });

  it("uses tag 3 for float", () => {
    const v = new DataView(buildWavHeader({ ...FMT, sampleFormat: "pcm_f32le" }, 0).buffer);
    expect(v.getUint16(20, true)).toBe(3);
    expect(v.getUint16(34, true)).toBe(32);
  });

  it("skips an extra chunk before data", () => {
    const base = encodeWav(FMT, new Uint8Array(4));
    const extra = new Uint8Array(8 + 4);
    extra.set(new TextEncoder().encode("LIST"), 0);
    new DataView(extra.buffer).setUint32(4, 4, true);
    const withExtra = new Uint8Array(base.length + extra.length);
    withExtra.set(base.slice(0, 36), 0);
    withExtra.set(extra, 36);
    withExtra.set(base.slice(36), 36 + extra.length);
    expect(parseWavHeader(withExtra).dataOffset).toBe(44 + extra.length);
  });

  it("rejects bad input loudly", () => {
    expect(() => parseWavHeader(new Uint8Array(10))).toThrow(RangeError);
    expect(() => parseWavHeader(new Uint8Array(60))).toThrow(/RIFF/);
    expect(() => encodeWav(FMT, new Uint8Array(3))).toThrow(/whole number of frames/);
    expect(() => buildWavHeader({ ...FMT, sampleRate: 0 }, 0)).toThrow(RangeError);
    expect(() => buildWavHeader(FMT, 2 ** 32)).toThrow(RangeError);
  });

  it("converts floats to s16 and back with clipping", () => {
    const bytes = floatToPcmS16Bytes(new Float32Array([0, 1, -1, 2, -2, 0.5]));
    const v = new DataView(bytes.buffer);
    expect([0, 1, 2, 3, 4, 5].map((i) => v.getInt16(i * 2, true))).toEqual([0, 32767, -32768, 32767, -32768, 16384]);
    const back = pcmBytesToFloat(bytes, FMT);
    expect(back[1]).toBeCloseTo(1, 3);
    expect(back[5]).toBeCloseTo(0.5, 3);
  });
});
