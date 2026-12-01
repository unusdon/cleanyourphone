import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  AdbClient,
  CRITICAL_SHARED_USERS,
  FIRST_APP_UID,
  parseDevices,
  parseDumpsysPackages,
  parseInstallExistingResult,
  parsePackageList,
  parsePackageUids,
  parseUninstallResult,
  parseUsers,
} from '../src/adb/client.ts';
import { MockTransport } from '../src/adb/transport.ts';

const fixture = (name: string): string =>
  readFileSync(join(import.meta.dirname, 'fixtures', name), 'utf8');

describe('parsers, against output captured from a real Android 13 device', () => {
  it('reads the attached device list', () => {
    const devices = parseDevices(fixture('devices-l.txt'));
    expect(devices).toHaveLength(1);
    expect(devices[0]).toMatchObject({
      serial: 'emulator-5554',
      state: 'device',
      model: 'sdk_gphone64_arm64',
    });
  });

  it('reads the user list', () => {
    const users = parseUsers(fixture('pm-list-users.txt'));
    expect(users).toEqual([{ id: 0, name: 'Owner', running: true }]);
  });

  it('reads every package from a system package listing', () => {
    const ids = parsePackageList(fixture('pm-list-packages-s.txt'));
    expect(ids).toHaveLength(187);
    expect(ids).toContain('com.android.systemui');
    expect(ids.every((id) => !id.startsWith('package:'))).toBe(true);
  });

  it('reads uids from a -U listing', () => {
    const uids = parsePackageUids(fixture('pm-list-packages-U.txt'));
    expect(uids.size).toBe(188);
    expect(uids.get('android')).toBe(1000);
    expect(uids.get('com.android.phone')).toBe(1001);
    expect(uids.get('com.android.shell')).toBe(2000);
  });

  it('reads shared user ids and uids from one bulk dumpsys call', () => {
    const facts = parseDumpsysPackages(fixture('dumpsys-package-packages.txt'));
    expect(facts.get('com.android.systemui')).toEqual({
      uid: 10139,
      sharedUser: 'android.uid.systemui',
    });
    expect(facts.get('android')?.sharedUser).toBe('android.uid.system');
    expect(facts.get('com.android.phone')?.sharedUser).toBe('android.uid.phone');
    expect(facts.size).toBeGreaterThan(180);
  });

  it('finds the real shared-uid population the guard has to defend against', () => {
    const facts = parseDumpsysPackages(fixture('dumpsys-package-packages.txt'));
    const critical = [...facts.entries()].filter(
      ([, value]) => value.sharedUser !== undefined && CRITICAL_SHARED_USERS.has(value.sharedUser),
    );
    // 11 android.uid.system + 5 phone + 3 networkstack + systemui + shell + se + nfc + bluetooth
    expect(critical.length).toBeGreaterThanOrEqual(20);
  });

  it('separates system uids from app uids at the documented boundary', () => {
    const uids = parsePackageUids(fixture('pm-list-packages-U.txt'));
    const system = [...uids.values()].filter((uid) => uid < FIRST_APP_UID);
    expect(system).toHaveLength(23);
  });
});

describe('result parsing, against the exact strings the device produced', () => {
  it('reads a successful uninstall', () => {
    expect(parseUninstallResult(fixture('uninstall-success.txt'), '')).toEqual({ ok: true });
  });

  it('reads an uninstall of something not installed', () => {
    expect(parseUninstallResult(fixture('uninstall-not-installed.txt'), '')).toEqual({
      ok: false,
      reason: 'not installed for 0',
    });
  });

  it('reads a successful restore', () => {
    expect(parseInstallExistingResult(fixture('install-existing-success.txt'), '')).toEqual({
      ok: true,
    });
  });

  it('reads a restore of a package the device has never seen', () => {
    const result = parseInstallExistingResult(fixture('install-existing-missing.txt'), '');
    expect(result.ok).toBe(false);
    expect(result.reason).toContain("doesn't exist");
  });

  it('treats silence as failure rather than success', () => {
    expect(parseUninstallResult('', '')).toEqual({ ok: false, reason: 'adb returned no output' });
    expect(parseInstallExistingResult('', '')).toEqual({
      ok: false,
      reason: 'adb returned no output',
    });
  });

  it('reads a failure that arrived on stderr instead of stdout', () => {
    expect(parseUninstallResult('', 'Failure [DELETE_FAILED_INTERNAL_ERROR]')).toEqual({
      ok: false,
      reason: 'DELETE_FAILED_INTERNAL_ERROR',
    });
  });

  it('does not mistake a package named "Success" for a successful result', () => {
    expect(parseUninstallResult('Failure [Success is not a thing]', '').ok).toBe(false);
  });
});

describe('malformed and hostile input', () => {
  it('ignores adb daemon start-up chatter in the device list', () => {
    const stdout = [
      '* daemon not running; starting now at tcp:5037',
      '* daemon started successfully',
      'List of devices attached',
      'emulator-5554          device',
      '',
    ].join('\n');
    expect(parseDevices(stdout)).toEqual([{ serial: 'emulator-5554', state: 'device' }]);
  });

  it('marks an unauthorised device so the UI can explain the prompt', () => {
    const devices = parseDevices('List of devices attached\nABC123   unauthorized\n');
    expect(devices[0]?.state).toBe('unauthorized');
  });

  it('labels an unrecognised device state rather than trusting it', () => {
    const devices = parseDevices('List of devices attached\nABC123   bootloader\n');
    expect(devices[0]?.state).toBe('unknown');
  });

  it('returns nothing for empty output rather than throwing', () => {
    expect(parseDevices('')).toEqual([]);
    expect(parsePackageList('')).toEqual([]);
    expect(parseUsers('')).toEqual([]);
    expect(parseDumpsysPackages('')).toEqual(new Map());
  });

  it('skips a dumpsys body with no package header', () => {
    expect(parseDumpsysPackages('    sharedUser=SharedUserSetting{a android.uid.system/1000}')).toEqual(
      new Map(),
    );
  });

  it('keeps the first uid when dumpsys repeats userId per android user', () => {
    const stdout = [
      '  Package [com.example.app] (abc):',
      '    userId=10200',
      '    sharedUser=SharedUserSetting{x android.uid.shared/10200}',
      '    userId=10200',
    ].join('\n');
    expect(parseDumpsysPackages(stdout).get('com.example.app')).toEqual({
      uid: 10200,
      sharedUser: 'android.uid.shared',
    });
  });
});

describe('AdbClient command construction', () => {
  it('keeps the apk when uninstalling, so the removal stays reversible', async () => {
    const transport = new MockTransport().fallback({ code: 0, stdout: 'Success' });
    const client = new AdbClient(transport);
    await client.uninstallForUser('com.example.app', 0);
    expect(transport.issued()).toEqual([
      'shell pm uninstall -k --user 0 com.example.app',
    ]);
  });

  it('restores for an explicit user rather than relying on a default', async () => {
    const transport = new MockTransport().fallback({
      code: 0,
      stdout: 'Package com.example.app installed for user: 10',
    });
    await new AdbClient(transport).installExisting('com.example.app', 10);
    expect(transport.issued()).toEqual([
      'shell cmd package install-existing --user 10 com.example.app',
    ]);
  });

  it('reads all six device properties in one shell call', async () => {
    const transport = new MockTransport().fallback({ code: 0, stdout: fixture('getprops.txt') });
    const props = await new AdbClient(transport).props();
    expect(transport.calls).toHaveLength(1);
    expect(props).toEqual({
      manufacturer: 'Google',
      brand: 'google',
      model: 'sdk_gphone64_arm64',
      androidRelease: '13',
      sdk: 33,
      securityPatch: '2022-06-05',
    });
  });

  it('scopes a package listing to a user and can include retained apks', async () => {
    const transport = new MockTransport().fallback({ code: 0, stdout: '' });
    const client = new AdbClient(transport);
    await client.listPackages({ user: 0, kind: 'third-party', includeUninstalled: true });
    expect(transport.issued()).toEqual([
      'shell pm list packages --user 0 -3 -u',
    ]);
  });

  it('raises a descriptive error when adb exits non-zero', async () => {
    const transport = new MockTransport().fallback({ code: 1, stderr: 'device offline' });
    await expect(new AdbClient(transport).devices()).rejects.toThrow(/adb devices -l failed/);
  });

  it('reports an unresponsive device as not responsive instead of throwing', async () => {
    const transport = new MockTransport().fallback({ throws: new Error('timed out') });
    expect(await new AdbClient(transport).responsive()).toBe(false);
  });
});
