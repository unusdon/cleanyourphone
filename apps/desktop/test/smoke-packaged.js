#!/usr/bin/env node
/**
 * Verifies a *packaged* application, not the development tree.
 *
 * The in-tree smoke test cannot catch packaging mistakes, because in the
 * development tree every file exists whether or not the packager was told to
 * ship it. A missing file there is invisible; in an installer it is a window
 * that loads, exposes its bridge, and then silently never progresses — which
 * is exactly the bug this test was written after.
 *
 * It launches the built app against the stub adb and watches which commands
 * the app issues. Reaching the review screen is impossible without issuing
 * them, so the command log is proof the whole chain works end to end.
 *
 * Usage: node test/smoke-packaged.js <path to the built .app or executable>
 */
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const target = process.argv[2];
if (!target) {
  process.stderr.write('usage: node test/smoke-packaged.js <path to built app>\n');
  process.exit(2);
}

/**
 * Accepts a .app bundle, an AppImage, or the executable itself.
 *
 * For a bundle the executable name comes from Info.plist rather than from the
 * folder name: they usually match, but a renamed bundle still has to work, and
 * a test that cannot find the binary reports a failure that has nothing to do
 * with the application.
 */
function executableFor(path) {
  const full = resolve(path);
  if (!existsSync(full)) throw new Error(`No such path: ${full}`);

  if (full.endsWith('.app')) {
    const plist = join(full, 'Contents', 'Info.plist');
    let name = full.split('/').at(-1).replace(/\.app$/, '');
    try {
      const xml = readFileSync(plist, 'utf8');
      const match = /<key>CFBundleExecutable<\/key>\s*<string>([^<]+)<\/string>/.exec(xml);
      if (match?.[1]) name = match[1];
    } catch {
      // Fall back to the bundle name.
    }
    const exe = join(full, 'Contents', 'MacOS', name);
    if (!existsSync(exe)) throw new Error(`No executable inside the bundle: ${exe}`);
    return exe;
  }

  if (statSync(full).isDirectory()) throw new Error(`Not an executable: ${full}`);
  return full;
}

const exe = executableFor(target);
const here = import.meta.dirname;
const stateDir = mkdtempSync(join(tmpdir(), 'cyp-packaged-'));
const adbLog = join(stateDir, 'adb-calls.txt');

const failures = [];
const check = (description, ok) => {
  process.stdout.write(`  ${ok ? 'ok  ' : 'FAIL'}  ${description}\n`);
  if (!ok) failures.push(description);
};

process.stdout.write(`verifying the packaged app\n  ${exe}\n\n`);

const child = spawn(exe, [], {
  env: {
    ...process.env,
    CLEANYOURPHONE_ADB: join(here, 'stub-adb.js'),
    CLEANYOURPHONE_STATE_DIR: stateDir,
    STUB_ADB_LOG: adbLog,
  },
  stdio: ['ignore', 'pipe', 'pipe'],
});

let output = '';
let spawnError;
child.stdout.on('data', (chunk) => void (output += chunk));
child.stderr.on('data', (chunk) => void (output += chunk));
child.on('error', (error) => void (spawnError = error));

const readCalls = () => {
  try {
    return readFileSync(adbLog, 'utf8').split('\n').filter((line) => line.trim() !== '');
  } catch {
    return [];
  }
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Reaching the review screen requires the full inventory, so wait for the
// most expensive call rather than the first one.
const deadline = Date.now() + 60_000;
let calls = [];
while (Date.now() < deadline) {
  calls = readCalls();
  if (calls.some((call) => call.startsWith('shell dumpsys package packages'))) break;
  if (child.exitCode !== null) break;
  await sleep(500);
}

child.kill();
await sleep(500);
if (child.exitCode === null) child.kill('SIGKILL');

check('the app launched', spawnError === undefined);
check('the app did not report an error', !output.includes('Error:'));
check('it asked which devices are attached', calls.some((c) => c === 'devices -l'));
check('it read the device properties', calls.some((c) => c.startsWith('shell getprop')));
check('it listed the user profiles', calls.some((c) => c === 'shell pm list users'));
check(
  'it listed packages with their uids, which the guard depends on',
  calls.some((c) => c.includes('pm list packages') && c.includes('-U')),
);
check(
  'it read shared user ids in one bulk call',
  calls.filter((c) => c.startsWith('shell dumpsys package packages')).length === 1,
);
check('it changed nothing on the device', !calls.some((c) => c.includes('pm uninstall')));

if (failures.length > 0) {
  process.stdout.write(`\nadb commands the app issued (${calls.length}):\n`);
  for (const call of calls) process.stdout.write(`  ${call}\n`);
  if (output.trim()) process.stdout.write(`\napp output:\n${output.slice(0, 2000)}\n`);
}

rmSync(stateDir, { recursive: true, force: true });
process.stdout.write(
  failures.length === 0
    ? '\npackaged app verified\n'
    : `\npackaged app failed: ${failures.length} check(s)\n`,
);
process.exit(failures.length === 0 ? 0 : 1);
