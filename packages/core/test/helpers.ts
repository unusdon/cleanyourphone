import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadCatalog, type Catalog, type CatalogEntry } from '@cleanyourphone/catalog';
import {
  parseDumpsysPackages,
  parsePackageList,
  parsePackageUids,
  type PackageFacts,
} from '../src/adb/client.ts';
import type { Inventory } from '../src/device/inventory.ts';

export const fixture = (name: string): string =>
  readFileSync(join(import.meta.dirname, 'fixtures', name), 'utf8');

export const catalog = (): Catalog => loadCatalog();

/**
 * An inventory built from output captured off the real Android 13 device, so
 * guard tests run against a genuine package population rather than a handful
 * of invented rows.
 */
export function realInventory(overrides: Partial<Inventory> = {}): Inventory {
  const uids = parsePackageUids(fixture('pm-list-packages-U.txt'));
  const dumped = parseDumpsysPackages(fixture('dumpsys-package-packages.txt'));
  const systemIds = new Set(parsePackageList(fixture('pm-list-packages-s.txt')));
  const packages = new Map<string, PackageFacts>();

  for (const id of new Set([...uids.keys(), ...dumped.keys()])) {
    const dump = dumped.get(id);
    const uid = uids.get(id) ?? dump?.uid;
    packages.set(id, {
      id,
      ...(uid === undefined ? {} : { uid }),
      ...(dump?.sharedUser === undefined ? {} : { sharedUser: dump.sharedUser }),
      installed: true,
      apkRetained: true,
      system: systemIds.has(id),
    });
  }

  return {
    props: {
      manufacturer: 'Google',
      brand: 'google',
      model: 'sdk_gphone64_arm64',
      androidRelease: '13',
      sdk: 33,
    },
    oem: 'google',
    users: [{ id: 0, name: 'Owner', running: true }],
    user: 0,
    packages,
    capturedAt: '2026-12-01T00:00:00.000Z',
    ...overrides,
  };
}

/** An inventory containing exactly the packages given, for focused tests. */
export function inventoryOf(facts: Partial<PackageFacts>[]): Inventory {
  const packages = new Map<string, PackageFacts>();
  for (const partial of facts) {
    const id = partial.id ?? 'com.example.app';
    packages.set(id, {
      id,
      installed: true,
      apkRetained: true,
      system: true,
      ...partial,
    });
  }
  return { ...realInventory(), packages };
}

/** A catalog containing one entry plus the real protected list. */
export function catalogWith(entries: CatalogEntry[]): Catalog {
  const base = loadCatalog();
  const map = new Map(base.entries);
  for (const entry of entries) map.set(entry.id, entry);
  return { ...base, entries: map };
}

export function entry(overrides: Partial<CatalogEntry> = {}): CatalogEntry {
  return {
    id: 'com.example.bloat',
    label: 'Example preinstalled app',
    publisher: 'Example Corp',
    summary: 'An app the manufacturer installed that you did not ask for.',
    category: 'preinstalled-app',
    tier: 'safe',
    appliesTo: { oems: ['*'] },
    removal: 'uninstall-user',
    evidence: [
      {
        kind: 'maintainer-analysis',
        note: 'Self-contained app with no system dependants.',
        date: '2026-12-01',
      },
    ],
    verification: { status: 'community-reported' },
    ...overrides,
  };
}
