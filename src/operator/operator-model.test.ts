import { describe, expect, it } from "vitest";
import type { AppStatus } from "../shared/protocols/operator";
import { STALE_AFTER_MS, dbfsToFraction, deriveOperatorView } from "./operator-model";
import { masterMs } from "../shared/time";

const link = { name: "hub", state: "ok", detail: "connected" } as const;

const app = (over: Partial<AppStatus> = {}): AppStatus => ({
  phase: "blocks",
  block: { segment: "B3", attempt: 2, state: "running", elapsed_ms: 65_000 },
  mic: { t_master_ms: masterMs(1), peak_dbfs: -12, rms_dbfs: -30, clipping: false },
  participant_id: "P07",
  phone: { connected: true, armed: true, engine_running: true, model: "iPhone 13", last_heartbeat_age_ms: null, rtt_ms: 4.25 },
  links: [{ name: "next", state: "warn", detail: "a block is running: abort it to stop" }],
  preflight_pending: null,
  notice: null,
  ...over,
});

describe("operator view", () => {
  it("shows the participant, the block with its attempt, the state and the elapsed time", () => {
    const v = deriveOperatorView(app(), link, 0, 0);
    expect(v.participant).toBe("P07");
    expect(v.phase).toBe("Blocks");
    expect(v.block).toMatchObject({ label: "B3 (attempt 2)", state: "running", elapsed: "1:05", running: true, paused: false });
  });

  it("says ARMED with the model and the round trip, or why the phone is not", () => {
    expect(deriveOperatorView(app(), link, 0, 0).phone).toEqual({ label: "ARMED · iPhone 13 · 4.3 ms", state: "ok" });
    const base = app().phone;
    expect(deriveOperatorView(app({ phone: { ...base, armed: false } }), link, 0, 0).phone).toMatchObject({ state: "fail", label: expect.stringContaining("NOT ARMED") });
    expect(deriveOperatorView(app({ phone: { ...base, engine_running: false } }), link, 0, 0).phone.label).toContain("ENGINE STOPPED");
    expect(deriveOperatorView(app({ phone: { ...base, connected: false, armed: false } }), link, 0, 0).phone.label).toContain("NOT CONNECTED");
  });

  it("scales the mic meter from a floor of -60 dBFS and flags clipping", () => {
    expect(dbfsToFraction(-60)).toBe(0);
    expect(dbfsToFraction(0)).toBe(1);
    expect(dbfsToFraction(-90)).toBe(0);
    expect(dbfsToFraction(6)).toBe(1);
    expect(dbfsToFraction(-30)).toBeCloseTo(0.5);
    const v = deriveOperatorView(app({ mic: { t_master_ms: masterMs(1), peak_dbfs: 0, rms_dbfs: -20, clipping: true } }), link, 0, 0);
    expect(v.mic).toMatchObject({ peak: 1, clipping: true });
    expect(v.mic!.text).toContain("CLIPPING");
    expect(deriveOperatorView(app({ mic: null }), link, 0, 0).mic).toBeNull();
  });

  it("with no app connected, names the missing link instead of showing an empty page", () => {
    const v = deriveOperatorView(null, link, 0, null);
    expect(v.connected).toBe(false);
    expect(v.lines[0]).toMatchObject({ name: "app", state: "fail" });
    expect(v.lines[0]!.detail).toMatch(/participant tab is not connected/);
    const down = deriveOperatorView(null, { name: "hub", state: "fail", detail: "connection closed: is the rig server running?" }, 0, null);
    expect(down.lines[0]!.detail).toBe("connection closed: is the rig server running?");
  });

  it("marks the status stale when the app stops sending", () => {
    expect(deriveOperatorView(app(), link, STALE_AFTER_MS - 1, 0).stale).toBe(false);
    expect(deriveOperatorView(app(), link, STALE_AFTER_MS + 1, 0).stale).toBe(true);
  });

  it("takes the pending vibration pulse and the notice from their own status fields, not from line text", () => {
    expect(deriveOperatorView(app({ preflight_pending: { preflight_id: 4 }, notice: "next refused: phone: not armed" }), link, 0, 0)).toMatchObject({
      pulsePending: 4,
      notice: "next refused: phone: not armed",
    });
    expect(deriveOperatorView(app({ preflight_pending: null, notice: null }), link, 0, 0)).toMatchObject({ pulsePending: null, notice: null });
    expect(deriveOperatorView(null, link, 0, null)).toMatchObject({ pulsePending: null, notice: null });
  });

  it("shows paused and the Resume state from the block status", () => {
    const v = deriveOperatorView(app({ block: { segment: "B4", attempt: 1, state: "paused", elapsed_ms: null } }), link, 0, 0);
    expect(v.block.paused).toBe(true);
    expect(v.block.running).toBe(false);
  });
});
