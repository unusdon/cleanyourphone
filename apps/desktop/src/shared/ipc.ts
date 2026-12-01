/**
 * The contract between the main process and the window.
 *
 * The window never touches a device, a file or a child process. It asks the
 * main process for one of these, and receives plain data back. That boundary is
 * what lets the window run with no Node access at all.
 */
import type { Plan, Progress, RunResult, Snapshot } from '@cleanyourphone/core';

export interface PhoneSummary {
  serial: string;
  manufacturer: string;
  model: string;
  androidRelease: string;
  sdk: number;
  oem: string;
}

/** Why we cannot get on with it yet. */
export type ConnectionProblem =
  | { kind: 'no-adb'; message: string }
  | { kind: 'no-phone' }
  | { kind: 'needs-permission'; serial: string }
  | { kind: 'not-ready'; serial: string; state: string }
  | { kind: 'several-phones'; phones: { serial: string; model: string }[] }
  | { kind: 'failed'; message: string };

export type ConnectionState =
  | { kind: 'connected'; phone: PhoneSummary }
  | { kind: 'problem'; problem: ConnectionProblem };

export interface RunRequest {
  serial: string;
  packageIds: string[];
  /** A rehearsal that journals everything and changes nothing. */
  dryRun: boolean;
}

export interface UndoRequest {
  serial: string;
  runId?: string;
}

export interface ProblemReport {
  /** Markdown, already copied to the clipboard by the time this returns. */
  markdown: string;
  /** Pre-filled issue URL for the project's bug template. */
  url: string;
  /** True when the report reached the clipboard. */
  copied: boolean;
}

export interface UndoResult {
  restored: string[];
  failed: { packageId: string; reason: string }[];
  /** Nothing needed putting back. */
  alreadyComplete: boolean;
}

/** The surface the preload script exposes on `window.cleanYourPhone`. */
export interface DesktopApi {
  connect(): Promise<ConnectionState>;
  loadPlan(serial: string, includeUnknown: boolean): Promise<Plan>;
  run(request: RunRequest): Promise<RunResult>;
  undo(request: UndoRequest): Promise<UndoResult>;
  listRestorePoints(): Promise<Snapshot[]>;
  /** Builds a problem report for a run and copies it to the clipboard. */
  reportProblem(runId?: string): Promise<ProblemReport>;
  /** Subscribes to run progress. Returns an unsubscribe function. */
  onProgress(listener: (progress: Progress) => void): () => void;
  appVersion(): Promise<string>;
}

export const IPC = {
  connect: 'cyp:connect',
  loadPlan: 'cyp:load-plan',
  run: 'cyp:run',
  undo: 'cyp:undo',
  listRestorePoints: 'cyp:list-restore-points',
  reportProblem: 'cyp:report-problem',
  appVersion: 'cyp:app-version',
  progress: 'cyp:progress',
} as const;
