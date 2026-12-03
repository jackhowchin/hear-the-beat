import { describe, expect, it } from "vitest";
import {
  ALL_EVENTS,
  EVENT_DATA_KEYS,
  createEventBuilder,
  makeRunId,
  masterMs,
  parseLogEvent,
  serializeEvent,
  type EventDraft,
  type Src,
} from "../src/shared";
import { ALL_SAMPLE_EVENTS, SAMPLE_EVENTS } from "../src/shared/samples/events";

describe("event vocabulary", () => {
  it("has a typed sample for every (src, ev), and no extras", () => {
    const sampled = ALL_SAMPLE_EVENTS.map((e) => `${e.src}/${e.ev}`).sort();
    const named = ALL_EVENTS.map((e) => `${e.src}/${e.ev}`).sort();
    expect(sampled).toEqual(named);
    expect(named.length).toBe(36); // v4 added sys/output_settle and sys/pcm_gap_tolerated
  });

  it("covers the plan's whole vocabulary plus the iOS events", () => {
    const names = new Set(ALL_EVENTS.map((e) => e.ev));
    for (const ev of [
      "run_start", "session_start", "session_end", "block_start", "block_end", "block_abort", "config_snapshot",
      "output_settle", "pcm_gap_tolerated",
      "beat_scheduled", "clock_audio", "mic_chunk",
      "phone_connected", "phone_armed", "clock_sync", "vibrate_fired", "phone_lost", "haptic_pattern_started", "engine_stopped",
      "tilt_left", "tilt_right", "neutral_set", "face_lost", "face_found",
      "obstacle_spawn", "obstacle_passed", "collision", "lane_change", "score",
      "form_submitted", "break_start", "break_end", "sync_clap", "operator_note",
    ]) {
      expect(names.has(ev), ev).toBe(true);
    }
  });

  it.each(ALL_SAMPLE_EVENTS.map((e) => [`${e.src}/${e.ev}`, e] as const))("parses and round-trips %s", (_name, event) => {
    const line = serializeEvent(event);
    const parsed = parseLogEvent(line);
    expect(parsed.ok).toBe(true);
    if (parsed.ok) expect(parsed.value).toEqual(JSON.parse(JSON.stringify(event)));
    expect(JSON.parse(line)).toEqual(JSON.parse(JSON.stringify(event)));
  });

  it("samples carry every required payload key and the full envelope", () => {
    for (const e of ALL_SAMPLE_EVENTS) {
      const keys = (EVENT_DATA_KEYS[e.src as Src] as Record<string, readonly string[]>)[e.ev]!;
      for (const k of keys) expect(e.d, `${e.ev}.${k}`).toHaveProperty(k);
      for (const k of ["seq", "run", "t", "src", "ev", "block", "attempt", "d"]) expect(e, `${e.ev}.${k}`).toHaveProperty(k);
      if (e.src === "game") expect(typeof (e as { t_sim_ms: number }).t_sim_ms).toBe("number");
    }
  });

  it("game events carry t_sim_ms at the top level, next to t", () => {
    expect(SAMPLE_EVENTS.game.collision.t_sim_ms).toBe(61_204);
    expect(Object.keys(SAMPLE_EVENTS.game.collision.d)).not.toContain("t_sim_ms");
  });

  it("rejects malformed lines", () => {
    const good = SAMPLE_EVENTS.game.collision;
    expect(parseLogEvent("{not json").ok).toBe(false);
    expect(parseLogEvent([]).ok).toBe(false);
    expect(parseLogEvent({ ...good, seq: -1 }).ok).toBe(false);
    expect(parseLogEvent({ ...good, seq: 1.5 }).ok).toBe(false);
    expect(parseLogEvent({ ...good, ev: "explosion" }).ok).toBe(false);
    expect(parseLogEvent({ ...good, src: "sys" }).ok).toBe(false);
    expect(parseLogEvent({ ...good, t: "later" }).ok).toBe(false);
    expect(parseLogEvent({ ...good, d: { obstacle: 1 } }).ok).toBe(false);
    const { t_sim_ms: _omit, ...noSim } = good;
    expect(parseLogEvent(noSim).ok).toBe(false);
  });
});

describe("event builder", () => {
  const draft: EventDraft = { t: masterMs(1), src: "ui", ev: "operator_note", block: null, attempt: null, d: { text: "a" } };

  it("starts at seq 0 and increases by exactly 1", () => {
    const b = createEventBuilder(makeRunId(3));
    expect(b.nextSeq).toBe(0);
    const seqs = [0, 1, 2, 3].map(() => b.build(draft).seq);
    expect(seqs).toEqual([0, 1, 2, 3]);
    expect(b.nextSeq).toBe(4);
  });

  it("stamps the run id and keeps the draft fields", () => {
    const e = createEventBuilder(makeRunId(3)).build(draft);
    expect(e.run).toBe("r3");
    expect(e.ev).toBe("operator_note");
    expect(parseLogEvent(serializeEvent(e)).ok).toBe(true);
  });

  it("keeps separate counters per run and can resume from a seq", () => {
    const a = createEventBuilder(makeRunId(1));
    const b = createEventBuilder(makeRunId(2), 50);
    a.build(draft);
    expect(b.build(draft).seq).toBe(50);
    expect(a.nextSeq).toBe(1);
  });

  it("rejects bad run numbers", () => {
    expect(() => makeRunId(0)).toThrow();
    expect(() => makeRunId(1.5)).toThrow();
  });
});
