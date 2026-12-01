/**
 * Verification coverage, computed from the catalogue rather than written by
 * hand.
 *
 * The honest answer to "how much of this has anyone actually checked on a real
 * phone?" changes every time an entry is added, and a hand-maintained table
 * would be out of date within a week. This derives it, and CI fails if the
 * published table no longer matches the data.
 */
import type { CatalogEntry, CatalogFile, DeviceTest } from './types.ts';

export interface SourceCoverage {
  /** Catalogue file this came from: 'samsung', 'xiaomi', 'google'… */
  source: string;
  entries: number;
  deviceTested: number;
  communityReported: number;
  unverified: number;
}

export interface Coverage {
  totalEntries: number;
  bySource: SourceCoverage[];
  /** Every distinct device any entry claims to have been tested on. */
  devices: { model: string; android: number; skin?: string; entries: number }[];
  byTier: Record<string, number>;
}

export function computeCoverage(files: { name: string; data: CatalogFile }[]): Coverage {
  const bySource: SourceCoverage[] = [];
  const byTier: Record<string, number> = {};
  const devices = new Map<string, { model: string; android: number; skin?: string; entries: number }>();
  let totalEntries = 0;

  for (const { data } of files) {
    const coverage: SourceCoverage = {
      source: data.source,
      entries: data.entries.length,
      deviceTested: 0,
      communityReported: 0,
      unverified: 0,
    };

    for (const entry of data.entries as CatalogEntry[]) {
      totalEntries += 1;
      byTier[entry.tier] = (byTier[entry.tier] ?? 0) + 1;

      if (entry.verification.status === 'device-tested') coverage.deviceTested += 1;
      else if (entry.verification.status === 'community-reported') coverage.communityReported += 1;
      else coverage.unverified += 1;

      for (const test of entry.verification.devices ?? ([] as DeviceTest[])) {
        const key = `${test.model}|${test.android}`;
        const existing = devices.get(key);
        if (existing) existing.entries += 1;
        else {
          devices.set(key, {
            model: test.model,
            android: test.android,
            ...(test.skin === undefined ? {} : { skin: test.skin }),
            entries: 1,
          });
        }
      }
    }
    bySource.push(coverage);
  }

  bySource.sort((a, b) => b.entries - a.entries);
  return {
    totalEntries,
    bySource,
    devices: [...devices.values()].sort((a, b) => a.model.localeCompare(b.model)),
    byTier,
  };
}

/** Human label for a catalogue file. Unknown sources fall back to their slug. */
const SOURCE_LABELS: Record<string, string> = {
  samsung: 'Samsung (One UI)',
  xiaomi: 'Xiaomi, Redmi, POCO',
  oppo: 'OPPO (ColorOS)',
  realme: 'realme',
  oneplus: 'OnePlus',
  vivo: 'vivo, iQOO',
  motorola: 'Motorola',
  honor: 'Honor',
  google: 'Google, Pixel, AOSP',
  thirdparty: 'Third-party preinstalls',
};

/** The markdown block published in the README, between its markers. */
export function renderCoverage(coverage: Coverage): string {
  const lines: string[] = [];

  lines.push(
    `The catalogue has **${coverage.totalEntries} entries**. This table is generated from the`,
    'catalogue data on every build, so it cannot drift out of date.',
    '',
    '| Phones | Entries | Checked on hardware | Community-reported | Unverified |',
    '| --- | ---: | ---: | ---: | ---: |',
  );

  for (const source of coverage.bySource) {
    const label = SOURCE_LABELS[source.source] ?? source.source;
    lines.push(
      `| ${label} | ${source.entries} | ${source.deviceTested} | ${source.communityReported} | ${source.unverified} |`,
    );
  }

  const tested = coverage.bySource.reduce((total, source) => total + source.deviceTested, 0);
  const reported = coverage.bySource.reduce((total, source) => total + source.communityReported, 0);
  const unverified = coverage.bySource.reduce((total, source) => total + source.unverified, 0);
  lines.push(`| **Total** | **${coverage.totalEntries}** | **${tested}** | **${reported}** | **${unverified}** |`);

  lines.push('', '**Hardware this has actually been run on:**', '');
  if (coverage.devices.length === 0) {
    lines.push('- Nothing yet. Every entry is reasoned and cited, none is hardware-verified.');
  } else {
    for (const device of coverage.devices) {
      const skin = device.skin ? `, ${device.skin}` : '';
      lines.push(
        `- **${device.model}** — Android ${device.android}${skin} (${device.entries} ${device.entries === 1 ? 'entry' : 'entries'})`,
      );
    }
  }

  return lines.join('\n');
}
