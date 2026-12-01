import { describe, expect, it } from 'vitest';
import { loadCatalog } from '@cleanyourphone/catalog';
import { buildPlan, type Plan, type RunResult } from '@cleanyourphone/core';
import {
  actionButton,
  confirmWarnings,
  describeProblem,
  describeResult,
  groupTickState,
  initialSelection,
  orderedGroupItems,
  progressFraction,
  toggle,
  toggleGroup,
} from '../src/renderer/view-model.ts';
import { guideFor, GUIDES } from '../src/shared/usb-debugging.ts';
import { realInventory } from '../../../packages/core/test/helpers.ts';

const plan = (): Plan => buildPlan({ inventory: realInventory(), catalog: loadCatalog() });

describe('explaining a connection problem', () => {
  it('tells someone with no phone connected what to do, with instructions', () => {
    const described = describeProblem({ kind: 'no-phone' });
    expect(described.retry).toBe(true);
    expect(described.guide).toBeDefined();
    expect(described.body).toMatch(/USB cable/);
  });

  it('points at the prompt on the phone when permission is pending', () => {
    const described = describeProblem({ kind: 'needs-permission', serial: 'abc' });
    expect(described.body).toMatch(/Allow USB debugging/);
    expect(described.body).toMatch(/Always allow/);
    expect(described.retry).toBe(true);
  });

  it('owns up when our own build is broken, and does not offer a pointless retry', () => {
    const described = describeProblem({ kind: 'no-adb', message: 'adb is missing from the bundle' });
    expect(described.retry).toBe(false);
    expect(described.body).toMatch(/our bug, not yours/);
  });

  it('reports the phone state verbatim when it is connected but not usable', () => {
    const described = describeProblem({ kind: 'not-ready', serial: 'abc', state: 'offline' });
    expect(described.body).toContain('offline');
    expect(described.retry).toBe(true);
  });

  it('handles several phones and a general failure', () => {
    expect(describeProblem({ kind: 'several-phones', phones: [] }).title).toMatch(/More than one/);
    expect(describeProblem({ kind: 'failed', message: 'boom' }).body).toBe('boom');
  });

  it('never shows jargon to the owner', () => {
    const problems = [
      { kind: 'no-phone' as const },
      { kind: 'needs-permission' as const, serial: 'x' },
      { kind: 'several-phones' as const, phones: [] },
    ];
    for (const problem of problems) {
      const described = describeProblem(problem);
      expect(described.title).not.toMatch(/\buid\b|dumpsys|unauthorized/i);
    }
  });
});

describe('the per-manufacturer connection guides', () => {
  it('has a guide for every manufacturer we ship a catalogue for', () => {
    for (const oem of ['samsung', 'xiaomi', 'google']) {
      expect(guideFor(oem).oem).toBe(oem);
    }
  });

  it('falls back to generic instructions rather than failing', () => {
    expect(guideFor('some-odm-nobody-has-heard-of').oem).toBe('default');
  });

  it('tells Xiaomi owners about the second switch everyone forgets', () => {
    // Without "USB debugging (Security settings)" on MIUI and HyperOS,
    // removals silently fail. Omitting this guarantees confused bug reports.
    expect(guideFor('xiaomi').gotcha).toMatch(/Security settings/);
  });

  it('gives every guide usable steps that end with the phone plugged in', () => {
    for (const guide of GUIDES) {
      expect(guide.steps.length).toBeGreaterThanOrEqual(5);
      expect(guide.heading.length).toBeGreaterThan(5);
      expect(guide.steps.join(' ')).toMatch(/USB cable/);
      for (const step of guide.steps) expect(step.length).toBeGreaterThan(8);
    }
  });
});

describe('the initial ticks', () => {
  it('matches what the engine says is safe to tick', () => {
    const current = plan();
    const selection = initialSelection(current);
    expect(selection.size).toBe(current.counts.selectedByDefault);
    for (const id of selection) {
      const item = current.items.find((candidate) => candidate.packageId === id);
      expect(item?.selectedByDefault).toBe(true);
    }
  });

  it('never starts with something blocked ticked', () => {
    const current = plan();
    for (const id of initialSelection(current)) {
      expect(current.items.find((item) => item.packageId === id)?.refused).toBe(false);
    }
  });
});

describe('ticking boxes', () => {
  it('adds and removes an item', () => {
    const current = plan();
    const target = current.items.find((item) => !item.refused && !item.selectedByDefault);
    expect(target).toBeDefined();
    const id = target?.packageId ?? '';

    const added = toggle(current, initialSelection(current), id);
    expect(added.has(id)).toBe(true);
    expect(toggle(current, added, id).has(id)).toBe(false);
  });

  it('refuses to tick a blocked item however hard the window asks', () => {
    // Chrome is blocked on the reference device because it is the only browser.
    const current = plan();
    const blocked = current.items.find((item) => item.refused);
    expect(blocked).toBeDefined();
    const id = blocked?.packageId ?? '';
    expect(toggle(current, new Set(), id).has(id)).toBe(false);
  });

  it('ignores a package that is not in the plan', () => {
    const current = plan();
    expect(toggle(current, new Set(), 'com.not.in.plan').size).toBe(0);
  });

  it('does not mutate the selection it was given', () => {
    const current = plan();
    const before = initialSelection(current);
    const size = before.size;
    const target = current.items.find((item) => !item.refused && !item.selectedByDefault);
    toggle(current, before, target?.packageId ?? '');
    expect(before.size).toBe(size);
  });
});

describe('ticking a whole group', () => {
  const groupWithSelectable = () => {
    const current = plan();
    const group = current.groups.find((candidate) =>
      candidate.items.some((item) => !item.refused),
    );
    return { current, group };
  };

  it('selects every selectable item, then clears them', () => {
    const { current, group } = groupWithSelectable();
    expect(group).toBeDefined();
    const category = group?.category ?? 'ads';

    const all = toggleGroup(current, new Set(), category);
    expect(groupTickState(current, all, category)).toBe('all');

    const none = toggleGroup(current, all, category);
    expect(groupTickState(current, none, category)).toBe('none');
  });

  it('never selects a blocked item in the group', () => {
    const current = plan();
    const group = current.groups.find((candidate) =>
      candidate.items.some((item) => item.refused),
    );
    if (!group) return;
    const all = toggleGroup(current, new Set(), group.category);
    for (const item of group.items) {
      if (item.refused) expect(all.has(item.packageId)).toBe(false);
    }
  });

  it('reports a part-selected group as some', () => {
    const { current, group } = groupWithSelectable();
    const category = group?.category ?? 'ads';
    const selectable = (group?.items ?? []).filter((item) => !item.refused);
    if (selectable.length < 2) return;
    const partial = new Set([selectable[0]?.packageId ?? '']);
    expect(groupTickState(current, partial, category)).toBe('some');
  });

  it('ignores an unknown group', () => {
    const current = plan();
    expect(toggleGroup(current, new Set(), 'nonexistent').size).toBe(0);
    expect(groupTickState(current, new Set(), 'nonexistent')).toBe('none');
  });
});

describe('the main button', () => {
  it('cannot be pressed with nothing chosen', () => {
    expect(actionButton(new Set())).toEqual({ label: 'Nothing selected', enabled: false });
  });

  it('counts in the singular and the plural', () => {
    expect(actionButton(new Set(['a'])).label).toBe('Remove 1 item');
    expect(actionButton(new Set(['a', 'b'])).label).toBe('Remove 2 items');
  });
});

describe('the confirmation warnings', () => {
  it('lists the consequence of everything chosen that has one', () => {
    const current = plan();
    const withConsequence = current.items.filter(
      (item) => !item.refused && item.verdict.entry?.consequence,
    );
    if (withConsequence.length === 0) return;
    const selection = new Set(withConsequence.map((item) => item.packageId));
    const warnings = confirmWarnings(current, selection);
    expect(warnings.length).toBeGreaterThanOrEqual(withConsequence.length);
    expect(warnings[0]).toContain(withConsequence[0]?.label ?? '');
  });

  it('says nothing about items that were not chosen', () => {
    expect(confirmWarnings(plan(), new Set())).toEqual([]);
  });

  it('stays quiet for a selection of purely harmless things', () => {
    const current = plan();
    const warnings = confirmWarnings(current, initialSelection(current));
    expect(warnings).toEqual([]);
  });
});

describe('progress', () => {
  it('runs from nothing to complete', () => {
    expect(progressFraction({ phase: 'preparing', done: 0, total: 10, message: 'x' })).toBe(0);
    expect(progressFraction({ phase: 'removing', done: 5, total: 10, message: 'x' })).toBe(0.5);
    expect(progressFraction({ phase: 'done', done: 10, total: 10, message: 'x' })).toBe(1);
  });

  it('does not divide by zero or exceed one', () => {
    expect(progressFraction({ phase: 'preparing', done: 0, total: 0, message: 'x' })).toBe(0);
    expect(progressFraction({ phase: 'removing', done: 99, total: 10, message: 'x' })).toBe(1);
  });
});

describe('describing the result', () => {
  const result = (overrides: Partial<RunResult> = {}): RunResult => ({
    runId: 'r1',
    status: 'completed',
    removed: ['com.google.android.feedback'],
    failed: [],
    refused: [],
    skipped: [],
    health: { ok: true, responsive: true, detail: 'fine', missingSentinels: [] },
    snapshotPath: '/tmp/s.json',
    journalPath: '/tmp/j.jsonl',
    dryRun: false,
    ...overrides,
  });

  it('reports a clean run and reminds the owner about undo', () => {
    const described = describeResult(result(), plan());
    expect(described.tone).toBe('good');
    expect(described.headline).toBe('Removed 1 item from your phone');
    expect(described.detail.join(' ')).toMatch(/undo/i);
  });

  it('pluralises', () => {
    const described = describeResult(result({ removed: ['a', 'b'] }), plan());
    expect(described.headline).toBe('Removed 2 items from your phone');
  });

  it('says a rehearsal changed nothing', () => {
    const described = describeResult(result({ dryRun: true }), plan());
    expect(described.detail.join(' ')).toMatch(/rehearsal/i);
    expect(described.detail.join(' ')).toMatch(/Nothing on your phone was changed/);
  });

  it('explains a rollback without blaming the owner', () => {
    const described = describeResult(
      result({
        status: 'rolled-back',
        health: {
          ok: false,
          responsive: false,
          detail: 'The phone stopped responding.',
          missingSentinels: [],
        },
        rollback: { restored: ['a'], failed: [] },
      }),
      plan(),
    );
    expect(described.tone).toBe('reverted');
    expect(described.detail.join(' ')).toMatch(/put back automatically/);
    expect(described.detail.join(' ')).toMatch(/as it was/);
  });

  it('names what could not be put back, by its plain label', () => {
    const described = describeResult(
      result({
        status: 'rolled-back',
        health: { ok: false, responsive: true, detail: 'x', missingSentinels: [] },
        rollback: {
          restored: [],
          failed: [{ packageId: 'com.google.android.feedback', reason: 'gone' }],
        },
      }),
      plan(),
    );
    expect(described.detail.join(' ')).toContain('Google crash and feedback reporting');
    expect(described.detail.join(' ')).toMatch(/Play Store/);
  });

  it('reports partial failure as mixed, naming the failures', () => {
    const described = describeResult(
      result({
        status: 'completed-with-failures',
        failed: [{ packageId: 'com.google.android.feedback', reason: 'locked' }],
      }),
      plan(),
    );
    expect(described.tone).toBe('mixed');
    expect(described.detail.join(' ')).toContain('Google crash and feedback reporting');
  });

  it('mentions anything blocked for safety', () => {
    const described = describeResult(
      result({ refused: [{ packageId: 'android', reasons: ['because'] }] }),
      plan(),
    );
    expect(described.detail.join(' ')).toMatch(/blocked for safety/);
  });

  it('never leaks a package name where a label exists', () => {
    const described = describeResult(result(), plan());
    expect(`${described.headline} ${described.detail.join(' ')}`).not.toMatch(
      /\bcom\.[a-z0-9_]+\.[a-z0-9_.]+/,
    );
  });
});

describe('ordering within a group', () => {
  it('puts blocked items last, so the useful ones come first', () => {
    const current = plan();
    const group = current.groups.find((candidate) =>
      candidate.items.some((item) => item.refused),
    );
    if (!group) return;
    const ordered = orderedGroupItems(group.items);
    const firstBlocked = ordered.findIndex((item) => item.refused);
    const lastUnblocked = ordered.map((item) => item.refused).lastIndexOf(false);
    expect(firstBlocked).toBeGreaterThan(lastUnblocked);
  });

  it('sorts alphabetically within each half', () => {
    const current = plan();
    const group = current.groups[0];
    if (!group) return;
    const labels = orderedGroupItems(group.items)
      .filter((item) => !item.refused)
      .map((item) => item.label);
    expect(labels).toEqual([...labels].sort((a, b) => a.localeCompare(b)));
  });

  it('does not mutate the array it is given', () => {
    const current = plan();
    const group = current.groups[0];
    if (!group) return;
    const before = [...group.items];
    orderedGroupItems(group.items);
    expect(group.items).toEqual(before);
  });
});
