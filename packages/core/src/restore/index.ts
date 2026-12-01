/**
 * Undo.
 *
 * Restores run in reverse order of removal, because a package removed later may
 * depend on one removed earlier. Every attempt is journaled, and a restore that
 * fails is reported rather than swallowed: an owner who is told "two of twelve
 * could not be put back, here they are" is in a far better position than one
 * told "done".
 */
import type { AdbClient } from '../adb/client.ts';
import type { Journal } from '../execute/journal.ts';
import type { Logger } from '../log/index.ts';

export interface RestoreOutcome {
  restored: string[];
  failed: { packageId: string; reason: string }[];
}

export interface RestoreOptions {
  client: AdbClient;
  user: number;
  packages: string[];
  journal?: Journal | undefined;
  logger?: Logger | undefined;
  onProgress?: (done: number, total: number, packageId: string) => void;
}

export async function restorePackages(options: RestoreOptions): Promise<RestoreOutcome> {
  const { client, user, packages, journal, logger, onProgress } = options;
  const outcome: RestoreOutcome = { restored: [], failed: [] };
  const ordered = [...packages].reverse();

  let done = 0;
  for (const packageId of ordered) {
    const result = await client.installExisting(packageId, user);
    done += 1;
    onProgress?.(done, ordered.length, packageId);

    if (result.ok) {
      outcome.restored.push(packageId);
      journal?.append({ type: 'step-restored', at: new Date().toISOString(), packageId });
    } else {
      const reason = result.reason ?? 'unknown error';
      outcome.failed.push({ packageId, reason });
      journal?.append({
        type: 'step-restore-failed',
        at: new Date().toISOString(),
        packageId,
        reason,
      });
      logger?.warn('restore.failed', 'a package could not be put back', { packageId, reason });
    }
  }

  return outcome;
}
