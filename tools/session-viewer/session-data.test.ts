import { describe, expect, it } from "vitest";
import { chooseAttempt, type Ev } from "./session-data";

const meta = (attempt: number, completed: boolean) => ({ attempt, meta: { block: "B3", attempt, completed }, file: `B3_a${attempt}.json` });
const end = (attempt: number, completed: boolean): Ev => ({ seq: 0, run: "r1", t: 0, src: "sys", ev: "block_end", block: "B3", attempt, d: { completed } });

describe("chooseAttempt", () => {
  it("is missing when the block has no meta at all", () => {
    const c = chooseAttempt({ attempts: new Map(), events: [] }, "B3");
    expect(c.status).toBe("missing");
    expect(c.attempt).toBeNull();
  });

  it("takes the last complete attempt, so a redo replaces an aborted first try", () => {
    const attempts = new Map([["B3", [meta(1, false), meta(2, true)]]]);
    const c = chooseAttempt({ attempts, events: [end(1, false), end(2, true)] }, "B3");
    expect(c.status).toBe("complete");
    expect(c.attempt?.attempt).toBe(2);
    expect(c.all).toEqual([1, 2]);
  });

  it("is incomplete when attempts exist but none finished with a block_end", () => {
    const attempts = new Map([["B3", [meta(1, true), meta(2, false)]]]);
    const c = chooseAttempt({ attempts, events: [end(2, false)] }, "B3");
    expect(c.status).toBe("incomplete");
    expect(c.attempt?.attempt).toBe(2);
  });
});
