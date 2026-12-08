import { BadRequestException, NotFoundException } from '@nestjs/common';
import { CampaignsService } from './campaigns.service';

const mockPrisma: any = {
  campaign: { findFirst: jest.fn(), findMany: jest.fn(), create: jest.fn(), update: jest.fn() },
  campaignSpend: { findMany: jest.fn() },
  lead: { findMany: jest.fn(), count: jest.fn() },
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
      plannedBudget: null, projects: [], spend: [], leads: [], ...over,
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

    it('counts a conversion only when the linked sale is CLOSED', async () => {
      mockPrisma.campaign.findMany.mockResolvedValue([campaign({
        spend: [{ amount: 1000 }],
        leads: [
          { id: 'l1', status: 'CONVERTED', convertedToSale: { salePrice: 50000, status: 'CLOSED' } },
          // Converted lead on an open sale: revenue is not banked yet.
          { id: 'l2', status: 'CONVERTED', convertedToSale: { salePrice: 90000, status: 'UNDER_CONTRACT' } },
          { id: 'l3', status: 'NEW', convertedToSale: null },
        ],
      })]);

      const [row]: any = await service.performance();
      expect(row.leadCount).toBe(3);
      expect(row.convertedCount).toBe(1);
      expect(row.convertedRevenue).toBe(50000);
      expect(row.cpl).toBeCloseTo(1000 / 3);
      expect(row.cpa).toBe(1000);
      expect(row.roi).toBe(50);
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
      const portfolioWide = { id: 'c-loopnet', name: 'Loopnet', projects: [] };
      mockPrisma.campaign.findMany.mockResolvedValue([portfolioWide]);
      await expect(service.findAll()).resolves.toEqual([portfolioWide]);
    });
  });

  describe('leads — drill-down', () => {
    const lead = (id: string, over: any = {}) => ({ id, name: id, convertedToSale: null, ...over });

    beforeEach(() => campaignExists());

    it('404s for a missing or deleted campaign', async () => {
      mockPrisma.campaign.findFirst.mockResolvedValue(null);
      await expect(service.leads('nope')).rejects.toBeInstanceOf(NotFoundException);
    });

    it('returns every lead to an unscoped viewer, with nothing hidden', async () => {
      mockPrisma.lead.findMany.mockResolvedValue([lead('l1'), lead('l2')]);

      const res = await service.leads('c1', { userId: 'f1', role: 'FOUNDER', roles: ['FOUNDER'] });

      expect(mockPrisma.lead.findMany.mock.calls[0][0].where).toEqual({ campaignId: 'c1', project: { deletedAt: null } });
      expect(mockPrisma.lead.count).not.toHaveBeenCalled();
      expect(res.leads.map((l: any) => l.id)).toEqual(['l1', 'l2']);
      expect(res.hiddenCount).toBe(0);
    });

    it('limits a project-scoped viewer to their projects and counts the rest as hidden', async () => {
      mockAccess.listProjectScope.mockResolvedValue(['p1']);
      mockPrisma.lead.findMany.mockResolvedValue([lead('l1')]);
      mockPrisma.lead.count.mockResolvedValue(3);

      const viewer = { userId: 's1', role: 'SALES', roles: ['SALES'] };
      const res = await service.leads('c1', viewer);

      expect(mockAccess.listProjectScope).toHaveBeenCalledWith(viewer);
      expect(mockPrisma.lead.findMany.mock.calls[0][0].where).toEqual({
        campaignId: 'c1', project: { deletedAt: null }, projectId: { in: ['p1'] },
      });
      expect(res.hiddenCount).toBe(2);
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
