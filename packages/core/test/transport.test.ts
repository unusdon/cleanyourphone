import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  AdbMissingError,
  AdbTimeoutError,
  DEFAULT_TIMEOUT_MS,
  ProcessTransport,
} from '../src/adb/transport.ts';
import { memorySink, Logger } from '../src/log/index.ts';

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'cyp-transport-'));
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

/** Writes an executable stand-in for adb that behaves as the script says. */
function stubAdb(body: string): string {
  const path = join(dir, 'adb');
  writeFileSync(path, `#!/bin/sh\n${body}\n`, 'utf8');
  chmodSync(path, 0o755);
  return path;
}

describe('ProcessTransport against a real child process', () => {
  it('returns stdout and a zero exit code', async () => {
    const adbPath = stubAdb('echo "List of devices attached"');
    const result = await new ProcessTransport({ adbPath }).exec(['devices']);
    expect(result.code).toBe(0);
    expect(result.stdout).toContain('List of devices attached');
  });

  it('returns a non-zero exit code without throwing', async () => {
    const adbPath = stubAdb('echo "error: device offline" >&2\nexit 1');
    const result = await new ProcessTransport({ adbPath }).exec(['shell', 'echo', 'hi']);
    expect(result.code).toBe(1);
    expect(result.stderr).toContain('device offline');
  });

  it('passes the arguments through verbatim', async () => {
    const adbPath = stubAdb('echo "$@"');
    const result = await new ProcessTransport({ adbPath }).exec([
      'shell',
      'pm',
      'uninstall',
      '-k',
      '--user',
      '0',
      'com.example.app',
    ]);
    expect(result.stdout.trim()).toBe('shell pm uninstall -k --user 0 com.example.app');
  });

  it('targets a specific device when a serial is given', async () => {
    const adbPath = stubAdb('echo "$@"');
    const transport = new ProcessTransport({ adbPath, serial: 'emulator-5554' });
    const result = await transport.exec(['shell', 'echo', 'ok']);
    expect(result.stdout.trim()).toBe('-s emulator-5554 shell echo ok');
  });

  it('raises a clear error when the adb binary is not there', async () => {
    const transport = new ProcessTransport({ adbPath: join(dir, 'definitely-not-here') });
    await expect(transport.exec(['devices'])).rejects.toBeInstanceOf(AdbMissingError);
  });

  it('gives up on a device that never answers, rather than hanging', async () => {
    const adbPath = stubAdb('sleep 10');
    const transport = new ProcessTransport({ adbPath });
    await expect(transport.exec(['shell', 'echo', 'ok'], { timeoutMs: 150 })).rejects.toBeInstanceOf(
      AdbTimeoutError,
    );
  });

  it('names the command and the limit in a timeout, for the log', async () => {
    const adbPath = stubAdb('sleep 10');
    const transport = new ProcessTransport({ adbPath });
    await expect(
      transport.exec(['shell', 'dumpsys', 'package'], { timeoutMs: 120 }),
    ).rejects.toThrow(/dumpsys package did not finish within 120ms/);
  });

  it('applies its own default timeout when a call does not specify one', async () => {
    const adbPath = stubAdb('sleep 10');
    const transport = new ProcessTransport({ adbPath, defaultTimeoutMs: 120 });
    await expect(transport.exec(['shell', 'echo', 'ok'])).rejects.toBeInstanceOf(AdbTimeoutError);
  });

  it('has a sane default ceiling', () => {
    expect(DEFAULT_TIMEOUT_MS).toBe(30_000);
  });

  it('logs the command it ran at debug level', async () => {
    const adbPath = stubAdb('echo ok');
    const { sink, records } = memorySink();
    await new ProcessTransport({ adbPath, logger: new Logger({ sink, level: 'debug' }) }).exec([
      'devices',
    ]);
    expect(records.some((record) => record.event === 'adb.exec')).toBe(true);
  });

  it('handles output larger than a pipe buffer', async () => {
    // A real `dumpsys package packages` is around 600KB; a small maxBuffer
    // would truncate it and silently corrupt the inventory.
    const adbPath = stubAdb('i=0; while [ $i -lt 20000 ]; do echo "package:com.example.app$i"; i=$((i+1)); done');
    const result = await new ProcessTransport({ adbPath }).exec(['shell', 'pm', 'list', 'packages']);
    expect(result.stdout.split('\n').length).toBeGreaterThan(19_999);
  });
});
