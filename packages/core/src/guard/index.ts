/**
 * The safety gate. Nothing reaches a device without passing through here.
 *
 * Two principles shape this file:
 *
 * 1. A refusal is final. There is no flag, setting or expert mode that turns a
 *    refusal into an attempt, because the failure mode we are defending against
 *    is an inexperienced owner clicking past a warning they cannot evaluate.
 * 2. The device has the final word over the catalog. A package the catalog calls
 *    safe is still refused if the live device reports it with a system uid or a
 *    critical shared user id. Catalogue data can be stale or wrong for an
 *    unusual ROM; uids cannot.
 */
import type { Catalog, CatalogEntry, Tier } from '@cleanyourphone/catalog';
import { CRITICAL_SHARED_USERS, FIRST_APP_UID, type PackageFacts } from '../adb/client.ts';
import type { Inventory } from '../device/inventory.ts';

export interface Refusal {
  /** Stable code, so the UI and tests can key off it. */
  code:
    | 'protected-list'
    | 'protected-pattern'
    | 'system-uid'
    | 'critical-shared-user'
    | 'not-installed'
    | 'last-launcher'
    | 'last-keyboard'
    | 'last-browser';
  /** Plain English, written to be read aloud to a non-technical owner. */
  message: string;
}

export interface Warning {
  code:
    | 'shared-user'
    | 'unknown-package'
    | 'unverified'
    | 'breaks-other-app'
    | 'restore-needs-store'
    | 'not-system-app';
  message: string;
}

/** Whether this removal can be undone by the tool itself. */
export type Restorability = 'one-click' | 'needs-store-reinstall' | 'unknown';

export interface Verdict {
  packageId: string;
  /** False when any refusal applies. */
  allowed: boolean;
  /**
   * The tier after the device has had its say. Can only ever move towards more
   * caution, never away from it.
   */
  effectiveTier: Tier;
  refusals: Refusal[];
  warnings: Warning[];
  restorability: Restorability;
  /** The catalog entry, when we have one. */
  entry?: CatalogEntry;
}

/**
 * How cautious each tier is. Ordered, so tiers can only ever move upwards.
 * Exported because the CLI and the desktop app must rank tiers the same way the
 * engine does — two implementations of this would eventually disagree about
 * what "safe" means, on someone's phone.
 */
export function tierRank(tier: Tier): number {
  switch (tier) {
    case 'safe':
      return 0;
    case 'caution':
      return 1;
    case 'expert':
      return 2;
    case 'protected':
      return 3;
  }
}

/** Raises a tier towards caution. Never lowers it. */
function escalate(current: Tier, candidate: Tier): Tier {
  return tierRank(candidate) > tierRank(current) ? candidate : current;
}

/** Package name fragments that identify a home screen. */
const LAUNCHER_HINTS = [/\.launcher\b/, /\blauncher\d*$/, /^com\.miui\.home$/, /\.home$/];
const KEYBOARD_HINTS = [/inputmethod/, /\bime\b/, /keyboard/];
const BROWSER_HINTS = [/browser/, /^com\.android\.chrome$/, /firefox/, /^org\.mozilla\./];

function matchesAny(id: string, patterns: RegExp[]): boolean {
  return patterns.some((pattern) => pattern.test(id));
}

/** Installed packages, excluding the one under consideration, that look like `patterns`. */
function alternativesExist(inventory: Inventory, packageId: string, patterns: RegExp[]): boolean {
  for (const facts of inventory.packages.values()) {
    if (facts.id === packageId) continue;
    if (!facts.installed) continue;
    if (matchesAny(facts.id, patterns)) return true;
  }
  return false;
}

function assessRestorability(facts: PackageFacts): {
  restorability: Restorability;
  warnings: Warning[];
} {
  // A system package's apk lives in a read-only partition, so `pm uninstall -k
  // --user 0` only hides it from the user and `install-existing` always brings
  // it back. That is the case this tool is built for.
  if (facts.system) return { restorability: 'one-click', warnings: [] };

  return {
    restorability: 'needs-store-reinstall',
    warnings: [
      {
        code: 'restore-needs-store',
        message:
          'This app did not come with the phone, so Undo cannot bring it back by itself — you would reinstall it from the Play Store. Nothing you have saved inside it is deleted by this tool.',
      },
    ],
  };
}

export interface JudgeOptions {
  inventory: Inventory;
  catalog: Catalog;
}

/**
 * Decides what may happen to a single package. Pure: every input is explicit,
 * so the whole safety model is testable without a device.
 */
export function judge(packageId: string, options: JudgeOptions): Verdict {
  const { inventory, catalog } = options;
  const refusals: Refusal[] = [];
  const warnings: Warning[] = [];
  const entry = catalog.entries.get(packageId);
  const facts = inventory.packages.get(packageId);

  let effectiveTier: Tier = entry?.tier ?? 'expert';

  // Rule 1 — the explicit protected list.
  const protectedReason = catalog.protectedIds.get(packageId);
  if (protectedReason !== undefined) {
    refusals.push({ code: 'protected-list', message: protectedReason });
    effectiveTier = 'protected';
  }

  // Rule 2 — protected patterns, which catch vendor-specific variants we have
  // never seen by name.
  for (const { regex, reason } of catalog.protectedPatterns) {
    if (regex.test(packageId)) {
      refusals.push({ code: 'protected-pattern', message: reason });
      effectiveTier = 'protected';
    }
  }

  if (!facts) {
    // Not on this device at all. Refused rather than silently skipped, so a
    // stale saved selection cannot quietly do nothing and report success.
    refusals.push({
      code: 'not-installed',
      message: 'This is not installed on this phone, so there is nothing to remove.',
    });
    return {
      packageId,
      allowed: false,
      effectiveTier,
      refusals,
      warnings,
      restorability: 'unknown',
      ...(entry ? { entry } : {}),
    };
  }

  if (!facts.installed) {
    refusals.push({
      code: 'not-installed',
      message: 'This has already been removed from this phone.',
    });
  }

  // Rule 3 — the device's own uid. Below 10000 is a system process, not an app.
  if (facts.uid !== undefined && facts.uid < FIRST_APP_UID) {
    refusals.push({
      code: 'system-uid',
      message:
        'The phone runs this as part of the operating system rather than as an app. Removing it is how phones get bricked, so this tool will not do it.',
    });
    effectiveTier = 'protected';
  }

  // Rule 4 — critical shared user ids. Catches System UI, which carries an
  // ordinary app uid and would otherwise slip past rule 3.
  if (facts.sharedUser !== undefined && CRITICAL_SHARED_USERS.has(facts.sharedUser)) {
    refusals.push({
      code: 'critical-shared-user',
      message:
        'This shares an identity with core parts of the operating system. Removing it takes those parts with it, so this tool will not do it.',
    });
    effectiveTier = 'protected';
  }

  // Rule 5 — any other shared identity is a real but survivable risk.
  if (
    facts.sharedUser !== undefined &&
    !CRITICAL_SHARED_USERS.has(facts.sharedUser) &&
    refusals.length === 0
  ) {
    warnings.push({
      code: 'shared-user',
      message:
        'This shares an identity with other apps from the same maker, so removing it can affect them too.',
    });
    effectiveTier = escalate(effectiveTier, 'expert');
  }

  // Rule 6 — never leave the phone without a home screen, a keyboard or a way
  // to open a link. Each of these would leave an inexperienced owner stuck.
  if (matchesAny(packageId, LAUNCHER_HINTS) && !alternativesExist(inventory, packageId, LAUNCHER_HINTS)) {
    refusals.push({
      code: 'last-launcher',
      message:
        'This is the only home screen on the phone. Removing it would leave you with no home screen and no app list, so this tool will not do it.',
    });
  }
  if (matchesAny(packageId, KEYBOARD_HINTS) && !alternativesExist(inventory, packageId, KEYBOARD_HINTS)) {
    refusals.push({
      code: 'last-keyboard',
      message:
        'This is the only keyboard on the phone. Removing it would leave you unable to type anything, so this tool will not do it.',
    });
  }
  if (matchesAny(packageId, BROWSER_HINTS) && !alternativesExist(inventory, packageId, BROWSER_HINTS)) {
    refusals.push({
      code: 'last-browser',
      message:
        'This is the only web browser on the phone. Removing it would leave links with nothing to open them, so this tool will not do it.',
    });
  }

  // Rule 7 — honesty about what we do and do not know.
  if (!entry) {
    warnings.push({
      code: 'unknown-package',
      message:
        'This is not in our catalogue, so we cannot tell you what it does or what you would lose. It is never selected for you.',
    });
    effectiveTier = escalate(effectiveTier, 'expert');
  } else if (entry.verification.status === 'unverified') {
    warnings.push({
      code: 'unverified',
      message: 'Nobody has confirmed this one on a real phone yet. Treat it as untested.',
    });
    effectiveTier = escalate(effectiveTier, 'expert');
  }

  // Rule 8 — known knock-on effects on other installed apps.
  for (const dependant of entry?.breaks ?? []) {
    if (inventory.packages.get(dependant)?.installed) {
      const label = catalog.entries.get(dependant)?.label ?? dependant;
      warnings.push({
        code: 'breaks-other-app',
        message: `Removing this also stops "${label}" from working.`,
      });
      effectiveTier = escalate(effectiveTier, 'caution');
    }
  }

  const { restorability, warnings: restoreWarnings } = assessRestorability(facts);
  warnings.push(...restoreWarnings);
  if (restorability === 'needs-store-reinstall') {
    effectiveTier = escalate(effectiveTier, 'caution');
  }

  return {
    packageId,
    allowed: refusals.length === 0,
    effectiveTier,
    refusals,
    warnings,
    restorability,
    ...(entry ? { entry } : {}),
  };
}

/** Judges many packages at once. */
export function judgeAll(packageIds: Iterable<string>, options: JudgeOptions): Map<string, Verdict> {
  const verdicts = new Map<string, Verdict>();
  for (const id of packageIds) verdicts.set(id, judge(id, options));
  return verdicts;
}
