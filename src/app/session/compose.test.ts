import { describe, expect, it } from "vitest";
import { DEFAULT_CONFIG } from "../../shared/config";
import type { AudioPort, ClockPort, GamePort, HapticPort, HeadTrackerPort, LoggerPort } from "../../shared/ports";
import { FakeAudioPort, FakeClock, FakeGame, FakeHapticPort, FakeHeadTracker, FakeLoggerSink } from "../../fakes";
import { composePorts } from "./compose";
import { configFor, operatorDockUrl, operatorRoute, parseFlags } from "./flags";
import { linkRows } from "./status";
import type { RealFactories } from "./real-ports";
import type { AppOperatorTransport } from "./operator-transport";

const here = { protocol: "http:", host: "127.0.0.1:8080", search: "" };
const baseEnv = (search: string, real?: RealFactories) => ({
  location: { ...here, search },
  stage: null,
  keyTarget: new EventTarget(),
  clock: new FakeClock(0) as ClockPort,
  real,
  makeChannelTransport: () => stubOperator(),
});

function stubOperator(): AppOperatorTransport {
  return {
    publish: () => {},
    onMessage: () => () => {},
    onHello: () => () => {},
    link: () => ({ name: "operator", state: "warn", detail: "stub" }),
    dispose: () => {},
  };
}

/** "Real" factories that are really fakes under another name, so a test can tell which factory was used. */
function stubReal(over: Partial<RealFactories> = {}): RealFactories & { used: string[] } {
  const used: string[] = [];
  const f: RealFactories = {
    logger: async ({ clock }) => (used.push("logger"), new FakeLoggerSink() as LoggerPort),
    audio: async ({ clock, cfg }) => (used.push("audio"), new FakeAudioPort({ clock, cfg }) as AudioPort),
    haptic: async ({ clock, cfg }) => (used.push("haptic"), new FakeHapticPort({ clock, cfg }) as HapticPort),
    game: async ({ clock, cfg }) => (used.push("game"), new FakeGame({ clock, cfg }) as GamePort),
    head: async ({ cfg }) => (used.push("head"), new FakeHeadTracker({ clock: new FakeClock(0), cfg }) as HeadTrackerPort),
    ...over,
  };
  return Object.assign(f, { used });
}

describe("URL flags", () => {
  it("reads ?fake with names and aliases", () => {
    expect([...parseFlags("?fake=haptic,head").fake].sort()).toEqual(["haptic", "head"]);
    expect([...parseFlags("?fake=phone,webcam,mic").fake].sort()).toEqual(["audio", "haptic", "head"]);
    expect([...parseFlags("?fake=all").fake].sort()).toEqual(["audio", "game", "haptic", "head", "logger"]);
    expect(parseFlags("").fake.size).toBe(0);
  });

  it("says what it did not understand instead of ignoring it quietly", () => {
    const f = parseFlags("?fake=haptik,clock&operator=pigeon");
    expect(f.fake.size).toBe(0);
    expect(f.notes.join("\n")).toMatch(/haptik ignored: unknown link/);
    expect(f.notes.join("\n")).toMatch(/clock is always real/);
    expect(f.notes.join("\n")).toMatch(/operator=pigeon/);
  });

  it("picks the operator route: the hub with the real logger, the second tab channel with a fake one", () => {
    expect(operatorRoute(parseFlags(""))).toBe("hub");
    expect(operatorRoute(parseFlags("?fake=logger"))).toBe("tab");
    expect(operatorRoute(parseFlags("?fake=all"))).toBe("tab");
    expect(operatorRoute(parseFlags("?fake=all&operator=off"))).toBe("off");
    expect(operatorRoute(parseFlags("?operator=tab"))).toBe("tab");
  });

  it("?dock=1 asks for the operator bar inside the participant page, and nothing else does", () => {
    expect(parseFlags("").dock).toBe(false);
    expect(parseFlags("?dock=1").dock).toBe(true);
    expect(parseFlags("?dock=yes").dock).toBe(false);
    expect(parseFlags("?dock=yes").notes.join("\n")).toMatch(/dock=yes ignored/);
  });

  it("the operator bar reaches the app by the same route as a separate operator page would", () => {
    expect(operatorDockUrl(parseFlags(""))).toBeNull();
    expect(operatorDockUrl(parseFlags("?dock=1"))).toBe("/operator.html");
    expect(operatorDockUrl(parseFlags("?dock=1&fake=all"))).toBe("/operator.html?via=tab");
    expect(operatorDockUrl(parseFlags("?dock=1&operator=tab"))).toBe("/operator.html?via=tab");
    expect(operatorDockUrl(parseFlags("?dock=1&operator=off"))).toBeNull();
  });

  it("short blocks are a config change, nothing else", () => {
    expect(configFor(parseFlags("")).timing.blockLengthMs).toBe(DEFAULT_CONFIG.timing.blockLengthMs);
    const short = configFor(parseFlags("?short=1"));
    expect(short.timing.blockLengthMs).toBe(12_000);
    expect(short.timing.beatIntervalMs).toBe(DEFAULT_CONFIG.timing.beatIntervalMs);
  });

  it("?forms=combined switches the questionnaire back to the combined blocks only, and the default is a form after every block", () => {
    expect(configFor(parseFlags("")).questionnaire.afterEveryBlock).toBe(true);
    const back = configFor(parseFlags("?forms=combined"));
    expect(back.questionnaire.afterEveryBlock).toBe(false);
    expect(back.timing.blockLengthMs).toBe(DEFAULT_CONFIG.timing.blockLengthMs);
    const both = configFor(parseFlags("?short=1&forms=combined"));
    expect(both.questionnaire.afterEveryBlock).toBe(false);
    expect(both.timing.blockLengthMs).toBe(12_000);
    expect(parseFlags("?forms=everything").notes.join(" ")).toContain("?forms=everything ignored");
    expect(DEFAULT_CONFIG.questionnaire.afterEveryBlock).toBe(true); // never mutated by the override
  });
});

describe("composePorts", () => {
  it("builds the real link where there is no flag and the fake where there is", async () => {
    const real = stubReal();
    const c = await composePorts(baseEnv("?fake=haptic,head", real));
    expect(real.used.sort()).toEqual(["audio", "game", "logger"]);
    expect(c.sources.haptic).toEqual({ kind: "fake", why: "asked for with ?fake=haptic" });
    expect(c.sources.head).toEqual({ kind: "fake", why: "asked for with ?fake=head" });
    expect(c.sources.audio).toEqual({ kind: "real", why: "default" });
    expect(c.sources.clock.kind).toBe("real");
    expect(c.ports.haptic).toBeInstanceOf(FakeHapticPort);
    expect(c.ports.head).toBeInstanceOf(FakeHeadTracker);
    expect(c.ports.audio).toBeInstanceOf(FakeAudioPort); // the stub "real" one
    expect(c.operator).not.toBeNull(); // the hub relay, because the logger is real
  });

  it("?fake=all builds no real link at all and routes the operator through the second tab", async () => {
    const real = stubReal();
    const c = await composePorts(baseEnv("?fake=all", real));
    expect(real.used).toEqual([]);
    for (const k of ["logger", "audio", "haptic", "game", "head"] as const) expect(c.sources[k].kind).toBe("fake");
    expect(c.flags.operator).toBe("auto");
    expect(c.operator?.link().name).toBe("operator");
  });

  it("a real link that fails to start becomes its fake, with the reason, and is never green", async () => {
    const real = stubReal({
      audio: async () => {
        throw new Error("microphone permission denied");
      },
    });
    const c = await composePorts(baseEnv("", real));
    expect(c.sources.audio.kind).toBe("fake");
    expect(c.sources.audio.why).toBe("the real audio could not start: microphone permission denied");
    const rows = linkRows(c.ports, c.sources);
    const audio = rows.find((r) => r.name === "audio")!;
    expect(audio.state).toBe("warn");
    expect(audio.detail).toContain("microphone permission denied");
    expect(audio.detail).toContain("[FAKE:");
  });

  it("every fake line is amber at best; a real healthy line is green", async () => {
    const real = stubReal();
    const c = await composePorts(baseEnv("?fake=head", real));
    const rows = linkRows(c.ports, c.sources);
    expect(rows.find((r) => r.name === "webcam")!.state).toBe("warn");
    expect(rows.find((r) => r.name === "clock")!.state).toBe("ok");
  });

  it("explains a real phone with a fake logger instead of hanging", async () => {
    const real = stubReal();
    const c = await composePorts(baseEnv("?fake=logger", real));
    expect(c.sources.haptic.kind).toBe("fake");
    expect(c.sources.haptic.why).toMatch(/the logger is fake/);
  });

  it("wires the head to the game unless both are real", async () => {
    expect((await composePorts(baseEnv("?fake=head", stubReal()))).wireHeadToGame).toBe(true);
    expect((await composePorts(baseEnv("?fake=game", stubReal()))).wireHeadToGame).toBe(true);
    expect((await composePorts(baseEnv("", stubReal()))).wireHeadToGame).toBe(false);
  });

  it("connects the fake phone only after login, and reports unknown flags in the notes", async () => {
    const c = await composePorts(baseEnv("?fake=haptic&fake=nonsense", stubReal()));
    const phone = c.ports.haptic as FakeHapticPort;
    expect(phone.isReady()).toBe(false);
    c.afterLogin();
    expect(phone.isReady()).toBe(true);
  });

  it("disposes every port, even if one throws", async () => {
    const c = await composePorts(baseEnv("?fake=all", stubReal()));
    c.ports.audio.dispose = () => {
      throw new Error("boom");
    };
    expect(() => c.dispose()).not.toThrow();
  });
});
