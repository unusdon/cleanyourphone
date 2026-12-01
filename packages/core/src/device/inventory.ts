/**
 * One snapshot of everything we know about the attached device, built from the
 * smallest number of adb calls that can answer every question the guard layer
 * and the UI need to ask.
 */
import type { AdbClient, AndroidUser, DeviceProps, PackageFacts } from '../adb/client.ts';
import { FIRST_APP_UID } from '../adb/client.ts';
import type { Logger } from '../log/index.ts';

/** OEM slug used to match catalog entries, derived from device properties. */
export type OemSlug =
  | 'samsung'
  | 'xiaomi'
  | 'oppo'
  | 'realme'
  | 'oneplus'
  | 'vivo'
  | 'motorola'
  | 'honor'
  | 'huawei'
  | 'google'
  | 'unknown';

export interface Inventory {
  props: DeviceProps;
  oem: OemSlug;
  users: AndroidUser[];
  /** The user the plan will act on. Always the owner (0) unless chosen otherwise. */
  user: number;
  packages: Map<string, PackageFacts>;
  capturedAt: string;
}

const OEM_BY_MANUFACTURER: Record<string, OemSlug> = {
  samsung: 'samsung',
  xiaomi: 'xiaomi',
  redmi: 'xiaomi',
  poco: 'xiaomi',
  oppo: 'oppo',
  realme: 'realme',
  oneplus: 'oneplus',
  vivo: 'vivo',
  iqoo: 'vivo',
  motorola: 'motorola',
  lenovo: 'motorola',
  honor: 'honor',
  huawei: 'huawei',
  google: 'google',
};

/**
 * Maps a manufacturer string to an OEM slug. Brand is consulted too, because
 * Redmi and POCO devices report Xiaomi as the manufacturer and the sub-brand
 * only in `ro.product.brand`.
 */
export function detectOem(props: Pick<DeviceProps, 'manufacturer' | 'brand'>): OemSlug {
  const manufacturer = props.manufacturer.trim().toLowerCase();
  const brand = props.brand.trim().toLowerCase();
  return OEM_BY_MANUFACTURER[manufacturer] ?? OEM_BY_MANUFACTURER[brand] ?? 'unknown';
}

/**
 * Builds the inventory with four adb calls: properties, users, two package
 * listings and one bulk dumpsys. The dumpsys call is the expensive one and is
 * what supplies shared user ids, which no cheaper command exposes.
 */
export async function buildInventory(
  client: AdbClient,
  options: { user?: number; logger?: Logger } = {},
): Promise<Inventory> {
  const logger = options.logger;
  const props = await client.props();
  const users = await client.users();
  const user = options.user ?? 0;

  if (!users.some((candidate) => candidate.id === user)) {
    throw new Error(
      `This phone has no user ${user}. Found: ${users.map((candidate) => candidate.id).join(', ')}.`,
    );
  }

  const installed = new Set(await client.listPackages({ user, kind: 'all' }));
  const retained = new Set(
    await client.listPackages({ user, kind: 'all', includeUninstalled: true }),
  );
  const systemIds = new Set(await client.listPackages({ user, kind: 'system' }));
  const uids = await client.packageUids(user);
  const dumped = await client.dumpsysPackages();

  const packages = new Map<string, PackageFacts>();
  for (const id of new Set([...installed, ...retained, ...systemIds, ...uids.keys(), ...dumped.keys()])) {
    const dump = dumped.get(id);
    const uid = uids.get(id) ?? dump?.uid;
    packages.set(id, {
      id,
      ...(uid === undefined ? {} : { uid }),
      ...(dump?.sharedUser === undefined ? {} : { sharedUser: dump.sharedUser }),
      installed: installed.has(id),
      apkRetained: retained.has(id),
      system: systemIds.has(id),
    });
  }

  const oem = detectOem(props);
  logger?.info('inventory.built', 'device inventory captured', {
    oem,
    model: props.model,
    android: props.androidRelease,
    sdk: props.sdk,
    packages: packages.size,
    systemUidPackages: [...packages.values()].filter(
      (facts) => facts.uid !== undefined && facts.uid < FIRST_APP_UID,
    ).length,
  });

  return { props, oem, users, user, packages, capturedAt: new Date().toISOString() };
}
