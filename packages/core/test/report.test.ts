import { describe, expect, it } from 'vitest';
import { buildReport, issueUrl } from '../src/report/index.ts';
import type { JournalEvent } from '../src/execute/journal.ts';
import type { Snapshot } from '../src/snapshot/index.ts';

const SERIAL = 'R58N70ABCDE';
const HOME_PATH = '/Users/someperson/Library/Application Support/CleanYourPhone/snapshots/run-1.json';

function events(overrides: Partial<{ failed: boolean; rolledBack: boolean; dryRun: boolean }> = {}): JournalEvent[] {
  const at = '2026-12-01T10:00:00.000Z';
  const list: JournalEvent[] = [
    {
      type: 'run-started',
      at,
      runId: '2026-12-01T10-00-00-000Z-abcd1234',
      serial: SERIAL,
      model: 'SM-A546B',
      oem: 'samsung',
      sdk: 34,
      user: 0,
      planned: ['com.samsung.android.app.spage', 'com.samsung.android.rubin.app'],
      dryRun: overrides.dryRun ?? false,
    },
    { type: 'snapshot-saved', at, path: HOME_PATH, installed: 412 },
    { type: 'step-started', at, packageId: 'com.samsung.android.app.spage' },
    { type: 'step-done', at, packageId: 'com.samsung.android.app.spage' },
    { type: 'step-started', at, packageId: 'com.samsung.android.rubin.app' },
  ];

  if (overrides.failed) {
    list.push({
      type: 'step-failed',
      at,
      packageId: 'com.samsung.android.rubin.app',
      reason: 'DELETE_FAILED_INTERNAL_ERROR',
    });
  } else {
    list.push({ type: 'step-done', at, packageId: 'com.samsung.android.rubin.app' });
  }

  if (overrides.rolledBack) {
    list.push({ type: 'health-checked', at, ok: false, detail: 'The phone stopped responding.' });
    list.push({ type: 'step-restored', at, packageId: 'com.samsung.android.rubin.app' });
    list.push({ type: 'run-finished', at, status: 'rolled-back' });
  } else {
    list.push({ type: 'health-checked', at, ok: true, detail: 'The phone is responding normally.' });
    list.push({ type: 'run-finished', at, status: overrides.failed ? 'completed-with-failures' : 'completed' });
  }
  return list;
}

const snapshot = (): Snapshot => ({
  version: 1,
  runId: '2026-12-01T10-00-00-000Z-abcd1234',
  takenAt: '2026-12-01T10:00:00.000Z',
  device: {
    serial: SERIAL,
    manufacturer: 'samsung',
    model: 'SM-A546B',
    androidRelease: '14',
    sdk: 34,
    oem: 'samsung',
  },
  user: 0,
  installed: ['com.samsung.android.app.spage'],
  restorable: ['com.samsung.android.app.spage'],
});

const build = (overrides = {}, withSnapshot = true) =>
  buildReport({
    events: events(overrides),
    ...(withSnapshot ? { snapshot: snapshot() } : {}),
    appVersion: '0.1.0',
    hostPlatform: 'darwin',
    labels: new Map([
      ['com.samsung.android.app.spage', 'Samsung Free news feed'],
      ['com.samsung.android.rubin.app', 'Samsung usage profiling'],
    ]),
  });

describe('a report is safe to paste in public', () => {
  it('never contains the adb serial, which identifies the physical handset', () => {
    expect(build().markdown).not.toContain(SERIAL);
  });

  it('never contains a file path, which would carry the owner username', () => {
    const { markdown } = build();
    expect(markdown).not.toContain('someperson');
    expect(markdown).not.toContain('/Users/');
    expect(markdown).not.toContain('Library/Application Support');
  });

  it('keeps only the run file name, which is a timestamp and a random id', () => {
    expect(build().markdown).toContain('run-1.json'.replace('run-1.json', '2026-12-01T10-00-00-000Z-abcd1234.jsonl'));
  });

  it('tells the reader what it does and does not contain', () => {
    const { markdown } = build();
    expect(markdown).toMatch(/does not contain/i);
    expect(markdown).toMatch(/accounts, contacts, messages or files/i);
  });

  it('holds nothing that looks like an email address', () => {
    expect(build().markdown).not.toMatch(/[\w.+-]+@[\w-]+\.[a-z]{2,}/i);
  });

  it('holds no long opaque string that could be a credential', () => {
    // The run id is a timestamp plus a short random suffix and is included on
    // purpose, so that a report can be matched to a log. It is excluded here
    // rather than the check being loosened, so a genuine secret would still
    // trip this.
    const runId = /\d{4}-\d{2}-\d{2}T[\d-]+Z-[0-9a-f]{8}/g;
    const withoutRunId = build().markdown.replace(runId, '<run-id>');
    expect(withoutRunId).not.toMatch(/\b[A-Za-z0-9_-]{32,}\b/);
  });
});

describe('a report says what actually happened', () => {
  it('records the device, the Android level and the manufacturer', () => {
    const { markdown } = build();
    expect(markdown).toContain('SM-A546B');
    expect(markdown).toContain('API level: 34');
    expect(markdown).toContain('samsung');
  });

  it('records the application version and the computer it ran on', () => {
    const { markdown } = build();
    expect(markdown).toContain('Clean Your Phone: 0.1.0');
    expect(markdown).toContain('Computer: darwin');
  });

  it('counts what was removed, failed and put back', () => {
    const { markdown } = build({ failed: true });
    expect(markdown).toContain('- Removed: 1');
    expect(markdown).toContain('- Failed: 1');
  });

  it('names a failure in plain English alongside the package', () => {
    const { markdown } = build({ failed: true });
    expect(markdown).toContain('Samsung usage profiling (com.samsung.android.rubin.app)');
    expect(markdown).toContain('DELETE_FAILED_INTERNAL_ERROR');
  });

  it('reports the health verdict after the run', () => {
    expect(build({ rolledBack: true }).markdown).toContain('The phone stopped responding.');
  });

  it('lists what was put back after a rollback', () => {
    const { markdown } = build({ rolledBack: true });
    expect(markdown).toContain('Put back');
    expect(markdown).toContain('- Put back: 1');
  });

  it('says when the run was only a rehearsal', () => {
    expect(build({ dryRun: true }).markdown).toContain('rehearsal');
  });

  it('flags a run that was interrupted part-way', () => {
    const partial = events().slice(0, 5);
    const report = buildReport({
      events: partial,
      appVersion: '0.1.0',
      hostPlatform: 'linux',
    });
    expect(report.markdown).toContain('Interrupted part-way through: 1');
    expect(report.markdown).toContain('did not finish');
  });

  it('leaves somewhere for the person to describe the problem', () => {
    expect(build().markdown).toContain('What happened');
  });

  it('falls back to the package name when no label is known', () => {
    const report = buildReport({
      events: events(),
      snapshot: snapshot(),
      appVersion: '0.1.0',
      hostPlatform: 'darwin',
    });
    expect(report.markdown).toContain('com.samsung.android.app.spage');
  });

  it('copes with no journal and no snapshot at all', () => {
    const report = buildReport({ events: [], appVersion: '0.1.0', hostPlatform: 'win32' });
    expect(report.markdown).toContain('No device information was recorded.');
    expect(report.title.length).toBeGreaterThan(0);
  });

  it('uses the snapshot for device details when the journal has none', () => {
    const report = buildReport({
      events: [],
      snapshot: snapshot(),
      appVersion: '0.1.0',
      hostPlatform: 'darwin',
    });
    expect(report.markdown).toContain('SM-A546B');
    expect(report.markdown).toContain('Android: 14');
  });
});

describe('the issue title', () => {
  it('leads with the failure count when something failed', () => {
    expect(build({ failed: true }).title).toBe('1 removal(s) failed on SM-A546B');
  });

  it('says so when the run was rolled back', () => {
    expect(build({ rolledBack: true }).title).toBe('Run was rolled back on SM-A546B');
  });

  it('is generic but still names the phone otherwise', () => {
    expect(build().title).toBe('Problem on SM-A546B');
  });

  it('does not invent a model it does not know', () => {
    const report = buildReport({ events: [], appVersion: '0.1.0', hostPlatform: 'darwin' });
    expect(report.title).toBe('Problem on phone');
  });
});

describe('issueUrl', () => {
  it('points at the project bug template with the title filled in', () => {
    const url = new URL(issueUrl('unusdon/cleanyourphone', build()));
    expect(url.origin + url.pathname).toBe('https://github.com/unusdon/cleanyourphone/issues/new');
    expect(url.searchParams.get('template')).toBe('bug.yml');
    expect(url.searchParams.get('title')).toBe('Problem on SM-A546B');
  });

  it('escapes a title rather than breaking the link', () => {
    const url = issueUrl('a/b', { markdown: '', title: 'broke & "quoted" #1' });
    expect(() => new URL(url)).not.toThrow();
    expect(new URL(url).searchParams.get('title')).toBe('broke & "quoted" #1');
  });
});
