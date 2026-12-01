import { describe, expect, it } from 'vitest';
import { loadCatalog } from '@cleanyourphone/catalog';
import { buildPlan, type Plan } from '@cleanyourphone/core';
import { parseArgs, USAGE, UsageError } from '../src/args.ts';
import { renderPlan } from '../src/render.ts';
import { selectUpToTier } from '../src/select.ts';
import { defaultStateDir } from '../src/state-dir.ts';
import { realInventory } from '../../core/test/helpers.ts';

describe('parseArgs', () => {
  it('defaults to the help command with no arguments', () => {
    expect(parseArgs([]).command).toBe('help');
  });

  it('reads the command and leaves the safe default in place', () => {
    const args = parseArgs(['clean']);
    expect(args.command).toBe('clean');
    expect(args.allow).toBe('safe');
    expect(args.dryRun).toBe(false);
    expect(args.yes).toBe(false);
  });

  it('reads the flags', () => {
    const args = parseArgs(['clean', '--dry-run', '--yes', '--all', '--json', '--verbose']);
    expect(args).toMatchObject({
      dryRun: true,
      yes: true,
      all: true,
      json: true,
      verbose: true,
    });
  });

  it('accepts the short form of yes', () => {
    expect(parseArgs(['clean', '-y']).yes).toBe(true);
  });

  it('reads a tier', () => {
    expect(parseArgs(['clean', '--allow', 'caution']).allow).toBe('caution');
    expect(parseArgs(['clean', '--allow', 'expert']).allow).toBe('expert');
  });

  it('rejects a tier it does not recognise rather than falling back', () => {
    expect(() => parseArgs(['clean', '--allow', 'yolo'])).toThrow(UsageError);
    expect(() => parseArgs(['clean', '--allow', 'yolo'])).toThrow(/safe, caution or expert/);
  });

  it('rejects a tier flag with nothing after it', () => {
    expect(() => parseArgs(['clean', '--allow'])).toThrow(/got nothing/);
  });

  it('reads a run id and a serial', () => {
    const args = parseArgs(['undo', '--run', 'run-123', '--serial', 'emulator-5554']);
    expect(args.runId).toBe('run-123');
    expect(args.serial).toBe('emulator-5554');
  });

  it('does not swallow the next flag as a run id', () => {
    expect(() => parseArgs(['undo', '--run', '--yes'])).toThrow(/needs a run id/);
  });

  it('does not swallow the next flag as a serial', () => {
    expect(() => parseArgs(['clean', '--serial', '--json'])).toThrow(/needs a device serial/);
  });

  it('refuses an unknown option instead of ignoring it', () => {
    // A typo in --dry-run must never result in a real run.
    expect(() => parseArgs(['clean', '--dryrun'])).toThrow(/Unknown option --dryrun/);
  });

  it('reads help in both forms', () => {
    expect(parseArgs(['clean', '--help']).help).toBe(true);
    expect(parseArgs(['clean', '-h']).help).toBe(true);
  });

  it('documents every command it accepts', () => {
    for (const command of ['doctor', 'list', 'clean', 'undo', 'runs']) {
      expect(USAGE).toContain(command);
    }
  });
});

function plan(): Plan {
  return buildPlan({ inventory: realInventory(), catalog: loadCatalog() });
}

describe('selectUpToTier', () => {
  it('selects only adverts and tracking at the safe default', () => {
    const selected = selectUpToTier(plan(), 'safe');
    const items = plan().items.filter((item) => selected.includes(item.packageId));
    expect(items.length).toBeGreaterThan(0);
    for (const item of items) {
      expect(['ads', 'tracking']).toContain(item.category);
      expect(item.tier).toBe('safe');
    }
  });

  it('widens to caution when asked, and never includes a blocked item', () => {
    const current = plan();
    const selected = selectUpToTier(current, 'caution');
    expect(selected.length).toBeGreaterThan(selectUpToTier(current, 'safe').length);
    const blocked = current.items.filter((item) => item.refused).map((item) => item.packageId);
    for (const id of blocked) expect(selected).not.toContain(id);
  });

  it('never selects a blocked item even at expert', () => {
    const current = plan();
    const selected = selectUpToTier(current, 'expert');
    for (const item of current.items) {
      if (item.refused) expect(selected).not.toContain(item.packageId);
    }
  });

  it('widens monotonically as the tier rises', () => {
    const current = plan();
    const safe = selectUpToTier(current, 'safe').length;
    const caution = selectUpToTier(current, 'caution').length;
    const expert = selectUpToTier(current, 'expert').length;
    expect(caution).toBeGreaterThanOrEqual(safe);
    expect(expert).toBeGreaterThanOrEqual(caution);
  });
});

describe('renderPlan', () => {
  it('names the phone and says how many are safe', () => {
    const lines = renderPlan(plan()).join('\n');
    expect(lines).toContain('sdk_gphone64_arm64');
    expect(lines).toMatch(/Found \d+ items we can describe/);
  });

  it('marks blocked items as blocked and explains them', () => {
    const current = plan();
    const lines = renderPlan(current).join('\n');
    if (current.counts.refused > 0) {
      expect(lines).toContain('[blocked]');
      expect(lines).toContain('Blocked:');
    }
  });

  it('shows the consequence for anything that is not plain safe', () => {
    const current = plan();
    const lines = renderPlan(current).join('\n');
    const withConsequence = current.items.filter((item) => item.verdict.entry?.consequence);
    if (withConsequence.length > 0) expect(lines).toContain('If you remove it:');
  });

  it('never prints a package name to the owner', () => {
    // The whole point of the catalogue is that nobody has to read one of these.
    for (const line of renderPlan(plan())) {
      expect(line).not.toMatch(/\bcom\.[a-z0-9_]+\.[a-z0-9_.]+/);
    }
  });
});

describe('state directory', () => {
  const ctx = (os: NodeJS.Platform, env: Record<string, string | undefined> = {}) => ({
    os,
    home: os === 'win32' ? 'C:\\Users\\sam' : '/home/sam',
    env,
  });

  it('honours an explicit override', () => {
    expect(defaultStateDir(ctx('darwin', { CLEANYOURPHONE_STATE_DIR: '/somewhere' }))).toBe(
      '/somewhere',
    );
  });

  it('uses Application Support on macOS', () => {
    expect(defaultStateDir(ctx('darwin'))).toBe(
      '/home/sam/Library/Application Support/CleanYourPhone',
    );
  });

  it('uses APPDATA on Windows when it is set', () => {
    expect(defaultStateDir(ctx('win32', { APPDATA: 'C:\\Users\\sam\\AppData\\Roaming' }))).toContain(
      'CleanYourPhone',
    );
  });

  it('falls back to a sensible Windows path with no APPDATA', () => {
    expect(defaultStateDir(ctx('win32'))).toContain('CleanYourPhone');
  });

  it('respects XDG_STATE_HOME on Linux', () => {
    expect(defaultStateDir(ctx('linux', { XDG_STATE_HOME: '/home/sam/.state' }))).toBe(
      '/home/sam/.state/cleanyourphone',
    );
  });

  it('falls back to the conventional Linux path', () => {
    expect(defaultStateDir(ctx('linux'))).toBe('/home/sam/.local/state/cleanyourphone');
  });

  it('never puts restore points in a temporary directory', () => {
    // A restore point a reboot can delete is worse than none, because the owner
    // believes they have one.
    for (const os of ['darwin', 'win32', 'linux'] as NodeJS.Platform[]) {
      expect(defaultStateDir(ctx(os))).not.toMatch(/^\/tmp|^\/var\/folders/);
    }
  });
});
