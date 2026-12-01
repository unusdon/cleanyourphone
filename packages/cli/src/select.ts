import { defaultSelection, tierRank, type Plan, type Tier } from '@cleanyourphone/core';

/**
 * Everything the guard allows at or below the chosen tier.
 *
 * `safe` defers to the engine's own default selection rather than reimplementing
 * it, so the CLI and the desktop app can never drift apart on what the one
 * button does.
 */
export function selectUpToTier(plan: Plan, allow: Tier): string[] {
  if (allow === 'safe') return defaultSelection(plan);
  return plan.items
    .filter((item) => !item.refused && tierRank(item.tier) <= tierRank(allow))
    .map((item) => item.packageId);
}
