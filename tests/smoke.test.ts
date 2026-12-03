import { describe, expect, it } from "vitest";
import { DEFAULT_CONFIG } from "../src/shared";

describe("smoke", () => {
  it("loads the shared contracts and the default config", () => {
    expect(DEFAULT_CONFIG.timing.beatIntervalMs).toBe(750);
  });
});
