/**
 * Append-only run journal.
 *
 * Every event is one JSON line, flushed to disk before the action it describes
 * reaches the device. If the app is killed, the cable is pulled or the battery
 * dies mid-run, replaying the journal says exactly which packages were removed,
 * which were in flight and which were never touched — so the next launch can
 * offer a complete, correct undo instead of guessing.
 */
import { appendFileSync, mkdirSync, readFileSync, existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

export type JournalEvent =
  | {
      type: 'run-started';
      at: string;
      runId: string;
      serial: string;
      model: string;
      oem: string;
      sdk: number;
      user: number;
      planned: string[];
      /**
       * A dry run journals every step it would have taken. Without this flag a
       * replay cannot tell a rehearsal from the real thing, and an undo built
       * on that replay would try to restore packages that were never removed.
       */
      dryRun: boolean;
    }
  | { type: 'snapshot-saved'; at: string; path: string; installed: number }
  | { type: 'step-started'; at: string; packageId: string }
  | { type: 'step-done'; at: string; packageId: string }
  | { type: 'step-failed'; at: string; packageId: string; reason: string }
  | { type: 'step-skipped'; at: string; packageId: string; reason: string }
  | { type: 'health-checked'; at: string; ok: boolean; detail: string }
  | { type: 'rollback-started'; at: string; reason: string; packages: string[] }
  | { type: 'step-restored'; at: string; packageId: string }
  | { type: 'step-restore-failed'; at: string; packageId: string; reason: string }
  | { type: 'run-finished'; at: string; status: RunStatus };

export type RunStatus = 'completed' | 'completed-with-failures' | 'rolled-back' | 'aborted';

export function journalPath(stateDir: string, runId: string): string {
  return join(stateDir, 'runs', `${runId}.jsonl`);
}

export class Journal {
  readonly path: string;

  constructor(stateDir: string, readonly runId: string) {
    this.path = journalPath(stateDir, runId);
    mkdirSync(join(stateDir, 'runs'), { recursive: true });
  }

  /**
   * Appends one event and flushes it. Synchronous and unbuffered on purpose:
   * the whole value of the journal is that it is already on disk when the
   * process stops existing.
   */
  append(event: JournalEvent): void {
    appendFileSync(this.path, `${JSON.stringify(event)}\n`, { encoding: 'utf8', flush: true });
  }

  read(): JournalEvent[] {
    return readJournal(this.path);
  }
}

/** Reads a journal, tolerating a final truncated line from an interrupted write. */
export function readJournal(path: string): JournalEvent[] {
  if (!existsSync(path)) return [];
  const events: JournalEvent[] = [];
  for (const line of readFileSync(path, 'utf8').split('\n')) {
    const trimmed = line.trim();
    if (trimmed === '') continue;
    try {
      events.push(JSON.parse(trimmed) as JournalEvent);
    } catch {
      // A half-written last line means the process died mid-append. Everything
      // before it is still authoritative, which is the point of the format.
    }
  }
  return events;
}

export interface RunState {
  runId?: string;
  /** True when the journal describes a rehearsal rather than real changes. */
  dryRun?: boolean;
  serial?: string;
  user?: number;
  planned: string[];
  removed: string[];
  failed: { packageId: string; reason: string }[];
  skipped: { packageId: string; reason: string }[];
  restored: string[];
  /** Started but never concluded: the interrupted case. */
  inFlight: string[];
  snapshotPath?: string;
  finished: boolean;
  status?: RunStatus;
}

/** Replays a journal into the state it describes. */
export function replay(events: JournalEvent[]): RunState {
  const state: RunState = {
    planned: [],
    removed: [],
    failed: [],
    skipped: [],
    restored: [],
    inFlight: [],
    finished: false,
  };
  const started = new Set<string>();
  const concluded = new Set<string>();

  for (const event of events) {
    switch (event.type) {
      case 'run-started':
        state.runId = event.runId;
        state.dryRun = event.dryRun;
        state.serial = event.serial;
        state.user = event.user;
        state.planned = [...event.planned];
        break;
      case 'snapshot-saved':
        state.snapshotPath = event.path;
        break;
      case 'step-started':
        started.add(event.packageId);
        break;
      case 'step-done':
        concluded.add(event.packageId);
        state.removed.push(event.packageId);
        break;
      case 'step-failed':
        concluded.add(event.packageId);
        state.failed.push({ packageId: event.packageId, reason: event.reason });
        break;
      case 'step-skipped':
        concluded.add(event.packageId);
        state.skipped.push({ packageId: event.packageId, reason: event.reason });
        break;
      case 'step-restored':
        state.restored.push(event.packageId);
        break;
      case 'run-finished':
        state.finished = true;
        state.status = event.status;
        break;
      case 'health-checked':
      case 'rollback-started':
      case 'step-restore-failed':
        break;
    }
  }

  state.inFlight = [...started].filter((id) => !concluded.has(id));
  return state;
}

/**
 * Runs that were never finished. These are what the app offers to undo on its
 * next launch, which is how an interrupted run stops being the owner's problem.
 */
export function findUnfinishedRuns(stateDir: string): { runId: string; path: string; state: RunState }[] {
  const dir = join(stateDir, 'runs');
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch {
    return [];
  }
  const unfinished: { runId: string; path: string; state: RunState }[] = [];
  for (const name of names) {
    if (!name.endsWith('.jsonl')) continue;
    const path = join(dir, name);
    const state = replay(readJournal(path));
    // A rehearsal changed nothing, so an unfinished one is not something the
    // owner needs to undo.
    if (!state.finished && state.dryRun !== true) {
      unfinished.push({ runId: name.replace(/\.jsonl$/, ''), path, state });
    }
  }
  return unfinished;
}
