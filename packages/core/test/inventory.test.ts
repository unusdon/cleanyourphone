import { describe, expect, it } from 'vitest';
import { AdbClient } from '../src/adb/client.ts';
import { MockTransport } from '../src/adb/transport.ts';
import { buildInventory, detectOem } from '../src/device/inventory.ts';
import { memorySink, Logger } from '../src/log/index.ts';
import { fixture } from './helpers.ts';

describe('detectOem', () => {
  it('maps the manufacturers we ship catalogues for', () => {
    expect(detectOem({ manufacturer: 'samsung', brand: 'samsung' })).toBe('samsung');
    expect(detectOem({ manufacturer: 'Xiaomi', brand: 'xiaomi' })).toBe('xiaomi');
    expect(detectOem({ manufacturer: 'Google', brand: 'google' })).toBe('google');
    expect(detectOem({ manufacturer: 'OnePlus', brand: 'oneplus' })).toBe('oneplus');
  });

  it('recognises a Redmi as a Xiaomi, which reports the sub-brand separately', () => {
    expect(detectOem({ manufacturer: 'Xiaomi', brand: 'Redmi' })).toBe('xiaomi');
    expect(detectOem({ manufacturer: 'Redmi', brand: 'Redmi' })).toBe('xiaomi');
    expect(detectOem({ manufacturer: 'POCO', brand: 'POCO' })).toBe('xiaomi');
  });

  it('falls back to the brand when the manufacturer is unfamiliar', () => {
    expect(detectOem({ manufacturer: 'SomeOdm', brand: 'realme' })).toBe('realme');
  });

  it('says unknown rather than guessing', () => {
    expect(detectOem({ manufacturer: 'NoSuchBrand', brand: 'NoSuchBrand' })).toBe('unknown');
  });

  it('is not confused by casing or stray whitespace', () => {
    expect(detectOem({ manufacturer: '  SAMSUNG ', brand: '' })).toBe('samsung');
  });
});

/** A transport that answers every inventory call with captured device output. */
function inventoryTransport(): MockTransport {
  return new MockTransport()
    .onMatch((joined) => joined.startsWith('shell getprop'), { stdout: fixture('getprops.txt') })
    .onMatch((joined) => joined === 'shell pm list users', { stdout: fixture('pm-list-users.txt') })
    .onMatch((joined) => joined.includes('-U'), { stdout: fixture('pm-list-packages-U.txt') })
    .onMatch((joined) => joined.includes('-s'), { stdout: fixture('pm-list-packages-s.txt') })
    .onMatch((joined) => joined.startsWith('shell dumpsys package packages'), {
      stdout: fixture('dumpsys-package-packages.txt'),
    })
    .onMatch((joined) => joined.startsWith('shell pm list packages'), {
      stdout: fixture('pm-list-packages-U.txt').replace(/ uid:\d+/g, ''),
    })
    .fallback({ stdout: '' });
}

describe('buildInventory', () => {
  it('assembles the device picture from captured output', async () => {
    const inventory = await buildInventory(new AdbClient(inventoryTransport()), {});
    expect(inventory.props.model).toBe('sdk_gphone64_arm64');
    expect(inventory.props.sdk).toBe(33);
    expect(inventory.oem).toBe('google');
    expect(inventory.user).toBe(0);
    expect(inventory.packages.size).toBeGreaterThan(180);
  });

  it('carries uids and shared identities through to the guard', async () => {
    const inventory = await buildInventory(new AdbClient(inventoryTransport()), {});
    expect(inventory.packages.get('android')?.uid).toBe(1000);
    expect(inventory.packages.get('com.android.systemui')?.sharedUser).toBe('android.uid.systemui');
  });

  it('marks system packages as system', async () => {
    const inventory = await buildInventory(new AdbClient(inventoryTransport()), {});
    expect(inventory.packages.get('com.android.systemui')?.system).toBe(true);
  });

  it('records when it was captured, so stale data is detectable', async () => {
    const inventory = await buildInventory(new AdbClient(inventoryTransport()), {});
    expect(Date.parse(inventory.capturedAt)).not.toBeNaN();
  });

  it('refuses a profile the phone does not have, rather than acting on the wrong one', async () => {
    await expect(
      buildInventory(new AdbClient(inventoryTransport()), { user: 11 }),
    ).rejects.toThrow(/no user 11/);
  });

  it('logs a summary including how many packages run as system processes', async () => {
    const { sink, records } = memorySink();
    await buildInventory(new AdbClient(inventoryTransport()), {
      logger: new Logger({ sink }),
    });
    const built = records.find((record) => record.event === 'inventory.built');
    expect(built?.data?.systemUidPackages).toBe(23);
  });

  it('uses one bulk dumpsys call rather than one per package', async () => {
    const transport = inventoryTransport();
    await buildInventory(new AdbClient(transport), {});
    const dumps = transport.issued().filter((call) => call.startsWith('shell dumpsys'));
    expect(dumps).toHaveLength(1);
  });
});
