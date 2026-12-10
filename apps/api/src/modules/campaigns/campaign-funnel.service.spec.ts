import { BadRequestException } from '@nestjs/common';
import { CampaignFunnelService, emptyAcc, toFunnelRow } from './campaign-funnel.service';
import { CampaignAllocationService } from './campaign-allocation.service';
import { dbDate } from './central-time';

// Cases first drafted by Gemini (9 Dec 2026), adapted to this service.
const mockPrisma: any = {
  campaign: { findMany: jest.fn() },
  campaignDay: { findMany: jest.fn() },
  campaignSpend: { findMany: jest.fn() },
  lead: { findMany: jest.fn() },
  siteVisit: { findMany: jest.fn() },
  sale: { findMany: jest.fn() },
  lease: { findMany: jest.fn() },
  campaignSplit: { findMany: jest.fn() },
  campaignProject: { findMany: jest.fn() },
  unit: { findMany: jest.fn() },
  building: { findMany: jest.fn() },
  project: { findMany: jest.fn() },
};

const dec = (s: string) => ({ toString: () => s, valueOf: () => Number(s) });
/** A viewer who sees every project (founders, finance…). */
const allProjects: any = { listProjectScope: async () => undefined };

describe('CampaignFunnelService', () => {
  let service: CampaignFunnelService;

  beforeEach(() => {
    jest.clearAllMocks();
    for (const m of ['campaign', 'campaignDay', 'campaignSpend', 'lead', 'siteVisit', 'sale', 'lease', 'campaignSplit', 'unit', 'building', 'project']) {
      mockPrisma[m].findMany.mockResolvedValue([]);
    }
    // Project links come from the campaigns each test sets up.
    mockPrisma.campaignProject.findMany.mockImplementation(async () => {
      const campaigns = (await mockPrisma.campaign.findMany.getMockImplementation()?.()) ?? [];
      return campaigns.flatMap((c: any) => c.projects.map((p: any) => ({ campaignId: c.id, ...p })));
    });
    service = new CampaignFunnelService(mockPrisma, new CampaignAllocationService(mockPrisma), allProjects);
  });

  it('splits a two-project campaign evenly and puts unlinked spend under Portfolio-wide, so rows add up to the total', async () => {
    mockPrisma.campaign.findMany.mockResolvedValue([
      {
        id: 'c-split', name: 'Split Ads', channel: 'META',
        projects: [
          { projectId: 'p1', project: { name: 'Project One' } },
          { projectId: 'p2', project: { name: 'Project Two' } },
        ],
      },
      { id: 'c-wide', name: 'Brand Wide', channel: 'GOOGLE_ADS', projects: [] },
    ]);
    mockPrisma.campaignDay.findMany.mockResolvedValue([
      { campaignId: 'c-split', date: dbDate('2026-12-05'), spend: dec('100.00'), impressions: 1000, clicks: 50, platformLeads: 4 },
      { campaignId: 'c-wide', date: dbDate('2026-12-05'), spend: dec('40.00'), impressions: 400, clicks: 20, platformLeads: 2 },
    ]);
    mockPrisma.campaignSpend.findMany.mockResolvedValue([
      { campaignId: 'c-split', spentOn: dbDate('2026-12-06'), amount: dec('50.00') },
    ]);

    const res = await service.funnel({ from: '2026-12-01', to: '2026-12-08', groupBy: 'project' });

    expect(res.spendAllocated).toBe(true);
    expect(res.totals.spend).toBe(190);
    const byKey = new Map(res.rows.map((r) => [r.key, r]));
    expect(byKey.get('p1')?.spend).toBe(75);
    expect(byKey.get('p2')?.spend).toBe(75);
    expect(byKey.get('unallocated')?.label).toBe('Portfolio-wide');
    expect(byKey.get('unallocated')?.spend).toBe(40);
    expect(res.rows.reduce((sum, r) => sum + (r.spend ?? 0), 0)).toBe(res.totals.spend);
  });

  it("counts only a project's share of a shared campaign when filtered to that project", async () => {
    mockPrisma.campaign.findMany.mockResolvedValue([
      {
        id: 'c-split', name: 'Split Ads', channel: 'META',
        projects: [{ projectId: 'p1', project: { name: 'One' } }, { projectId: 'p2', project: { name: 'Two' } }],
      },
      { id: 'c-other', name: 'Other', channel: 'META', projects: [{ projectId: 'p2', project: { name: 'Two' } }] },
    ]);
    mockPrisma.campaignDay.findMany.mockResolvedValue([
      { campaignId: 'c-split', date: dbDate('2026-12-05'), spend: dec('100'), impressions: null, clicks: null, platformLeads: null },
      { campaignId: 'c-other', date: dbDate('2026-12-05'), spend: dec('30'), impressions: null, clicks: null, platformLeads: null },
    ]);
    const res = await service.funnel({ from: '2026-12-01', to: '2026-12-08', groupBy: 'campaign', projectId: 'p1' });
    expect(res.totals.spend).toBe(50);
    expect(res.rows.find((r) => r.key === 'c-split')?.spend).toBe(50);
    expect(res.rows.find((r) => r.key === 'c-other')?.spend).toBe(0);
  });

  it('PRD R15: a lead tagged with two campaigns counts for its main one, and as assisted for the other', async () => {
    mockPrisma.campaign.findMany.mockResolvedValue([
      { id: 'c1', name: 'Meta A', channel: 'META', projects: [] },
      { id: 'c2', name: 'Google B', channel: 'GOOGLE_ADS', projects: [] },
    ]);
    mockPrisma.lead.findMany.mockResolvedValue([{
      id: 'l1', status: 'CONVERTED', projectId: 'p1', campaignId: 'c1',
      createdAt: new Date('2026-12-05T15:00:00.000Z'),
      project: { name: 'Project One' }, building: null, unit: null,
      tags: [{ campaignId: 'c1' }, { campaignId: 'c2' }],
    }]);

    const res = await service.funnel({ from: '2026-12-01', to: '2026-12-08', groupBy: 'campaign' });

    expect(res.totals.leads).toBe(1);
    expect(res.totals.won).toBe(1);
    expect(res.totals.assisted).toBe(0);
    const main = res.rows.find((r) => r.key === 'c1')!;
    const other = res.rows.find((r) => r.key === 'c2')!;
    expect([main.leads, main.won, main.assisted]).toEqual([1, 1, 0]);
    expect([other.leads, other.won, other.assisted]).toEqual([0, 0, 1]);
  });

  it('PRD R10: spam and duplicates leave the lead count and cost per lead; good fits give cost per good lead', async () => {
    mockPrisma.campaign.findMany.mockResolvedValue([{ id: 'c1', name: 'Meta A', channel: 'META', projects: [] }]);
    mockPrisma.campaignDay.findMany.mockResolvedValue([
      { campaignId: 'c1', date: dbDate('2026-12-05'), spend: dec('120'), impressions: null, clicks: null, platformLeads: null },
    ]);
    const lead = (id: string, quality: string | null) => ({
      id, status: 'NEW', quality, projectId: 'p1', campaignId: 'c1', createdAt: new Date('2026-12-05T15:00:00.000Z'),
      project: { name: 'P1' }, building: null, unit: null, tags: [],
    });
    mockPrisma.lead.findMany.mockResolvedValue([
      lead('l1', 'GOOD_FIT'), lead('l2', 'NOT_A_FIT'), lead('l3', 'SPAM'), lead('l4', 'DUPLICATE'), lead('l5', null),
    ]);
    const res = await service.funnel({ from: '2026-12-01', to: '2026-12-08' });
    expect(res.totals.leads).toBe(3);
    expect(res.totals.junk).toBe(2);
    expect(res.totals.reviewed).toBe(4);
    expect(res.totals.cpl).toBe(40);
    expect(res.totals.cpgl).toBe(120);
    expect(res.totals.qualityRate).toBeCloseTo(0.25);
  });

  it('returns null for every cost figure and ROI when spend is 0', () => {
    const a = emptyAcc();
    a.impressions = 1000; a.clicks = 50; a.platformLeads = 5;
    ['l1', 'l2', 'l3', 'l4'].forEach((id) => a.leads.add(id));
    a.won.add('l1'); a.visits.add('v1'); a.sales.add('s1'); a.leases.add('x1'); a.revenue = 120000;
    const row = toFunnelRow('c1', 'Organic promo', 'META', a);
    expect(row.spend).toBe(0);
    for (const k of ['cpl', 'cpw', 'cpv', 'cpd', 'roi', 'cpc'] as const) expect(row[k]).toBeNull();
    expect(row.ctr).toBeCloseTo(0.05);
    expect(row.deals).toBe(2);
  });

  it('needs a project to group by building; without a split the spend is "Whole project"', async () => {
    await expect(service.funnel({ from: '2026-12-01', to: '2026-12-08', groupBy: 'building' }))
      .rejects.toBeInstanceOf(BadRequestException);

    mockPrisma.campaign.findMany.mockResolvedValue([
      { id: 'c1', name: 'Meta A', channel: 'META', projects: [{ projectId: 'p1', project: { name: 'P1' } }] },
    ]);
    mockPrisma.campaignDay.findMany.mockResolvedValue([
      { campaignId: 'c1', date: dbDate('2026-12-05'), spend: dec('80'), impressions: null, clicks: null, platformLeads: null },
    ]);
    mockPrisma.lead.findMany.mockResolvedValue([
      {
        id: 'l1', status: 'NEW', projectId: 'p1', campaignId: 'c1', createdAt: new Date('2026-12-05T15:00:00.000Z'),
        project: { name: 'P1' }, building: null,
        unit: { id: 'u1', unitNumber: '101', buildingId: 'b1', building: { name: 'Building A', projectId: 'p1', project: { name: 'P1' } } },
        tags: [],
      },
      {
        id: 'l2', status: 'CONVERTED', projectId: 'p1', campaignId: 'c1', createdAt: new Date('2026-12-06T15:00:00.000Z'),
        project: { name: 'P1' }, building: null, unit: null, tags: [],
      },
    ]);

    const res = await service.funnel({ from: '2026-12-01', to: '2026-12-08', groupBy: 'building', projectId: 'p1' });

    expect(res.spendAllocated).toBe(true);
    expect(res.totals.spend).toBe(80);
    expect(res.totals.cpl).toBe(40);
    const b1 = res.rows.find((r) => r.key === 'b1')!;
    const none = res.rows.find((r) => r.key === 'none')!;
    expect(b1.label).toBe('Building A');
    expect(b1.spend).toBe(0);
    expect(b1.leads).toBe(1);
    expect(none.label).toBe('Whole project');
    expect(none.spend).toBe(80);
    expect(none.leads).toBe(1);
    expect(none.won).toBe(1);
    // The project's own row sorts last.
    expect(res.rows[res.rows.length - 1].key).toBe('none');
  });

  it('credits closed sales by closing date and leases by first-year rent, with ROI on spend', async () => {
    mockPrisma.campaign.findMany.mockResolvedValue([{ id: 'c1', name: 'Meta A', channel: 'META', projects: [] }]);
    mockPrisma.campaignDay.findMany.mockResolvedValue([
      { campaignId: 'c1', date: dbDate('2026-12-02'), spend: dec('1000'), impressions: null, clicks: null, platformLeads: null },
    ]);
    mockPrisma.sale.findMany.mockResolvedValue([{
      id: 's1', campaignId: 'c1', salePrice: dec('250000'), closingDate: dbDate('2026-12-04'), contractDate: null,
      projectId: 'p1', project: { name: 'P1' }, unit: null, building: null,
    }]);
    mockPrisma.lease.findMany.mockResolvedValue([{
      id: 'x1', campaignId: 'c1', monthlyRent: dec('2000'), termMonths: 24, leaseStart: dbDate('2026-12-05'),
      unit: null, building: null,
    }]);
    const res = await service.funnel({ from: '2026-12-01', to: '2026-12-08', groupBy: 'day' });
    expect(res.totals.deals).toBe(2);
    expect(res.totals.revenue).toBe(274000);
    expect(res.totals.roi).toBeCloseTo(274);
    expect(res.totals.cpd).toBe(500);
    expect(res.rows).toHaveLength(8);
    expect(res.rows.find((r) => r.key === '2026-12-04')?.sales).toBe(1);
    // A day with a $1,000 row versus a day with nothing entered.
    expect(res.rows.find((r) => r.key === '2026-12-02')?.entries).toBe(1);
    expect(res.rows.find((r) => r.key === '2026-12-03')?.entries).toBe(0);
    expect(res.rows.find((r) => r.key === '2026-12-05')?.leases).toBe(1);
  });

  it('adds the previous period of the same length when asked to compare', async () => {
    mockPrisma.campaign.findMany.mockResolvedValue([{ id: 'c1', name: 'Meta A', channel: 'META', projects: [] }]);
    const res = await service.funnel({ from: '2026-12-01', to: '2026-12-07', compare: true });
    expect(res.previous).toBeDefined();
    const prevCall = mockPrisma.campaignDay.findMany.mock.calls[1][0];
    expect(prevCall.where.date).toEqual({ gte: dbDate('2026-11-24'), lte: dbDate('2026-11-30') });
  });

  it('refuses a range over 400 days or with from after to', async () => {
    await expect(service.funnel({ from: '2025-01-01', to: '2026-12-01' })).rejects.toThrow('400 days');
    await expect(service.funnel({ from: '2026-12-05', to: '2026-12-01' })).rejects.toThrow('after');
  });
});

describe('CampaignFunnelService with splits (PRD R9)', () => {
  it('shares spend to buildings and units by the split in force each day, a pin overrides, and levels add up', async () => {
    for (const m of ['campaign', 'campaignDay', 'campaignSpend', 'lead', 'siteVisit', 'sale', 'lease', 'campaignSplit', 'campaignProject', 'unit', 'building', 'project']) {
      mockPrisma[m].findMany.mockReset().mockResolvedValue([]);
    }
    const service = new CampaignFunnelService(mockPrisma, new CampaignAllocationService(mockPrisma), allProjects);
    mockPrisma.campaign.findMany.mockResolvedValue([{ id: 'c1', name: 'POW Meta', channel: 'META', projects: [] }]);
    const bld = (id: string, name: string) => ({ name, projectId: 'pow', project: { name: 'POW Lewisville' } });
    mockPrisma.campaignSplit.findMany.mockResolvedValue([
      {
        campaignId: 'c1', effectiveFrom: dbDate('2026-12-01'), method: 'PERCENT',
        targets: [
          { projectId: null, buildingId: 'b2', unitId: null, pct: dec('60'), fixedMonthly: null, project: null, building: bld('b2', 'Building 2'), unit: null },
          { projectId: null, buildingId: 'b3', unitId: null, pct: dec('40'), fixedMonthly: null, project: null, building: bld('b3', 'Building 3'), unit: null },
        ],
      },
      {
        campaignId: 'c1', effectiveFrom: dbDate('2026-12-15'), method: 'EVEN',
        targets: [
          { projectId: null, buildingId: 'b2', unitId: null, pct: null, fixedMonthly: null, project: null, building: bld('b2', 'Building 2'), unit: null },
          { projectId: null, buildingId: 'b3', unitId: null, pct: null, fixedMonthly: null, project: null, building: bld('b3', 'Building 3'), unit: null },
        ],
      },
    ]);
    mockPrisma.campaignDay.findMany.mockResolvedValue([
      { campaignId: 'c1', date: dbDate('2026-12-10'), spend: dec('1000'), impressions: null, clicks: null, platformLeads: null },
      { campaignId: 'c1', date: dbDate('2026-12-16'), spend: dec('200'), impressions: null, clicks: null, platformLeads: null },
      { campaignId: 'c1', date: dbDate('2026-12-17'), spend: dec('50'), impressions: null, clicks: null, platformLeads: null, pinUnitId: 'u7' },
    ]);
    mockPrisma.unit.findMany.mockResolvedValue([{ id: 'u7', unitNumber: '107', buildingId: 'b3', building: { projectId: 'pow' } }]);

    const byBuilding = await service.funnel({ from: '2026-12-01', to: '2026-12-31', groupBy: 'building', projectId: 'pow' });
    const row = (k: string) => byBuilding.rows.find((r) => r.key === k)?.spend;
    expect(row('b2')).toBe(700); // 600 + 100
    expect(row('b3')).toBe(550); // 400 + 100 + 50 pinned
    expect(byBuilding.totals.spend).toBe(1250);
    expect(byBuilding.rows.reduce((n, r) => n + (r.spend ?? 0), 0)).toBe(1250);

    const units = await service.funnel({ from: '2026-12-01', to: '2026-12-31', groupBy: 'unit', projectId: 'pow', buildingId: 'b3' });
    expect(units.totals.spend).toBe(550);
    expect(units.rows.find((r) => r.key === 'u7')?.spend).toBe(50);
    expect(units.rows.find((r) => r.key === 'none')?.spend).toBe(500);
  });
});

describe('CampaignFunnelService deal values for project-scoped viewers (Ads review, 10 Dec 2026)', () => {
  const sale = (id: string, projectId: string, price: string) => ({
    id, campaignId: 'c1', salePrice: dec(price), closingDate: dbDate('2026-12-04'), contractDate: null,
    projectId, project: { name: projectId.toUpperCase() }, unit: null, building: null,
  });
  let service: CampaignFunnelService;
  const onlyP1: any = { listProjectScope: jest.fn(async () => ['p1']) };

  beforeEach(() => {
    for (const m of ['campaign', 'campaignDay', 'campaignSpend', 'lead', 'siteVisit', 'sale', 'lease', 'campaignSplit', 'campaignProject', 'unit', 'building', 'project']) {
      mockPrisma[m].findMany.mockReset().mockResolvedValue([]);
    }
    mockPrisma.building.findUnique = jest.fn(async () => ({ projectId: 'p2' }));
    mockPrisma.campaign.findMany.mockResolvedValue([{ id: 'c1', name: 'Brand', channel: 'META', projects: [] }]);
    mockPrisma.campaignDay.findMany.mockResolvedValue([
      { campaignId: 'c1', date: dbDate('2026-12-03'), spend: dec('1000'), impressions: null, clicks: null, platformLeads: null },
    ]);
    mockPrisma.sale.findMany.mockResolvedValue([sale('s1', 'p1', '300000'), sale('s2', 'p2', '485000')]);
    service = new CampaignFunnelService(mockPrisma, new CampaignAllocationService(mockPrisma), onlyP1);
  });

  it('blanks the revenue of a project the viewer is not on, keeps their own and the portfolio total', async () => {
    const res = await service.funnel({ from: '2026-12-01', to: '2026-12-08', groupBy: 'project', viewer: { userId: 'u', role: 'SALES' } });
    const p1 = res.rows.find((r) => r.key === 'p1')!;
    const p2 = res.rows.find((r) => r.key === 'p2')!;
    expect(p1.revenue).toBe(300000);
    expect(p1.revenueHidden).toBeUndefined();
    expect(p2.revenue).toBeNull();
    expect(p2.roi).toBeNull();
    expect(p2.revenueHidden).toBe(true);
    expect(p2.deals).toBe(1);
    expect(res.totals.revenue).toBe(785000);
  });

  it('blanks every figure when narrowed to a building in a project the viewer is not on', async () => {
    const res = await service.funnel({
      from: '2026-12-01', to: '2026-12-08', groupBy: 'unit', projectId: undefined, buildingId: 'b-p2', compare: true,
      viewer: { userId: 'u', role: 'SALES' },
    });
    expect(res.totals.revenue).toBeNull();
    expect(res.previous?.revenue).toBeNull();
    expect(res.rows.every((r) => r.revenue === null)).toBe(true);
  });

  it('shows everything to a viewer who is not project-scoped', async () => {
    service = new CampaignFunnelService(mockPrisma, new CampaignAllocationService(mockPrisma), allProjects);
    const res = await service.funnel({ from: '2026-12-01', to: '2026-12-08', groupBy: 'project', viewer: { userId: 'u', role: 'FOUNDER' } });
    expect(res.rows.find((r) => r.key === 'p2')!.revenue).toBe(485000);
  });
});
