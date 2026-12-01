import { describe, expect, it } from 'vitest';
import { judge, judgeAll } from '../src/guard/index.ts';
import { catalog, catalogWith, entry, inventoryOf, realInventory } from './helpers.ts';

const options = () => ({ inventory: realInventory(), catalog: catalog() });

describe('the device overrides the catalogue', () => {
  it('refuses a package the catalogue calls safe when the device runs it as a system process', () => {
    // The worst realistic failure: stale or wrong catalogue data for an unusual
    // ROM. The live uid must win, or we ship the bug we set out to fix.
    const verdict = judge('com.android.phone', {
      inventory: realInventory(),
      catalog: catalogWith([entry({ id: 'com.android.phone', tier: 'safe' })]),
    });
    expect(verdict.allowed).toBe(false);
    expect(verdict.effectiveTier).toBe('protected');
    expect(verdict.refusals.map((refusal) => refusal.code)).toContain('system-uid');
  });

  it('refuses System UI, which carries an ordinary app uid and only a shared identity betrays it', () => {
    // com.android.systemui is uid 10139 on this device: above the system
    // boundary. Only the shared user id catches it. This is the exact shape of
    // bug that bootloops a phone.
    const verdict = judge('com.android.systemui', options());
    expect(verdict.allowed).toBe(false);
    expect(verdict.refusals.map((refusal) => refusal.code)).toContain('critical-shared-user');
  });

  it('refuses every package the real device runs below the app uid boundary', () => {
    const inventory = realInventory();
    const systemPackages = [...inventory.packages.values()].filter(
      (facts) => facts.uid !== undefined && facts.uid < 10_000,
    );
    expect(systemPackages.length).toBe(23);
    for (const facts of systemPackages) {
      const verdict = judge(facts.id, options());
      expect(verdict.allowed, `${facts.id} must be refused`).toBe(false);
    }
  });

  it('refuses every member of a critical shared identity found on the real device', () => {
    const inventory = realInventory();
    const shared = [...inventory.packages.values()].filter(
      (facts) => facts.sharedUser === 'android.uid.system',
    );
    expect(shared.length).toBeGreaterThanOrEqual(10);
    for (const facts of shared) {
      expect(judge(facts.id, options()).allowed, `${facts.id} must be refused`).toBe(false);
    }
  });
});

describe('the protected list', () => {
  it('refuses a listed package and explains why in plain words', () => {
    const verdict = judge('com.android.systemui', options());
    const refusal = verdict.refusals.find((item) => item.code === 'protected-list');
    expect(refusal).toBeDefined();
    expect(refusal?.message).toMatch(/black screen|status bar/i);
  });

  it('refuses a vendor variant we have never seen, by pattern', () => {
    const verdict = judge('com.weirdoem.cellbroadcast.receiver', {
      inventory: inventoryOf([{ id: 'com.weirdoem.cellbroadcast.receiver' }]),
      catalog: catalog(),
    });
    expect(verdict.allowed).toBe(false);
    expect(verdict.refusals.map((item) => item.code)).toContain('protected-pattern');
  });

  it('refuses emergency alert delivery, as a safety-of-life matter', () => {
    const verdict = judge('com.google.android.cellbroadcastreceiver', options());
    expect(verdict.allowed).toBe(false);
    expect(verdict.refusals.some((item) => /emergency|safety-of-life/i.test(item.message))).toBe(true);
  });

  it('refuses the shell, which is the channel the tool itself runs through', () => {
    expect(judge('com.android.shell', options()).allowed).toBe(false);
  });
});

describe('never leave the owner stuck', () => {
  it('refuses the only home screen', () => {
    const verdict = judge('com.oem.launcher', {
      inventory: inventoryOf([{ id: 'com.oem.launcher' }]),
      catalog: catalog(),
    });
    expect(verdict.refusals.map((item) => item.code)).toContain('last-launcher');
  });

  it('allows removing a home screen when another one is installed', () => {
    const verdict = judge('com.oem.launcher', {
      inventory: inventoryOf([
        { id: 'com.oem.launcher' },
        { id: 'com.other.launcher', installed: true },
      ]),
      catalog: catalogWith([entry({ id: 'com.oem.launcher' })]),
    });
    expect(verdict.refusals.map((item) => item.code)).not.toContain('last-launcher');
  });

  it('does not count an uninstalled alternative as an alternative', () => {
    const verdict = judge('com.oem.launcher', {
      inventory: inventoryOf([
        { id: 'com.oem.launcher' },
        { id: 'com.other.launcher', installed: false },
      ]),
      catalog: catalog(),
    });
    expect(verdict.refusals.map((item) => item.code)).toContain('last-launcher');
  });

  it('refuses the only keyboard', () => {
    const verdict = judge('com.oem.inputmethod.latin', {
      inventory: inventoryOf([{ id: 'com.oem.inputmethod.latin' }]),
      catalog: catalog(),
    });
    expect(verdict.refusals.map((item) => item.code)).toContain('last-keyboard');
  });

  it('refuses the only browser', () => {
    const verdict = judge('com.oem.browser', {
      inventory: inventoryOf([{ id: 'com.oem.browser' }]),
      catalog: catalog(),
    });
    expect(verdict.refusals.map((item) => item.code)).toContain('last-browser');
  });
});

describe('honesty about what we know', () => {
  it('never preselects a package missing from the catalogue', () => {
    const verdict = judge('com.mystery.unknown', {
      inventory: inventoryOf([{ id: 'com.mystery.unknown' }]),
      catalog: catalog(),
    });
    expect(verdict.effectiveTier).toBe('expert');
    expect(verdict.warnings.map((item) => item.code)).toContain('unknown-package');
  });

  it('escalates an unverified entry out of the default selection', () => {
    const verdict = judge('com.example.bloat', {
      inventory: inventoryOf([{ id: 'com.example.bloat' }]),
      catalog: catalogWith([
        entry({ id: 'com.example.bloat', tier: 'safe', verification: { status: 'unverified' } }),
      ]),
    });
    expect(verdict.effectiveTier).toBe('expert');
    expect(verdict.warnings.map((item) => item.code)).toContain('unverified');
  });

  it('warns when removal is known to break another installed app', () => {
    const verdict = judge('com.example.parent', {
      inventory: inventoryOf([{ id: 'com.example.parent' }, { id: 'com.example.child' }]),
      catalog: catalogWith([
        entry({ id: 'com.example.parent', breaks: ['com.example.child'] }),
        entry({ id: 'com.example.child', label: 'Child app that depends on it' }),
      ]),
    });
    const warning = verdict.warnings.find((item) => item.code === 'breaks-other-app');
    expect(warning?.message).toContain('Child app that depends on it');
    expect(verdict.effectiveTier).toBe('caution');
  });

  it('stays quiet about a dependant that is not installed', () => {
    const verdict = judge('com.example.parent', {
      inventory: inventoryOf([{ id: 'com.example.parent' }]),
      catalog: catalogWith([entry({ id: 'com.example.parent', breaks: ['com.example.child'] })]),
    });
    expect(verdict.warnings.map((item) => item.code)).not.toContain('breaks-other-app');
  });

  it('warns that a shared identity can affect sibling apps', () => {
    const verdict = judge('com.example.bloat', {
      inventory: inventoryOf([{ id: 'com.example.bloat', uid: 10500, sharedUser: 'com.oem.uid.shared' }]),
      catalog: catalogWith([entry({ id: 'com.example.bloat' })]),
    });
    expect(verdict.warnings.map((item) => item.code)).toContain('shared-user');
    expect(verdict.effectiveTier).toBe('expert');
  });
});

describe('restorability', () => {
  it('promises one-click undo for a preinstalled app', () => {
    const verdict = judge('com.example.bloat', {
      inventory: inventoryOf([{ id: 'com.example.bloat', system: true }]),
      catalog: catalogWith([entry({ id: 'com.example.bloat' })]),
    });
    expect(verdict.restorability).toBe('one-click');
    expect(verdict.warnings.map((item) => item.code)).not.toContain('restore-needs-store');
  });

  it('says plainly that a user-installed app must come back from the store', () => {
    const verdict = judge('com.example.bloat', {
      inventory: inventoryOf([{ id: 'com.example.bloat', system: false }]),
      catalog: catalogWith([entry({ id: 'com.example.bloat' })]),
    });
    expect(verdict.restorability).toBe('needs-store-reinstall');
    expect(verdict.effectiveTier).toBe('caution');
    const warning = verdict.warnings.find((item) => item.code === 'restore-needs-store');
    expect(warning?.message).toMatch(/Play Store/);
  });
});

describe('absent and already-removed packages', () => {
  it('refuses something not on this phone instead of reporting a silent success', () => {
    const verdict = judge('com.not.here', { inventory: inventoryOf([]), catalog: catalog() });
    expect(verdict.allowed).toBe(false);
    expect(verdict.refusals.map((item) => item.code)).toContain('not-installed');
  });

  it('refuses something already removed', () => {
    const verdict = judge('com.example.bloat', {
      inventory: inventoryOf([{ id: 'com.example.bloat', installed: false }]),
      catalog: catalogWith([entry({ id: 'com.example.bloat' })]),
    });
    expect(verdict.allowed).toBe(false);
    expect(verdict.refusals.map((item) => item.code)).toContain('not-installed');
  });
});

describe('every refusal can be explained to a non-technical owner', () => {
  it('carries a readable message with no package names or jargon', () => {
    const ids = ['android', 'com.android.systemui', 'com.android.shell', 'com.android.phone'];
    for (const id of ids) {
      for (const refusal of judge(id, options()).refusals) {
        expect(refusal.message.length, `${id}: ${refusal.code}`).toBeGreaterThan(30);
        expect(refusal.message, `${id}: ${refusal.code}`).not.toMatch(/\buid\b|adb|dumpsys/i);
      }
    }
  });
});

describe('judgeAll', () => {
  it('returns a verdict for every package asked about', () => {
    const verdicts = judgeAll(['android', 'com.android.systemui', 'com.mystery.unknown'], options());
    expect([...verdicts.keys()]).toHaveLength(3);
    expect(verdicts.get('android')?.allowed).toBe(false);
  });
});
