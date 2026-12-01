/**
 * Turns a device plus a catalogue into something a person can read and tick.
 *
 * The default selection is deliberately conservative: only entries the
 * catalogue calls safe, that the live device agrees are safe, and that we have
 * a plain-English description for. Everything else is shown but unticked, so
 * the one-button path can never do something the owner would not have chosen.
 */
import type { Catalog, Category, Tier } from '@cleanyourphone/catalog';
import type { Inventory } from '../device/inventory.ts';
import { judge, type Verdict } from '../guard/index.ts';

export interface PlanItem {
  packageId: string;
  /** Plain English. Falls back to the package name only when nothing better exists. */
  label: string;
  summary: string;
  publisher: string;
  category: Category;
  tier: Tier;
  verdict: Verdict;
  /** Ticked when the owner opens the app. */
  selectedByDefault: boolean;
  /** Present on the device but refused: shown greyed out with the reason. */
  refused: boolean;
}

export interface PlanGroup {
  category: Category;
  /** Heading written for someone who does not know what a package is. */
  heading: string;
  blurb: string;
  items: PlanItem[];
}

export interface Plan {
  device: { model: string; manufacturer: string; androidRelease: string; oem: string };
  user: number;
  groups: PlanGroup[];
  /** Every item, flattened, in group order. */
  items: PlanItem[];
  counts: { total: number; selectedByDefault: number; refused: number; unknown: number };
}

/** Headings the UI shows. Ordered by how much an owner is likely to care. */
const GROUPS: { category: Category; heading: string; blurb: string }[] = [
  {
    category: 'ads',
    heading: 'Ads and promotions',
    blurb: 'These put adverts and sponsored suggestions on your phone.',
  },
  {
    category: 'tracking',
    heading: 'Tracking and data collection',
    blurb: 'These watch how you use your phone and send that information back.',
  },
  {
    category: 'preinstalled-app',
    heading: "Apps you didn't choose",
    blurb: 'Apps the manufacturer installed for you. You can always reinstall them later.',
  },
  {
    category: 'carrier',
    heading: 'Apps from your mobile network',
    blurb: 'Added by whoever sold you the SIM or the phone.',
  },
  {
    category: 'assistant',
    heading: 'Voice assistants',
    blurb: 'Voice helpers that listen for a wake phrase.',
  },
  {
    category: 'duplicate',
    heading: 'Duplicates',
    blurb: 'A second app that does what one you already have does.',
  },
  {
    category: 'oem-service',
    heading: 'Manufacturer services',
    blurb: 'Background services from the company that made the phone. Read these before removing.',
  },
  {
    category: 'system-component',
    heading: 'System parts',
    blurb: 'Parts of the operating system. Shown so you can see them, not so you can remove them.',
  },
];

function appliesToDevice(
  oems: string[],
  androidMin: number | undefined,
  androidMax: number | undefined,
  inventory: Inventory,
): boolean {
  const oemMatches = oems.includes('*') || oems.includes(inventory.oem);
  if (!oemMatches) return false;
  // Android major version comes from the release string; an unparseable value
  // must not silently widen applicability.
  const release = Number.parseInt(inventory.props.androidRelease, 10);
  if (Number.isNaN(release)) return androidMin === undefined && androidMax === undefined;
  if (androidMin !== undefined && release < androidMin) return false;
  if (androidMax !== undefined && release > androidMax) return false;
  return true;
}

/**
 * Categories the one-button path ticks for you.
 *
 * "Safe" in the engine means nothing breaks. That is not the same as "the owner
 * will not mind": removing YouTube breaks nothing and would still be an
 * unpleasant surprise. So the default selection is deliberately narrower than
 * the safe tier — adverts, tracking and invisible background components only.
 *
 * Anything with an icon the owner could have opened is shown unticked, however
 * harmless it is to remove. They tick it themselves in one click, having read
 * what it is. This is the rule that keeps the one-button path safe for someone
 * who has never done this before.
 */
const AUTO_SELECTED_CATEGORIES: ReadonlySet<Category> = new Set<Category>(['ads', 'tracking']);

function isDefaultSelected(category: Category, verdict: Verdict): boolean {
  if (!verdict.allowed) return false;
  if (verdict.effectiveTier !== 'safe') return false;
  return AUTO_SELECTED_CATEGORIES.has(category);
}

export interface BuildPlanOptions {
  inventory: Inventory;
  catalog: Catalog;
  /**
   * Include packages the catalogue has never heard of. Off by default: the
   * simple path shows only things we can describe.
   */
  includeUnknown?: boolean;
}

export function buildPlan(options: BuildPlanOptions): Plan {
  const { inventory, catalog, includeUnknown = false } = options;
  const items: PlanItem[] = [];

  for (const facts of inventory.packages.values()) {
    if (!facts.installed) continue;

    const entry = catalog.entries.get(facts.id);

    if (!entry) {
      if (!includeUnknown) continue;
      const verdict = judge(facts.id, { inventory, catalog });
      items.push({
        packageId: facts.id,
        label: facts.id,
        summary: 'We have no description for this one yet.',
        publisher: 'Unknown',
        category: facts.system ? 'system-component' : 'preinstalled-app',
        tier: verdict.effectiveTier,
        verdict,
        selectedByDefault: false,
        refused: !verdict.allowed,
      });
      continue;
    }

    if (
      !appliesToDevice(
        entry.appliesTo.oems,
        entry.appliesTo.androidMin,
        entry.appliesTo.androidMax,
        inventory,
      )
    ) {
      continue;
    }

    const verdict = judge(facts.id, { inventory, catalog });
    items.push({
      packageId: facts.id,
      label: entry.label,
      summary: entry.summary,
      publisher: entry.publisher,
      category: entry.category,
      tier: verdict.effectiveTier,
      verdict,
      selectedByDefault: isDefaultSelected(entry.category, verdict),
      refused: !verdict.allowed,
    });
  }

  items.sort((a, b) => a.label.localeCompare(b.label));

  const groups: PlanGroup[] = [];
  for (const group of GROUPS) {
    const groupItems = items.filter((item) => item.category === group.category);
    if (groupItems.length > 0) groups.push({ ...group, items: groupItems });
  }

  const ordered = groups.flatMap((group) => group.items);

  return {
    device: {
      model: inventory.props.model,
      manufacturer: inventory.props.manufacturer,
      androidRelease: inventory.props.androidRelease,
      oem: inventory.oem,
    },
    user: inventory.user,
    groups,
    items: ordered,
    counts: {
      total: ordered.length,
      selectedByDefault: ordered.filter((item) => item.selectedByDefault).length,
      refused: ordered.filter((item) => item.refused).length,
      unknown: ordered.filter((item) => item.verdict.entry === undefined).length,
    },
  };
}

/** The default one-button selection. */
export function defaultSelection(plan: Plan): string[] {
  return plan.items.filter((item) => item.selectedByDefault).map((item) => item.packageId);
}
