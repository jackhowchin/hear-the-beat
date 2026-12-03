/** A small private WAV encoder for the dev page (16 bit PCM, mono). The real WAV is written by the server. */
export function encodeWavPcm16(samples: Float32Array, sampleRate: number): Uint8Array {
  const dataBytes = samples.length * 2;
  const out = new Uint8Array(44 + dataBytes);
  const v = new DataView(out.buffer);
  const ascii = (off: number, s: string) => {
    for (let i = 0; i < s.length; i++) v.setUint8(off + i, s.charCodeAt(i));
  };
  ascii(0, "RIFF");
  v.setUint32(4, 36 + dataBytes, true);
  ascii(8, "WAVE");
  ascii(12, "fmt ");
  v.setUint32(16, 16, true);
  v.setUint16(20, 1, true);
  v.setUint16(22, 1, true);
  v.setUint32(24, sampleRate, true);
  v.setUint32(28, sampleRate * 2, true);
  v.setUint16(32, 2, true);
  v.setUint16(34, 16, true);
  ascii(36, "data");
  v.setUint32(40, dataBytes, true);
  for (let i = 0; i < samples.length; i++) {
    const c = Math.max(-1, Math.min(1, samples[i]));
    v.setInt16(44 + i * 2, Math.round(c < 0 ? c * 32768 : c * 32767), true);
  }
  return out;
}

/** Decode the raw PCM payload of a chunk back to floats (for the dev page and the calibration analysis). */
export function decodePcmPayload(payload: Uint8Array, format: "pcm_s16le" | "pcm_f32le"): Float32Array {
  const v = new DataView(payload.buffer, payload.byteOffset, payload.byteLength);
  if (format === "pcm_f32le") {
    const n = payload.byteLength / 4;
    const out = new Float32Array(n);
    for (let i = 0; i < n; i++) out[i] = v.getFloat32(i * 4, true);
    return out;
  }
  const n = payload.byteLength / 2;
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const s = v.getInt16(i * 2, true);
    out[i] = s < 0 ? s / 32768 : s / 32767;
  }
  return out;
}
