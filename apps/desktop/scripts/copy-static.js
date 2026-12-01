/**
 * Copies the window's static files and the preload script into dist.
 *
 * The preload is hand-authored CommonJS rather than compiled TypeScript so the
 * window can keep `sandbox: true`. Electron only permits an ES module preload
 * with the sandbox disabled, and context isolation plus a sandboxed renderer is
 * worth more than the convenience of one more TypeScript file.
 */
import { copyFileSync, mkdirSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..');

const copies = [
  ['src/preload/preload.cjs', 'dist/preload/preload.cjs'],
];

for (const name of readdirSync(join(root, 'src/renderer'))) {
  if (name.endsWith('.html') || name.endsWith('.css')) {
    copies.push([`src/renderer/${name}`, `dist/renderer/${name}`]);
  }
}

for (const [from, to] of copies) {
  const target = join(root, to);
  mkdirSync(dirname(target), { recursive: true });
  copyFileSync(join(root, from), target);
  process.stdout.write(`copied ${from} -> ${to}\n`);
}
