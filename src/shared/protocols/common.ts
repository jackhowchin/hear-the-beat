import type { ParseResult } from "../events";

/**
 * Runtime parse for a discriminated message union (`type` field). `keys` lists the required fields of
 * each message type and is checked by the compiler against the message's own keys.
 * It checks the discriminator and presence of required fields, not field value types.
 */
export type RequiredKeys<M extends { type: string }> = {
  [T in M["type"]]: readonly (keyof Extract<M, { type: T }> & string)[];
};

export function parseMessage<M extends { type: string }>(keys: RequiredKeys<M>, input: unknown): ParseResult<M> {
  let obj: unknown = input;
  if (typeof input === "string") {
    try {
      obj = JSON.parse(input);
    } catch {
      return { ok: false, error: "not valid JSON" };
    }
  }
  if (typeof obj !== "object" || obj === null || Array.isArray(obj)) return { ok: false, error: "not an object" };
  const o = obj as Record<string, unknown>;
  if (typeof o.type !== "string" || !Object.prototype.hasOwnProperty.call(keys, o.type)) {
    return { ok: false, error: `unknown message type ${JSON.stringify(o.type)}` };
  }
  for (const k of (keys as Record<string, readonly string[]>)[o.type] ?? []) {
    if (!(k in o)) return { ok: false, error: `${o.type} is missing "${k}"` };
  }
  return { ok: true, value: o as unknown as M };
}
