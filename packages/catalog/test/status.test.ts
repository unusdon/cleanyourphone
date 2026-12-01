import { describe, expect, it } from 'vitest';
import { loadCatalogFiles } from '../src/load.ts';
import { computeCoverage, renderCoverage } from '../src/status.ts';
import type { CatalogFile } from '../src/types.ts';

const file = (source: string, entries: unknown[]): { name: string; data: CatalogFile } => ({
  name: `${source}.json`,
  data: { source, schemaVersion: 1, entries: entries as CatalogFile['entries'] },
});

const entry = (status: string, devices?: unknown[], tier = 'safe') => ({
  tier,
  verification: { status, ...(devices ? { devices } : {}) },
});

describe('computeCoverage', () => {
  it('counts every entry exactly once', () => {
    const coverage = computeCoverage([
      file('samsung', [entry('community-reported'), entry('unverified')]),
      file('xiaomi', [entry('device-tested', [{ model: 'Redmi Note 13', android: 14 }])]),
    ]);
    expect(coverage.totalEntries).toBe(3);
    expect(coverage.bySource.reduce((t, s) => t + s.entries, 0)).toBe(3);
  });

  it('separates the three verification statuses', () => {
    const coverage = computeCoverage([
      file('samsung', [
        entry('community-reported'),
        entry('community-reported'),
        entry('unverified'),
        entry('device-tested', [{ model: 'Galaxy A54', android: 14 }]),
      ]),
    ]);
    expect(coverage.bySource[0]).toMatchObject({
      entries: 4,
      deviceTested: 1,
      communityReported: 2,
      unverified: 1,
    });
  });

  it('collects the distinct hardware anything was tested on', () => {
    const coverage = computeCoverage([
      file('samsung', [
        entry('device-tested', [{ model: 'Galaxy A54', android: 14, skin: 'One UI 6.1' }]),
        entry('device-tested', [{ model: 'Galaxy A54', android: 14 }]),
        entry('device-tested', [{ model: 'Redmi Note 13', android: 14 }]),
      ]),
    ]);
    expect(coverage.devices).toHaveLength(2);
    expect(coverage.devices.find((d) => d.model === 'Galaxy A54')?.entries).toBe(2);
  });

  it('orders sources by how much they contain', () => {
    const coverage = computeCoverage([
      file('small', [entry('community-reported')]),
      file('large', [entry('community-reported'), entry('community-reported')]),
    ]);
    expect(coverage.bySource.map((s) => s.source)).toEqual(['large', 'small']);
  });

  it('handles an empty catalogue without dividing by zero', () => {
    const coverage = computeCoverage([]);
    expect(coverage).toMatchObject({ totalEntries: 0, bySource: [], devices: [] });
  });
});

describe('renderCoverage', () => {
  it('reports the real numbers from the shipped catalogue', () => {
    const coverage = computeCoverage(loadCatalogFiles());
    const table = renderCoverage(coverage);
    expect(table).toContain(`**${coverage.totalEntries}**`);
    expect(table).toContain('| Phones | Entries |');
  });

  it('names the hardware rather than implying there is more of it', () => {
    const table = renderCoverage(computeCoverage(loadCatalogFiles()));
    expect(table).toContain('Hardware this has actually been run on');
    expect(table).toContain('Pixel 3a emulator');
  });

  it('says plainly when nothing has been tested at all', () => {
    const table = renderCoverage(computeCoverage([file('samsung', [entry('community-reported')])]));
    expect(table).toContain('none is hardware-verified');
  });

  it('gives a manufacturer its readable name', () => {
    const table = renderCoverage(computeCoverage([file('xiaomi', [entry('community-reported')])]));
    expect(table).toContain('Xiaomi, Redmi, POCO');
  });

  it('falls back to the slug for a manufacturer we have no label for', () => {
    const table = renderCoverage(computeCoverage([file('brandnew', [entry('community-reported')])]));
    expect(table).toContain('brandnew');
  });

  it('pluralises entry counts', () => {
    const one = renderCoverage(
      computeCoverage([file('a', [entry('device-tested', [{ model: 'X', android: 13 }])])]),
    );
    expect(one).toContain('(1 entry)');
    const two = renderCoverage(
      computeCoverage([
        file('a', [
          entry('device-tested', [{ model: 'X', android: 13 }]),
          entry('device-tested', [{ model: 'X', android: 13 }]),
        ]),
      ]),
    );
    expect(two).toContain('(2 entries)');
  });
});

describe('the published table matches the catalogue', () => {
  it('is current in README.md', async () => {
    // The same assertion CI makes. A stale table would let the project
    // overstate how much of its data anyone has actually verified.
    const { readFileSync } = await import('node:fs');
    const { join } = await import('node:path');
    const readme = readFileSync(join(import.meta.dirname, '..', '..', '..', 'README.md'), 'utf8');
    const start = readme.indexOf('<!-- verification-status:start -->');
    const end = readme.indexOf('<!-- verification-status:end -->');
    expect(start, 'README is missing the generated-table markers').toBeGreaterThan(-1);

    // Normalised, because a Windows checkout has CRLF and the generated block
    // has LF; only the content is meant to be compared.
    const normalise = (text: string) => text.replace(/\r\n/g, '\n').trim();
    const published = readme.slice(start + '<!-- verification-status:start -->'.length, end);
    expect(normalise(published)).toBe(
      normalise(renderCoverage(computeCoverage(loadCatalogFiles()))),
    );
  });
});
