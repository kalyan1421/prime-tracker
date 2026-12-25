import { DashboardService } from './dashboard.service';
import { ProjectAccessService } from '../../common/access/project-access.service';

const mockPrisma: any = {
  project: { findMany: jest.fn() },
  lead: { findMany: jest.fn().mockResolvedValue([]) },
  lease: { aggregate: jest.fn().mockResolvedValue({ _sum: { monthlyRent: 0 } }) },
};

// wrap() is a straight pass-through here: these suites assert the computed shape, not
// the caching, and a real cache would serve project A's numbers to project B's test.
const mockCache = {
  wrap: jest.fn((_key: string, _ttl: number, fn: () => any) => fn()),
  invalidateTag: jest.fn(),
};

const mockAccess = {
  isScoped: (role: string) => ['PROJECT_MANAGER', 'CONSTRUCTION', 'SALES', 'MARKETING'].includes(role),
  accessibleProjectIds: jest.fn().mockResolvedValue([]),
};

// Pass-through EncryptionService double — mocked Prisma rows already carry plaintext.
const mockEncryption = {
  decryptLoan: (l: any) => l,
  decryptLoans: (l: any[]) => l ?? [],
};

function makeService() {
  return new DashboardService(
    mockPrisma as any,
    mockCache as any,
    mockAccess as any,
    mockEncryption as any,
  );
}

/**
 * A project whose construction spend is comfortably inside its budget but whose
 * fit-out invoices, if counted, blow straight through it: 400k construction against a
 * 1M budget (40%), plus 700k of TI → 1.1M (110%) unfiltered.
 */
const PROJECT_WITH_FITOUT = {
  id: 'p1',
  name: 'Shops at Panther Creek',
  status: 'ACTIVE',
  phase: 'CONSTRUCTION',
  budgetLines: [{ category: 'HARD_COSTS', baselineAmt: 1_000_000, revisedAmt: null }],
  actuals: [
    { amount: 400_000, category: 'HARD_COSTS', interiorProjectId: null },
    { amount: 700_000, category: 'HARD_COSTS', interiorProjectId: 'ip-1' },
  ],
  commitments: [],
  sales: [],
  loans: [],
  milestones: [],
  buildings: [],
};

describe('DashboardService — interior/TI spend stays out of construction spend', () => {
  let service: DashboardService;

  beforeEach(() => {
    jest.clearAllMocks();
    mockCache.wrap.mockImplementation((_k: string, _t: number, fn: () => any) => fn());
    service = makeService();
  });

  describe('founder dashboard', () => {
    beforeEach(() => {
      mockPrisma.project.findMany.mockResolvedValue([PROJECT_WITH_FITOUT]);
    });

    it('counts construction actuals only and reports TI as its own figure', async () => {
      const d: any = await service.getFounderDashboard();

      expect(d.totalActuals).toBe(400_000);
      expect(d.totalInteriorActuals).toBe(700_000);
      // Variance is against a budget with no TI line in it.
      expect(d.budgetVariance).toBe(600_000);
    });

    it('raises no over-budget alert for a project that is only "over" because of fit-out', async () => {
      const d: any = await service.getFounderDashboard();

      // Unfiltered this was 110% spent → a CRITICAL "Over budget" alert on a project
      // that has spent 40% of its construction budget.
      expect(d.alerts.filter((a: any) => a.id.startsWith('budget-'))).toHaveLength(0);
    });

    it('still alerts when construction spend alone breaches the budget', async () => {
      mockPrisma.project.findMany.mockResolvedValue([
        {
          ...PROJECT_WITH_FITOUT,
          actuals: [
            { amount: 1_200_000, category: 'HARD_COSTS', interiorProjectId: null },
            { amount: 700_000, category: 'HARD_COSTS', interiorProjectId: 'ip-1' },
          ],
        },
      ]);

      const d: any = await service.getFounderDashboard();

      expect(d.alerts.some((a: any) => a.id === 'budget-over-p1' && a.severity === 'CRITICAL')).toBe(true);
      // The percentage in the message is construction-only: 120%, not 190%.
      expect(d.alerts.find((a: any) => a.id === 'budget-over-p1').message).toContain('120%');
    });

    it('counts available units that have no asking price', async () => {
      mockPrisma.project.findMany.mockResolvedValue([
        {
          ...PROJECT_WITH_FITOUT,
          buildings: [{
            id: 'b1',
            name: 'Retail',
            units: [
              { status: 'AVAILABLE', askingPrice: 250_000, leases: [] },
              { status: 'AVAILABLE', askingPrice: null, leases: [] },
              { status: 'AVAILABLE', askingPrice: 0, leases: [] },
              { status: 'SOLD', askingPrice: null, leases: [] },
            ],
          }],
        },
      ]);

      const d: any = await service.getFounderDashboard();

      // $250K reads as the value of three available units unless the two unpriced
      // ones are called out.
      expect(d.projectedUnsoldValue).toBe(250_000);
      const [proj] = d.unsoldByProjectBuilding;
      expect(proj.totalAvailableCount).toBe(3);
      expect(proj.totalAvailableUnpricedCount).toBe(2);
      expect(proj.buildings[0].availableUnpricedCount).toBe(2);
    });
  });

  describe('finance dashboard', () => {
    beforeEach(() => {
      mockPrisma.project.findMany.mockResolvedValue([PROJECT_WITH_FITOUT]);
    });

    it('splits construction and interior spend at both portfolio and project level', async () => {
      const d: any = await service.getFinanceDashboard();

      expect(d.totalActuals).toBe(400_000);
      expect(d.totalInteriorActuals).toBe(700_000);
      expect(d.budgetVariance).toBe(600_000);
      expect(d.budgetUtilPct).toBe(40);

      const [p] = d.projectSummaries;
      expect(p.actuals).toBe(400_000);
      expect(p.interiorActuals).toBe(700_000);
      expect(p.variance).toBe(600_000);
      // The per-project progress bar: 0.4, not 1.1.
      expect(p.budgetSpentPct).toBeCloseTo(0.4);
    });

    it('keeps TI out of the budget-vs-actuals category chart', async () => {
      const d: any = await service.getFinanceDashboard();

      const row = d.budgetCategoryChart.find((c: any) => c.category === 'HARD COSTS');
      // The bar sits next to a BudgetLine bar; TI has no BudgetLine category behind it.
      expect(row).toMatchObject({ budget: 1_000_000, actuals: 400_000 });
    });
  });

  describe('construction dashboard', () => {
    it('filters TI at the query and exposes no interior figure', async () => {
      mockPrisma.project.findMany.mockResolvedValue([PROJECT_WITH_FITOUT]);

      const d: any = await service.getConstructionDashboard('FOUNDER');

      // Every financial figure on this surface is shell-specific (BudgetLines, draws),
      // so TI is dropped rather than reported alongside.
      const call = mockPrisma.project.findMany.mock.calls[0][0];
      expect(call.include.actuals).toEqual({ where: { interiorProjectId: null } });
      expect(d).not.toHaveProperty('totalInteriorActuals');
      expect(d.projectSummaries[0]).not.toHaveProperty('interiorActuals');
    });

    it('hides financials entirely from the CONSTRUCTION role', async () => {
      mockPrisma.project.findMany.mockResolvedValue([PROJECT_WITH_FITOUT]);

      const d: any = await service.getConstructionDashboard('CONSTRUCTION', 'u-1');

      expect(d).not.toHaveProperty('totalActuals');
      expect(d.projectSummaries[0]).not.toHaveProperty('budgetSpentPct');
    });

    describe('loan total', () => {
      const withLoan = { ...PROJECT_WITH_FITOUT, loans: [{ principalAmt: 900, drawRequests: [] }] };
      beforeEach(() => mockPrisma.project.findMany.mockResolvedValue([withLoan]));

      it('is left out for a Project Manager, who keeps the budget figures', async () => {
        const d: any = await service.getConstructionDashboard('PROJECT_MANAGER', 'u-1', undefined, ['budget:view']);

        expect(d).not.toHaveProperty('totalLoanAvailable');
        expect(d.totalBudget).toBe(1_000_000);
      });

      it.each(['loan:view', 'financial:view'])('is returned with %s', async (permission) => {
        const d: any = await service.getConstructionDashboard('FOUNDER', 'u-1', undefined, ['budget:view', permission]);

        expect(d.totalLoanAvailable).toBe(900);
      });

      // The cache is shared by everyone with the same primary role, so what is stored must
      // not depend on who asked first.
      it('is decided per person, not by whoever filled the shared cache', async () => {
        const store = new Map<string, any>();
        mockCache.wrap.mockImplementation(async (key: string, _t: number, fn: () => any) => {
          if (!store.has(key)) store.set(key, await fn());
          return store.get(key);
        });

        const blind: any = await service.getConstructionDashboard('EXECUTIVE', 'u-1', undefined, ['budget:view']);
        const full: any = await service.getConstructionDashboard('EXECUTIVE', 'u-2', undefined, ['budget:view', 'loan:view']);
        const blindAgain: any = await service.getConstructionDashboard('EXECUTIVE', 'u-1', undefined, ['budget:view']);

        expect(blind).not.toHaveProperty('totalLoanAvailable');
        expect(full.totalLoanAvailable).toBe(900);
        expect(blindAgain).not.toHaveProperty('totalLoanAvailable');
      });
    });
  });
});

// The shared rule (isMultiRoleProjectScoped): ANY scoped role scopes the user. The
// dashboards judged on the primary role alone, so a FOUNDER who was also a PROJECT_MANAGER
// got the cached all-projects construction dashboard. Uses the real ProjectAccessService.
/**
 * Prime Lewisville-style: built and paid off, so its $544,252 is an expense, not a budget
 * overrun (client, 8 Dec 2026). Beside it a live project with an approved budget and no
 * budget lines, which the portfolio totals used to count as $0.
 */
const BUILT = {
  ...PROJECT_WITH_FITOUT,
  id: 'built', name: 'Built', alreadyBuilt: true, approvedBudget: null,
  budgetLines: [{ category: 'HARD_COSTS', baselineAmt: 69_000, revisedAmt: null }],
  actuals: [{ amount: 544_252, category: 'HARD_COSTS', interiorProjectId: null }],
};
const LIVE_APPROVED_ONLY = {
  ...PROJECT_WITH_FITOUT,
  id: 'live', name: 'Live', alreadyBuilt: false, approvedBudget: '250000.00', budgetLines: [],
  actuals: [{ amount: 50_000, category: 'SITE_WORK', interiorProjectId: null }],
};

describe('DashboardService — built projects report expenses; approved budget counts', () => {
  let service: DashboardService;

  beforeEach(() => {
    jest.clearAllMocks();
    mockCache.wrap.mockImplementation((_k: string, _t: number, fn: () => any) => fn());
    mockPrisma.project.findMany.mockResolvedValue([BUILT, LIVE_APPROVED_ONLY]);
    service = makeService();
  });

  it('founder: budget and budget-used leave the built project out; its spend is expenses', async () => {
    const d: any = await service.getFounderDashboard();
    expect(d.totalBudget).toBe(250_000);
    expect(d.totalActuals).toBe(50_000);
    expect(d.totalExpenses).toBe(544_252);
    expect(d.builtProjectCount).toBe(1);
    expect(d.budgetVariance).toBe(200_000);
    expect((d.alerts ?? []).some((a: any) => a.projectId === 'built')).toBe(false);
  });

  it('finance: the built project has no budget, no variance and no category bars', async () => {
    const d: any = await service.getFinanceDashboard();
    expect(d.totalBudget).toBe(250_000);
    expect(d.totalExpenses).toBe(544_252);
    const built = d.projectSummaries.find((p: any) => p.id === 'built');
    expect(built).toMatchObject({ alreadyBuilt: true, budget: 0, actuals: 0, expenses: 544_252, variance: 0 });
    expect(d.budgetCategoryChart.find((c: any) => c.category === 'HARD COSTS')).toBeUndefined();
  });
});

describe('dashboard scoping for a multi-role user', () => {
  beforeEach(() => jest.clearAllMocks());

  it('computes a per-user construction dashboard over member projects only', async () => {
    const access = new ProjectAccessService({
      projectMember: { findMany: jest.fn().mockResolvedValue([{ projectId: 'p1' }]) },
    } as any);
    const service = new DashboardService(mockPrisma as any, mockCache as any, access, mockEncryption as any);
    mockPrisma.project.findMany.mockResolvedValue([]);

    await service.getConstructionDashboard('FOUNDER', 'u-1', ['FOUNDER', 'PROJECT_MANAGER']);

    expect(mockCache.wrap).not.toHaveBeenCalled();
    expect(mockPrisma.project.findMany.mock.calls[0][0].where.id).toEqual({ in: ['p1'] });
  });
});
