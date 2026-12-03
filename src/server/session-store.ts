/**
 * Finds, creates and resumes session folders under the data root, and runs the startup recovery over all of
 * them. Folder names come only from `sessionFolderName` (participant id pattern plus stamp pattern), so a
 * client cannot name a path. A realpath check on the data root and on every folder keeps symlinks honest.
 */
import { promises as fsp } from "node:fs";
import path from "node:path";
import type { Config } from "../shared/config";
import { isParticipantId, PathSafetyError, sessionFolderName } from "../shared/paths";
import { DIR_MODE } from "./fs-util";
import { LogFault, SessionDisk } from "./session-disk";

export class SessionStore {
  private open = new Map<string, SessionDisk>();
  private rootReal: string | null = null;
  readonly dataRootAbs: string;

  constructor(private readonly cfg: Config, rootDir: string) {
    this.dataRootAbs = path.resolve(rootDir, cfg.paths.dataRootDir);
  }

  private async root(): Promise<string> {
    if (!this.rootReal) {
      await fsp.mkdir(this.dataRootAbs, { recursive: true, mode: DIR_MODE });
      this.rootReal = await fsp.realpath(this.dataRootAbs);
    }
    return this.rootReal;
  }

  /** Create or resume the folder of a participant. Resume picks the newest existing folder and ignores `stamp`. */
  async openSession(participantId: string, stamp: string, resume: boolean): Promise<SessionDisk> {
    if (!isParticipantId(participantId, this.cfg)) throw new LogFault("bad_participant_id", `participant id ${JSON.stringify(participantId)} does not match the configured pattern`);
    const rootReal = await this.root();
    let folder: string | null = null;
    const existing = (await fsp.readdir(this.dataRootAbs, { withFileTypes: true }))
      .filter((d) => d.isDirectory() && d.name.startsWith(`${participantId}_`))
      .map((d) => d.name)
      .sort();
    if (resume && existing.length > 0) {
      folder = existing[existing.length - 1]!;
    } else {
      try {
        folder = sessionFolderName(participantId, stamp, this.cfg);
      } catch (e) {
        if (e instanceof PathSafetyError) throw new LogFault("path_rejected", e.message);
        throw e;
      }
      if (!resume && existing.includes(folder)) {
        throw new LogFault("path_rejected", `${folder} already exists; open it with resume instead of creating over it`);
      }
    }
    const cached = this.open.get(folder);
    if (cached) return cached;
    const disk = await SessionDisk.open(this.cfg, this.dataRootAbs, folder, rootReal);
    this.open.set(folder, disk);
    return disk;
  }

  /** Startup step: open every existing folder once so partial lines are truncated and half-written audio is finalized. */
  async recoverAll(): Promise<string[]> {
    const rootReal = await this.root();
    const notes: string[] = [];
    for (const d of await fsp.readdir(this.dataRootAbs, { withFileTypes: true })) {
      if (!d.isDirectory() || !/^P[0-9]+_/.test(d.name)) continue;
      const disk = await SessionDisk.open(this.cfg, this.dataRootAbs, d.name, rootReal);
      for (const n of disk.notes) notes.push(`${d.name}: ${n}`);
      await disk.close();
    }
    return notes;
  }

  async closeAll(): Promise<void> {
    for (const d of this.open.values()) await d.close();
    this.open.clear();
  }
}
