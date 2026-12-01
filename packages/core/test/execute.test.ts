import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { AdbClient } from '../src/adb/client.ts';
import { MockTransport, type ExecResult, type Transport } from '../src/adb/transport.ts';
import { run, type Progress } from '../src/execute/index.ts';
import { findUnfinishedRuns, Journal, readJournal, replay } from '../src/execute/journal.ts';
import { memorySink, Logger } from '../src/log/index.ts';
import { diffAgainst, listSnapshots, readSnapshot } from '../src/snapshot/index.ts';
import { catalog, catalogWith, entry, inventoryOf } from './helpers.ts';

let stateDir: string;

beforeEach(() => {
  stateDir = mkdtempSync(join(tmpdir(), 'cyp-test-'));
});

afterEach(() => {
  rmSync(stateDir, { recursive: true, force: true });
});

/** Three removable preinstalled apps plus a home screen so nothing trips the launcher guard. */
function scenario() {
  const ids = ['com.bloat.one', 'com.bloat.two', 'com.bloat.three'];
  return {
    ids,
    inventory: inventoryOf([
      ...ids.map((id) => ({ id, system: true })),
      { id: 'com.oem.launcher', system: true },
      { id: 'com.other.launcher', system: true },
    ]),
    catalog: catalogWith(ids.map((id) => entry({ id, label: `Bloat app ${id.slice(-5)}` }))),
  };
}

function okTransport(): MockTransport {
  return new MockTransport()
    .onMatch((joined) => joined.startsWith('shell pm uninstall'), { code: 0, stdout: 'Success' })
    .onMatch((joined) => joined.startsWith('shell cmd package install-existing'), {
      code: 0,
      stdout: 'Package x installed for user: 0',
    })
    .onMatch((joined) => joined === 'shell echo ok', { code: 0, stdout: 'ok\n' })
    .onMatch((joined) => joined.startsWith('shell pm list packages'), {
      code: 0,
      stdout: ['com.android.systemui', 'com.android.settings', 'com.android.shell']
        .map((id) => `package:${id}`)
        .join('\n'),
    })
    .fallback({ code: 0, stdout: '' });
}

describe('a clean run', () => {
  it('removes everything approved and reports completed', async () => {
    const { ids, inventory, catalog: cat } = scenario();
    const transport = okTransport();
    const result = await run({
      client: new AdbClient(transport),
      inventory,
      catalog: cat,
      selection: ids,
      stateDir,
      serial: 'test-serial',
    });

    expect(result.status).toBe('completed');
    expect(result.removed).toEqual(ids);
    expect(result.failed).toEqual([]);
    expect(result.rollback).toBeUndefined();
  });

  it('writes the restore point to disk before the first change reaches the phone', async () => {
    const { ids, inventory, catalog: cat } = scenario();

    // A transport that inspects the filesystem at the moment of the first
    // uninstall. If the snapshot is not already there, the safety argument of
    // the whole tool is void.
    let snapshotExistedAtFirstUninstall: boolean | undefined;
    const base = okTransport();
    const watching: Transport = {
      async exec(args, options): Promise<ExecResult> {
        if (args.join(' ').startsWith('shell pm uninstall') && snapshotExistedAtFirstUninstall === undefined) {
          snapshotExistedAtFirstUninstall = listSnapshots(stateDir).length === 1;
        }
        return base.exec(args, options);
      },
    };

    await run({
      client: new AdbClient(watching),
      inventory,
      catalog: cat,
      selection: ids,
      stateDir,
      serial: 'test-serial',
    });

    expect(snapshotExistedAtFirstUninstall).toBe(true);
  });

  it('records the restore point contents so a later undo needs no journal', async () => {
    const { ids, inventory, catalog: cat } = scenario();
    const result = await run({
      client: new AdbClient(okTransport()),
      inventory,
      catalog: cat,
      selection: ids,
      stateDir,
      serial: 'test-serial',
    });

    const snapshot = readSnapshot(result.snapshotPath);
    expect(snapshot.installed).toContain('com.bloat.one');
    expect(snapshot.device.serial).toBe('test-serial');
    expect(snapshot.user).toBe(0);
  });

  it('keeps the apk on every removal, so undo stays possible', async () => {
    const { ids, inventory, catalog: cat } = scenario();
    const transport = okTransport();
    await run({
      client: new AdbClient(transport),
      inventory,
      catalog: cat,
      selection: ids,
      stateDir,
      serial: 'test-serial',
    });

    const uninstalls = transport.issued().filter((call) => call.includes('pm uninstall'));
    expect(uninstalls).toHaveLength(3);
    for (const call of uninstalls) expect(call).toContain('-k');
  });
});

describe('the guard is upstream of the device', () => {
  it('never issues a command for a refused package', async () => {
    const inventory = inventoryOf([
      { id: 'com.android.systemui', uid: 10139, sharedUser: 'android.uid.systemui' },
      { id: 'android', uid: 1000, sharedUser: 'android.uid.system' },
      { id: 'com.bloat.one', system: true },
      { id: 'com.oem.launcher' },
      { id: 'com.other.launcher' },
    ]);
    const transport = okTransport();

    const result = await run({
      client: new AdbClient(transport),
      inventory,
      catalog: catalogWith([entry({ id: 'com.bloat.one' })]),
      selection: ['com.android.systemui', 'android', 'com.bloat.one'],
      stateDir,
      serial: 'test-serial',
    });

    expect(result.refused.map((item) => item.packageId).sort()).toEqual([
      'android',
      'com.android.systemui',
    ]);
    expect(result.removed).toEqual(['com.bloat.one']);

    const uninstalls = transport.issued().filter((call) => call.includes('pm uninstall'));
    expect(uninstalls).toEqual(['shell pm uninstall -k --user 0 com.bloat.one']);
  });

  it('explains every refusal in words the owner can act on', async () => {
    const inventory = inventoryOf([{ id: 'android', uid: 1000, sharedUser: 'android.uid.system' }]);
    const result = await run({
      client: new AdbClient(okTransport()),
      inventory,
      catalog: catalog(),
      selection: ['android'],
      stateDir,
      serial: 'test-serial',
    });
    expect(result.refused[0]?.reasons.join(' ')).toMatch(/operating system/i);
  });

  it('skips a package above the permitted tier rather than removing it', async () => {
    const inventory = inventoryOf([{ id: 'com.risky.app', system: true }, { id: 'com.a.launcher' }, { id: 'com.b.launcher' }]);
    const result = await run({
      client: new AdbClient(okTransport()),
      inventory,
      catalog: catalogWith([
        entry({
          id: 'com.risky.app',
          tier: 'expert',
          consequence: 'Something important may stop working in a way we cannot predict.',
        }),
      ]),
      selection: ['com.risky.app'],
      stateDir,
      serial: 'test-serial',
      allowTier: 'safe',
    });

    expect(result.removed).toEqual([]);
    expect(result.skipped[0]?.packageId).toBe('com.risky.app');
  });
});

describe('automatic rollback', () => {
  it('puts everything back when the phone stops answering', async () => {
    const { ids, inventory, catalog: cat } = scenario();
    const transport = okTransport()
      // The device answers uninstalls, then goes silent for the health probe.
      .onMatch((joined) => joined === 'shell echo ok', { throws: new Error('device offline') });

    const result = await run({
      client: new AdbClient(transport),
      inventory,
      catalog: cat,
      selection: ids,
      stateDir,
      serial: 'test-serial',
    });

    expect(result.status).toBe('rolled-back');
    expect(result.health.ok).toBe(false);
    expect(result.rollback?.restored.sort()).toEqual([...ids].sort());
  });

  it('restores in the reverse of the order it removed', async () => {
    const { ids, inventory, catalog: cat } = scenario();
    const transport = okTransport().onMatch((joined) => joined === 'shell echo ok', {
      throws: new Error('device offline'),
    });

    await run({
      client: new AdbClient(transport),
      inventory,
      catalog: cat,
      selection: ids,
      stateDir,
      serial: 'test-serial',
    });

    const restores = transport
      .issued()
      .filter((call) => call.includes('install-existing'))
      .map((call) => call.split(' ').at(-1));
    expect(restores).toEqual([...ids].reverse());
  });

  it('rolls back when something we never remove has vanished', async () => {
    const { ids, inventory, catalog: cat } = scenario();
    const transport = okTransport().onMatch(
      (joined) => joined.startsWith('shell pm list packages'),
      // System UI missing: the device is not in the state we believe.
      { code: 0, stdout: 'package:com.android.settings\npackage:com.android.shell' },
    );

    const result = await run({
      client: new AdbClient(transport),
      inventory,
      catalog: cat,
      selection: ids,
      stateDir,
      serial: 'test-serial',
    });

    expect(result.status).toBe('rolled-back');
    expect(result.health.missingSentinels).toContain('com.android.systemui');
  });

  it('waits for the device before trying to restore to it', async () => {
    const { ids, inventory, catalog: cat } = scenario();
    const transport = okTransport().onMatch((joined) => joined === 'shell echo ok', {
      throws: new Error('device offline'),
    });

    await run({
      client: new AdbClient(transport),
      inventory,
      catalog: cat,
      selection: ids,
      stateDir,
      serial: 'test-serial',
    });

    const order = transport.issued();
    const waitAt = order.indexOf('wait-for-device');
    const firstRestoreAt = order.findIndex((call) => call.includes('install-existing'));
    expect(waitAt).toBeGreaterThan(-1);
    expect(waitAt).toBeLessThan(firstRestoreAt);
  });

  it('reports a restore that failed instead of claiming success', async () => {
    const { ids, inventory, catalog: cat } = scenario();
    const transport = okTransport()
      .onMatch((joined) => joined === 'shell echo ok', { throws: new Error('device offline') })
      .on(['shell', 'cmd', 'package', 'install-existing', '--user', '0', 'com.bloat.two'], {
        code: 0,
        stdout: "android.content.pm.PackageManager$NameNotFoundException: Package com.bloat.two doesn't exist",
      });

    const result = await run({
      client: new AdbClient(transport),
      inventory,
      catalog: cat,
      selection: ids,
      stateDir,
      serial: 'test-serial',
    });

    expect(result.rollback?.failed.map((item) => item.packageId)).toEqual(['com.bloat.two']);
    expect(result.rollback?.restored).toHaveLength(2);
  });
});

describe('interim health checks catch a dying phone early', () => {
  it('stops removing as soon as the phone looks unwell', async () => {
    const ids = Array.from({ length: 9 }, (_, index) => `com.bloat.n${index}`);
    const inventory = inventoryOf([
      ...ids.map((id) => ({ id, system: true })),
      { id: 'com.a.launcher' },
      { id: 'com.b.launcher' },
    ]);
    const cat = catalogWith(ids.map((id) => entry({ id })));
    const transport = okTransport().onMatch((joined) => joined === 'shell echo ok', {
      throws: new Error('device offline'),
    });

    const result = await run({
      client: new AdbClient(transport),
      inventory,
      catalog: cat,
      selection: ids,
      stateDir,
      serial: 'test-serial',
      healthCheckEvery: 3,
    });

    // Checked after 3, found trouble, stopped: it must not have removed all 9.
    expect(result.removed.length).toBe(3);
    expect(result.status).toBe('rolled-back');
  });
});

describe('a failed removal is not a failed run', () => {
  it('continues past one failure and reports it', async () => {
    const { ids, inventory, catalog: cat } = scenario();
    const transport = okTransport().on(
      ['shell', 'pm', 'uninstall', '-k', '--user', '0', 'com.bloat.two'],
      { code: 0, stdout: 'Failure [DELETE_FAILED_INTERNAL_ERROR]' },
    );

    const result = await run({
      client: new AdbClient(transport),
      inventory,
      catalog: cat,
      selection: ids,
      stateDir,
      serial: 'test-serial',
    });

    expect(result.status).toBe('completed-with-failures');
    expect(result.removed).toEqual(['com.bloat.one', 'com.bloat.three']);
    expect(result.failed).toEqual([
      { packageId: 'com.bloat.two', reason: 'DELETE_FAILED_INTERNAL_ERROR' },
    ]);
  });

  it('treats a thrown transport error as a failure rather than crashing the run', async () => {
    const { ids, inventory, catalog: cat } = scenario();
    const transport = okTransport().on(
      ['shell', 'pm', 'uninstall', '-k', '--user', '0', 'com.bloat.two'],
      { throws: new Error('cable disconnected') },
    );

    const result = await run({
      client: new AdbClient(transport),
      inventory,
      catalog: cat,
      selection: ids,
      stateDir,
      serial: 'test-serial',
    });

    expect(result.failed[0]?.reason).toContain('cable disconnected');
    expect(result.removed).toContain('com.bloat.three');
  });
});

describe('dry run', () => {
  it('journals a full run and touches nothing on the phone', async () => {
    const { ids, inventory, catalog: cat } = scenario();
    const transport = okTransport();

    const result = await run({
      client: new AdbClient(transport),
      inventory,
      catalog: cat,
      selection: ids,
      stateDir,
      serial: 'test-serial',
      dryRun: true,
    });

    expect(result.dryRun).toBe(true);
    expect(result.removed).toEqual(ids);
    expect(transport.issued().filter((call) => call.includes('pm uninstall'))).toEqual([]);
    expect(existsSync(result.journalPath)).toBe(true);
  });
});

describe('the journal survives the process dying', () => {
  it('replays into exactly what happened', async () => {
    const { ids, inventory, catalog: cat } = scenario();
    const result = await run({
      client: new AdbClient(okTransport()),
      inventory,
      catalog: cat,
      selection: ids,
      stateDir,
      serial: 'test-serial',
    });

    const state = replay(readJournal(result.journalPath));
    expect(state.removed).toEqual(ids);
    expect(state.finished).toBe(true);
    expect(state.status).toBe('completed');
    expect(state.inFlight).toEqual([]);
  });

  it('identifies the package that was in flight when the process stopped', () => {
    const events = [
      { type: 'run-started', at: 'x', runId: 'r', serial: 's', model: 'm', oem: 'samsung', sdk: 34, user: 0, planned: ['a', 'b', 'c'] },
      { type: 'step-started', at: 'x', packageId: 'a' },
      { type: 'step-done', at: 'x', packageId: 'a' },
      { type: 'step-started', at: 'x', packageId: 'b' },
    ];
    const state = replay(events as never);
    expect(state.removed).toEqual(['a']);
    expect(state.inFlight).toEqual(['b']);
    expect(state.finished).toBe(false);
  });

  it('ignores a half-written final line from an interrupted write', async () => {
    const { ids, inventory, catalog: cat } = scenario();
    const result = await run({
      client: new AdbClient(okTransport()),
      inventory,
      catalog: cat,
      selection: ids,
      stateDir,
      serial: 'test-serial',
    });

    const { appendFileSync } = await import('node:fs');
    appendFileSync(result.journalPath, '{"type":"step-star');

    const state = replay(readJournal(result.journalPath));
    expect(state.removed).toEqual(ids);
    expect(state.finished).toBe(true);
  });

  it('offers an unfinished run for undo on the next launch', async () => {
    const { ids, inventory, catalog: cat } = scenario();
    const transport = okTransport().on(
      ['shell', 'pm', 'uninstall', '-k', '--user', '0', 'com.bloat.two'],
      { throws: new Error('process died here') },
    );
    const result = await run({
      client: new AdbClient(transport),
      inventory,
      catalog: cat,
      selection: ids,
      stateDir,
      serial: 'test-serial',
    });

    // Simulate the process dying before the run could be concluded.
    const lines = readFileSync(result.journalPath, 'utf8')
      .split('\n')
      .filter((line) => line.trim() !== '' && !line.includes('run-finished'));
    const { writeFileSync } = await import('node:fs');
    writeFileSync(result.journalPath, `${lines.join('\n')}\n`);

    const unfinished = findUnfinishedRuns(stateDir);
    expect(unfinished).toHaveLength(1);
    expect(unfinished[0]?.state.removed.length).toBeGreaterThan(0);
  });

  it('finds nothing to undo when there is no state directory yet', () => {
    expect(findUnfinishedRuns(join(stateDir, 'does-not-exist'))).toEqual([]);
    expect(listSnapshots(join(stateDir, 'does-not-exist'))).toEqual([]);
  });
});

describe('restore points can be compared to the phone later', () => {
  it('reports what is missing against a fresh look at the device', async () => {
    const { ids, inventory, catalog: cat } = scenario();
    const result = await run({
      client: new AdbClient(okTransport()),
      inventory,
      catalog: cat,
      selection: ids,
      stateDir,
      serial: 'test-serial',
    });

    const snapshot = readSnapshot(result.snapshotPath);
    const after = inventoryOf([
      { id: 'com.oem.launcher' },
      { id: 'com.other.launcher' },
    ]);
    const diff = diffAgainst(snapshot, after);
    expect(diff.missing).toEqual([...ids].sort());
  });
});

describe('logging', () => {
  it('writes structured records rather than printing', async () => {
    const { ids, inventory, catalog: cat } = scenario();
    const { sink, records } = memorySink();
    await run({
      client: new AdbClient(okTransport()),
      inventory,
      catalog: cat,
      selection: ids,
      stateDir,
      serial: 'test-serial',
      logger: new Logger({ sink, level: 'debug' }),
    });

    const events = records.map((record) => record.event);
    expect(events).toContain('run.planned');
    expect(events).toContain('snapshot.written');
    expect(events).toContain('run.finished');
    for (const record of records) {
      expect(record.time).toMatch(/^\d{4}-\d{2}-\d{2}T/);
      expect(typeof record.message).toBe('string');
    }
  });

  it('carries the run id on every record for support requests', async () => {
    const { ids, inventory, catalog: cat } = scenario();
    const { sink, records } = memorySink();
    const result = await run({
      client: new AdbClient(okTransport()),
      inventory,
      catalog: cat,
      selection: ids,
      stateDir,
      serial: 'test-serial',
      logger: new Logger({ sink }),
    });

    const runScoped = records.filter((record) => record.event.startsWith('run.'));
    expect(runScoped.length).toBeGreaterThan(0);
    for (const record of runScoped) expect(record.data?.runId).toBe(result.runId);
  });
});

describe('a rehearsal is never mistaken for the real thing', () => {
  it('marks the journal as a dry run', async () => {
    const { ids, inventory, catalog: cat } = scenario();
    const result = await run({
      client: new AdbClient(okTransport()),
      inventory,
      catalog: cat,
      selection: ids,
      stateDir,
      serial: 'test-serial',
      dryRun: true,
    });
    expect(replay(readJournal(result.journalPath)).dryRun).toBe(true);
  });

  it('does not offer an unfinished dry run for undo', async () => {
    const { ids, inventory, catalog: cat } = scenario();
    const result = await run({
      client: new AdbClient(okTransport()),
      inventory,
      catalog: cat,
      selection: ids,
      stateDir,
      serial: 'test-serial',
      dryRun: true,
    });

    const { writeFileSync } = await import('node:fs');
    const lines = readFileSync(result.journalPath, 'utf8')
      .split('\n')
      .filter((line) => line.trim() !== '' && !line.includes('run-finished'));
    writeFileSync(result.journalPath, `${lines.join('\n')}\n`);

    expect(findUnfinishedRuns(stateDir)).toEqual([]);
  });

  it('marks a real run as not a dry run', async () => {
    const { ids, inventory, catalog: cat } = scenario();
    const result = await run({
      client: new AdbClient(okTransport()),
      inventory,
      catalog: cat,
      selection: ids,
      stateDir,
      serial: 'test-serial',
    });
    expect(replay(readJournal(result.journalPath)).dryRun).toBe(false);
  });
});

describe('progress reporting, which is all the owner sees', () => {
  it('reports each phase in order, with a sentence that can be shown as-is', async () => {
    const { ids, inventory, catalog: cat } = scenario();
    const seen: Progress[] = [];

    await run({
      client: new AdbClient(okTransport()),
      inventory,
      catalog: cat,
      selection: ids,
      stateDir,
      serial: 'test-serial',
      onProgress: (progress) => void seen.push(progress),
    });

    expect(seen[0]?.phase).toBe('preparing');
    expect(seen.at(-1)?.phase).toBe('done');
    expect(seen.map((progress) => progress.phase)).toContain('removing');
    expect(seen.map((progress) => progress.phase)).toContain('checking');

    for (const progress of seen) {
      expect(progress.message.length).toBeGreaterThan(5);
      // No package names in anything an owner reads.
      expect(progress.message).not.toMatch(/\bcom\.[a-z0-9_]+\.[a-z0-9_.]+/);
      expect(progress.done).toBeLessThanOrEqual(progress.total);
    }
  });

  it('names each item by its plain-English label while removing it', async () => {
    const { ids, inventory, catalog: cat } = scenario();
    const messages: string[] = [];

    await run({
      client: new AdbClient(okTransport()),
      inventory,
      catalog: cat,
      selection: ids,
      stateDir,
      serial: 'test-serial',
      onProgress: (progress) => {
        if (progress.phase === 'removing') messages.push(progress.message);
      },
    });

    expect(messages).toHaveLength(3);
    for (const message of messages) expect(message).toMatch(/^Removing Bloat app /);
  });

  it('reports the rollback phase with progress through it', async () => {
    const { ids, inventory, catalog: cat } = scenario();
    const transport = okTransport().onMatch((joined) => joined === 'shell echo ok', {
      throws: new Error('device offline'),
    });
    const rollbackProgress: Progress[] = [];

    await run({
      client: new AdbClient(transport),
      inventory,
      catalog: cat,
      selection: ids,
      stateDir,
      serial: 'test-serial',
      onProgress: (progress) => {
        if (progress.phase === 'rolling-back') rollbackProgress.push(progress);
      },
    });

    expect(rollbackProgress.length).toBeGreaterThan(1);
    expect(rollbackProgress[0]?.message).toMatch(/Putting everything back/);
    expect(rollbackProgress.at(-1)?.done).toBe(3);
  });

  it('falls back to the package name if a label is somehow missing', async () => {
    const inventory = inventoryOf([
      { id: 'com.unknown.thing', system: true },
      { id: 'com.a.launcher' },
      { id: 'com.b.launcher' },
    ]);
    const messages: string[] = [];

    await run({
      client: new AdbClient(okTransport()),
      inventory,
      // Selected explicitly despite not being in the catalogue: the engine must
      // still describe what it is doing rather than print "undefined".
      catalog: catalog(),
      selection: ['com.unknown.thing'],
      stateDir,
      serial: 'test-serial',
      allowTier: 'expert',
      onProgress: (progress) => {
        if (progress.phase === 'removing') messages.push(progress.message);
      },
    });

    expect(messages[0]).toContain('com.unknown.thing');
  });
});

describe('an unhealthy phone with nothing yet removed', () => {
  it('aborts rather than rolling back nothing', async () => {
    const ids = Array.from({ length: 4 }, (_, index) => `com.bloat.a${index}`);
    const inventory = inventoryOf([
      ...ids.map((id) => ({ id, system: true })),
      { id: 'com.a.launcher' },
      { id: 'com.b.launcher' },
    ]);
    const transport = okTransport()
      // Every removal fails, so nothing is actually gone...
      .onMatch((joined) => joined.startsWith('shell pm uninstall'), {
        code: 0,
        stdout: 'Failure [DELETE_FAILED_INTERNAL_ERROR]',
      })
      // ...and then the phone stops answering anyway.
      .onMatch((joined) => joined === 'shell echo ok', { throws: new Error('device offline') });

    const result = await run({
      client: new AdbClient(transport),
      inventory,
      catalog: catalogWith(ids.map((id) => entry({ id }))),
      selection: ids,
      stateDir,
      serial: 'test-serial',
      healthCheckEvery: 2,
    });

    expect(result.removed).toEqual([]);
    expect(result.status).toBe('aborted');
    expect(result.rollback).toBeUndefined();
    expect(transport.issued().some((call) => call.includes('install-existing'))).toBe(false);
  });
});

describe('journal reading', () => {
  it('reads back its own events through the instance', async () => {
    const { ids, inventory, catalog: cat } = scenario();
    const result = await run({
      client: new AdbClient(okTransport()),
      inventory,
      catalog: cat,
      selection: ids,
      stateDir,
      serial: 'test-serial',
    });

    const journal = new Journal(stateDir, result.runId);
    const events = journal.read();
    expect(events[0]?.type).toBe('run-started');
    expect(events.at(-1)?.type).toBe('run-finished');
  });

  it('replays a skipped step', async () => {
    const inventory = inventoryOf([
      { id: 'com.risky.app', system: true },
      { id: 'com.a.launcher' },
      { id: 'com.b.launcher' },
    ]);
    const result = await run({
      client: new AdbClient(okTransport()),
      inventory,
      catalog: catalogWith([
        entry({
          id: 'com.risky.app',
          tier: 'expert',
          consequence: 'Something important may stop working in a way we cannot predict.',
        }),
      ]),
      selection: ['com.risky.app'],
      stateDir,
      serial: 'test-serial',
      allowTier: 'safe',
    });

    const state = replay(readJournal(result.journalPath));
    expect(state.skipped.map((item) => item.packageId)).toEqual(['com.risky.app']);
    expect(state.inFlight).toEqual([]);
  });
});
