import { describe, expect, it } from 'vitest';
import { loadCatalog, loadCatalogFiles, loadProtectedList } from '../src/load.ts';
import { validateCatalog, type ProtectedList } from '../src/validate.ts';
import type { CatalogEntry, CatalogFile } from '../src/types.ts';

const protectedList = loadProtectedList();

/** A minimal entry that passes validation, used as a base for mutation. */
function validEntry(overrides: Partial<CatalogEntry> = {}): CatalogEntry {
  return {
    id: 'com.example.bloat',
    label: 'Example preinstalled app',
    publisher: 'Example Corp',
    summary: 'An app the manufacturer installed that you did not ask for.',
    category: 'preinstalled-app',
    tier: 'safe',
    appliesTo: { oems: ['*'] },
    removal: 'uninstall-user',
    evidence: [
      {
        kind: 'maintainer-analysis',
        note: 'Self-contained app with no system dependants.',
        date: '2026-12-01',
      },
    ],
    verification: { status: 'community-reported' },
    ...overrides,
  };
}

function check(entry: CatalogEntry, list: ProtectedList = protectedList) {
  const file: CatalogFile = { source: 'test', schemaVersion: 1, entries: [entry] };
  return validateCatalog([{ name: 'test.json', data: file }], list);
}

function codes(entry: CatalogEntry): string[] {
  return check(entry).map((problem) => problem.code);
}

describe('the shipped catalog', () => {
  it('passes its own gate', () => {
    const problems = validateCatalog(loadCatalogFiles(), protectedList);
    expect(problems).toEqual([]);
  });

  it('ships entries for the OEMs we claim to support', () => {
    const catalog = loadCatalog();
    const oems = new Set<string>();
    for (const entry of catalog.entries.values()) {
      for (const oem of entry.appliesTo.oems) oems.add(oem);
    }
    expect(oems).toContain('samsung');
    expect(oems).toContain('xiaomi');
    expect(oems).toContain('*');
  });

  it('only claims a device test where a real device is named', () => {
    // The catalogue is allowed to contain device-tested entries, but every one
    // must name the hardware, the Android version and the date. An unsourced
    // "tested" claim is the one kind of dishonesty that could cost someone
    // their phone.
    const catalog = loadCatalog();
    const claimed = [...catalog.entries.values()].filter(
      (entry) => entry.verification.status === 'device-tested',
    );
    for (const entry of claimed) {
      expect(entry.verification.devices?.length, `${entry.id}`).toBeGreaterThan(0);
      for (const device of entry.verification.devices ?? []) {
        expect(device.model, `${entry.id}`).toBeTruthy();
        expect(device.android, `${entry.id}`).toBeGreaterThan(0);
        expect(device.date, `${entry.id}`).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      }
    }
  });

  it('has tested on real hardware only what was actually tested', () => {
    // Guards against a contributor pasting a device-tested claim for hardware
    // nobody in the project has. Extend this list when a maintainer genuinely
    // tests on a new device.
    const tested = new Set(
      [...loadCatalog().entries.values()]
        .flatMap((entry) => entry.verification.devices ?? [])
        .map((device) => device.model),
    );
    expect([...tested]).toEqual(['Pixel 3a emulator']);
  });

  it('states a consequence on every entry that is not safe', () => {
    const catalog = loadCatalog();
    for (const entry of catalog.entries.values()) {
      if (entry.tier === 'safe') continue;
      expect(entry.consequence, `${entry.id} must state its consequence`).toBeTruthy();
    }
  });
});

describe('plain-English enforcement', () => {
  it('rejects a label that is really a package name', () => {
    expect(codes(validEntry({ label: 'com.facebook.katana' }))).toContain('entry/label-technical');
  });

  it('rejects a summary that leaks a package name', () => {
    expect(
      codes(
        validEntry({
          summary: 'This removes com.facebook.katana from your device permanently.',
        }),
      ),
    ).toContain('entry/summary-technical');
  });

  it('accepts a label that names a brand without dots', () => {
    expect(codes(validEntry({ label: 'Facebook (came with the phone)' }))).toEqual([]);
  });
});

describe('tier rules', () => {
  it('requires a consequence for caution', () => {
    expect(codes(validEntry({ tier: 'caution' }))).toContain('entry/consequence');
  });

  it('requires a consequence for expert', () => {
    expect(codes(validEntry({ tier: 'expert' }))).toContain('entry/consequence');
  });

  it('rejects a consequence too short to be useful', () => {
    expect(codes(validEntry({ tier: 'caution', consequence: 'Breaks stuff.' }))).toContain(
      'entry/consequence',
    );
  });

  it('accepts caution with a real consequence', () => {
    expect(
      codes(
        validEntry({
          tier: 'caution',
          consequence: 'The weather widget disappears from your home screen.',
        }),
      ),
    ).toEqual([]);
  });

  it('refuses to call a system component safe', () => {
    expect(codes(validEntry({ category: 'system-component' }))).toContain(
      'safe/system-component',
    );
  });

  it('refuses safe when the only evidence is an unanalysed community report', () => {
    const problems = codes(
      validEntry({
        verification: { status: 'unverified' },
        evidence: [
          {
            kind: 'community-report',
            url: 'https://example.com/thread',
            note: 'Someone on a forum said this was fine to remove.',
            date: '2026-12-01',
          },
        ],
      }),
    );
    expect(problems).toContain('safe/unverified');
  });

  it('refuses safe when a device test reported a bootloop', () => {
    const problems = codes(
      validEntry({
        verification: {
          status: 'device-tested',
          devices: [
            {
              model: 'Galaxy A54',
              android: 14,
              result: 'bootloop',
              note: 'Device failed to boot and needed a reset.',
              date: '2026-12-01',
            },
          ],
        },
      }),
    );
    expect(problems).toContain('safe/bootloop-report');
  });
});

describe('evidence rules', () => {
  it('rejects an entry with no evidence', () => {
    expect(codes(validEntry({ evidence: [] }))).toContain('evidence/empty');
  });

  it('rejects a community report with no citation', () => {
    expect(
      codes(
        validEntry({
          evidence: [
            {
              kind: 'community-report',
              note: 'Widely reported as removable by many users.',
              date: '2026-12-01',
            },
          ],
        }),
      ),
    ).toContain('evidence/community-url');
  });

  it('rejects an impossible date', () => {
    expect(
      codes(
        validEntry({
          evidence: [
            {
              kind: 'maintainer-analysis',
              note: 'Self-contained app with no system dependants.',
              date: '2026-02-31',
            },
          ],
        }),
      ),
    ).toContain('evidence/date');
  });

  it('requires a note that explains something', () => {
    expect(
      codes(
        validEntry({
          evidence: [{ kind: 'maintainer-analysis', note: 'fine', date: '2026-12-01' }],
        }),
      ),
    ).toContain('evidence/note');
  });

  it('requires a device test to name the device', () => {
    const problems = codes(
      validEntry({
        tier: 'caution',
        consequence: 'A named feature of the phone stops working after this.',
        verification: { status: 'device-tested', devices: [] },
      }),
    );
    expect(problems).toContain('verification/no-devices');
  });

  it('requires a non-clean device result to explain itself', () => {
    const problems = codes(
      validEntry({
        tier: 'caution',
        consequence: 'A named feature of the phone stops working after this.',
        verification: {
          status: 'device-tested',
          devices: [{ model: 'Redmi Note 13', android: 14, result: 'feature-lost', date: '2026-12-01' }],
        },
      }),
    );
    expect(problems).toContain('verification/device-note');
  });
});

describe('protected packages cannot be smuggled into the catalog', () => {
  it('rejects a protected package listed as removable', () => {
    expect(codes(validEntry({ id: 'com.android.systemui' }))).toContain(
      'protected/listed-as-removable',
    );
  });

  it('rejects anything matching a protected pattern', () => {
    const problems = codes(validEntry({ id: 'com.oem.cellbroadcast.helper' }));
    expect(problems).toContain('protected/matches-pattern');
  });

  it('rejects a permission controller from any vendor', () => {
    expect(codes(validEntry({ id: 'com.oneplus.permissioncontroller' }))).toContain(
      'protected/matches-pattern',
    );
  });

  it('rejects telephony components by pattern', () => {
    expect(codes(validEntry({ id: 'com.oem.telephony.helper' }))).toContain(
      'protected/matches-pattern',
    );
  });
});

describe('structural rules', () => {
  it('rejects a malformed package name', () => {
    expect(codes(validEntry({ id: 'not a package' }))).toContain('entry/id');
  });

  it('rejects an unknown tier', () => {
    expect(codes(validEntry({ tier: 'mostly-fine' as never }))).toContain('entry/tier');
  });

  it('rejects an unknown category', () => {
    expect(codes(validEntry({ category: 'annoying' as never }))).toContain('entry/category');
  });

  it('rejects an inverted Android version range', () => {
    expect(
      codes(validEntry({ appliesTo: { oems: ['samsung'], androidMin: 15, androidMax: 11 } })),
    ).toContain('entry/android-range');
  });

  it('rejects an empty OEM list', () => {
    expect(codes(validEntry({ appliesTo: { oems: [] } }))).toContain('entry/applies-to');
  });

  it('reports a package defined twice across files', () => {
    const file: CatalogFile = {
      source: 'test',
      schemaVersion: 1,
      entries: [validEntry()],
    };
    const problems = validateCatalog(
      [
        { name: 'a.json', data: file },
        { name: 'b.json', data: file },
      ],
      protectedList,
    );
    expect(problems.map((problem) => problem.code)).toContain('entry/duplicate');
  });

  it('rejects an unsupported schema version', () => {
    const problems = validateCatalog(
      [{ name: 'a.json', data: { source: 'test', schemaVersion: 2 as never, entries: [] } }],
      protectedList,
    );
    expect(problems.map((problem) => problem.code)).toContain('file/schema-version');
  });

  it('collects every problem rather than stopping at the first', () => {
    const problems = check(
      validEntry({ id: 'bad id', label: 'com.bad.label', category: 'nope' as never, evidence: [] }),
    );
    expect(problems.length).toBeGreaterThan(3);
  });
});

describe('the protected list itself', () => {
  it('has a reason for every package, so a refusal can be explained', () => {
    for (const item of protectedList.packages) {
      // 60 characters is the floor for a sentence that explains a refusal to
      // someone who does not know what a package is.
      expect(item.reason.length, `${item.id} needs a fuller reason`).toBeGreaterThan(60);
    }
  });

  it('has a reason for every pattern', () => {
    for (const item of protectedList.patterns) {
      expect(item.reason.length, `${item.pattern} needs a fuller reason`).toBeGreaterThan(60);
    }
  });

  it('compiles every pattern', () => {
    for (const item of protectedList.patterns) {
      expect(() => new RegExp(item.pattern)).not.toThrow();
    }
  });

  it('protects emergency alerts, which is a safety-of-life matter', () => {
    const catalog = loadCatalog();
    const emergency = ['com.android.cellbroadcastreceiver', 'com.android.emergency'];
    for (const id of emergency) {
      expect(catalog.protectedIds.has(id), `${id} must be protected`).toBe(true);
    }
  });

  it('protects the channel adb itself runs through', () => {
    expect(loadCatalog().protectedIds.has('com.android.shell')).toBe(true);
  });
});

describe('validator error paths', () => {
  it('rejects a missing label and a missing publisher', () => {
    const problems = codes(validEntry({ label: '', publisher: '  ' }));
    expect(problems).toContain('entry/label');
    expect(problems).toContain('entry/publisher');
  });

  it('rejects an unknown evidence kind', () => {
    expect(
      codes(
        validEntry({
          evidence: [{ kind: 'vibes' as never, note: 'It felt right at the time.', date: '2026-12-01' }],
        }),
      ),
    ).toContain('evidence/kind');
  });

  it('rejects a date that is not a date at all', () => {
    expect(
      codes(
        validEntry({
          evidence: [
            { kind: 'maintainer-analysis', note: 'Self-contained app, nothing depends on it.', date: 'last tuesday' },
          ],
        }),
      ),
    ).toContain('evidence/date');
  });

  it('rejects an unknown verification status', () => {
    expect(codes(validEntry({ verification: { status: 'probably-fine' as never } }))).toContain(
      'verification/status',
    );
  });

  it('rejects a device test with no model and a nonsense android version', () => {
    const problems = codes(
      validEntry({
        tier: 'caution',
        consequence: 'A named feature of the phone stops working once this is gone.',
        verification: {
          status: 'device-tested',
          devices: [{ model: '', android: 13.5 as never, result: 'clean', date: 'whenever' }],
        },
      }),
    );
    expect(problems).toContain('verification/device-model');
    expect(problems).toContain('verification/device-android');
    expect(problems).toContain('verification/device-date');
  });

  it('rejects an unknown removal method', () => {
    expect(codes(validEntry({ removal: 'burn-it' as never }))).toContain('entry/removal');
  });

  it('rejects a file whose entries are not a list', () => {
    const problems = validateCatalog(
      [{ name: 'bad.json', data: { source: 'x', schemaVersion: 1, entries: 'nope' as never } }],
      protectedList,
    );
    expect(problems.map((problem) => problem.code)).toContain('file/entries');
  });

  it('rejects a file with no source', () => {
    const problems = validateCatalog(
      [{ name: 'bad.json', data: { source: '', schemaVersion: 1, entries: [] } }],
      protectedList,
    );
    expect(problems.map((problem) => problem.code)).toContain('file/source');
  });

  it('rejects a summary that is too short to be a sentence', () => {
    expect(codes(validEntry({ summary: 'Short.' }))).toContain('entry/summary');
  });

  it('accepts an android range that is the right way round', () => {
    expect(
      codes(validEntry({ appliesTo: { oems: ['samsung'], androidMin: 11, androidMax: 15 } })),
    ).toEqual([]);
  });

  it('accepts a legitimate device-tested entry', () => {
    expect(
      codes(
        validEntry({
          verification: {
            status: 'device-tested',
            devices: [
              { model: 'Galaxy A54', modelCode: 'SM-A546B', android: 14, skin: 'One UI 6.1', result: 'clean', date: '2026-11-30' },
            ],
          },
          evidence: [
            { kind: 'device-test', note: 'Removed and restored with no side effects observed.', date: '2026-11-30' },
          ],
        }),
      ),
    ).toEqual([]);
  });
});
