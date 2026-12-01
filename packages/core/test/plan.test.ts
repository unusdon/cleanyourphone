import { describe, expect, it } from 'vitest';
import { buildPlan, defaultSelection } from '../src/plan/index.ts';
import { catalog, catalogWith, entry, inventoryOf, realInventory } from './helpers.ts';

const base = () => ({ inventory: realInventory(), catalog: catalog() });

describe('buildPlan on the real device inventory', () => {
  it('describes the phone it is looking at', () => {
    const plan = buildPlan(base());
    expect(plan.device.model).toBe('sdk_gphone64_arm64');
    expect(plan.device.oem).toBe('google');
    expect(plan.user).toBe(0);
  });

  it('only includes packages it can describe, by default', () => {
    const plan = buildPlan(base());
    expect(plan.items.length).toBeGreaterThan(0);
    for (const item of plan.items) expect(item.verdict.entry).toBeDefined();
    expect(plan.counts.unknown).toBe(0);
  });

  it('includes undescribed packages only when asked, and never ticks them', () => {
    const plan = buildPlan({ ...base(), includeUnknown: true });
    expect(plan.counts.unknown).toBeGreaterThan(0);
    for (const item of plan.items) {
      if (item.verdict.entry === undefined) expect(item.selectedByDefault).toBe(false);
    }
  });

  it('counts consistently with what it returns', () => {
    const plan = buildPlan(base());
    expect(plan.counts.total).toBe(plan.items.length);
    expect(plan.counts.selectedByDefault).toBe(
      plan.items.filter((item) => item.selectedByDefault).length,
    );
    expect(plan.counts.refused).toBe(plan.items.filter((item) => item.refused).length);
  });

  it('puts every item in exactly one group', () => {
    const plan = buildPlan(base());
    const grouped = plan.groups.flatMap((group) => group.items.map((item) => item.packageId));
    expect(grouped.sort()).toEqual(plan.items.map((item) => item.packageId).sort());
    expect(new Set(grouped).size).toBe(grouped.length);
  });

  it('leads with adverts and tracking, which is what people came for', () => {
    const plan = buildPlan(base());
    const categories = plan.groups.map((group) => group.category);
    if (categories.includes('ads') && categories.includes('preinstalled-app')) {
      expect(categories.indexOf('ads')).toBeLessThan(categories.indexOf('preinstalled-app'));
    }
    if (categories.includes('tracking') && categories.includes('preinstalled-app')) {
      expect(categories.indexOf('tracking')).toBeLessThan(categories.indexOf('preinstalled-app'));
    }
  });

  it('gives every group a heading and blurb free of jargon', () => {
    for (const group of buildPlan({ ...base(), includeUnknown: true }).groups) {
      expect(group.heading.length).toBeGreaterThan(3);
      expect(group.blurb.length).toBeGreaterThan(20);
      expect(group.blurb).not.toMatch(/\bpackage\b|\buid\b|adb/i);
    }
  });

  it('skips packages that are not installed', () => {
    const plan = buildPlan({
      inventory: inventoryOf([
        { id: 'com.bloat.gone', installed: false },
        { id: 'com.bloat.here' },
      ]),
      catalog: catalogWith([
        entry({ id: 'com.bloat.gone', category: 'ads' }),
        entry({ id: 'com.bloat.here', category: 'ads' }),
      ]),
    });
    expect(plan.items.map((item) => item.packageId)).toEqual(['com.bloat.here']);
  });
});

describe('the one-button default selection', () => {
  it('ticks adverts and tracking, and nothing else', () => {
    const plan = buildPlan({
      inventory: inventoryOf([
        { id: 'com.ad.thing' },
        { id: 'com.track.thing' },
        { id: 'com.real.app' },
        { id: 'com.a.launcher' },
        { id: 'com.b.launcher' },
      ]),
      catalog: catalogWith([
        entry({ id: 'com.ad.thing', category: 'ads' }),
        entry({ id: 'com.track.thing', category: 'tracking' }),
        entry({ id: 'com.real.app', category: 'preinstalled-app' }),
      ]),
    });

    expect(defaultSelection(plan).sort()).toEqual(['com.ad.thing', 'com.track.thing']);
  });

  it('leaves an app the owner might use unticked even though removing it is safe', () => {
    // Removing YouTube breaks nothing, which makes it tier "safe". It is still
    // not something to remove without being asked.
    const plan = buildPlan({
      inventory: inventoryOf([{ id: 'com.google.android.youtube' }, { id: 'com.a.launcher' }, { id: 'com.b.launcher' }]),
      catalog: catalog(),
    });
    const youtube = plan.items.find((item) => item.packageId === 'com.google.android.youtube');
    expect(youtube?.tier).toBe('safe');
    expect(youtube?.selectedByDefault).toBe(false);
  });

  it('never ticks something the guard refuses', () => {
    const plan = buildPlan({
      inventory: inventoryOf([
        { id: 'com.ad.thing', uid: 1000, sharedUser: 'android.uid.system' },
      ]),
      catalog: catalogWith([entry({ id: 'com.ad.thing', category: 'ads' })]),
    });
    expect(defaultSelection(plan)).toEqual([]);
    expect(plan.items[0]?.refused).toBe(true);
  });

  it('never ticks an unverified entry', () => {
    const plan = buildPlan({
      inventory: inventoryOf([{ id: 'com.ad.thing' }, { id: 'com.a.launcher' }, { id: 'com.b.launcher' }]),
      catalog: catalogWith([
        entry({ id: 'com.ad.thing', category: 'ads', verification: { status: 'unverified' } }),
      ]),
    });
    expect(defaultSelection(plan)).toEqual([]);
  });

  it('never ticks a user-installed app, because undo could not bring it back', () => {
    const plan = buildPlan({
      inventory: inventoryOf([{ id: 'com.ad.thing', system: false }, { id: 'com.a.launcher' }, { id: 'com.b.launcher' }]),
      catalog: catalogWith([entry({ id: 'com.ad.thing', category: 'ads' })]),
    });
    expect(defaultSelection(plan)).toEqual([]);
  });
});

describe('applicability', () => {
  it('hides an entry meant for another manufacturer', () => {
    const plan = buildPlan({
      inventory: inventoryOf([{ id: 'com.samsung.thing' }]),
      catalog: catalogWith([
        entry({ id: 'com.samsung.thing', appliesTo: { oems: ['samsung'] }, category: 'ads' }),
      ]),
    });
    // The reference inventory is a Google device.
    expect(plan.items).toEqual([]);
  });

  it('shows a universal entry on any manufacturer', () => {
    const plan = buildPlan({
      inventory: inventoryOf([{ id: 'com.any.thing' }, { id: 'com.a.launcher' }, { id: 'com.b.launcher' }]),
      catalog: catalogWith([entry({ id: 'com.any.thing', appliesTo: { oems: ['*'] }, category: 'ads' })]),
    });
    expect(plan.items.map((item) => item.packageId)).toContain('com.any.thing');
  });

  it('hides an entry for a newer Android than this phone runs', () => {
    const plan = buildPlan({
      inventory: inventoryOf([{ id: 'com.new.thing' }]),
      catalog: catalogWith([
        entry({ id: 'com.new.thing', appliesTo: { oems: ['*'], androidMin: 15 }, category: 'ads' }),
      ]),
    });
    expect(plan.items).toEqual([]);
  });

  it('hides an entry for an older Android than this phone runs', () => {
    const plan = buildPlan({
      inventory: inventoryOf([{ id: 'com.old.thing' }]),
      catalog: catalogWith([
        entry({ id: 'com.old.thing', appliesTo: { oems: ['*'], androidMax: 11 }, category: 'ads' }),
      ]),
    });
    expect(plan.items).toEqual([]);
  });

  it('includes an entry whose range covers this phone', () => {
    const plan = buildPlan({
      inventory: inventoryOf([{ id: 'com.fit.thing' }, { id: 'com.a.launcher' }, { id: 'com.b.launcher' }]),
      catalog: catalogWith([
        entry({
          id: 'com.fit.thing',
          appliesTo: { oems: ['*'], androidMin: 11, androidMax: 15 },
          category: 'ads',
        }),
      ]),
    });
    expect(plan.items.map((item) => item.packageId)).toContain('com.fit.thing');
  });

  it('does not widen applicability when the Android version is unreadable', () => {
    const inventory = inventoryOf([{ id: 'com.fit.thing' }]);
    const plan = buildPlan({
      inventory: {
        ...inventory,
        props: { ...inventory.props, androidRelease: 'Tiramisu' },
      },
      catalog: catalogWith([
        entry({ id: 'com.fit.thing', appliesTo: { oems: ['*'], androidMin: 11 }, category: 'ads' }),
      ]),
    });
    expect(plan.items).toEqual([]);
  });

  it('still shows an unversioned entry when the Android version is unreadable', () => {
    const inventory = inventoryOf([
      { id: 'com.fit.thing' },
      { id: 'com.a.launcher' },
      { id: 'com.b.launcher' },
    ]);
    const plan = buildPlan({
      inventory: {
        ...inventory,
        props: { ...inventory.props, androidRelease: 'Tiramisu' },
      },
      catalog: catalogWith([entry({ id: 'com.fit.thing', appliesTo: { oems: ['*'] }, category: 'ads' })]),
    });
    expect(plan.items.map((item) => item.packageId)).toContain('com.fit.thing');
  });
});
