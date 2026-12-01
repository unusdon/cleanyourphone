import { readFileSync, readdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { CatalogEntry, CatalogFile } from './types.ts';
import type { ProtectedList } from './validate.ts';

/**
 * Absolute path to the shipped `data/` directory.
 *
 * This resolves relative to this module's own location, which only works when
 * the package is loaded as a real file. Bundlers that emit CommonJS leave
 * `import.meta.url` empty, and silently resolving to the wrong directory would
 * surface much later as a baffling "catalogue is empty". Fail here instead,
 * and tell the caller what to do.
 */
export function dataDir(): string {
  const url = import.meta.url as string | undefined;
  if (!url) {
    throw new Error(
      'Cannot locate the catalogue data directory: this build has no module path. ' +
        'Pass an explicit root to loadCatalog(), for example the directory you ship the data in.',
    );
  }
  return join(dirname(fileURLToPath(url)), '..', 'data');
}

function readJson<T>(path: string): T {
  try {
    return JSON.parse(readFileSync(path, 'utf8')) as T;
  } catch (cause) {
    throw new Error(`Could not read catalog file ${path}`, { cause });
  }
}

/** Every catalog data file, in a stable order, excluding the protected list. */
export function listCatalogFiles(root = dataDir()): string[] {
  const files: string[] = [];
  for (const name of readdirSync(root).sort()) {
    if (name === 'protected.json') continue;
    if (name.endsWith('.json')) files.push(join(root, name));
  }
  const oemDir = join(root, 'oem');
  for (const name of readdirSync(oemDir).sort()) {
    if (name.endsWith('.json')) files.push(join(oemDir, name));
  }
  return files;
}

export function loadCatalogFiles(root = dataDir()): { name: string; data: CatalogFile }[] {
  return listCatalogFiles(root).map((path) => ({
    name: path.slice(root.length + 1),
    data: readJson<CatalogFile>(path),
  }));
}

export function loadProtectedList(root = dataDir()): ProtectedList {
  return readJson<ProtectedList>(join(root, 'protected.json'));
}

/**
 * The catalog as the rest of the application consumes it: every entry indexed
 * by package name, plus the protected list kept separate so that no code path
 * can accidentally treat a protected package as a catalog entry.
 */
export interface Catalog {
  entries: Map<string, CatalogEntry>;
  protectedIds: Map<string, string>;
  protectedPatterns: { regex: RegExp; reason: string }[];
}

export function loadCatalog(root = dataDir()): Catalog {
  const entries = new Map<string, CatalogEntry>();
  for (const { data } of loadCatalogFiles(root)) {
    for (const entry of data.entries) entries.set(entry.id, entry);
  }

  const list = loadProtectedList(root);
  return {
    entries,
    protectedIds: new Map(list.packages.map((item) => [item.id, item.reason])),
    protectedPatterns: list.patterns.map((item) => ({
      regex: new RegExp(item.pattern),
      reason: item.reason,
    })),
  };
}
