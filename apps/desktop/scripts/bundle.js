/**
 * Bundles the main process into one file.
 *
 * pnpm links workspace packages as symlinks, which electron-builder does not
 * reliably follow into an installer. Rather than fight the packager or flatten
 * the whole workspace, the main process is bundled with its workspace
 * dependencies inlined, so what ships has no node_modules at all.
 *
 * Electron itself stays external: it is provided by the runtime, not by us.
 */
import { build } from 'esbuild';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

const result = await build({
  entryPoints: [join(root, 'src/main/index.ts')],
  outfile: join(root, 'dist/main-bundle.cjs'),
  bundle: true,
  platform: 'node',
  // Must match the Node that Electron embeds. Electron 45 ships Node 24;
  // targeting lower just means esbuild transpiles syntax that would have run
  // natively, and targeting higher ships syntax the runtime cannot parse.
  target: 'node24',
  // CommonJS: Electron's ESM main support is still awkward, and a packaged app
  // has no reason to care which module system it was written in.
  format: 'cjs',
  external: ['electron'],
  sourcemap: true,
  minify: false,
  logLevel: 'info',
  define: { 'process.env.NODE_ENV': '"production"' },
  metafile: true,
});

const bytes = Object.values(result.metafile.outputs).reduce((total, out) => total + out.bytes, 0);
process.stdout.write(`bundled main process: ${(bytes / 1024).toFixed(0)} KB\n`);
