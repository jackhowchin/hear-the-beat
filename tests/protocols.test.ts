import { describe, expect, it } from "vitest";
import {
  BYTES_PER_SAMPLE,
  HAPTIC_CLIENT_KEYS,
  HAPTIC_SERVER_KEYS,
  LOGGER_CLIENT_KEYS,
  LOGGER_SERVER_KEYS,
  OPERATOR_CLIENT_KEYS,
  PCM_HEADER_BYTES,
  ctxFrame,
  decodePcmChunk,
  encodePcmChunk,
  isContiguous,
  parseAppStatusMsg,
  parseHapticClientMsg,
  parseHapticServerMsg,
  parseLoggerClientMsg,
  parseLoggerServerMsg,
  parseOperatorClientMsg,
  parseOperatorServerMsg,
  syncSample,
  type PcmChunk,
} from "../src/shared";
import {
  SAMPLE_AHAP,
  SAMPLE_APP_STATUS,
  SAMPLE_HAPTIC_CLIENT,
  SAMPLE_HAPTIC_SERVER,
  SAMPLE_LOGGER_CLIENT,
  SAMPLE_LOGGER_SERVER,
  SAMPLE_OPERATOR_CLIENT,
  SAMPLE_OPERATOR_SERVER,
} from "../src/shared/samples/protocols";

function roundTrip<T>(sample: T, parse: (x: unknown) => { ok: boolean; value?: unknown }) {
  const text = JSON.stringify(sample);
  const r = parse(text);
  expect(r.ok).toBe(true);
  expect(r.value).toEqual(JSON.parse(text));
}

describe("every protocol message has a sample that parses and round-trips", () => {
  it.each(Object.entries(SAMPLE_LOGGER_CLIENT))("logger client: %s", (type, m) => {
    expect(Object.keys(LOGGER_CLIENT_KEYS)).toContain(type);
    roundTrip(m, parseLoggerClientMsg);
  });
  it.each(Object.entries(SAMPLE_LOGGER_SERVER))("logger server: %s", (type, m) => {
    expect(Object.keys(LOGGER_SERVER_KEYS)).toContain(type);
    roundTrip(m, parseLoggerServerMsg);
  });
  it.each(Object.entries(SAMPLE_HAPTIC_CLIENT))("haptic client: %s", (type, m) => {
    expect(Object.keys(HAPTIC_CLIENT_KEYS)).toContain(type);
    roundTrip(m, parseHapticClientMsg);
  });
  it.each(Object.entries(SAMPLE_HAPTIC_SERVER))("haptic server: %s", (type, m) => {
    expect(Object.keys(HAPTIC_SERVER_KEYS)).toContain(type);
    roundTrip(m, parseHapticServerMsg);
  });
  it.each(Object.entries(SAMPLE_OPERATOR_CLIENT))("operator client: %s", (type, m) => {
    expect(Object.keys(OPERATOR_CLIENT_KEYS)).toContain(type);
    roundTrip(m, parseOperatorClientMsg);
  });
  it("operator status messages", () => {
    roundTrip(SAMPLE_APP_STATUS, parseAppStatusMsg);
    roundTrip(SAMPLE_OPERATOR_SERVER, parseOperatorServerMsg);
  });

  it("sample key tables list every key of every sample", () => {
    for (const [type, m] of Object.entries(SAMPLE_HAPTIC_CLIENT)) {
      const keys = (HAPTIC_CLIENT_KEYS as Record<string, readonly string[]>)[type]!;
      expect(Object.keys(m).filter((k) => k !== "type").sort(), type).toEqual([...keys].sort());
    }
    for (const [type, m] of Object.entries(SAMPLE_HAPTIC_SERVER)) {
      const keys = (HAPTIC_SERVER_KEYS as Record<string, readonly string[]>)[type]!;
      expect(Object.keys(m).filter((k) => k !== "type").sort(), type).toEqual([...keys].sort());
    }
  });

  it("rejects unknown types, missing fields and bad JSON", () => {
    expect(parseHapticClientMsg({ type: "teleport" }).ok).toBe(false);
    expect(parseHapticClientMsg({ type: "pattern_started", block: "B4" }).ok).toBe(false);
    expect(parseHapticServerMsg("{oops").ok).toBe(false);
    expect(parseLoggerClientMsg({ type: "events", run: "r1" }).ok).toBe(false);
    expect(parseLoggerClientMsg({ type: "constructor" }).ok).toBe(false);
    expect(parseOperatorClientMsg(null).ok).toBe(false);
  });

  it("keeps the AHAP sample inside Core Haptics' rules", () => {
    expect(SAMPLE_AHAP.Version).toBe(1);
    for (const e of SAMPLE_AHAP.Pattern) {
      expect(e.Event.Time).toBeGreaterThanOrEqual(0);
      expect(e.Event.EventParameters.every((p) => p.ParameterValue >= 0 && p.ParameterValue <= 1)).toBe(true);
    }
  });
});

describe("clock sync maths", () => {
  it("recovers a known offset with a symmetric path", () => {
    // client = master + 1000, one-way delay 5 ms each way, 1 ms processing on the phone
    const t0 = 100;
    const t1 = t0 + 5 + 1000;
    const t2 = t1 + 1;
    const t3 = t0 + 5 + 1 + 5;
    const s = syncSample(t0, t1, t2, t3);
    expect(s.offset_ms).toBeCloseTo(1000, 9);
    expect(s.rtt_ms).toBeCloseTo(10, 9);
  });
});

describe("binary PCM framing", () => {
  const mk = (index: number, first: number, frames = 4): PcmChunk => ({
    header: { segment: "B4", attempt: 2, sample_format: "pcm_s16le", chunk_index: index, frame_count: frames, first_frame: ctxFrame(first), sample_rate: 48_000, channels: 1 },
    payload: Uint8Array.from({ length: frames * BYTES_PER_SAMPLE.pcm_s16le }, (_, i) => i + 1),
  });

  it("round-trips header and payload", () => {
    const c = mk(7, 576_000);
    const bytes = encodePcmChunk(c);
    expect(bytes.byteLength).toBe(PCM_HEADER_BYTES + 8);
    const back = decodePcmChunk(bytes);
    expect(back.header).toEqual(c.header);
    expect(Array.from(back.payload)).toEqual(Array.from(c.payload));
  });

  it("carries frame counters above 2^32", () => {
    const big = 2 ** 40 + 5;
    expect(decodePcmChunk(encodePcmChunk(mk(0, big))).header.first_frame).toBe(big);
  });

  it("round-trips float32 and the practice segments", () => {
    const c: PcmChunk = { header: { ...mk(0, 0).header, segment: "PR2", sample_format: "pcm_f32le" }, payload: new Uint8Array(16) };
    expect(decodePcmChunk(encodePcmChunk(c)).header).toEqual(c.header);
  });

  it("rejects malformed frames", () => {
    const good = encodePcmChunk(mk(1, 0));
    expect(() => decodePcmChunk(good.slice(0, 10))).toThrow();
    const badMagic = good.slice();
    badMagic[0] = 0;
    expect(() => decodePcmChunk(badMagic)).toThrow(/magic/);
    const badSegment = good.slice();
    badSegment[5] = 99;
    expect(() => decodePcmChunk(badSegment)).toThrow(/segment/);
    expect(() => decodePcmChunk(good.slice(0, good.length - 1))).toThrow(/payload/);
    expect(() => encodePcmChunk({ header: mk(0, 0).header, payload: new Uint8Array(3) })).toThrow();
  });

  it("detects a dropped chunk by index or by frame counter", () => {
    const a = mk(0, 0).header;
    expect(isContiguous(a, mk(1, 4).header)).toBe(true);
    expect(isContiguous(a, mk(2, 8).header)).toBe(false);
    expect(isContiguous(a, mk(1, 5).header)).toBe(false);
  });
});
