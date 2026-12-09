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

/**
 * Help text for a portfolio budget tile when some projects are marked already built: their
 * spend is an expense and the tile leaves it out (client, 8 Dec 2026). Undefined when none
 * are, so the tile keeps its usual help text. `money` is the page's own currency formatter.
 */
export function builtExpensesNote(totalExpenses: unknown, money: (n: number) => string): string | undefined {
  const n = Number(totalExpenses ?? 0);
  return n > 0 ? `Not counting ${money(n)} spent on built projects` : undefined;
}
