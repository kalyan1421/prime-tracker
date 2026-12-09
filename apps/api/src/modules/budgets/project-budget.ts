/**
 * One rule for a project's budget and spend, shared by every portfolio total.
 *
 * - Budget: the approved budget (Finance's control total) when set, else the sum of the
 *   budget lines. The project pages already read it this way. Portfolio totals added
 *   lines only, so a project with an approved budget and no lines counted as $0, and the
 *   Reports page showed "Overall ROI 22269.4%" (second screen audit, 9 Dec 2026).
 * - A project marked already built has no budget. Its spend is an expense (client,
 *   8 Dec 2026): it leaves every budget and budget-used figure and comes back as
 *   `expenses`. Its budget lines stay in the database for the record.
 *
 * `constructionActuals` is spend against the shell budget only; fit-out (interior)
 * actuals are isolated everywhere and never passed in here.
 */
export interface ProjectBudgetFigures {
  /** What the project is budgeted to cost. 0 for a built project. */
  budget: number;
  /** Spend measured against `budget`. 0 for a built project. */
  budgetActuals: number;
  /** A built project's spend. 0 for any other project. */
  expenses: number;
}

export function projectBudgetFigures(
  project: { alreadyBuilt?: boolean | null; approvedBudget?: unknown },
  linesTotal: number,
  constructionActuals: number,
): ProjectBudgetFigures {
  if (project.alreadyBuilt) return { budget: 0, budgetActuals: 0, expenses: constructionActuals };
  const raw = project.approvedBudget;
  const approved = raw == null || raw === '' ? NaN : Number(raw);
  return {
    budget: Number.isFinite(approved) ? approved : linesTotal,
    budgetActuals: constructionActuals,
    expenses: 0,
  };
}
