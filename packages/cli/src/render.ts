import type { Plan } from '@cleanyourphone/core';

/**
 * Plain-text rendering of a plan.
 *
 * Returns lines instead of printing them, so the output is testable and so the
 * same renderer can feed a terminal, a log file or a support bundle.
 */
export function renderPlan(plan: Plan): string[] {
  const lines: string[] = [];
  lines.push(
    `Phone: ${plan.device.manufacturer} ${plan.device.model} — Android ${plan.device.androidRelease}`,
  );
  lines.push(
    `Found ${plan.counts.total} items we can describe. ${plan.counts.selectedByDefault} are safe to remove with no loss.`,
  );
  lines.push('');

  for (const group of plan.groups) {
    lines.push(group.heading.toUpperCase());
    lines.push(`  ${group.blurb}`);
    for (const item of group.items) {
      const mark = item.refused ? '[blocked]' : item.selectedByDefault ? '[x]' : '[ ]';
      lines.push(`  ${mark} ${item.label}  (${item.tier})`);
      lines.push(`        ${item.summary}`);
      if (item.verdict.entry?.consequence) {
        lines.push(`        If you remove it: ${item.verdict.entry.consequence}`);
      }
      for (const refusal of item.verdict.refusals) {
        lines.push(`        Blocked: ${refusal.message}`);
      }
      for (const warning of item.verdict.warnings) {
        lines.push(`        Note: ${warning.message}`);
      }
    }
    lines.push('');
  }

  if (plan.counts.refused > 0) {
    lines.push(
      `${plan.counts.refused} item(s) are shown but blocked — they cannot be removed by this tool.`,
    );
  }
  return lines;
}
