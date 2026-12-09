import { projectBudgetFigures } from './project-budget';

describe('projectBudgetFigures', () => {
  it('uses the approved budget when it is set, whatever the lines add up to', () => {
    expect(projectBudgetFigures({ approvedBudget: '250000.00' }, 0, 10)).toEqual({ budget: 250_000, budgetActuals: 10, expenses: 0 });
    expect(projectBudgetFigures({ approvedBudget: 0 }, 400, 10).budget).toBe(0);
  });

  it('falls back to the lines when there is no approved budget', () => {
    expect(projectBudgetFigures({ approvedBudget: null }, 400, 10)).toEqual({ budget: 400, budgetActuals: 10, expenses: 0 });
    expect(projectBudgetFigures({}, 400, 10).budget).toBe(400);
  });

  it('gives a built project no budget and reports its spend as expenses', () => {
    expect(projectBudgetFigures({ alreadyBuilt: true, approvedBudget: 50_000 }, 69_000, 544_252))
      .toEqual({ budget: 0, budgetActuals: 0, expenses: 544_252 });
  });
});
