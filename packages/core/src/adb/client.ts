/**
 * Typed adb operations.
 *
 * Every parser here was written against output captured from a real Android 13
 * device rather than from documentation, and the exact strings are recorded in
 * the test fixtures so that an OEM changing its output breaks a test instead of
 * a phone.
 */
import type { Logger } from '../log/index.ts';
import type { Transport } from './transport.ts';

export interface AttachedDevice {
  serial: string;
  /** 'device' is ready. 'unauthorized' means the owner has not accepted the prompt. */
  state: 'device' | 'unauthorized' | 'offline' | 'recovery' | 'sideload' | 'unknown';
  model?: string;
  product?: string;
}

export interface DeviceProps {
  manufacturer: string;
  brand: string;
  model: string;
  /** Marketing version, e.g. '13'. */
  androidRelease: string;
  /** API level, e.g. 33. */
  sdk: number;
  securityPatch?: string;
}

export interface AndroidUser {
  id: number;
  name: string;
  running: boolean;
}

export interface PackageFacts {
  id: string;
  /** Linux uid. Anything below 10000 is a system process uid, not an app uid. */
  uid?: number;
  /** Shared user id name, e.g. 'android.uid.system', when the package has one. */
  sharedUser?: string;
  /** Present for the queried user right now. */
  installed: boolean;
  /** The apk is still on the device, so `install-existing` can bring it back. */
  apkRetained: boolean;
  system: boolean;
}

export class AdbError extends Error {
  constructor(
    message: string,
    readonly detail: { args: string[]; code: number | null; stdout: string; stderr: string },
  ) {
    super(message);
    this.name = 'AdbError';
  }
}

/** Shared user ids whose members must never be touched. */
export const CRITICAL_SHARED_USERS = new Set([
  'android.uid.system',
  'android.uid.systemui',
  'android.uid.phone',
  'android.uid.shell',
  'android.uid.networkstack',
  'android.uid.nfc',
  'android.uid.se',
  'android.uid.bluetooth',
]);

/** Below this, a uid belongs to a system process rather than an installed app. */
export const FIRST_APP_UID = 10_000;

const PACKAGE_LINE = /^package:(\S+)/;
const PACKAGE_WITH_UID = /^package:(\S+)\s+uid:(\d+)/;
const USER_LINE = /UserInfo\{(\d+):([^:]*):[^}]*\}(\s+running)?/;
const DUMPSYS_PACKAGE_HEADER = /^\s{2}Package \[([^\]]+)\]/;
const DUMPSYS_SHARED_USER = /^\s+sharedUser=SharedUserSetting\{\S+\s+(\S+)\/\d+\}/;
const DUMPSYS_USER_ID = /^\s+userId=(\d+)/;

export function parseDevices(stdout: string): AttachedDevice[] {
  const devices: AttachedDevice[] = [];
  for (const line of stdout.split('\n')) {
    const trimmed = line.trim();
    if (trimmed === '' || trimmed.startsWith('List of devices')) continue;
    if (trimmed.startsWith('*')) continue; // daemon start-up chatter
    const [serial, state, ...rest] = trimmed.split(/\s+/);
    if (!serial || !state) continue;
    const tags = new Map<string, string>();
    for (const token of rest) {
      const index = token.indexOf(':');
      if (index > 0) tags.set(token.slice(0, index), token.slice(index + 1));
    }
    const known = ['device', 'unauthorized', 'offline', 'recovery', 'sideload'] as const;
    devices.push({
      serial,
      state: (known as readonly string[]).includes(state)
        ? (state as AttachedDevice['state'])
        : 'unknown',
      ...(tags.has('model') ? { model: tags.get('model') as string } : {}),
      ...(tags.has('product') ? { product: tags.get('product') as string } : {}),
    });
  }
  return devices;
}

export function parsePackageList(stdout: string): string[] {
  const ids: string[] = [];
  for (const line of stdout.split('\n')) {
    const match = PACKAGE_LINE.exec(line.trim());
    if (match?.[1]) ids.push(match[1]);
  }
  return ids;
}

export function parsePackageUids(stdout: string): Map<string, number> {
  const uids = new Map<string, number>();
  for (const line of stdout.split('\n')) {
    const match = PACKAGE_WITH_UID.exec(line.trim());
    if (match?.[1] && match[2]) uids.set(match[1], Number.parseInt(match[2], 10));
  }
  return uids;
}

export function parseUsers(stdout: string): AndroidUser[] {
  const users: AndroidUser[] = [];
  for (const line of stdout.split('\n')) {
    const match = USER_LINE.exec(line);
    if (!match?.[1]) continue;
    users.push({
      id: Number.parseInt(match[1], 10),
      name: match[2] ?? '',
      running: Boolean(match[3]),
    });
  }
  return users;
}

/**
 * Extracts shared user ids and uids from one bulk `dumpsys package packages`
 * call. Measured at roughly three seconds for ~190 packages, which is why this
 * runs once per inventory rather than once per package.
 */
export function parseDumpsysPackages(stdout: string): Map<string, { uid?: number; sharedUser?: string }> {
  const facts = new Map<string, { uid?: number; sharedUser?: string }>();
  let current: string | undefined;

  for (const line of stdout.split('\n')) {
    const header = DUMPSYS_PACKAGE_HEADER.exec(line);
    if (header?.[1]) {
      current = header[1];
      if (!facts.has(current)) facts.set(current, {});
      continue;
    }
    if (!current) continue;

    const shared = DUMPSYS_SHARED_USER.exec(line);
    if (shared?.[1]) {
      const entry = facts.get(current);
      if (entry && entry.sharedUser === undefined) entry.sharedUser = shared[1];
      continue;
    }
    const uid = DUMPSYS_USER_ID.exec(line);
    if (uid?.[1]) {
      const entry = facts.get(current);
      if (entry && entry.uid === undefined) entry.uid = Number.parseInt(uid[1], 10);
    }
  }
  return facts;
}

/**
 * First meaningful line of adb output, for use as a failure reason. adb is
 * inconsistent about which stream it writes errors to, so callers hand us both.
 */
function firstLine(text: string): string {
  const trimmed = text.trim();
  if (trimmed === '') return 'adb returned no output';
  return trimmed.split('\n')[0] ?? trimmed;
}

/** `Success` on removal; `Failure [not installed for 0]` and friends otherwise. */
export function parseUninstallResult(stdout: string, stderr: string): { ok: boolean; reason?: string } {
  const text = `${stdout}\n${stderr}`;
  if (/^\s*Success\s*$/m.test(text)) return { ok: true };
  const failure = /Failure \[([^\]]*)\]/.exec(text);
  if (failure?.[1]) return { ok: false, reason: failure[1] };
  return { ok: false, reason: firstLine(text) };
}

/** `Package <id> installed for user: 0` on success. */
export function parseInstallExistingResult(
  stdout: string,
  stderr: string,
): { ok: boolean; reason?: string } {
  const text = `${stdout}\n${stderr}`;
  if (/installed for user:\s*\d+/.test(text)) return { ok: true };
  const notFound = /NameNotFoundException: (.*)$/m.exec(text);
  if (notFound?.[1]) return { ok: false, reason: notFound[1].trim() };
  return { ok: false, reason: firstLine(text) };
}

export class AdbClient {
  readonly #transport: Transport;
  readonly #logger: Logger | undefined;

  constructor(transport: Transport, logger?: Logger) {
    this.#transport = transport;
    this.#logger = logger;
  }

  async #run(args: string[], timeoutMs?: number): Promise<string> {
    const result = await this.#transport.exec(args, timeoutMs === undefined ? {} : { timeoutMs });
    if (result.code !== 0) {
      throw new AdbError(`adb ${args.join(' ')} failed`, { args, ...result });
    }
    return result.stdout;
  }

  async devices(): Promise<AttachedDevice[]> {
    return parseDevices(await this.#run(['devices', '-l']));
  }

  async props(): Promise<DeviceProps> {
    // One shell invocation for all six properties: six round trips is a visible
    // pause on a slow USB link.
    const stdout = await this.#run([
      'shell',
      [
        'getprop ro.product.manufacturer',
        'getprop ro.product.brand',
        'getprop ro.product.model',
        'getprop ro.build.version.release',
        'getprop ro.build.version.sdk',
        'getprop ro.build.version.security_patch',
      ].join('; '),
    ]);
    const [manufacturer = '', brand = '', model = '', androidRelease = '', sdk = '', patch = ''] =
      stdout.split('\n').map((line) => line.trim());
    return {
      manufacturer,
      brand,
      model,
      androidRelease,
      sdk: Number.parseInt(sdk, 10) || 0,
      ...(patch === '' ? {} : { securityPatch: patch }),
    };
  }

  async users(): Promise<AndroidUser[]> {
    return parseUsers(await this.#run(['shell', 'pm', 'list', 'users']));
  }

  async listPackages(options: {
    user: number;
    kind?: 'all' | 'system' | 'third-party';
    includeUninstalled?: boolean;
  }): Promise<string[]> {
    const args = ['shell', 'pm', 'list', 'packages', '--user', String(options.user)];
    if (options.kind === 'system') args.push('-s');
    if (options.kind === 'third-party') args.push('-3');
    if (options.includeUninstalled) args.push('-u');
    return parsePackageList(await this.#run(args));
  }

  async packageUids(user: number): Promise<Map<string, number>> {
    return parsePackageUids(
      await this.#run(['shell', 'pm', 'list', 'packages', '--user', String(user), '-U']),
    );
  }

  async dumpsysPackages(): Promise<Map<string, { uid?: number; sharedUser?: string }>> {
    // Generous ceiling: this is the slowest call we make, ~3s on a fast device
    // and considerably worse over a congested wireless link.
    return parseDumpsysPackages(await this.#run(['shell', 'dumpsys', 'package', 'packages'], 120_000));
  }

  async uninstallForUser(packageId: string, user: number): Promise<{ ok: boolean; reason?: string }> {
    // -k keeps the apk and its data, which is what makes install-existing work
    // later. Without it the removal is not reversible.
    const result = await this.#transport.exec([
      'shell',
      'pm',
      'uninstall',
      '-k',
      '--user',
      String(user),
      packageId,
    ]);
    const parsed = parseUninstallResult(result.stdout, result.stderr);
    this.#logger?.info('adb.uninstall', 'uninstall attempt finished', {
      packageId,
      user,
      ok: parsed.ok,
      ...(parsed.reason === undefined ? {} : { reason: parsed.reason }),
    });
    return parsed;
  }

  async installExisting(packageId: string, user: number): Promise<{ ok: boolean; reason?: string }> {
    const result = await this.#transport.exec([
      'shell',
      'cmd',
      'package',
      'install-existing',
      '--user',
      String(user),
      packageId,
    ]);
    const parsed = parseInstallExistingResult(result.stdout, result.stderr);
    this.#logger?.info('adb.restore', 'restore attempt finished', {
      packageId,
      user,
      ok: parsed.ok,
      ...(parsed.reason === undefined ? {} : { reason: parsed.reason }),
    });
    return parsed;
  }

  /** True when the device answers at all. Used as the post-change health probe. */
  async responsive(timeoutMs = 10_000): Promise<boolean> {
    try {
      const result = await this.#transport.exec(['shell', 'echo', 'ok'], { timeoutMs });
      return result.code === 0 && result.stdout.includes('ok');
    } catch {
      return false;
    }
  }

  async waitForDevice(timeoutMs = 120_000): Promise<boolean> {
    try {
      const result = await this.#transport.exec(['wait-for-device'], { timeoutMs });
      return result.code === 0;
    } catch {
      return false;
    }
  }
}
