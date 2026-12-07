import { describe, expect, it } from "vitest";
import {
  CALIBRATION_ID,
  CUE_ONLY_IDS,
  DEFAULT_CONFIG,
  FORMS_CSV_COLUMNS,
  FORM_ITEMS,
  NEW_RATING_ITEMS,
  FORM_OPTIONAL_ITEMS,
  SEGMENT_NUMBERS,
  blockFileNames,
  blocksForOrderGroup,
  buildAhapPattern,
  buildBeatSchedule,
  calibrationSpec,
  createConfig,
  ctxFrame,
  cueOnlySpec,
  decodePcmChunk,
  encodePcmChunk,
  expectedWavFrames,
  hubRoute,
  isSegmentId,
  masterMs,
  missingFormItems,
  nextPreAdvanceMs,
  parseHubToAppMsg,
  parseLoggerServerMsg,
  patternTimeMs,
  roleOfFirstMessage,
  segmentFromNumber,
  type CalibrationRun,
  type HapticClientMsg,
  type HapticServerMsg,
  type LoggerClientMsg,
} from "../src/shared";
import { HAPTIC_CLIENT_KEYS, HAPTIC_SERVER_KEYS } from "../src/shared/protocols/haptic";
import { LOGGER_CLIENT_KEYS } from "../src/shared/protocols/logger";
import { SAMPLE_HUB_TO_APP, SAMPLE_LOGGER_SERVER } from "../src/shared/samples/protocols";

describe("cue-only and calibration segments", () => {
  it("have ids, PCM numbers 8 to 10 and file stems", () => {
    expect(CUE_ONLY_IDS).toEqual(["CO_aud", "CO_hap"]);
    expect([SEGMENT_NUMBERS.CO_aud, SEGMENT_NUMBERS.CO_hap, SEGMENT_NUMBERS[CALIBRATION_ID]]).toEqual([8, 9, 10]);
    expect(segmentFromNumber(10)).toBe("CAL");
    expect(isSegmentId("CO_hap")).toBe(true);
    expect(isSegmentId("CAL")).toBe(true);
    expect(isSegmentId("CO_xxx")).toBe(false);
    expect(new Set(Object.values(SEGMENT_NUMBERS)).size).toBe(Object.keys(SEGMENT_NUMBERS).length);
    expect(blockFileNames(cueOnlySpec("hap"), 1)).toEqual({ meta: "CO_hap.json", beats: "CO_hap_beats.csv", wav: "CO_hap.wav" });
    expect(blockFileNames(calibrationSpec(), 2)).toEqual({ meta: "CAL_a2.json", beats: "CAL_a2_beats.csv", wav: "CAL_a2.wav" });
  });
  it("describe what they contain; calibration can express both cues", () => {
    expect(cueOnlySpec("aud")).toMatchObject({ id: "CO_aud", kind: "cue_only", modality: "aud", hasCue: true, hasClaps: false, hasGame: false });
    expect(calibrationSpec()).toMatchObject({ id: "CAL", kind: "calibration", modality: "both", hasCue: true, hasClaps: false });
  });
  it("round-trip through the PCM header", () => {
    for (const segment of ["CO_aud", "CO_hap", "CAL"] as const) {
      const header = { segment, attempt: 1, sample_format: "pcm_s16le" as const, chunk_index: 0, frame_count: 2, first_frame: ctxFrame(10), sample_rate: 48_000, channels: 1 };
      expect(decodePcmChunk(encodePcmChunk({ header, payload: new Uint8Array(4) })).header).toEqual(header);
    }
  });
  it("the protocol version was bumped", () => {
    expect(DEFAULT_CONFIG.network.protocolVersion).toBe(2);
  });
});

describe("attempts and redo", () => {
  it("session_opened carries segments_seen and attempt_exists is a log_error code", () => {
    const opened = SAMPLE_LOGGER_SERVER.session_opened;
    expect(opened.segments_seen.length).toBeGreaterThan(0);
    expect(parseLoggerServerMsg(opened).ok).toBe(true);
    const { segments_seen: _drop, ...without } = opened;
    expect(parseLoggerServerMsg(without).ok).toBe(false);
    expect(SAMPLE_LOGGER_SERVER.log_error.code).toBe("attempt_exists");
  });
});

describe("pre-advance bookkeeping", () => {
  const run = (applied: number, residual: number): Pick<CalibrationRun, "pre_advance_applied_ms" | "haptic_minus_click_median_ms"> => ({
    pre_advance_applied_ms: applied,
    haptic_minus_click_median_ms: residual,
  });
  it("adds the residual to what was applied, so a recalibration does not double count", () => {
    expect(nextPreAdvanceMs(run(0, 38))).toBe(38); // first run: haptic 38 ms late
    expect(nextPreAdvanceMs(run(38, 1.5))).toBe(39.5); // applied 38, still 1.5 late
    expect(nextPreAdvanceMs(run(38, -2))).toBe(36); // overshot by 2 ms
    expect(nextPreAdvanceMs(run(38, 0))).toBe(38); // converged: stays put
  });
});

describe("hub routing", () => {
  it("fixes a connection's role from its first message", () => {
    expect(roleOfFirstMessage("hello")).toBe("phone");
    expect(roleOfFirstMessage("open_session")).toBe("app");
    expect(roleOfFirstMessage("log_hello")).toBe("app");
    expect(roleOfFirstMessage("operator_hello")).toBe("operator");
    expect(roleOfFirstMessage("events")).toBeNull();
  });
  it("relays every phone frame to the app and every haptic server frame to the phone, by sender role", () => {
    for (const type of Object.keys(HAPTIC_CLIENT_KEYS)) expect(hubRoute("phone", type), type).toEqual(["app"]);
    for (const type of Object.keys(HAPTIC_SERVER_KEYS)) expect(hubRoute("app", type), type).toEqual(["phone"]);
    expect(hubRoute("phone", "sync_ping")).toEqual(["app"]);
    expect(hubRoute("app", "sync_ping")).toEqual(["phone"]);
  });
  it("consumes logger and status messages, relays operator commands, drops the rest", () => {
    for (const type of Object.keys(LOGGER_CLIENT_KEYS)) expect(hubRoute("app", type), type).toEqual(["hub"]);
    expect(hubRoute("app", "app_status")).toEqual(["hub"]);
    expect(hubRoute("operator", "operator_cmd")).toEqual(["app"]);
    expect(hubRoute("operator", "operator_hello")).toEqual(["hub"]);
    expect(hubRoute("operator", "events")).toEqual([]);
    expect(hubRoute("phone", "events")).toEqual([]);
    expect(hubRoute("app", "teleport")).toEqual([]);
    expect(hubRoute("operator", "constructor")).toEqual([]);
  });
  it("types a phone frame sent by the app (and the reverse) as a compile error, and phone_link parses", () => {
    const toPhone: HapticServerMsg = { type: "stop_pattern", block: "B4", attempt: 1 };
    const fromPhone: HapticClientMsg = { type: "heartbeat", n: 0, t_client_ms: 1, armed: true, engine_running: true };
    const logger: LoggerClientMsg = { type: "log_ping", run: "r1" as never, t_master_ms: masterMs(1) };
    expect([toPhone.type, fromPhone.type, logger.type]).toHaveLength(3);
    expect(parseHubToAppMsg(JSON.stringify(SAMPLE_HUB_TO_APP)).ok).toBe(true);
    expect(parseHubToAppMsg({ type: "phone_link" }).ok).toBe(false);
  });
});

describe("AHAP builder", () => {
  const rows = buildBeatSchedule(DEFAULT_CONFIG, { T0_master_ms: masterMs(0), ctxT0_frame: ctxFrame(0), sampleRate: 48_000 }, "pattern_ms");
  const ahap = buildAhapPattern(DEFAULT_CONFIG, rows);
  it("has one event per row, beat 0 at Time 0, and never a Metadata key", () => {
    expect(ahap.Version).toBe(1);
    expect(ahap.Pattern).toHaveLength(rows.length);
    expect(rows).toHaveLength(80); // a 60 s block at 80 BPM
    expect(ahap.Pattern[0]!.Event.Time).toBe(0);
    expect(ahap).not.toHaveProperty("Metadata");
    expect(Object.keys(ahap).sort()).toEqual(["Pattern", "Version"]);
  });
  it("computes seconds by multiplication, not accumulation, and agrees with the rows", () => {
    expect(ahap.Pattern[1]!.Event.Time).toBe(0.75);
    const last = rows.length - 1;
    expect(ahap.Pattern[last]!.Event.Time).toBe((last * 750) / 1000);
    for (const r of rows) expect(ahap.Pattern[r.k]!.Event.Time * 1000).toBeCloseTo(r.commanded, 6);
    const scaled = createConfig({ haptic: { hapticTimeScale: 1.001 } });
    expect(patternTimeMs(scaled, rows.length)).toBeCloseTo(rows.length * 750 * 1.001, 6);
    expect(buildAhapPattern(scaled, rows).Pattern[last]!.Event.Time).toBeCloseTo((last * 750 * 1.001) / 1000, 6);
  });
  it("uses the config pulse shape, and caps continuous events at the Core Haptics limit", () => {
    // The default is the 400 ms pre-flight shape (feel test 3.1, 2 Dec).
    expect(ahap.Pattern[0]!.Event.EventType).toBe("HapticContinuous");
    expect(ahap.Pattern[0]!.Event.EventDuration).toBe(0.4);
    const transient = buildAhapPattern(createConfig({ haptic: { pulseKind: "HapticTransient" } }), rows.slice(0, 2));
    expect(transient.Pattern[0]!.Event.EventType).toBe("HapticTransient");
    expect(transient.Pattern[0]!.Event).not.toHaveProperty("EventDuration");
    const short = buildAhapPattern(createConfig({ haptic: { pulseKind: "HapticContinuous", pulseDurationMs: 60 } }), rows.slice(0, 2));
    expect(short.Pattern[0]!.Event.EventDuration).toBe(0.06);
    expect(() => buildAhapPattern(createConfig({ haptic: { pulseKind: "HapticContinuous", pulseDurationMs: 31_000 } }), rows)).toThrow(RangeError);
  });
  it("keeps the default pulse shorter than the beat interval, so two pulses never overlap", () => {
    expect(DEFAULT_CONFIG.haptic.pulseDurationMs).toBeLessThan(DEFAULT_CONFIG.timing.beatIntervalMs);
  });
});

describe("recording window", () => {
  it("is T0 to T0 + block length + tail", () => {
    // a 60 s block plus the 1 s tail
    expect(expectedWavFrames(DEFAULT_CONFIG, 48_000)).toBe(61 * 48_000);
    expect(expectedWavFrames(DEFAULT_CONFIG, 44_100)).toBe(61 * 44_100);
    expect(expectedWavFrames(DEFAULT_CONFIG, 48_000, 30_000)).toBe(31 * 48_000);
    expect(expectedWavFrames(createConfig({ timing: { recordTailMs: 0 } }), 48_000)).toBe(60 * 48_000);
  });
});

describe("shared form item keys", () => {
  it("lists the 3 ratings, 6 TLX items and the preference items, with unique csv columns", () => {
    expect(FORM_ITEMS.post_block).toHaveLength(9);
    expect(FORM_ITEMS.end).toEqual(["preferred_modality", "preference_reason"]);
    expect(new Set(FORMS_CSV_COLUMNS).size).toBe(FORMS_CSV_COLUMNS.length);
  });
  it("appends the optional end items after the original columns and never requires them (v5)", () => {
    const original = ["segment", "attempt", "form", ...FORM_ITEMS.post_block, ...FORM_ITEMS.end];
    expect(FORMS_CSV_COLUMNS.slice(0, original.length)).toEqual(original);
    expect(FORMS_CSV_COLUMNS.slice(original.length)).toEqual([...FORM_OPTIONAL_ITEMS.end, ...NEW_RATING_ITEMS]); // v6 appends its four ratings after the v5 columns
    expect(FORM_OPTIONAL_ITEMS.end).toHaveLength(9);
    for (const k of FORM_OPTIONAL_ITEMS.end) expect(FORM_ITEMS.end).not.toContain(k);
    expect(missingFormItems("end", { preferred_modality: "aud", preference_reason: "x" })).toEqual([]);
    expect(missingFormItems("end", { preferred_modality: "aud", preference_reason: "x", age_band: "18_24", comment: "" })).toEqual([]);
  });
  it("reports missing items", () => {
    expect(missingFormItems("end", { preferred_modality: "aud" })).toEqual(["preference_reason"]);
    expect(missingFormItems("end", { preferred_modality: "aud", preference_reason: "" })).toEqual(["preference_reason"]);
    expect(missingFormItems("post_block", {})).toHaveLength(9);
    expect(missingFormItems("demographics", {})).toEqual([]);
  });
});

describe("blocks still the same after the changes", () => {
  it("B1 to B5 are unchanged", () => {
    expect(blocksForOrderGroup("aud_first").map((b) => b.id)).toEqual(["B1", "B2", "B3", "B4", "B5"]);
  });
});
