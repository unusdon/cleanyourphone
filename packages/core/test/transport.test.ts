import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { platform, tmpdir } from 'node:os';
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

const isWindows = platform() === 'win32';

/**
 * Writes an executable stand-in for adb.
 *
 * The body is written twice, once per shell dialect, because these tests
 * exercise the real child-process path and therefore need a real executable on
 * whichever operating system they are running on.
 */
function stubAdb(script: { sh: string; cmd: string }): string {
  if (isWindows) {
    const path = join(dir, 'adb.cmd');
    writeFileSync(path, `@echo off\r\n${script.cmd}\r\n`, 'utf8');
    return path;
  }
  const path = join(dir, 'adb');
  writeFileSync(path, `#!/bin/sh\n${script.sh}\n`, 'utf8');
  chmodSync(path, 0o755);
  return path;
}

/**
 * These spawn a real child process, which needs a real executable.
 *
 * Node refuses to execFile a .cmd or .bat on Windows without `shell: true`
 * (the fix for CVE-2024-27980), and enabling a shell in ProcessTransport would
 * reintroduce exactly the command-injection risk this project avoids. A real
 * Windows install runs adb.exe, which execFile handles natively, so the
 * production path is fine and only this stand-in cannot be built there.
 */
describe.skipIf(isWindows)('ProcessTransport against a real child process', () => {
  it('returns stdout and a zero exit code', async () => {
    const adbPath = stubAdb({ sh: 'echo "List of devices attached"', cmd: 'echo List of devices attached' });
    const result = await new ProcessTransport({ adbPath }).exec(['devices']);
    expect(result.code).toBe(0);
    expect(result.stdout).toContain('List of devices attached');
  });

  it('returns a non-zero exit code without throwing', async () => {
    const adbPath = stubAdb({ sh: 'echo "error: device offline" >&2\nexit 1', cmd: 'echo error: device offline 1>&2\r\nexit /b 1' });
    const result = await new ProcessTransport({ adbPath }).exec(['shell', 'echo', 'hi']);
    expect(result.code).toBe(1);
    expect(result.stderr).toContain('device offline');
  });

  it('passes the arguments through verbatim', async () => {
    const adbPath = stubAdb({ sh: 'echo "$@"', cmd: 'echo %*' });
    const result = await new ProcessTransport({ adbPath }).exec([
      'shell',
      'pm',
      'uninstall',
      '-k',
      '--user',
      '0',
      'com.example.app',
    ]);
    // cmd.exe does not preserve argument quoting the way a POSIX shell does,
    // so the assertion is on the arguments being passed through in order.
    expect(result.stdout.trim()).toBe('shell pm uninstall -k --user 0 com.example.app');
  });

  it('targets a specific device when a serial is given', async () => {
    const adbPath = stubAdb({ sh: 'echo "$@"', cmd: 'echo %*' });
    const transport = new ProcessTransport({ adbPath, serial: 'emulator-5554' });
    const result = await transport.exec(['shell', 'echo', 'ok']);
    expect(result.stdout.trim()).toBe('-s emulator-5554 shell echo ok');
  });

  it('raises a clear error when the adb binary is not there', async () => {
    const transport = new ProcessTransport({ adbPath: join(dir, 'definitely-not-here') });
    await expect(transport.exec(['devices'])).rejects.toBeInstanceOf(AdbMissingError);
  });

  it('gives up on a device that never answers, rather than hanging', async () => {
    const adbPath = stubAdb({ sh: 'sleep 10', cmd: 'ping -n 11 127.0.0.1 >nul' });
    const transport = new ProcessTransport({ adbPath });
    await expect(transport.exec(['shell', 'echo', 'ok'], { timeoutMs: 150 })).rejects.toBeInstanceOf(
      AdbTimeoutError,
    );
  });

  it('names the command and the limit in a timeout, for the log', async () => {
    const adbPath = stubAdb({ sh: 'sleep 10', cmd: 'ping -n 11 127.0.0.1 >nul' });
    const transport = new ProcessTransport({ adbPath });
    await expect(
      transport.exec(['shell', 'dumpsys', 'package'], { timeoutMs: 120 }),
    ).rejects.toThrow(/dumpsys package did not finish within 120ms/);
  });

  it('applies its own default timeout when a call does not specify one', async () => {
    const adbPath = stubAdb({ sh: 'sleep 10', cmd: 'ping -n 11 127.0.0.1 >nul' });
    const transport = new ProcessTransport({ adbPath, defaultTimeoutMs: 120 });
    await expect(transport.exec(['shell', 'echo', 'ok'])).rejects.toBeInstanceOf(AdbTimeoutError);
  });

  it('has a sane default ceiling', () => {
    expect(DEFAULT_TIMEOUT_MS).toBe(30_000);
  });

  it('logs the command it ran at debug level', async () => {
    const adbPath = stubAdb({ sh: 'echo ok', cmd: 'echo ok' });
    const { sink, records } = memorySink();
    await new ProcessTransport({ adbPath, logger: new Logger({ sink, level: 'debug' }) }).exec([
      'devices',
    ]);
    expect(records.some((record) => record.event === 'adb.exec')).toBe(true);
  });

  it('handles output larger than a pipe buffer', async () => {
    // A real `dumpsys package packages` is around 600KB; a small maxBuffer
    // would truncate it and silently corrupt the inventory.
    const adbPath = stubAdb({
      sh: 'i=0; while [ $i -lt 20000 ]; do echo "package:com.example.app$i"; i=$((i+1)); done',
      cmd: 'for /L %%i in (1,1,20000) do @echo package:com.example.app%%i',
    });
    const result = await new ProcessTransport({ adbPath }).exec(['shell', 'pm', 'list', 'packages']);
    expect(result.stdout.split('\n').length).toBeGreaterThan(19_999);
  });
});
