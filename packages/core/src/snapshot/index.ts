/**
 * Restore points.
 *
 * A snapshot is written before the first change of every run and is the
 * backstop for the case where the journal is lost, the app is killed or the
 * owner comes back a week later wanting everything undone. It records what was
 * installed, not what we intended to do, so it is useful even if the plan that
 * followed it is unknown.
 */
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Inventory } from '../device/inventory.ts';
import type { Logger } from '../log/index.ts';

export interface Snapshot {
  version: 1;
  runId: string;
  takenAt: string;
  device: {
    serial: string;
    manufacturer: string;
    model: string;
    androidRelease: string;
    sdk: number;
    oem: string;
  };
  user: number;
  /** Packages present for this user at snapshot time. */
  installed: string[];
  /** Packages whose apk is retained and can therefore be restored by the tool. */
  restorable: string[];
}

export function buildSnapshot(options: {
  runId: string;
  serial: string;
  inventory: Inventory;
}): Snapshot {
  const { runId, serial, inventory } = options;
  const installed: string[] = [];
  const restorable: string[] = [];

  for (const facts of inventory.packages.values()) {
    if (facts.installed) installed.push(facts.id);
    if (facts.system || facts.apkRetained) restorable.push(facts.id);
  }
  installed.sort();
  restorable.sort();

  return {
    version: 1,
    runId,
    takenAt: new Date().toISOString(),
    device: {
      serial,
      manufacturer: inventory.props.manufacturer,
      model: inventory.props.model,
      androidRelease: inventory.props.androidRelease,
      sdk: inventory.props.sdk,
      oem: inventory.oem,
    },
    user: inventory.user,
    installed,
    restorable,
  };
}

export function snapshotPath(stateDir: string, runId: string): string {
  return join(stateDir, 'snapshots', `${runId}.json`);
}

export function writeSnapshot(stateDir: string, snapshot: Snapshot, logger?: Logger): string {
  const path = snapshotPath(stateDir, snapshot.runId);
  mkdirSync(join(stateDir, 'snapshots'), { recursive: true });
  // Written in full and synchronously before any change touches the device: a
  // restore point that might not be on disk yet is not a restore point.
  writeFileSync(path, `${JSON.stringify(snapshot, null, 2)}\n`, { encoding: 'utf8', flush: true });
  logger?.info('snapshot.written', 'restore point saved before any change', {
    path,
    installed: snapshot.installed.length,
  });
  return path;
}

export function readSnapshot(path: string): Snapshot {
  const snapshot = JSON.parse(readFileSync(path, 'utf8')) as Snapshot;
  if (snapshot.version !== 1) {
    throw new Error(`Unsupported snapshot version ${String(snapshot.version)} in ${path}`);
  }
  return snapshot;
}

/** Snapshots on disk, newest first. */
export function listSnapshots(stateDir: string): Snapshot[] {
  const dir = join(stateDir, 'snapshots');
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch {
    return [];
  }
  const snapshots: Snapshot[] = [];
  for (const name of names) {
    if (!name.endsWith('.json')) continue;
    try {
      snapshots.push(readSnapshot(join(dir, name)));
    } catch {
      // A corrupt snapshot must not hide the good ones.
    }
  }
  return snapshots.sort((a, b) => b.takenAt.localeCompare(a.takenAt));
}

/**
 * What would have to be reinstalled to return the device to this snapshot.
 * Compares against a fresh inventory rather than trusting any journal.
 */
export function diffAgainst(snapshot: Snapshot, inventory: Inventory): {
  missing: string[];
  added: string[];
} {
  const nowInstalled = new Set(
    [...inventory.packages.values()].filter((facts) => facts.installed).map((facts) => facts.id),
  );
  const then = new Set(snapshot.installed);
  return {
    missing: snapshot.installed.filter((id) => !nowInstalled.has(id)).sort(),
    added: [...nowInstalled].filter((id) => !then.has(id)).sort(),
  };
}
