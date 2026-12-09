/**
 * The figure a project's spend is measured against: its approved budget when one is set,
 * otherwise the sum of its budget lines. The Budget tab has always used this rule; the
 * project header, the Projects list and the Overview snapshot read only the lines, so a
 * project with $250,000 approved and no lines said "No budget set" (audit, 9 Dec 2026).
 */
export function effectiveBudget(approved: unknown, linesTotal: unknown): number {
  if (approved != null && approved !== '' && !Number.isNaN(Number(approved))) return Number(approved);
  return Number(linesTotal ?? 0) || 0;
}
