import { BadRequestException, NotFoundException } from '@nestjs/common';
import { CampaignsService, stoppedOnAfter } from './campaigns.service';
import { centralToday, dbDate } from './central-time';

const mockPrisma: any = {
  campaign: { findFirst: jest.fn(), findMany: jest.fn(), create: jest.fn(), update: jest.fn() },
  campaignSpend: { findMany: jest.fn() },
  // Daily-update rows (phase 1): none unless a test says otherwise.
  campaignDay: { findMany: jest.fn().mockResolvedValue([]), groupBy: jest.fn().mockResolvedValue([]) },
  lead: { findMany: jest.fn(), count: jest.fn() },
  sale: { findMany: jest.fn(), count: jest.fn() },
  lease: { findMany: jest.fn(), count: jest.fn() },
  campaignProject: { deleteMany: jest.fn(), createMany: jest.fn() },
  project: { findMany: jest.fn() },
  // update() runs the re-link + scalar write together; the callback receives the same
  // mock client so assertions can inspect both halves.
  $transaction: jest.fn((cb: any) => cb(mockPrisma)),
};

const mockAccess: any = { listProjectScope: jest.fn().mockResolvedValue(undefined) };

function makeService() {
  return new CampaignsService(mockPrisma as any, mockAccess as any);
}

/** findById() is called first by update(); give it something that exists. */
function campaignExists(id = 'c1') {
  mockPrisma.campaign.findFirst.mockResolvedValue({ id, name: 'startup', deletedAt: null });
}

describe('CampaignsService', () => {
  let service: CampaignsService;

  beforeEach(() => {
    jest.clearAllMocks();
    mockAccess.listProjectScope.mockResolvedValue(undefined);
    mockPrisma.$transaction.mockImplementation((cb: any) => cb(mockPrisma));
    mockPrisma.campaign.update.mockImplementation((a: any) => Promise.resolve({ id: 'c1', ...a.data }));
    service = makeService();
  });

  describe('update — project re-linking', () => {
    it('replaces the link set when projectIds is provided', async () => {
      campaignExists();
      mockPrisma.project.findMany.mockResolvedValue([{ id: 'p1' }, { id: 'p2' }]);

      await service.update('c1', { projectIds: ['p1', 'p2'] });

      expect(mockPrisma.campaignProject.deleteMany).toHaveBeenCalledWith({ where: { campaignId: 'c1' } });
      expect(mockPrisma.campaignProject.createMany).toHaveBeenCalledWith({
        data: [{ campaignId: 'c1', projectId: 'p1' }, { campaignId: 'c1', projectId: 'p2' }],
      });
    });

    it('leaves existing links untouched when projectIds is omitted', async () => {
      campaignExists();

      await service.update('c1', { name: 'renamed' });

      // Omitted must not be read as "clear them" — editing only the name previously
      // had no way to touch links and must keep behaving that way.
      expect(mockPrisma.campaignProject.deleteMany).not.toHaveBeenCalled();
      expect(mockPrisma.campaignProject.createMany).not.toHaveBeenCalled();
    });

    it('clears links (portfolio-wide) when given an empty array', async () => {
      campaignExists();

      await service.update('c1', { projectIds: [] });

      expect(mockPrisma.campaignProject.deleteMany).toHaveBeenCalledWith({ where: { campaignId: 'c1' } });
      // Nothing to insert — an empty createMany would be a pointless round-trip.
      expect(mockPrisma.campaignProject.createMany).not.toHaveBeenCalled();
    });

    it('rejects an unknown or soft-deleted project without touching the links', async () => {
      campaignExists();
      mockPrisma.project.findMany.mockResolvedValue([{ id: 'p1' }]); // asked for 2, found 1

      await expect(service.update('c1', { projectIds: ['p1', 'ghost'] }))
        .rejects.toBeInstanceOf(BadRequestException);

      expect(mockPrisma.campaignProject.deleteMany).not.toHaveBeenCalled();
      expect(mockPrisma.campaign.update).not.toHaveBeenCalled();
    });

    it('de-duplicates repeated ids', async () => {
      campaignExists();
      mockPrisma.project.findMany.mockResolvedValue([{ id: 'p1' }]);

      await service.update('c1', { projectIds: ['p1', 'p1'] });

      expect(mockPrisma.project.findMany).toHaveBeenCalledWith(
        expect.objectContaining({ where: expect.objectContaining({ id: { in: ['p1'] } }) }),
      );
      expect(mockPrisma.campaignProject.createMany).toHaveBeenCalledWith({
        data: [{ campaignId: 'c1', projectId: 'p1' }],
      });
    });

    it('re-links and writes scalars inside one transaction', async () => {
      campaignExists();
      mockPrisma.project.findMany.mockResolvedValue([{ id: 'p2' }]);

      await service.update('c1', { projectIds: ['p2'], name: 'renamed' });

      // A half-applied re-link would leave the campaign attributed to the wrong projects.
      expect(mockPrisma.$transaction).toHaveBeenCalledTimes(1);
      expect(mockPrisma.campaign.update).toHaveBeenCalledWith(
        expect.objectContaining({ where: { id: 'c1' }, data: expect.objectContaining({ name: 'renamed' }) }),
      );
    });

    it('does not pass projectIds through to campaign.update as a scalar', async () => {
      campaignExists();
      mockPrisma.project.findMany.mockResolvedValue([{ id: 'p1' }]);

      await service.update('c1', { projectIds: ['p1'] });

      const data = mockPrisma.campaign.update.mock.calls[0][0].data;
      expect(data).not.toHaveProperty('projectIds');
    });

    it('404s when the campaign does not exist', async () => {
      mockPrisma.campaign.findFirst.mockResolvedValue(null);
      await expect(service.update('nope', { name: 'x' })).rejects.toBeInstanceOf(NotFoundException);
    });

    it('distinguishes clearing a date from omitting it', async () => {
      campaignExists();

      await service.update('c1', { startDate: '' });
      expect(mockPrisma.campaign.update.mock.calls[0][0].data.startDate).toBeNull();

      jest.clearAllMocks();
      campaignExists();
      mockPrisma.campaign.update.mockImplementation((a: any) => Promise.resolve(a.data));
      await service.update('c1', { name: 'x' });
      expect(mockPrisma.campaign.update.mock.calls[0][0].data.startDate).toBeUndefined();
    });
  });

  describe('create', () => {
    it('rejects unknown projects', async () => {
      mockPrisma.project.findMany.mockResolvedValue([]);
      await expect(
        service.create({ name: 'c', channel: 'META' as any, projectIds: ['ghost'], createdBy: 'u1' }),
      ).rejects.toBeInstanceOf(BadRequestException);
    });

    it('allows a portfolio-wide campaign with no projects', async () => {
      mockPrisma.campaign.create.mockImplementation((a: any) => Promise.resolve(a.data));
      const res: any = await service.create({ name: 'c', channel: 'META' as any, createdBy: 'u1' });
      expect(mockPrisma.project.findMany).not.toHaveBeenCalled();
      expect(res.projects).toEqual({ create: [] });
      expect(res.status).toBe('PLANNED');
    });
  });

  describe('performance — derived metrics', () => {
    const campaign = (over: any = {}) => ({
      id: 'c1', name: 'startup', channel: 'META', status: 'ACTIVE',
      plannedBudget: null, projects: [], spend: [], leads: [], leadTags: [], sales: [], leases: [], ...over,
    });

    it('returns null for CPL/CPA/ROI rather than dividing by zero', async () => {
      mockPrisma.campaign.findMany.mockResolvedValue([campaign()]);
      const [row]: any = await service.performance();
      // The UI renders these as "—"; 0 would wrongly read as "costs nothing per lead".
      expect(row.cpl).toBeNull();
      expect(row.cpa).toBeNull();
      expect(row.roi).toBeNull();
      expect(row.totalSpend).toBe(0);
    });

    it('banks closed sales only; open sales and draft leases are pipeline, never both (R11)', async () => {
      mockPrisma.campaign.findMany.mockResolvedValue([campaign({
        spend: [{ amount: 1000 }],
        leads: [{ id: 'l1', status: 'CONVERTED' }, { id: 'l2', status: 'CONVERTED' }, { id: 'l3', status: 'NEW' }],
        sales: [{ salePrice: 50000, status: 'CLOSED' }, { salePrice: 80000, status: 'UNDER_CONTRACT' }],
        leases: [{ monthlyRent: 1500, termMonths: 36, status: 'DRAFT' }],
      })]);

      const [row]: any = await service.performance();
      const include = mockPrisma.campaign.findMany.mock.calls[0][0].include;
      expect(include.sales.where).toEqual({ status: { in: ['CLOSED', 'LOI_SIGNED', 'UNDER_CONTRACT'] }, deletedAt: null });
      expect(include.leases.where).toEqual({ status: { in: ['ACTIVE', 'EXPIRED', 'TERMINATED', 'DRAFT'] }, deletedAt: null });
      expect(row.leadCount).toBe(3);
      expect(row.convertedCount).toBe(1);
      expect(row.convertedRevenue).toBe(50000);
      expect(row.cpl).toBeCloseTo(1000 / 3);
      expect(row.cpa).toBe(1000);
      expect(row.roi).toBe(50);
      expect(row.pipelineValue).toBe(80000 + 1500 * 12);
      expect(row.pipelineDeals).toBe(2);
      expect(row.pipelineRoi).toBe(98);
    });

    it('counts a lead for its main campaign only; other tagged campaigns show it as assisted (R15)', async () => {
      mockPrisma.campaign.findMany.mockResolvedValue([campaign({
        leads: [{ id: 'l1', status: 'NEW', quality: null }],
        leadTags: [{ lead: { id: 'l1', campaignId: 'c1' } }, { lead: { id: 'l2', campaignId: 'c2' } }],
      })]);
      const [row]: any = await service.performance();
      expect(row.leadCount).toBe(1);
      expect(row.assistedCount).toBe(1);
      expect(row.byStatus).toEqual({ NEW: 1 });
    });

    it('drops spam and duplicates out of the lead count and cost per lead (R10)', async () => {
      mockPrisma.campaign.findMany.mockResolvedValue([campaign({
        spend: [{ amount: 600 }],
        leads: [
          { id: 'l1', status: 'NEW', quality: 'GOOD_FIT' },
          { id: 'l2', status: 'NEW', quality: 'NOT_A_FIT' },
          { id: 'l3', status: 'NEW', quality: 'SPAM' },
          { id: 'l4', status: 'NEW', quality: 'DUPLICATE' },
          { id: 'l5', status: 'NEW', quality: null },
        ],
      })]);
      const [row]: any = await service.performance();
      expect(row.leadCount).toBe(3);
      expect(row.junkCount).toBe(2);
      expect(row.cpl).toBe(200);
      expect(row.reviewedCount).toBe(4);
      expect(row.goodCount).toBe(1);
      expect(row.qualityRate).toBe(0.25);
      expect(row.cpgl).toBe(600);
    });

    it('credits a signed lease with its first year of rent', async () => {
      mockPrisma.campaign.findMany.mockResolvedValue([campaign({
        sales: [{ salePrice: 100000, status: 'CLOSED' }],
        leases: [{ monthlyRent: 2000, termMonths: 60, status: 'ACTIVE' }, { monthlyRent: 1000, termMonths: 6, status: 'EXPIRED' }],
      })]);
      const [row]: any = await service.performance();
      expect(row.closedSales).toBe(1);
      expect(row.signedLeases).toBe(2);
      expect(row.leaseRevenue).toBe(2000 * 12 + 1000 * 6);
      expect(row.convertedCount).toBe(3);
      expect(row.convertedRevenue).toBe(100000 + 30000);
    });

    it('filters to a single project when projectId is given', async () => {
      mockPrisma.campaign.findMany.mockResolvedValue([]);

      await service.performance({ projectId: 'p9' });

      expect(mockPrisma.campaign.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            projects: { some: { projectId: 'p9', project: { deletedAt: null } } },
          }),
        }),
      );
    });
  });

  // Campaigns are portfolio-level (client, 8 Dec 2026). Every list and total used to be
  // narrowed to the viewer's member projects, which hid portfolio-wide campaigns (no
  // project link) and $2,000 of spend from 24 of the 32 people with access.
  describe('portfolio-level visibility', () => {
    const projectFilter = (call: any) => call[0].where.projects;

    it.each([
      ['findAll', () => service.findAll()],
      ['performance', () => service.performance()],
      ['spendByCampaign', () => service.spendByCampaign()],
    ])('%s applies no project filter when no projectId is given', async (_name, run) => {
      mockPrisma.campaign.findMany.mockResolvedValue([]);
      await run();
      expect(projectFilter(mockPrisma.campaign.findMany.mock.calls[0])).toBeUndefined();
      expect(mockAccess.listProjectScope).not.toHaveBeenCalled();
    });

    it('spendTrend applies no project filter when no projectId is given', async () => {
      mockPrisma.campaignSpend.findMany.mockResolvedValue([]);
      await service.spendTrend();
      expect(mockPrisma.campaignSpend.findMany.mock.calls[0][0].where.campaign.projects).toBeUndefined();
      expect(mockAccess.listProjectScope).not.toHaveBeenCalled();
    });

    it('spendTrend ignores spend on campaigns linked only to an archived project when filtering', async () => {
      mockPrisma.campaignSpend.findMany.mockResolvedValue([]);
      await service.spendTrend({ projectId: 'p9' });
      expect(mockPrisma.campaignSpend.findMany.mock.calls[0][0].where.campaign.projects).toEqual({
        some: { projectId: 'p9', project: { deletedAt: null } },
      });
    });

    it('keeps a portfolio-wide campaign in the list', async () => {
      const portfolioWide = { id: 'c-loopnet', name: 'Loopnet', status: 'PLANNED', startDate: null, endDate: null, projects: [] };
      mockPrisma.campaign.findMany.mockResolvedValue([{ ...portfolioWide, days: [] }]);
      await expect(service.findAll()).resolves.toEqual([{ ...portfolioWide, lastDayDate: null, missingYesterday: false }]);
    });
  });

  describe('leads — drill-down', () => {
    const lead = (id: string, over: any = {}) => ({ id, name: id, convertedToSale: null, ...over });

    beforeEach(() => {
      campaignExists();
      mockPrisma.sale.findMany.mockResolvedValue([]);
      mockPrisma.lease.findMany.mockResolvedValue([]);
    });

    const leadWhere = (cid = 'c1') => ({
      OR: [{ campaignId: cid }, { tags: { some: { campaignId: cid } } }],
      project: { deletedAt: null },
    });

    it('404s for a missing or deleted campaign', async () => {
      mockPrisma.campaign.findFirst.mockResolvedValue(null);
      await expect(service.leads('nope')).rejects.toBeInstanceOf(NotFoundException);
    });

    it('returns every lead to an unscoped viewer, with nothing hidden', async () => {
      mockPrisma.lead.findMany.mockResolvedValue([lead('l1'), lead('l2')]);

      const res = await service.leads('c1', { userId: 'f1', role: 'FOUNDER', roles: ['FOUNDER'] });

      expect(mockPrisma.lead.findMany.mock.calls[0][0].where).toEqual(leadWhere());
      expect(mockPrisma.lead.count).not.toHaveBeenCalled();
      expect(res.leads.map((l: any) => l.id)).toEqual(['l1', 'l2']);
      expect(res.hiddenCount).toBe(0);
    });

    it('limits a project-scoped viewer to their projects and counts the rest as hidden', async () => {
      mockAccess.listProjectScope.mockResolvedValue(['p1']);
      mockPrisma.lead.findMany.mockResolvedValue([lead('l1')]);
      mockPrisma.lead.count.mockResolvedValue(3);
      mockPrisma.sale.count.mockResolvedValue(0);
      mockPrisma.lease.count.mockResolvedValue(0);

      const viewer = { userId: 's1', role: 'SALES', roles: ['SALES'] };
      const res = await service.leads('c1', viewer);

      expect(mockAccess.listProjectScope).toHaveBeenCalledWith(viewer);
      expect(mockPrisma.lead.findMany.mock.calls[0][0].where).toEqual({ ...leadWhere(), projectId: { in: ['p1'] } });
      expect(mockPrisma.sale.findMany.mock.calls[0][0].where.projectId).toEqual({ in: ['p1'] });
      expect(mockPrisma.lease.findMany.mock.calls[0][0].where.OR).toEqual([
        { unit: { building: { projectId: { in: ['p1'] } } } },
        { building: { projectId: { in: ['p1'] } } },
      ]);
      expect(res.hiddenCount).toBe(2);
    });

    it('marks whether the campaign is each lead\u2019s main one', async () => {
      mockPrisma.lead.findMany.mockResolvedValue([lead('l1', { campaignId: 'c1' }), lead('l2', { campaignId: 'c7' })]);
      const res = await service.leads('c1');
      expect(res.leads.map((l: any) => l.isMain)).toEqual([true, false]);
      expect((res.leads[0] as any).campaignId).toBeUndefined();
    });

    it('lists the sales and leases credited to the campaign', async () => {
      mockPrisma.lead.findMany.mockResolvedValue([]);
      mockPrisma.sale.findMany.mockResolvedValue([{
        id: 's1', status: 'CLOSED', buyer: 'Bo', salePrice: { toString: () => '500000' },
        contractDate: null, closingDate: new Date('2026-11-01'), project: { id: 'p1', name: 'P' },
        unit: null, building: { id: 'b1', name: 'B1' },
      }]);
      mockPrisma.lease.findMany.mockResolvedValue([{
        id: 'le1', status: 'ACTIVE', tenantName: 'Cafe', monthlyRent: { toString: () => '3000' }, termMonths: 36,
        leaseStart: new Date('2027-01-01'), leaseEnd: new Date('2029-12-31'),
        unit: { id: 'u1', unitNumber: '101', building: { id: 'b1', name: 'B1', projectId: 'p1' } }, building: null,
      }]);
      const res: any = await service.leads('c1');
      expect(res.deals).toEqual([
        expect.objectContaining({ kind: 'SALE', id: 's1', party: 'Bo', amount: 500000, projectId: 'p1' }),
        expect.objectContaining({ kind: 'LEASE', id: 'le1', party: 'Cafe', amount: 36000, monthlyRent: 3000, projectId: 'p1' }),
      ]);
      expect(res.hiddenDealCount).toBe(0);
    });

    it('returns sale prices as numbers', async () => {
      mockPrisma.lead.findMany.mockResolvedValue([
        lead('l1', { convertedToSale: { id: 's1', status: 'CLOSED', salePrice: { toString: () => '335400' }, contractDate: null, closingDate: null } }),
      ]);
      const res = await service.leads('c1');
      expect(res.leads[0].convertedToSale?.salePrice).toBe(335400);
    });
  });
});

describe('stoppedOnAfter (Ads review, 10 Dec 2026)', () => {
  const today = dbDate(centralToday());
  const earlier = dbDate('2026-12-01');

  it('records today when a running campaign is paused or completed', () => {
    expect(stoppedOnAfter('ACTIVE', 'PAUSED', null)).toEqual(today);
    expect(stoppedOnAfter('ACTIVE', 'COMPLETED', null)).toEqual(today);
    expect(stoppedOnAfter('PLANNED', 'PAUSED', null)).toEqual(today);
  });

  it('clears it when the campaign runs again', () => {
    expect(stoppedOnAfter('PAUSED', 'ACTIVE', earlier)).toBeNull();
    expect(stoppedOnAfter('COMPLETED', 'PLANNED', earlier)).toBeNull();
  });

  it('keeps the day it really stopped when a paused campaign is completed', () => {
    expect(stoppedOnAfter('PAUSED', 'COMPLETED', earlier)).toBeUndefined();
    // A campaign paused before the column existed gets today.
    expect(stoppedOnAfter('PAUSED', 'COMPLETED', null)).toEqual(today);
  });

  it('leaves it alone when the status is not changing', () => {
    expect(stoppedOnAfter('PAUSED', undefined, earlier)).toBeUndefined();
    expect(stoppedOnAfter('PAUSED', 'PAUSED', earlier)).toBeUndefined();
  });
});
