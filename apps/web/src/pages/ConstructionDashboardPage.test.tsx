/**
 * A Project Manager has the budget but not the loans, and the API leaves the loan total out
 * for them. The tile has to go too: an empty one reads as "no loan available".
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import ConstructionDashboardPage from './ConstructionDashboardPage';

const state = { permissions: [] as string[], data: {} as any };

vi.mock('../hooks/useApi', () => ({
  useConstructionDashboard: () => ({ data: state.data, isLoading: false, error: null }),
  useUnits: () => ({ data: [] }),
  useConstructionRollup: () => ({ data: undefined }),
  useCustomOptions: () => ({ data: [] }),
  useUpdateConstructionStage: () => ({ mutateAsync: vi.fn(), isPending: false }),
}));
vi.mock('../store/authStore', () => {
  const store = () => ({
    user: { role: 'PROJECT_MANAGER' },
    hasPermission: (p: string) => state.permissions.includes(p),
    hasAnyPermission: (...ps: string[]) => ps.some((p) => state.permissions.includes(p)),
  });
  return { useAuthStore: (select?: (s: any) => unknown) => (select ? select(store()) : store()) };
});

const DATA = {
  activeProjectCount: 1, overdueMilestoneCount: 0, inProgressMilestoneCount: 0,
  totalBudget: 1000, totalActuals: 400, totalExpenses: 0, budgetVariance: 600, budgetSpentPct: 0.4,
  projectSummaries: [], recentMilestones: [], drawRequestStats: { pendingCount: 0, approvedCount: 0, totalPendingAmt: 0 },
};
const open = () => render(<MemoryRouter><ConstructionDashboardPage /></MemoryRouter>);

beforeEach(() => { state.data = DATA; });

describe('ConstructionDashboardPage — loan total', () => {
  it('has no loan tile for a Project Manager, and keeps the budget ones', () => {
    state.permissions = ['budget:view'];
    open();
    expect(screen.queryByText('Total Loan Available')).toBeNull();
    expect(screen.getByText('Total Budget Allocated')).toBeInTheDocument();
  });

  it('shows it to someone who also has loan access', () => {
    state.permissions = ['budget:view', 'loan:view'];
    state.data = { ...DATA, totalLoanAvailable: 900 };
    open();
    expect(screen.getByText('Total Loan Available')).toBeInTheDocument();
  });
});
