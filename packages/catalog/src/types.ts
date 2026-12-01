/**
 * Catalog type definitions.
 *
 * Every field that exists here exists because a user-facing promise depends on
 * it. `consequence` is what we show instead of a package name; `evidence` is
 * why anyone should believe our tier; `verification` is how honest we are about
 * what we have actually tested on hardware.
 */

/** Removal risk, in increasing order of how much the user must understand. */
export type Tier =
  /**
   * Removing this loses nothing except the named app itself. To qualify, an
   * entry must satisfy every rule in `SAFE_TIER_RULES`. This is the only tier
   * selected by default.
   */
  | 'safe'
  /**
   * Removing this breaks a specific, named, user-visible feature. The device
   * stays stable and bootable. `consequence` must name the loss in plain words.
   */
  | 'caution'
  /**
   * Removal may have non-obvious system effects. Never preselected; requires an
   * explicit opt-in gesture in the UI and `--expert` on the CLI.
   */
  | 'expert'
  /**
   * Never removable by this tool, at any setting, by any flag. Present in the
   * catalog so we can explain *why* it is untouchable rather than hide it.
   */
  | 'protected';

/** What this software does to the person who owns the phone. */
export type Category =
  | 'ads'
  | 'tracking'
  | 'preinstalled-app'
  | 'carrier'
  | 'oem-service'
  | 'assistant'
  | 'duplicate'
  | 'system-component';

/** How we know what we claim. At least one is required for every entry. */
export interface Evidence {
  kind:
    | 'aosp-source'
    | 'oem-docs'
    | 'device-test'
    | 'community-report'
    | 'maintainer-analysis';
  /** Citation URL where one exists. Omitted for first-party device tests. */
  url?: string;
  /** What this source actually establishes. Not a restatement of the label. */
  note: string;
  /** ISO date (YYYY-MM-DD) the evidence was recorded. */
  date: string;
}

/** A single hardware test result. */
export interface DeviceTest {
  /** Marketing model, e.g. "Galaxy A54". */
  model: string;
  /** Model code where known, e.g. "SM-A546B". */
  modelCode?: string;
  /** Android major version the test ran on. */
  android: number;
  /** OEM skin version, e.g. "One UI 6.1". */
  skin?: string;
  result: 'clean' | 'feature-lost' | 'unstable' | 'bootloop';
  /** Required when result is anything other than 'clean'. */
  note?: string;
  date: string;
}

/**
 * Honesty record. `unverified` entries are shipped but never preselected and
 * are labelled as unverified in the UI. We do not launder guesses as facts.
 */
export interface Verification {
  status: 'device-tested' | 'community-reported' | 'unverified';
  /** Required and non-empty when status is 'device-tested'. */
  devices?: DeviceTest[];
  /** Number of independent community reports behind a 'community-reported' status. */
  reports?: number;
}

/** Which devices an entry applies to. */
export interface Applicability {
  /** OEM slugs, or ['*'] for any manufacturer. */
  oems: string[];
  /** Inclusive lower bound on Android major version. */
  androidMin?: number;
  /** Inclusive upper bound on Android major version. */
  androidMax?: number;
}

export interface CatalogEntry {
  /** Android package name. Primary key across the whole catalog. */
  id: string;
  /** Plain English, no package names, no jargon: "Facebook (came with phone)". */
  label: string;
  /** Who ships it: "Meta", "Samsung", "Qualcomm". */
  publisher: string;
  /** One sentence a non-technical reader understands. */
  summary: string;
  category: Category;
  tier: Tier;
  /**
   * What the person loses, in plain words. Required for every tier except
   * 'safe' (where the answer is "nothing but the app itself") and enforced by
   * the validator.
   */
  consequence?: string;
  appliesTo: Applicability;
  /**
   * 'uninstall-user' removes for the current user and is reversible with
   * `cmd package install-existing`. 'disable' is used where uninstall is
   * refused by the OS but disabling sticks.
   */
  removal: 'uninstall-user' | 'disable';
  evidence: Evidence[];
  verification: Verification;
  /** Other package names shipping the same software on other ROMs. */
  aliases?: string[];
  /** Packages known to stop working if this one is removed. */
  breaks?: string[];
}

/** A catalog data file as stored on disk. */
export interface CatalogFile {
  /** Source grouping, matching the filename: 'aosp', 'google', 'samsung'… */
  source: string;
  /** Schema version of this file's entry format. */
  schemaVersion: 1;
  entries: CatalogEntry[];
}

/**
 * The rules that make 'safe' mean something. The validator enforces 1-4
 * mechanically; rule 5 is enforced at runtime by the guard layer because it
 * depends on the actual device.
 */
export const SAFE_TIER_RULES = [
  'Removal loses only the named app. No other installed package declares a dependency on it.',
  'Reversible via `cmd package install-existing` without a factory reset.',
  'No report of a bootloop, boot delay or system instability on any tested device.',
  'Backed by either one first-party device test, or three independent community reports plus maintainer analysis.',
  'Does not share a system shared-user id (checked against the live device at run time).',
] as const;
