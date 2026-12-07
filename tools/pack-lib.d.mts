// Type declarations for tools/pack-lib.mjs, so the unit test can import it under the strict typecheck.
export interface Finding {
  kind: "symlink" | "excluded-item" | "too-large" | "team-id" | "forbidden-word" | "email";
  file: string;
  detail: string;
}
export const TOP_LEVEL_ALLOW: string[];
export const REQUIRED_FILES: string[];
export const EXCLUDED_SEGMENTS: Set<string>;
export const EXCLUDED_EXTENSIONS: string[];
export const EXCLUDED_FILES: Set<string>;
export const MAX_FILE_BYTES: number;
export const PLACEHOLDER_TEAM_ID: string;
export function isExcludedPath(relPath: string): boolean;
export function zipName(date: Date): string;
export function findTeamAssignments(text: string): string[];
export function findForbiddenWord(text: string): string[];
export function findEmails(text: string): string[];
export function looksLikeText(buf: Uint8Array): boolean;
export function walk(dir: string, rel?: string): { rel: string; symlink: boolean }[];
export function scanTree(dir: string): { fileCount: number; totalBytes: number; findings: Finding[] };
