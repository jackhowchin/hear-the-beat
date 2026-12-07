// Type declarations for tools/doctor-lib.mjs, so the unit test can import it under the strict typecheck.
export type Status = "PASS" | "WARN" | "FAIL";
export interface CheckResult {
  status: Status;
  name: string;
  message: string;
  fix?: string;
}
export interface LanAddress {
  name: string;
  address: string;
  virtual: boolean;
  linkLocal: boolean;
  preferred: boolean;
}
export interface NetIf {
  family: string | number;
  address: string;
  internal: boolean;
}
export function parseVersion(text: string): number[] | null;
export function compareVersions(a: number[], b: number[]): number;
export function satisfiesEngine(version: string, range: string): boolean | null;
export function checkNodeVersion(version: string, enginesRange: string): CheckResult;
export function extractDefaultPort(configSource: string): number | null;
export function extractDataDir(configSource: string): string | null;
export function effectivePort(envPort: string | undefined, defaultPort: number): number;
export function sessionFolders(entryNames: string[]): string[];
export function participantIdOf(folderName: string): string | null;
export function pickLanAddresses(interfaces: Record<string, NetIf[] | undefined>): LanAddress[];
export function chromeCandidates(platform: string, env?: Record<string, string | undefined>): string[];
export function parseChromeVersion(text: string): string | null;
export function osAdvice(platform: string): string[];
export function dataGitVerdict(probe: { gitInstalled: boolean; insideWorkTree: boolean; trackedCount: number; ignored: boolean | null }): CheckResult;
export function portVerdict(port: number, probe: { free: boolean; error?: string; looksLikeRig?: boolean; holder?: string }): CheckResult;
export function formatResult(r: CheckResult): string;
export function summarize(results: CheckResult[]): { pass: number; warn: number; fail: number; exitCode: number };
export function lanInstructions(address: string, port: number): { operatorUrl: string; phoneAddress: string; phonePort: number };
export const MEDIAPIPE_FILES: [string, number][];
export function missingMediapipe(sizeOf: (relativePath: string) => number): string[];
export function syncedFolderVerdict(rootPath: string, home?: string): CheckResult;
