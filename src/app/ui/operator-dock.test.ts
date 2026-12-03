import { describe, expect, it } from "vitest";
import { dockMode } from "./operator-dock";

describe("operator bar visibility", () => {
  it("is open or collapsed by the operator's own choice while nothing is running", () => {
    expect(dockMode({ blockRunning: false, peek: false, open: true })).toBe("open");
    expect(dockMode({ blockRunning: false, peek: false, open: false })).toBe("collapsed");
  });

  it("is gone while a segment runs, so the participant sees only the task", () => {
    expect(dockMode({ blockRunning: true, peek: false, open: true })).toBe("hidden");
    expect(dockMode({ blockRunning: true, peek: false, open: false })).toBe("hidden");
  });

  it("comes back during a segment only when the operator reaches for it (the invisible corner), for an abort", () => {
    expect(dockMode({ blockRunning: true, peek: true, open: true })).toBe("open");
  });
});
