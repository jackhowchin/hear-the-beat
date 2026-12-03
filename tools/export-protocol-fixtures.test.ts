import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parseHapticClientMsg, parseHapticServerMsg } from "../src/shared/protocols/haptic";
import { buildFixtures, FIXTURE_DIR } from "./export-protocol-fixtures";

describe("protocol fixtures for the iOS tests", () => {
  const built = buildFixtures();

  it("are up to date on disk (run `npx tsx tools/export-protocol-fixtures.ts` after a protocol change)", () => {
    const onDisk = readdirSync(FIXTURE_DIR).filter((f) => f.endsWith(".json")).sort();
    expect(onDisk).toEqual(Object.keys(built).sort());
    for (const [name, value] of Object.entries(built)) {
      expect(JSON.parse(readFileSync(join(FIXTURE_DIR, name), "utf8"))).toEqual(JSON.parse(JSON.stringify(value)));
    }
  });

  it("every client fixture parses as a client message and every server fixture as a server message", () => {
    for (const [name, value] of Object.entries(built)) {
      if (name.startsWith("client_")) expect(parseHapticClientMsg(value).ok, name).toBe(true);
      if (name.startsWith("server_") || name === "block_pattern_built.json") expect(parseHapticServerMsg(value).ok, name).toBe(true);
    }
  });

  it("the built AHAP has no Metadata key and times in seconds", () => {
    const ahap = built["ahap_short.json"] as { Pattern: { Event: { Time: number } }[] };
    expect(ahap).not.toHaveProperty("Metadata");
    expect(ahap.Pattern.map((e) => e.Event.Time).slice(0, 3)).toEqual([0, 0.75, 1.5]);
  });
});
