/**
 * Post-change health verification.
 *
 * A phone that has stopped answering is the signal that matters: it is what a
 * bootloop looks like from this side of the cable. When that happens we do not
 * ask the owner what to do, we put everything back.
 */
import type { AdbClient } from '../adb/client.ts';
import type { Logger } from '../log/index.ts';

export interface HealthResult {
  ok: boolean;
  /** One line suitable for showing the owner and for the journal. */
  detail: string;
  responsive: boolean;
  /** Sentinel packages that should still be present and are not. */
  missingSentinels: string[];
}

/**
 * Packages whose absence means something has gone badly wrong. We never remove
 * these, so if one has vanished mid-run the device state is not what we think.
 */
export const SENTINELS = [
  'com.android.systemui',
  'com.android.settings',
  'com.android.shell',
] as const;

export interface CheckOptions {
  client: AdbClient;
  user: number;
  logger?: Logger | undefined;
  /** How long to wait for the device to answer before calling it unresponsive. */
  timeoutMs?: number;
}

export async function checkHealth(options: CheckOptions): Promise<HealthResult> {
  const { client, user, logger, timeoutMs = 15_000 } = options;

  const responsive = await client.responsive(timeoutMs);
  if (!responsive) {
    const result: HealthResult = {
      ok: false,
      responsive: false,
      detail: 'The phone stopped responding.',
      missingSentinels: [],
    };
    logger?.error('health.unresponsive', 'device stopped answering after a change', {});
    return result;
  }

  let present: Set<string>;
  try {
    present = new Set(await client.listPackages({ user, kind: 'all' }));
  } catch {
    return {
      ok: false,
      responsive: true,
      detail: 'The phone answered but would not list its apps.',
      missingSentinels: [],
    };
  }

  const missingSentinels = SENTINELS.filter((id) => !present.has(id));
  if (missingSentinels.length > 0) {
    logger?.error('health.sentinel-missing', 'a package we never remove has gone', {
      missingSentinels,
    });
    return {
      ok: false,
      responsive: true,
      detail: 'Something essential is missing from the phone that should not be.',
      missingSentinels,
    };
  }

  return {
    ok: true,
    responsive: true,
    detail: 'The phone is responding normally.',
    missingSentinels: [],
  };
}
