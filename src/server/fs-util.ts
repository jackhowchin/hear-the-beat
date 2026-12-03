/**
 * Small durable-write helpers. Every write that matters is followed by an fsync, and every failure throws:
 * nothing here swallows an error. The callers turn a throw into a loud `log_error` and a console line.
 */
import { constants as C, promises as fsp, type Stats } from "node:fs";
import type { FileHandle } from "node:fs/promises";
import path from "node:path";
import { PathSafetyError } from "../shared/paths";

/** Private files (participant data): owner read and write only. */
export const FILE_MODE = 0o600;
export const DIR_MODE = 0o700;

export async function exists(p: string): Promise<boolean> {
  try {
    await fsp.lstat(p);
    return true;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw e;
  }
}

export async function statOrNull(p: string): Promise<Stats | null> {
  try {
    return await fsp.lstat(p);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw e;
  }
}

export async function readOrNull(p: string): Promise<Buffer | null> {
  try {
    return await fsp.readFile(p);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw e;
  }
}

/** Open for append without following a symlink at the final path component. */
export const openAppend = (p: string): Promise<FileHandle> => fsp.open(p, C.O_WRONLY | C.O_APPEND | C.O_CREAT | C.O_NOFOLLOW, FILE_MODE);
/** Open for positional read and write without following a symlink. */
export const openReadWrite = (p: string): Promise<FileHandle> => fsp.open(p, C.O_RDWR | C.O_CREAT | C.O_NOFOLLOW, FILE_MODE);

/** Write all bytes (a short write is retried), then fsync. Appending handles ignore `position`. */
export async function writeAllDurable(fh: FileHandle, buf: Uint8Array, position?: number): Promise<void> {
  let off = 0;
  while (off < buf.byteLength) {
    const { bytesWritten } = await fh.write(buf, off, buf.byteLength - off, position === undefined ? null : position + off);
    if (bytesWritten <= 0) throw new Error("write made no progress");
    off += bytesWritten;
  }
  await fh.sync();
}

export async function fsyncDir(dir: string): Promise<void> {
  const fh = await fsp.open(dir, C.O_RDONLY);
  try {
    await fh.sync();
  } finally {
    await fh.close();
  }
}

/** Write a whole file atomically: temp file, fsync, rename over, fsync the directory. */
export async function atomicWriteFile(dir: string, name: string, data: string | Uint8Array): Promise<void> {
  const tmp = path.join(dir, `${name}.tmp`);
  const final = path.join(dir, name);
  const fh = await fsp.open(tmp, C.O_WRONLY | C.O_CREAT | C.O_TRUNC | C.O_NOFOLLOW, FILE_MODE);
  try {
    await writeAllDurable(fh, typeof data === "string" ? Buffer.from(data, "utf8") : data, 0);
  } finally {
    await fh.close();
  }
  await fsp.rename(tmp, final);
  await fsyncDir(dir);
}

/** The realpath guard on top of `safeJoin`: the real location must stay inside the real root (symlinks, `..`). */
export async function assertInsideRoot(rootReal: string, p: string): Promise<void> {
  const real = await fsp.realpath(p);
  if (real !== rootReal && !real.startsWith(rootReal + path.sep)) {
    throw new PathSafetyError(`${p} resolves outside the data root`);
  }
}

/** Split a buffer into lines (without the newline). The returned `consumed` is the byte length of whole lines. */
export function splitWholeLines(buf: Buffer): { lines: string[]; consumed: number } {
  const lastNl = buf.lastIndexOf(0x0a);
  if (lastNl < 0) return { lines: [], consumed: 0 };
  const text = buf.subarray(0, lastNl + 1).toString("utf8");
  const lines = text.split("\n");
  lines.pop();
  return { lines, consumed: lastNl + 1 };
}
