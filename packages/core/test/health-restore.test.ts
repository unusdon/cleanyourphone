import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { AdbClient } from '../src/adb/client.ts';
import { MockTransport } from '../src/adb/transport.ts';
import { checkHealth, SENTINELS } from '../src/health/index.ts';
import { Journal } from '../src/execute/journal.ts';
import { restorePackages } from '../src/restore/index.ts';
import { buildSnapshot, diffAgainst, listSnapshots, readSnapshot, writeSnapshot } from '../src/snapshot/index.ts';
import { inventoryOf } from './helpers.ts';

let stateDir: string;

beforeEach(() => {
  stateDir = mkdtempSync(join(tmpdir(), 'cyp-hr-'));
});

afterEach(() => {
  rmSync(stateDir, { recursive: true, force: true });
});

const healthy = () =>
  new MockTransport()
    .onMatch((joined) => joined === 'shell echo ok', { stdout: 'ok\n' })
    .onMatch((joined) => joined.startsWith('shell pm list packages'), {
      stdout: SENTINELS.map((id) => `package:${id}`).join('\n'),
    })
    .fallback({ stdout: '' });

describe('checkHealth', () => {
  it('passes a responsive phone with its essentials intact', async () => {
    const result = await checkHealth({ client: new AdbClient(healthy()), user: 0 });
    expect(result).toMatchObject({ ok: true, responsive: true, missingSentinels: [] });
  });

  it('fails a phone that has stopped answering', async () => {
    const transport = healthy().onMatch((joined) => joined === 'shell echo ok', {
      throws: new Error('device offline'),
    });
    const result = await checkHealth({ client: new AdbClient(transport), user: 0 });
    expect(result.ok).toBe(false);
    expect(result.responsive).toBe(false);
    expect(result.detail).toMatch(/stopped responding/);
  });

  it('fails a phone that answers but cannot list its apps', async () => {
    const transport = healthy().onMatch((joined) => joined.startsWith('shell pm list packages'), {
      code: 1,
      stderr: 'cmd: failure',
    });
    const result = await checkHealth({ client: new AdbClient(transport), user: 0 });
    expect(result.ok).toBe(false);
    expect(result.responsive).toBe(true);
    expect(result.detail).toMatch(/would not list its apps/);
  });

  it('fails when something we never remove has gone missing', async () => {
    const transport = healthy().onMatch((joined) => joined.startsWith('shell pm list packages'), {
      stdout: 'package:com.android.settings\npackage:com.android.shell',
    });
    const result = await checkHealth({ client: new AdbClient(transport), user: 0 });
    expect(result.ok).toBe(false);
    expect(result.missingSentinels).toEqual(['com.android.systemui']);
  });

  it('describes its finding in words an owner can read', async () => {
    const transport = healthy().onMatch((joined) => joined === 'shell echo ok', {
      throws: new Error('x'),
    });
    const result = await checkHealth({ client: new AdbClient(transport), user: 0 });
    expect(result.detail).not.toMatch(/\buid\b|adb|dumpsys|sentinel/i);
  });
});

describe('restorePackages', () => {
  it('puts packages back in reverse order', async () => {
    const transport = new MockTransport().fallback({
      stdout: 'Package x installed for user: 0',
    });
    const outcome = await restorePackages({
      client: new AdbClient(transport),
      user: 0,
      packages: ['a.one', 'b.two', 'c.three'],
    });
    expect(outcome.restored).toEqual(['c.three', 'b.two', 'a.one']);
    expect(outcome.failed).toEqual([]);
  });

  it('reports a failure instead of swallowing it', async () => {
    const transport = new MockTransport()
      .fallback({ stdout: 'Package x installed for user: 0' })
      .on(['shell', 'cmd', 'package', 'install-existing', '--user', '0', 'b.two'], {
        stdout: "android.content.pm.PackageManager$NameNotFoundException: Package b.two doesn't exist",
      });

    const outcome = await restorePackages({
      client: new AdbClient(transport),
      user: 0,
      packages: ['a.one', 'b.two'],
    });
    expect(outcome.restored).toEqual(['a.one']);
    expect(outcome.failed[0]?.packageId).toBe('b.two');
  });

  it('reports progress as it goes', async () => {
    const transport = new MockTransport().fallback({ stdout: 'Package x installed for user: 0' });
    const seen: { done: number; total: number }[] = [];
    await restorePackages({
      client: new AdbClient(transport),
      user: 0,
      packages: ['a.one', 'b.two'],
      onProgress: (done, total) => void seen.push({ done, total }),
    });
    expect(seen).toEqual([
      { done: 1, total: 2 },
      { done: 2, total: 2 },
    ]);
  });

  it('writes both outcomes to the journal', async () => {
    const transport = new MockTransport()
      .fallback({ stdout: 'Package x installed for user: 0' })
      .on(['shell', 'cmd', 'package', 'install-existing', '--user', '0', 'b.two'], {
        stdout: "android.content.pm.PackageManager$NameNotFoundException: Package b.two doesn't exist",
      });
    const journal = new Journal(stateDir, 'run-1');

    await restorePackages({
      client: new AdbClient(transport),
      user: 0,
      packages: ['a.one', 'b.two'],
      journal,
    });

    const types = journal.read().map((event) => event.type);
    expect(types).toContain('step-restored');
    expect(types).toContain('step-restore-failed');
  });

  it('does nothing gracefully when given nothing to do', async () => {
    const transport = new MockTransport();
    const outcome = await restorePackages({
      client: new AdbClient(transport),
      user: 0,
      packages: [],
    });
    expect(outcome).toEqual({ restored: [], failed: [] });
    expect(transport.calls).toEqual([]);
  });
});

describe('snapshots', () => {
  it('records what was installed and what can be restored', () => {
    const inventory = inventoryOf([
      { id: 'com.system.app', system: true, installed: true },
      { id: 'com.user.app', system: false, installed: true, apkRetained: true },
      { id: 'com.gone.app', system: true, installed: false, apkRetained: true },
    ]);
    const snapshot = buildSnapshot({ runId: 'r1', serial: 's1', inventory });
    expect(snapshot.installed).toEqual(['com.system.app', 'com.user.app']);
    expect(snapshot.restorable).toContain('com.gone.app');
  });

  it('round-trips through disk', () => {
    const snapshot = buildSnapshot({
      runId: 'r1',
      serial: 's1',
      inventory: inventoryOf([{ id: 'com.a.app' }]),
    });
    const path = writeSnapshot(stateDir, snapshot);
    expect(readSnapshot(path)).toEqual(snapshot);
  });

  it('refuses a snapshot from a future version rather than misreading it', () => {
    const snapshot = buildSnapshot({
      runId: 'r1',
      serial: 's1',
      inventory: inventoryOf([{ id: 'com.a.app' }]),
    });
    const path = writeSnapshot(stateDir, { ...snapshot, version: 2 as never });
    expect(() => readSnapshot(path)).toThrow(/Unsupported snapshot version/);
  });

  it('lists snapshots newest first', () => {
    const inventory = inventoryOf([{ id: 'com.a.app' }]);
    writeSnapshot(stateDir, {
      ...buildSnapshot({ runId: 'old', serial: 's', inventory }),
      takenAt: '2026-01-01T00:00:00.000Z',
    });
    writeSnapshot(stateDir, {
      ...buildSnapshot({ runId: 'new', serial: 's', inventory }),
      takenAt: '2026-06-01T00:00:00.000Z',
    });
    expect(listSnapshots(stateDir).map((snapshot) => snapshot.runId)).toEqual(['new', 'old']);
  });

  it('does not let one corrupt snapshot hide the good ones', async () => {
    const inventory = inventoryOf([{ id: 'com.a.app' }]);
    writeSnapshot(stateDir, buildSnapshot({ runId: 'good', serial: 's', inventory }));
    const { writeFileSync } = await import('node:fs');
    writeFileSync(join(stateDir, 'snapshots', 'broken.json'), '{ not json', 'utf8');
    expect(listSnapshots(stateDir).map((snapshot) => snapshot.runId)).toEqual(['good']);
  });

  it('reports what is missing and what appeared since', () => {
    const before = buildSnapshot({
      runId: 'r1',
      serial: 's1',
      inventory: inventoryOf([{ id: 'com.a.app' }, { id: 'com.b.app' }]),
    });
    const after = inventoryOf([{ id: 'com.b.app' }, { id: 'com.c.app' }]);
    expect(diffAgainst(before, after)).toEqual({
      missing: ['com.a.app'],
      added: ['com.c.app'],
    });
  });
});
