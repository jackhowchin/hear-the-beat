import { afterEach, describe, expect, it } from "vitest";
import { MIC_WORKLET_NAME, MIC_WORKLET_SOURCE } from "./mic-worklet-source";

/** Runs the worklet source against a stub of the AudioWorklet globals and drives process() by hand. */
function loadProcessor(batchFrames: number) {
  const posted: { firstFrame: number; samples: Float32Array }[] = [];
  let Ctor: (new (o: unknown) => { process(inputs: Float32Array[][]): boolean }) | null = null;
  class Base {
    port = { postMessage: (m: { firstFrame: number; samples: Float32Array }) => void posted.push(m) };
  }
  const register = (name: string, c: typeof Ctor) => {
    expect(name).toBe(MIC_WORKLET_NAME);
    Ctor = c;
  };
  new Function("AudioWorkletProcessor", "registerProcessor", MIC_WORKLET_SOURCE)(Base, register);
  const proc = new Ctor!({ processorOptions: { batchFrames } });
  const g = globalThis as unknown as { currentFrame: number };
  const quantum = (frame: number, startValue: number) => {
    g.currentFrame = frame;
    const ch = new Float32Array(128);
    for (let i = 0; i < 128; i++) ch[i] = startValue + i;
    return proc.process([[ch]]);
  };
  return { posted, quantum, proc };
}

afterEach(() => {
  delete (globalThis as { currentFrame?: number }).currentFrame;
});

describe("mic worklet source", () => {
  it("batches quanta and stamps each batch with currentFrame of its first sample", () => {
    const { posted, quantum } = loadProcessor(512);
    for (let q = 0; q < 8; q++) expect(quantum(10_000 + q * 128, q * 128)).toBe(true);
    expect(posted).toHaveLength(2);
    expect(posted[0].firstFrame).toBe(10_000);
    expect(posted[1].firstFrame).toBe(10_000 + 512);
    expect(posted[1].samples[0]).toBe(512);
    expect(posted[0].samples).toHaveLength(512);
  });

  it("posts the partial batch and restarts at the new frame when frames are skipped", () => {
    const { posted, quantum } = loadProcessor(512);
    quantum(0, 0);
    quantum(128, 128);
    quantum(1000, 999); // jump
    quantum(1128, 1127);
    quantum(1256, 1255);
    quantum(1384, 1383);
    expect(posted[0]).toMatchObject({ firstFrame: 0 });
    expect(posted[0].samples).toHaveLength(256);
    expect(posted[1].firstFrame).toBe(1000);
    expect(posted[1].samples).toHaveLength(512);
  });

  it("keeps the processor alive when there is no input", () => {
    const { proc } = loadProcessor(512);
    expect(proc.process([[]])).toBe(true);
  });
});
