/**
 * Writes the verification table into the README, or checks it is current.
 *
 * `--check` is what CI runs: it fails when the published table no longer
 * matches the catalogue, so the project cannot quietly overstate how much of
 * its data anyone has verified.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadCatalogFiles } from './load.ts';
import { computeCoverage, renderCoverage } from './status.ts';

const START = '<!-- verification-status:start -->';
const END = '<!-- verification-status:end -->';

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const readmePath = join(repoRoot, 'README.md');

const block = renderCoverage(computeCoverage(loadCatalogFiles()));
const raw = readFileSync(readmePath, 'utf8');

// Compare on normalised line endings. A Windows checkout has CRLF and the
// generated block has LF, which would otherwise report the table as stale when
// every number in it is correct.
const readme = raw.replace(/\r\n/g, '\n');
const usesCrlf = raw.includes('\r\n');

const startAt = readme.indexOf(START);
const endAt = readme.indexOf(END);
if (startAt === -1 || endAt === -1) {
  console.error(`README.md is missing the ${START} / ${END} markers.`);
  process.exit(2);
}

const updated =
  readme.slice(0, startAt + START.length) + '\n\n' + block + '\n\n' + readme.slice(endAt);

if (process.argv.includes('--check')) {
  if (updated !== readme) {
    console.error(
      'The verification table in README.md is out of date.\nRun: pnpm docs:status',
    );
    process.exit(1);
  }
  console.log('verification table is current');
  process.exit(0);
}

// Write back in whatever convention the file already used.
writeFileSync(readmePath, usesCrlf ? updated.replace(/\n/g, '\r\n') : updated, 'utf8');
console.log('README.md verification table updated');
