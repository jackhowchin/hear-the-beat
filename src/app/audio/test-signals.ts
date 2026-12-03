/** Synthetic signals for the unit tests only (no Web Audio, deterministic). */

export function prng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Gaussian-ish noise (sum of 4 uniforms) scaled to `rms`. */
export function addNoise(x: Float32Array, rms: number, seed: number): void {
  const r = prng(seed);
  const k = rms / Math.sqrt(4 / 12);
  for (let i = 0; i < x.length; i++) x[i] += k * (r() + r() + r() + r() - 2);
}

/** Tone burst: linear attack, exponential decay to `decayEndDb`, starting at sample `at`. */
export function addToneBurst(x: Float32Array, sr: number, at: number, o: { freq: number; amp: number; attackMs: number; lengthMs: number; decayEndDb?: number }): void {
  const n = Math.round((o.lengthMs / 1000) * sr);
  const na = Math.max(1, Math.round((o.attackMs / 1000) * sr));
  const decay = o.decayEndDb ?? -40;
  for (let i = 0; i < n && at + i < x.length; i++) {
    const env = i < na ? (i + 1) / na : Math.pow(10, (decay * ((i - na) / (n - na))) / 20);
    x[at + i] += o.amp * env * Math.sin((2 * Math.PI * o.freq * i) / sr);
  }
}

/** A clap: broadband noise with an abrupt onset and a fast exponential decay. */
export function addClap(x: Float32Array, sr: number, at: number, amp: number, seed: number, decayMs = 6, lengthMs = 40): void {
  const r = prng(seed);
  const n = Math.round((lengthMs / 1000) * sr);
  const tau = (decayMs / 1000) * sr;
  for (let i = 0; i < n && at + i < x.length; i++) x[at + i] += amp * Math.exp(-i / tau) * (r() * 2 - 1);
}

export const msToFrames = (ms: number, sr: number): number => Math.round((ms / 1000) * sr);
