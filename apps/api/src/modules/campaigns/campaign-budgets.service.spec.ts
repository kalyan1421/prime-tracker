import { BadRequestException } from '@nestjs/common';
import { CampaignBudgetsService, daysGoneIn } from './campaign-budgets.service';
import { CampaignSplitsService } from './campaign-splits.service';
import { feeMonths, CampaignFeesService } from './campaign-fees.service';
import * as central from './central-time';

/**
 * Ads phase 2 (PRD R8, R9, R13): budgets and alerts, split versions, monthly fees.
 * The share and pacing maths has its own spec (campaign-allocation.spec.ts); these cover
 * what the services do with it.
 */

const tx = () => ({
  marketingBudget: { findFirst: jest.fn(), create: jest.fn(), update: jest.fn(), delete: jest.fn() },
  // count 1 = the campaign already has a split, so earlier days need no keeping.
  campaignSplit: { findUnique: jest.fn(), create: jest.fn(), update: jest.fn(), delete: jest.fn(), count: jest.fn().mockResolvedValue(1) },
  campaignDay: { findFirst: jest.fn().mockResolvedValue(null) },
  campaignSpend: { findFirst: jest.fn().mockResolvedValue(null) },
  campaignTarget: { deleteMany: jest.fn(), createMany: jest.fn() },
  campaignProject: { findMany: jest.fn().mockResolvedValue([]), createMany: jest.fn() },
});

const prismaMock = () => {
  const t = tx();
  return {
    t,
    campaign: { findMany: jest.fn().mockResolvedValue([]), findFirst: jest.fn().mockResolvedValue({ id: 'c1' }) },
    project: { findMany: jest.fn().mockResolvedValue([]) },
    building: { findMany: jest.fn().mockResolvedValue([]) },
    unit: { findMany: jest.fn().mockResolvedValue([]) },
    user: { findMany: jest.fn().mockResolvedValue([{ id: 'f1', role: 'FOUNDER', roles: [], accessGrants: [] }, { id: 's1', role: 'SALES', roles: [], accessGrants: [] }]) },
    marketingBudget: { findMany: jest.fn().mockResolvedValue([]), updateMany: jest.fn().mockResolvedValue({ count: 1 }) },
    campaignSpend: { createMany: jest.fn().mockResolvedValue({ count: 0 }) },
    $transaction: jest.fn((fn: any) => fn(t)),
  };
};

describe('daysGoneIn', () => {
  it('counts complete days: through yesterday this month, all of a past month, none of a future one', () => {
    expect(daysGoneIn('2026-12', '2026-12-10')).toBe(9);
    expect(daysGoneIn('2026-12', '2026-12-01')).toBe(0);
    expect(daysGoneIn('2026-11', '2026-12-10')).toBe(30);
    expect(daysGoneIn('2027-01', '2026-12-10')).toBe(0);
  });
});

describe('CampaignBudgetsService', () => {
  let prisma: ReturnType<typeof prismaMock>;
  let audit: { log: jest.Mock };
  let notifications: { send: jest.Mock };
  let service: CampaignBudgetsService;
  let spend: Map<string, number>;

  beforeEach(() => {
    jest.spyOn(central, 'centralToday').mockReturnValue('2026-12-11');
    prisma = prismaMock();
    audit = { log: jest.fn() };
    notifications = { send: jest.fn() };
    service = new CampaignBudgetsService(prisma as any, {} as any, audit as any, notifications as any);
    spend = new Map();
    jest.spyOn(service, 'spendByScope').mockImplementation(async () => spend);
    jest.spyOn(service as any, 'scopeNames').mockResolvedValue(new Map([['campaign:c1', 'Meta — Lewisville'], ['building:b1', 'B1']]));
  });

  afterEach(() => jest.restoreAllMocks());

  describe('save', () => {
    it('refuses a budget for a place that does not exist', async () => {
      await expect(service.save('2026-12', [{ scope: 'CAMPAIGN', scopeId: 'nope', monthly: 100 }], 'u1')).rejects.toBeInstanceOf(BadRequestException);
      expect(prisma.$transaction).not.toHaveBeenCalled();
    });

    it('creates, changes and removes budgets, and a changed amount re-arms its alerts', async () => {
      prisma.campaign.findMany.mockResolvedValue([{ id: 'c1' }]);
      prisma.building.findMany.mockResolvedValue([{ id: 'b1' }]);
      prisma.t.marketingBudget.findFirst
        .mockResolvedValueOnce(null) // c1 monthly: new
        .mockResolvedValueOnce({ id: 'cap1', amount: 5000 }) // c1 lifetime: changed
        .mockResolvedValueOnce({ id: 'bm1', amount: 300 }); // b1 monthly: removed
      prisma.t.marketingBudget.create.mockResolvedValue({ id: 'new1' });

      const res = await service.save('2026-12', [
        { scope: 'CAMPAIGN', scopeId: 'c1', monthly: 9000, lifetime: 6000 },
        { scope: 'BUILDING', scopeId: 'b1', monthly: null },
      ], 'u1');

      expect(res).toEqual({ changed: 3 });
      expect(prisma.t.marketingBudget.create).toHaveBeenCalledWith({ data: expect.objectContaining({ scope: 'CAMPAIGN', scopeId: 'c1', amount: 9000 }) });
      expect(prisma.t.marketingBudget.update).toHaveBeenCalledWith({ where: { id: 'cap1' }, data: expect.objectContaining({ amount: 6000, alert80At: null, alert100At: null }) });
      expect(prisma.t.marketingBudget.delete).toHaveBeenCalledWith({ where: { id: 'bm1' } });
      expect(audit.log).toHaveBeenCalledTimes(3);
    });

    it('refuses a budget below $0 or above $100,000,000', async () => {
      prisma.campaign.findMany.mockResolvedValue([{ id: 'c1' }]);
      await expect(service.save('2026-12', [{ scope: 'CAMPAIGN', scopeId: 'c1', monthly: -1 }], 'u1')).rejects.toThrow('between $0 and $100,000,000');
      await expect(service.save('2026-12', [{ scope: 'CAMPAIGN', scopeId: 'c1', lifetime: 100_000_001 }], 'u1')).rejects.toThrow('between $0 and $100,000,000');
      expect(prisma.$transaction).not.toHaveBeenCalled();
    });

    it('leaves an unchanged budget alone', async () => {
      prisma.campaign.findMany.mockResolvedValue([{ id: 'c1' }]);
      prisma.t.marketingBudget.findFirst.mockResolvedValue({ id: 'm1', amount: 9000 });
      expect(await service.save('2026-12', [{ scope: 'CAMPAIGN', scopeId: 'c1', monthly: 9000 }], 'u1')).toEqual({ changed: 0 });
      expect(prisma.t.marketingBudget.update).not.toHaveBeenCalled();
    });
  });

  describe('checkAlerts (R8)', () => {
    const monthly = (over: any = {}) => ({ id: 'm1', scope: 'CAMPAIGN', scopeId: 'c1', month: new Date('2026-12-01'), amount: 9000, alert80At: null, alert100At: null, ...over });

    it('sends the 80% alert once, to founders and the agency, saying the tracker cannot stop spend', async () => {
      prisma.marketingBudget.findMany.mockResolvedValue([monthly()]);
      spend.set('campaign:c1', 7500);
      expect(await service.checkAlerts()).toBe(1);
      expect(prisma.marketingBudget.updateMany).toHaveBeenCalledWith({ where: { id: 'm1', alert80At: null }, data: { alert80At: expect.any(Date) } });
      const sent = notifications.send.mock.calls[0][0];
      expect(sent.userIds).toEqual(['f1']);
      expect(sent.type).toBe('CAMPAIGN_BUDGET_ALERT');
      expect(sent.title).toBe('Meta — Lewisville has used 83% of its December budget');
      expect(sent.body).toBe("$7,500 of $9,000 spent with 21 days left in December. The tracker can't stop Meta or Google spending: lower the budget there if needed.");
    });

    it('at 100% stamps both levels and sends a single notice', async () => {
      prisma.marketingBudget.findMany.mockResolvedValue([monthly({ month: null, amount: 1000 })]);
      spend.set('campaign:c1', 1200);
      expect(await service.checkAlerts()).toBe(1);
      expect(prisma.marketingBudget.updateMany).toHaveBeenCalledWith({ where: { id: 'm1', alert100At: null }, data: { alert100At: expect.any(Date), alert80At: expect.any(Date) } });
      expect(notifications.send.mock.calls[0][0].title).toBe('Meta — Lewisville has used 120% of its lifetime cap');
    });

    it('does not repeat an alert already sent, and sends nothing when another run claimed it', async () => {
      prisma.marketingBudget.findMany.mockResolvedValue([monthly({ alert80At: new Date() }), monthly({ id: 'm2', scopeId: 'b1', scope: 'BUILDING' })]);
      spend.set('campaign:c1', 7500);
      spend.set('building:b1', 9500);
      prisma.marketingBudget.updateMany.mockResolvedValue({ count: 0 });
      expect(await service.checkAlerts()).toBe(0);
      expect(prisma.marketingBudget.updateMany).toHaveBeenCalledTimes(1);
      expect(notifications.send).not.toHaveBeenCalled();
    });

    it("alerts on last month's budget too: its last day is entered on the 1st (Ads review)", async () => {
      prisma.marketingBudget.findMany.mockResolvedValue([monthly({ month: new Date('2026-11-01') })]);
      spend.set('campaign:c1', 9200);
      expect(await service.checkAlerts()).toBe(1);
      const where = prisma.marketingBudget.findMany.mock.calls[0][0].where;
      expect(where.OR[0].month.in.map((d: Date) => d.toISOString().slice(0, 7))).toEqual(['2026-11', '2026-12']);
      const sent = notifications.send.mock.calls[0][0];
      expect(sent.title).toBe('Meta — Lewisville has used 102% of its November budget');
      expect(sent.body).toBe("$9,200 of $9,000 spent. The tracker can't stop Meta or Google spending: lower the budget there if needed.");
      expect(sent.link).toBe('/campaigns/budgets?month=2026-11');
    });

    it('treats any spend against a $0 budget as used up, and a $0 budget with no spend as quiet (Ads review)', async () => {
      prisma.marketingBudget.findMany.mockResolvedValue([monthly({ amount: 0 })]);
      expect(await service.checkAlerts()).toBe(0);
      spend.set('campaign:c1', 500);
      expect(await service.checkAlerts()).toBe(1);
      expect(notifications.send.mock.calls[0][0].title).toBe('Meta — Lewisville has spent $500 against its December budget of $0');
      expect(prisma.marketingBudget.findMany.mock.calls[0][0].where.amount).toEqual({ gte: 0 });
    });

    it('stays quiet under 80%', async () => {
      prisma.marketingBudget.findMany.mockResolvedValue([monthly()]);
      spend.set('campaign:c1', 7000);
      expect(await service.checkAlerts()).toBe(0);
      expect(prisma.marketingBudget.updateMany).not.toHaveBeenCalled();
    });
  });
});

describe('CampaignSplitsService (R9)', () => {
  let prisma: ReturnType<typeof prismaMock>;
  let service: CampaignSplitsService;

  beforeEach(() => {
    prisma = prismaMock();
    service = new CampaignSplitsService(prisma as any, { log: jest.fn() } as any);
    prisma.building.findMany.mockResolvedValue([{ id: 'b1', projectId: 'p1' }, { id: 'b2', projectId: 'p1' }]);
    prisma.t.campaignSplit.create.mockResolvedValue({ id: 's1' });
  });

  it("can't save shares above 100%", async () => {
    await expect(service.save('c1', { effectiveFrom: '2026-12-01', method: 'PERCENT', targets: [{ buildingId: 'b1', pct: 70 }, { buildingId: 'b2', pct: 40 }] }, 'u1'))
      .rejects.toThrow("Shares add up to 110%. They can't be more than 100%.");
  });

  it('saves a new version from a date and links the campaign to the projects it reaches', async () => {
    prisma.t.campaignSplit.findUnique.mockResolvedValue(null);
    const res = await service.save('c1', { effectiveFrom: '2026-12-15', method: 'PERCENT', targets: [{ buildingId: 'b1', pct: 60 }, { buildingId: 'b2', pct: 40 }] }, 'u1');
    expect(res).toEqual({ id: 's1', effectiveFrom: '2026-12-15', replaced: false, earlierSharingKeptFrom: null });
    expect(prisma.t.campaignTarget.createMany).toHaveBeenCalledWith({ data: [
      { projectId: null, buildingId: 'b1', unitId: null, pct: 60, fixedMonthly: null, splitId: 's1' },
      { projectId: null, buildingId: 'b2', unitId: null, pct: 40, fixedMonthly: null, splitId: 's1' },
    ] });
    expect(prisma.t.campaignProject.createMany).toHaveBeenCalledWith({ data: [{ campaignId: 'c1', projectId: 'p1' }], skipDuplicates: true });
  });

  it('replaces the version that starts on the same day instead of adding another', async () => {
    prisma.t.campaignSplit.findUnique.mockResolvedValue({ id: 'old', method: 'EVEN', targets: [] });
    prisma.t.campaignProject.findMany.mockResolvedValue([{ projectId: 'p1' }]);
    const res = await service.save('c1', { effectiveFrom: '2026-12-01', method: 'EVEN', targets: [{ buildingId: 'b1' }, { buildingId: 'b2' }] }, 'u1');
    expect(res.replaced).toBe(true);
    expect(prisma.t.campaignTarget.deleteMany).toHaveBeenCalledWith({ where: { splitId: 'old' } });
    expect(prisma.t.campaignSplit.create).not.toHaveBeenCalled();
    expect(prisma.t.campaignProject.createMany).not.toHaveBeenCalled();
  });

  it("keeps how earlier days were shared when the campaign's first split starts later (Ads review)", async () => {
    prisma.t.campaignSplit.count.mockResolvedValue(0);
    prisma.t.campaignSplit.findUnique.mockResolvedValue(null);
    prisma.t.campaignDay.findFirst.mockResolvedValue({ date: new Date('2026-12-01T00:00:00Z') });
    prisma.t.campaignSpend.findFirst.mockResolvedValue({ spentOn: new Date('2026-11-20T00:00:00Z') });
    prisma.t.campaignProject.findMany.mockResolvedValue([{ projectId: 'pA' }]);

    const res = await service.save('c1', { effectiveFrom: '2026-12-15', method: 'EVEN', targets: [{ buildingId: 'b1' }, { buildingId: 'b2' }] }, 'u1');

    expect(res.earlierSharingKeptFrom).toBe('2026-11-20');
    // First the sharing those days had (even across the linked project A), then the new split.
    expect(prisma.t.campaignSplit.create.mock.calls[0][0]).toEqual({ data: {
      campaignId: 'c1', effectiveFrom: new Date('2026-11-20T00:00:00Z'), method: 'EVEN', createdBy: 'u1',
      targets: { create: [{ projectId: 'pA' }] },
    } });
    expect(prisma.t.campaignSplit.create.mock.calls[1][0].data.effectiveFrom).toEqual(new Date('2026-12-15T00:00:00Z'));
  });

  it('adds no earlier version when nothing was spent before the first split', async () => {
    prisma.t.campaignSplit.count.mockResolvedValue(0);
    prisma.t.campaignSplit.findUnique.mockResolvedValue(null);
    prisma.t.campaignDay.findFirst.mockResolvedValue({ date: new Date('2026-12-15T00:00:00Z') });
    const res = await service.save('c1', { effectiveFrom: '2026-12-15', method: 'EVEN', targets: [{ buildingId: 'b1' }, { buildingId: 'b2' }] }, 'u1');
    expect(res.earlierSharingKeptFrom).toBeNull();
    expect(prisma.t.campaignSplit.create).toHaveBeenCalledTimes(1);
  });

  it('refuses a place that was archived or never existed', async () => {
    prisma.building.findMany.mockResolvedValue([{ id: 'b1', projectId: 'p1' }]);
    await expect(service.save('c1', { effectiveFrom: '2026-12-01', method: 'EVEN', targets: [{ buildingId: 'b1' }, { buildingId: 'gone' }] }, 'u1'))
      .rejects.toThrow('A project, building or unit in the split was not found');
  });
});

describe('monthly fees (R13)', () => {
  it('owes a fee for every month from the start through this month, stopping after the end month', () => {
    expect(feeMonths('2026-10', '2026-12', null)).toEqual(['2026-10', '2026-11', '2026-12']);
    expect(feeMonths('2026-11', '2027-02', '2026-12')).toEqual(['2026-11', '2026-12']);
    expect(feeMonths('2027-01', '2026-12', null)).toEqual([]);
    expect(feeMonths('2026-12', '2027-01', null)).toEqual(['2026-12', '2027-01']);
  });

  it('posts each month on the 1st with a key that makes a second run add nothing', async () => {
    jest.spyOn(central, 'centralToday').mockReturnValue('2026-12-09');
    const prisma = prismaMock();
    prisma.campaign.findMany.mockResolvedValue([{ id: 'c1', status: 'ACTIVE', monthlyFee: 1250, monthlyFeeFrom: null, startDate: new Date('2026-11-14'), endDate: null, createdBy: 'u1' }]);
    prisma.campaignSpend.createMany.mockResolvedValue({ count: 2 });
    const fees = new CampaignFeesService(prisma as any, { log: jest.fn() } as any);
    expect(await fees.postMonthlyFees()).toBe(2);
    const { data, skipDuplicates } = prisma.campaignSpend.createMany.mock.calls[0][0];
    expect(skipDuplicates).toBe(true);
    expect(data.map((d: any) => [central.dayOfDb(d.spentOn), d.externalRef, d.source, d.amount])).toEqual([
      ['2026-11-01', 'monthly-fee:2026-11', 'RECURRING', 1250],
      ['2026-12-01', 'monthly-fee:2026-12', 'RECURRING', 1250],
    ]);
    jest.restoreAllMocks();
  });
});
