import type {
  CatalogEntry,
  CatalogFile,
  Evidence,
  Tier,
  Verification,
} from './types.ts';

export interface ProtectedList {
  source: string;
  schemaVersion: 1;
  note: string;
  packages: { id: string; reason: string }[];
  patterns: { pattern: string; reason: string }[];
}

export interface Problem {
  /** File the problem was found in. */
  file: string;
  /** Package id, where the problem belongs to a specific entry. */
  entry?: string;
  /** Stable machine-readable code, used by tests and CI output. */
  code: string;
  message: string;
}

const TIERS: readonly Tier[] = ['safe', 'caution', 'expert', 'protected'];
const CATEGORIES = new Set([
  'ads',
  'tracking',
  'preinstalled-app',
  'carrier',
  'oem-service',
  'assistant',
  'duplicate',
  'system-component',
]);
const EVIDENCE_KINDS = new Set([
  'aosp-source',
  'oem-docs',
  'device-test',
  'community-report',
  'maintainer-analysis',
]);
const REMOVALS = new Set(['uninstall-user', 'disable']);
const VERIFICATION_STATUSES = new Set([
  'device-tested',
  'community-reported',
  'unverified',
]);

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const PACKAGE_ID = /^[A-Za-z][A-Za-z0-9_]*(\.[A-Za-z0-9_]+)+$/;

/**
 * A label is for someone who does not know what a package name is. If it looks
 * like one, we have leaked an implementation detail into the UI.
 */
const LABEL_LOOKS_TECHNICAL = /\b[a-z0-9_]+(\.[a-z0-9_]+){2,}\b/;

function isIsoDate(value: unknown): boolean {
  if (typeof value !== 'string' || !ISO_DATE.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().startsWith(value);
}

function checkEvidence(
  file: string,
  entry: CatalogEntry,
  problems: Problem[],
): void {
  if (!Array.isArray(entry.evidence) || entry.evidence.length === 0) {
    problems.push({
      file,
      entry: entry.id,
      code: 'evidence/empty',
      message: 'Every entry needs at least one evidence item. Unsourced claims are not shippable.',
    });
    return;
  }

  entry.evidence.forEach((item: Evidence, index) => {
    const at = `evidence[${index}]`;
    if (!EVIDENCE_KINDS.has(item?.kind)) {
      problems.push({
        file,
        entry: entry.id,
        code: 'evidence/kind',
        message: `${at}: unknown evidence kind ${JSON.stringify(item?.kind)}.`,
      });
    }
    if (typeof item?.note !== 'string' || item.note.trim().length < 15) {
      problems.push({
        file,
        entry: entry.id,
        code: 'evidence/note',
        message: `${at}: note must explain what the source establishes (at least 15 characters).`,
      });
    }
    if (!isIsoDate(item?.date)) {
      problems.push({
        file,
        entry: entry.id,
        code: 'evidence/date',
        message: `${at}: date must be a real calendar date in YYYY-MM-DD form.`,
      });
    }
    if (item?.kind === 'community-report' && typeof item.url !== 'string') {
      problems.push({
        file,
        entry: entry.id,
        code: 'evidence/community-url',
        message: `${at}: a community report must cite a URL so a reader can check it.`,
      });
    }
  });
}

function checkVerification(
  file: string,
  entry: CatalogEntry,
  problems: Problem[],
): void {
  const verification = entry.verification as Verification | undefined;
  if (!verification || !VERIFICATION_STATUSES.has(verification.status)) {
    problems.push({
      file,
      entry: entry.id,
      code: 'verification/status',
      message: 'verification.status must be device-tested, community-reported or unverified.',
    });
    return;
  }

  if (verification.status === 'device-tested') {
    if (!verification.devices || verification.devices.length === 0) {
      problems.push({
        file,
        entry: entry.id,
        code: 'verification/no-devices',
        message: 'A device-tested entry must list the devices it was tested on.',
      });
      return;
    }
    verification.devices.forEach((device, index) => {
      const at = `verification.devices[${index}]`;
      if (typeof device.model !== 'string' || device.model.trim() === '') {
        problems.push({
          file,
          entry: entry.id,
          code: 'verification/device-model',
          message: `${at}: model is required.`,
        });
      }
      if (!Number.isInteger(device.android)) {
        problems.push({
          file,
          entry: entry.id,
          code: 'verification/device-android',
          message: `${at}: android must be a major version integer.`,
        });
      }
      if (!isIsoDate(device.date)) {
        problems.push({
          file,
          entry: entry.id,
          code: 'verification/device-date',
          message: `${at}: date must be a real calendar date in YYYY-MM-DD form.`,
        });
      }
      if (device.result !== 'clean' && (!device.note || device.note.trim() === '')) {
        problems.push({
          file,
          entry: entry.id,
          code: 'verification/device-note',
          message: `${at}: a result of "${device.result}" must say what happened.`,
        });
      }
      if (device.result === 'bootloop' && entry.tier === 'safe') {
        problems.push({
          file,
          entry: entry.id,
          code: 'safe/bootloop-report',
          message: `${at}: an entry with a bootloop report can never be tier "safe".`,
        });
      }
    });
  }
}

/**
 * Enforces the part of `SAFE_TIER_RULES` that can be checked without a device.
 * Rule 5 (shared system uid) is a runtime check in the guard layer.
 */
function checkSafeTierBar(
  file: string,
  entry: CatalogEntry,
  problems: Problem[],
): void {
  if (entry.tier !== 'safe') return;

  const deviceTested = entry.evidence.some((item) => item.kind === 'device-test');
  const corroborated =
    entry.evidence.some((item) => item.kind === 'community-report') &&
    entry.evidence.some(
      (item) => item.kind === 'maintainer-analysis' || item.kind === 'oem-docs',
    );
  const analysed = entry.evidence.some(
    (item) => item.kind === 'maintainer-analysis' || item.kind === 'oem-docs',
  );

  if (!deviceTested && !corroborated && !analysed) {
    problems.push({
      file,
      entry: entry.id,
      code: 'safe/insufficient-evidence',
      message:
        'Tier "safe" requires a device test, or a cited community report plus analysis, or first-party analysis explaining why nothing else depends on it.',
    });
  }

  if (entry.verification.status === 'unverified' && !analysed) {
    problems.push({
      file,
      entry: entry.id,
      code: 'safe/unverified',
      message: 'An unverified entry cannot be tier "safe" without analysis explaining why it is safe.',
    });
  }

  if (entry.category === 'system-component') {
    problems.push({
      file,
      entry: entry.id,
      code: 'safe/system-component',
      message: 'A system component is never tier "safe". Use caution, expert or protected.',
    });
  }
}

function checkEntry(file: string, entry: CatalogEntry, problems: Problem[]): void {
  if (typeof entry.id !== 'string' || !PACKAGE_ID.test(entry.id)) {
    problems.push({
      file,
      entry: String(entry.id),
      code: 'entry/id',
      message: 'id must be a valid Android package name.',
    });
  }

  if (typeof entry.label !== 'string' || entry.label.trim() === '') {
    problems.push({ file, entry: entry.id, code: 'entry/label', message: 'label is required.' });
  } else if (LABEL_LOOKS_TECHNICAL.test(entry.label)) {
    problems.push({
      file,
      entry: entry.id,
      code: 'entry/label-technical',
      message: `label must be plain English, not a package name: ${JSON.stringify(entry.label)}.`,
    });
  }

  if (typeof entry.summary !== 'string' || entry.summary.trim().length < 20) {
    problems.push({
      file,
      entry: entry.id,
      code: 'entry/summary',
      message: 'summary must be a readable sentence of at least 20 characters.',
    });
  } else if (LABEL_LOOKS_TECHNICAL.test(entry.summary)) {
    problems.push({
      file,
      entry: entry.id,
      code: 'entry/summary-technical',
      message: 'summary must not contain package names.',
    });
  }

  if (typeof entry.publisher !== 'string' || entry.publisher.trim() === '') {
    problems.push({ file, entry: entry.id, code: 'entry/publisher', message: 'publisher is required.' });
  }

  if (!CATEGORIES.has(entry.category)) {
    problems.push({
      file,
      entry: entry.id,
      code: 'entry/category',
      message: `unknown category ${JSON.stringify(entry.category)}.`,
    });
  }

  if (!TIERS.includes(entry.tier)) {
    problems.push({
      file,
      entry: entry.id,
      code: 'entry/tier',
      message: `unknown tier ${JSON.stringify(entry.tier)}.`,
    });
  }

  if (entry.tier !== 'safe') {
    if (typeof entry.consequence !== 'string' || entry.consequence.trim().length < 20) {
      problems.push({
        file,
        entry: entry.id,
        code: 'entry/consequence',
        message: `tier "${entry.tier}" must state the consequence in plain words (at least 20 characters). This is the text the owner reads before deciding.`,
      });
    }
  }

  if (!REMOVALS.has(entry.removal)) {
    problems.push({
      file,
      entry: entry.id,
      code: 'entry/removal',
      message: `unknown removal method ${JSON.stringify(entry.removal)}.`,
    });
  }

  if (!entry.appliesTo || !Array.isArray(entry.appliesTo.oems) || entry.appliesTo.oems.length === 0) {
    problems.push({
      file,
      entry: entry.id,
      code: 'entry/applies-to',
      message: 'appliesTo.oems must list at least one OEM slug, or ["*"].',
    });
  } else {
    const { androidMin, androidMax } = entry.appliesTo;
    if (androidMin !== undefined && androidMax !== undefined && androidMin > androidMax) {
      problems.push({
        file,
        entry: entry.id,
        code: 'entry/android-range',
        message: 'appliesTo.androidMin cannot be greater than androidMax.',
      });
    }
  }

  checkEvidence(file, entry, problems);
  checkVerification(file, entry, problems);
  checkSafeTierBar(file, entry, problems);
}

/**
 * Validates every catalog file against the protected list and against each
 * other. Returns all problems found rather than throwing on the first, so a
 * contributor sees their whole diff's worth of feedback in one run.
 */
export function validateCatalog(
  files: { name: string; data: CatalogFile }[],
  protectedList: ProtectedList,
): Problem[] {
  const problems: Problem[] = [];
  const protectedIds = new Set(protectedList.packages.map((item) => item.id));
  const protectedPatterns = protectedList.patterns.map((item) => ({
    regex: new RegExp(item.pattern),
    reason: item.reason,
  }));
  const seen = new Map<string, string>();

  for (const { name, data } of files) {
    if (data.schemaVersion !== 1) {
      problems.push({
        file: name,
        code: 'file/schema-version',
        message: `unsupported schemaVersion ${JSON.stringify(data.schemaVersion)}.`,
      });
    }
    if (typeof data.source !== 'string' || data.source.trim() === '') {
      problems.push({ file: name, code: 'file/source', message: 'source is required.' });
    }
    if (!Array.isArray(data.entries)) {
      problems.push({ file: name, code: 'file/entries', message: 'entries must be an array.' });
      continue;
    }

    for (const entry of data.entries) {
      checkEntry(name, entry, problems);

      const previous = seen.get(entry.id);
      if (previous) {
        problems.push({
          file: name,
          entry: entry.id,
          code: 'entry/duplicate',
          message: `already defined in ${previous}. Each package belongs to exactly one file.`,
        });
      } else {
        seen.set(entry.id, name);
      }

      if (protectedIds.has(entry.id) && entry.tier !== 'protected') {
        problems.push({
          file: name,
          entry: entry.id,
          code: 'protected/listed-as-removable',
          message: 'on the protected list, so it cannot appear in a catalog with a removable tier.',
        });
      }

      for (const { regex, reason } of protectedPatterns) {
        if (regex.test(entry.id) && entry.tier !== 'protected') {
          problems.push({
            file: name,
            entry: entry.id,
            code: 'protected/matches-pattern',
            message: `matches protected pattern /${regex.source}/ (${reason}).`,
          });
        }
      }
    }
  }

  return problems;
}
