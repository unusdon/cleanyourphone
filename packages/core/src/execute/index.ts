/**
 * The run.
 *
 * Order matters and is not negotiable:
 *
 *   1. judge every selected package, and drop anything the guard refuses
 *   2. write the restore point to disk and flush it
 *   3. journal the intent before the first device change
 *   4. remove one package at a time, journaling before and after each
 *   5. check the phone's health periodically, not only at the end
 *   6. put everything back automatically if the phone stops answering
 *
 * Step 2 before step 4 is the whole safety argument. Step 5 exists because
 * finding out at the end that a phone died twenty packages ago means restoring
 * twenty packages to a device that may no longer be listening.
 */
import { randomUUID } from 'node:crypto';
import type { Catalog, Tier } from '@cleanyourphone/catalog';
import type { AdbClient } from '../adb/client.ts';
import type { Inventory } from '../device/inventory.ts';
import { judge, tierRank, type Verdict } from '../guard/index.ts';
import { checkHealth, type HealthResult } from '../health/index.ts';
import type { Logger } from '../log/index.ts';
import { restorePackages, type RestoreOutcome } from '../restore/index.ts';
import { buildSnapshot, writeSnapshot } from '../snapshot/index.ts';
import { Journal, type RunStatus } from './journal.ts';

export interface Progress {
  phase: 'preparing' | 'removing' | 'checking' | 'rolling-back' | 'done';
  done: number;
  total: number;
  packageId?: string;
  /** A sentence the UI can show as-is. */
  message: string;
}

export interface RunOptions {
  client: AdbClient;
  inventory: Inventory;
  catalog: Catalog;
  /** Packages the owner chose. Anything the guard refuses is dropped, not attempted. */
  selection: string[];
  /** Directory for journals and restore points. */
  stateDir: string;
  serial: string;
  /** Highest tier permitted in this run. Defaults to caution. */
  allowTier?: Tier;
  /** Run every check and write every journal entry, but change nothing. */
  dryRun?: boolean;
  /** Health check cadence, in packages. */
  healthCheckEvery?: number;
  logger?: Logger;
  onProgress?: (progress: Progress) => void;
}

export interface RunResult {
  runId: string;
  status: RunStatus;
  removed: string[];
  failed: { packageId: string; reason: string }[];
  /** Selected but refused by the guard. Never attempted. */
  refused: { packageId: string; reasons: string[] }[];
  /** Selected but above the permitted tier. */
  skipped: { packageId: string; reason: string }[];
  health: HealthResult;
  rollback?: RestoreOutcome;
  snapshotPath: string;
  journalPath: string;
  dryRun: boolean;
}

export async function run(options: RunOptions): Promise<RunResult> {
  const {
    client,
    inventory,
    catalog,
    selection,
    stateDir,
    serial,
    allowTier = 'caution',
    dryRun = false,
    healthCheckEvery = 10,
    logger,
    onProgress,
  } = options;

  const runId = `${new Date().toISOString().replace(/[:.]/g, '-')}-${randomUUID().slice(0, 8)}`;
  const log = logger?.child({ runId });
  const journal = new Journal(stateDir, runId);

  onProgress?.({ phase: 'preparing', done: 0, total: selection.length, message: 'Checking what is safe to remove…' });

  // 1 — judge everything. The guard is the only thing that decides what may be
  // attempted; the selection is a request, not an instruction.
  const refused: { packageId: string; reasons: string[] }[] = [];
  const skipped: { packageId: string; reason: string }[] = [];
  const approved: string[] = [];

  for (const packageId of selection) {
    const verdict: Verdict = judge(packageId, { inventory, catalog });
    if (!verdict.allowed) {
      refused.push({ packageId, reasons: verdict.refusals.map((refusal) => refusal.message) });
      continue;
    }
    if (tierRank(verdict.effectiveTier) > tierRank(allowTier)) {
      skipped.push({
        packageId,
        reason: `Needs a higher risk setting than this run allows (${verdict.effectiveTier}).`,
      });
      continue;
    }
    approved.push(packageId);
  }

  log?.info('run.planned', 'run prepared', {
    requested: selection.length,
    approved: approved.length,
    refused: refused.length,
    skipped: skipped.length,
    dryRun,
  });

  // 2 — restore point on disk before anything changes.
  const snapshot = buildSnapshot({ runId, serial, inventory });
  const snapshotPath = writeSnapshot(stateDir, snapshot, log);

  // 3 — journal the intent.
  journal.append({
    type: 'run-started',
    at: new Date().toISOString(),
    runId,
    serial,
    model: inventory.props.model,
    oem: inventory.oem,
    sdk: inventory.props.sdk,
    user: inventory.user,
    planned: approved,
    dryRun,
  });
  journal.append({
    type: 'snapshot-saved',
    at: new Date().toISOString(),
    path: snapshotPath,
    installed: snapshot.installed.length,
  });
  for (const item of skipped) {
    journal.append({ type: 'step-skipped', at: new Date().toISOString(), ...item });
  }

  // 4 — remove, one at a time.
  const removed: string[] = [];
  const failed: { packageId: string; reason: string }[] = [];
  let health: HealthResult = {
    ok: true,
    responsive: true,
    detail: 'No change was made.',
    missingSentinels: [],
  };
  let aborted = false;

  for (const [index, packageId] of approved.entries()) {
    journal.append({ type: 'step-started', at: new Date().toISOString(), packageId });
    onProgress?.({
      phase: 'removing',
      done: index,
      total: approved.length,
      packageId,
      message: `Removing ${catalog.entries.get(packageId)?.label ?? packageId}…`,
    });

    if (dryRun) {
      journal.append({ type: 'step-done', at: new Date().toISOString(), packageId });
      removed.push(packageId);
      continue;
    }

    let result: { ok: boolean; reason?: string };
    try {
      result = await client.uninstallForUser(packageId, inventory.user);
    } catch (error) {
      // A thrown error here usually means the cable went or the device stopped
      // answering. Treat it as a failure and let the health check decide.
      result = { ok: false, reason: error instanceof Error ? error.message : String(error) };
    }

    if (result.ok) {
      removed.push(packageId);
      journal.append({ type: 'step-done', at: new Date().toISOString(), packageId });
    } else {
      const reason = result.reason ?? 'unknown error';
      failed.push({ packageId, reason });
      journal.append({ type: 'step-failed', at: new Date().toISOString(), packageId, reason });
    }

    // 5 — interim health check, so a dying phone is caught early.
    const isLast = index === approved.length - 1;
    const dueForCheck = (index + 1) % healthCheckEvery === 0;
    if (!isLast && dueForCheck) {
      onProgress?.({
        phase: 'checking',
        done: index + 1,
        total: approved.length,
        message: 'Checking the phone is still happy…',
      });
      health = await checkHealth({ client, user: inventory.user, logger: log });
      journal.append({
        type: 'health-checked',
        at: new Date().toISOString(),
        ok: health.ok,
        detail: health.detail,
      });
      if (!health.ok) {
        aborted = true;
        break;
      }
    }
  }

  // Final check, unless an interim one already failed.
  if (!aborted) {
    onProgress?.({
      phase: 'checking',
      done: approved.length,
      total: approved.length,
      message: 'Checking the phone is still happy…',
    });
    health = dryRun
      ? { ok: true, responsive: true, detail: 'Nothing was changed.', missingSentinels: [] }
      : await checkHealth({ client, user: inventory.user, logger: log });
    journal.append({
      type: 'health-checked',
      at: new Date().toISOString(),
      ok: health.ok,
      detail: health.detail,
    });
  }

  // 6 — automatic rollback. Not offered, performed.
  let rollback: RestoreOutcome | undefined;
  let status: RunStatus;

  if (!health.ok && removed.length > 0 && !dryRun) {
    log?.error('run.rolling-back', 'phone unhealthy after changes, putting everything back', {
      detail: health.detail,
      packages: removed.length,
    });
    journal.append({
      type: 'rollback-started',
      at: new Date().toISOString(),
      reason: health.detail,
      packages: removed,
    });
    onProgress?.({
      phase: 'rolling-back',
      done: 0,
      total: removed.length,
      message: 'Something looks wrong. Putting everything back…',
    });

    // Give a rebooting device a chance to come back before trying to restore.
    await client.waitForDevice(120_000);
    rollback = await restorePackages({
      client,
      user: inventory.user,
      packages: removed,
      journal,
      logger: log,
      onProgress: (done, total, packageId) =>
        onProgress?.({
          phase: 'rolling-back',
          done,
          total,
          packageId,
          message: 'Putting everything back…',
        }),
    });
    status = 'rolled-back';
  } else if (aborted) {
    status = 'aborted';
  } else {
    status = failed.length > 0 ? 'completed-with-failures' : 'completed';
  }

  journal.append({ type: 'run-finished', at: new Date().toISOString(), status });
  onProgress?.({ phase: 'done', done: approved.length, total: approved.length, message: 'Finished.' });

  log?.info('run.finished', 'run complete', {
    status,
    removed: removed.length,
    failed: failed.length,
    refused: refused.length,
    rolledBack: rollback?.restored.length ?? 0,
  });

  return {
    runId,
    status,
    removed,
    failed,
    refused,
    skipped,
    health,
    ...(rollback ? { rollback } : {}),
    snapshotPath,
    journalPath: journal.path,
    dryRun,
  };
}
