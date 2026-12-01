/**
 * Everything the window decides, as pure functions.
 *
 * The DOM code below this is deliberately dull: it reads a screen description
 * and writes elements. All of the judgement — which screen to show, what the
 * button says, which boxes are ticked, whether the confirm button is allowed to
 * be enabled — lives here, where it is tested without a browser or a phone.
 */
import type { Plan, PlanItem, Progress, RunResult } from '@cleanyourphone/core';
import type { ConnectionProblem, PhoneSummary } from '../shared/ipc.ts';
import { guideFor, type DebuggingGuide } from '../shared/usb-debugging.ts';

export type Screen =
  | { kind: 'looking' }
  | { kind: 'blocked'; title: string; body: string; guide?: DebuggingGuide; retry: boolean }
  | { kind: 'choose-phone'; phones: { serial: string; model: string }[] }
  | { kind: 'reading'; phone: PhoneSummary }
  | { kind: 'review'; phone: PhoneSummary; plan: Plan; selection: Set<string> }
  | { kind: 'working'; progress: Progress }
  | { kind: 'finished'; result: RunResult; plan: Plan }
  | { kind: 'undone'; restored: number; failed: { packageId: string; reason: string }[] };

/**
 * Turns a connection problem into something an owner can act on. Every branch
 * answers "what do I do now?", because "Error: device unauthorized" answers
 * nothing.
 */
export function describeProblem(problem: ConnectionProblem): {
  title: string;
  body: string;
  guide?: DebuggingGuide;
  retry: boolean;
} {
  switch (problem.kind) {
    case 'no-adb':
      return {
        title: 'Something is missing from this app',
        body: `${problem.message}\n\nThis is our bug, not yours. Please report it.`,
        retry: false,
      };
    case 'no-phone':
      return {
        title: 'No phone found yet',
        body: 'Connect your phone with a USB cable. If it is already connected, it needs USB debugging turned on — here is how.',
        guide: guideFor('default'),
        retry: true,
      };
    case 'needs-permission':
      return {
        title: 'Your phone is asking permission',
        body: 'Look at your phone. There is a prompt asking "Allow USB debugging?". Tick "Always allow from this computer", then tap Allow.',
        retry: true,
      };
    case 'not-ready':
      return {
        title: 'Your phone is connected but not ready',
        body: `The phone reports itself as "${problem.state}". Unplug it, unlock the screen, and plug it back in.`,
        retry: true,
      };
    case 'several-phones':
      return {
        title: 'More than one phone is connected',
        body: 'Unplug the ones you do not want to clean, or pick one.',
        retry: true,
      };
    case 'failed':
      return {
        title: 'Could not talk to your phone',
        body: problem.message,
        retry: true,
      };
  }
}

/** The boxes that start ticked. */
export function initialSelection(plan: Plan): Set<string> {
  return new Set(plan.items.filter((item) => item.selectedByDefault).map((item) => item.packageId));
}

/**
 * Toggles one item. A refused item can never enter the selection, no matter
 * what the window asks for — the guard's decision is not the window's to
 * reverse.
 */
export function toggle(plan: Plan, selection: Set<string>, packageId: string): Set<string> {
  const item = plan.items.find((candidate) => candidate.packageId === packageId);
  if (!item || item.refused) return new Set(selection);

  const next = new Set(selection);
  if (next.has(packageId)) next.delete(packageId);
  else next.add(packageId);
  return next;
}

/** Ticks or unticks a whole group, skipping anything refused. */
export function toggleGroup(plan: Plan, selection: Set<string>, category: string): Set<string> {
  const group = plan.groups.find((candidate) => candidate.category === category);
  if (!group) return new Set(selection);

  const selectable = group.items.filter((item) => !item.refused).map((item) => item.packageId);
  const allSelected = selectable.length > 0 && selectable.every((id) => selection.has(id));

  const next = new Set(selection);
  for (const id of selectable) {
    if (allSelected) next.delete(id);
    else next.add(id);
  }
  return next;
}

export type GroupTickState = 'none' | 'some' | 'all';

export function groupTickState(
  plan: Plan,
  selection: Set<string>,
  category: string,
): GroupTickState {
  const group = plan.groups.find((candidate) => candidate.category === category);
  const selectable = (group?.items ?? []).filter((item) => !item.refused);
  if (selectable.length === 0) return 'none';
  const selected = selectable.filter((item) => selection.has(item.packageId)).length;
  if (selected === 0) return 'none';
  return selected === selectable.length ? 'all' : 'some';
}

/** The main button's label and whether it may be pressed. */
export function actionButton(selection: Set<string>): { label: string; enabled: boolean } {
  const count = selection.size;
  if (count === 0) return { label: 'Nothing selected', enabled: false };
  if (count === 1) return { label: 'Remove 1 item', enabled: true };
  return { label: `Remove ${count} items`, enabled: true };
}

/**
 * The warnings shown above the confirm button. Only things with a real
 * consequence appear, so the list stays short enough to be read.
 */
export function confirmWarnings(plan: Plan, selection: Set<string>): string[] {
  const warnings: string[] = [];
  for (const item of plan.items) {
    if (!selection.has(item.packageId)) continue;
    if (item.verdict.entry?.consequence) {
      warnings.push(`${item.label}: ${item.verdict.entry.consequence}`);
    }
    for (const warning of item.verdict.warnings) {
      if (warning.code === 'restore-needs-store' || warning.code === 'breaks-other-app') {
        warnings.push(`${item.label}: ${warning.message}`);
      }
    }
  }
  return warnings;
}

/** A progress bar fraction between 0 and 1. */
export function progressFraction(progress: Progress): number {
  if (progress.phase === 'done') return 1;
  if (progress.total <= 0) return 0;
  return Math.min(1, Math.max(0, progress.done / progress.total));
}

/** What the finished screen says. */
export function describeResult(
  result: RunResult,
  plan: Plan,
): { tone: 'good' | 'mixed' | 'reverted'; headline: string; detail: string[] } {
  const labelFor = (packageId: string): string =>
    plan.items.find((item) => item.packageId === packageId)?.label ?? packageId;

  if (result.dryRun) {
    return {
      tone: 'good',
      headline: `${result.removed.length} item${result.removed.length === 1 ? '' : 's'} would have been removed`,
      detail: ['This was a rehearsal. Nothing on your phone was changed.'],
    };
  }

  if (result.status === 'rolled-back') {
    const detail = [
      result.health.detail,
      'Everything was put back automatically. Your phone is as it was.',
    ];
    if (result.rollback && result.rollback.failed.length > 0) {
      detail.push(
        `These could not be put back automatically: ${result.rollback.failed
          .map((failure) => labelFor(failure.packageId))
          .join(', ')}. You can reinstall them from the Play Store.`,
      );
    }
    return { tone: 'reverted', headline: 'Something looked wrong, so we undid it', detail };
  }

  const detail: string[] = [];
  if (result.failed.length > 0) {
    detail.push(
      `${result.failed.length} could not be removed: ${result.failed
        .map((failure) => labelFor(failure.packageId))
        .join(', ')}.`,
    );
  }
  if (result.refused.length > 0) {
    detail.push(
      `${result.refused.length} were blocked for safety and not attempted.`,
    );
  }
  detail.push('You can undo all of this at any time, even after restarting your computer.');

  return {
    tone: result.failed.length > 0 ? 'mixed' : 'good',
    headline:
      result.removed.length === 1
        ? 'Removed 1 item from your phone'
        : `Removed ${result.removed.length} items from your phone`,
    detail,
  };
}

/** Items in a group, refused ones last so the actionable things come first. */
export function orderedGroupItems(items: PlanItem[]): PlanItem[] {
  return [...items].sort((a, b) => {
    if (a.refused !== b.refused) return a.refused ? 1 : -1;
    return a.label.localeCompare(b.label);
  });
}
