#!/usr/bin/env node
/**
 * A stand-in for adb that answers from the captured device fixtures.
 *
 * This is what lets the desktop app be tested end to end — real Electron, real
 * main process, real window — with no phone attached and nothing mutated. The
 * answers are the same bytes a real Android 13 device produced.
 */
import { readFileSync, appendFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const fixtures = join(
  dirname(fileURLToPath(import.meta.url)),
  '..',
  '..',
  '..',
  'packages',
  'core',
  'test',
  'fixtures',
);

const read = (name) => readFileSync(join(fixtures, name), 'utf8');

// Drop the device selector so matching is on the command itself.
let args = process.argv.slice(2);
if (args[0] === '-s') args = args.slice(2);
const line = args.join(' ');

// Every invocation is recorded, so a test can assert what the app asked for.
const journal = process.env['STUB_ADB_LOG'];
if (journal) appendFileSync(journal, `${line}\n`, 'utf8');

function answer() {
  if (line === 'devices -l') return read('devices-l.txt');
  if (line.startsWith('shell getprop')) return read('getprops.txt');
  if (line === 'shell pm list users') return read('pm-list-users.txt');
  if (line.startsWith('shell dumpsys package packages')) return read('dumpsys-package-packages.txt');
  if (line.startsWith('shell pm list packages')) {
    if (line.includes(' -U')) return read('pm-list-packages-U.txt');
    if (line.includes(' -s')) return read('pm-list-packages-s.txt');
    return read('pm-list-packages-U.txt').replace(/ uid:\d+/g, '');
  }
  if (line.startsWith('shell pm uninstall')) return 'Success\n';
  if (line.startsWith('shell cmd package install-existing')) {
    return `Package ${args.at(-1)} installed for user: 0\n`;
  }
  if (line === 'shell echo ok') return 'ok\n';
  if (line === 'wait-for-device') return '';
  return '';
}

process.stdout.write(answer());
