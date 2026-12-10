import { Prisma } from '@prisma/client';
import { CampaignFeesService, feeMonths, feeWindow } from './campaign-fees.service';
import { centralToday, dbDate } from './central-time';

/** The month `n` months before `m` (YYYY-MM). */
function monthsBack(m: string, n: number): string {
  const d = new Date(`${m}-01T12:00:00Z`);
  d.setUTCMonth(d.getUTCMonth() - n);
  return d.toISOString().slice(0, 7);
}

const thisMonth = centralToday().slice(0, 7);

const mockPrisma: any = {
  campaign: { findMany: jest.fn(), findFirst: jest.fn() },
  campaignSpend: { createMany: jest.fn(), findMany: jest.fn(), deleteMany: jest.fn() },
  campaignMonth: { findMany: jest.fn(), findUnique: jest.fn(), upsert: jest.fn() },
  campaignDay: { findMany: jest.fn() },
  lead: { findMany: jest.fn() },
};
const mockAudit = { log: jest.fn() };

describe('feeWindow and feeMonths', () => {
  it('starts at "Fee starts", else the start date, else this month, and stops at the end month', () => {
    const d = (s: string) => dbDate(s);
    expect(feeWindow({ monthlyFeeFrom: d('2026-11-01'), startDate: d('2026-06-15'), endDate: null }, '2026-12-10'))
      .toEqual({ from: '2026-11', end: null });
    expect(feeWindow({ monthlyFeeFrom: null, startDate: d('2026-06-15'), endDate: d('2026-09-30') }, '2026-12-10'))
      .toEqual({ from: '2026-06', end: '2026-09' });
    expect(feeWindow({ monthlyFeeFrom: null, startDate: null, endDate: null }, '2026-12-10')).toEqual({ from: '2026-12', end: null });
  });

  it('lists each month owed once, up to today or the end month', () => {
    expect(feeMonths('2026-10', '2026-12', null)).toEqual(['2026-10', '2026-11', '2026-12']);
    expect(feeMonths('2026-10', '2026-12', '2026-11')).toEqual(['2026-10', '2026-11']);
    expect(feeMonths('2027-01', '2026-12', null)).toEqual([]);
  });
});

describe('CampaignFeesService', () => {
  let service: CampaignFeesService;

  beforeEach(() => {
    jest.clearAllMocks();
    service = new CampaignFeesService(mockPrisma, mockAudit as any);
    mockPrisma.campaignSpend.createMany.mockImplementation(({ data }: any) => Promise.resolve({ count: data.length }));
    mockPrisma.campaignSpend.deleteMany.mockResolvedValue({ count: 0 });
  });

  const campaign = (over: Record<string, unknown> = {}) => ({
    id: 'c1', status: 'ACTIVE', monthlyFee: new Prisma.Decimal('1500'), monthlyFeeFrom: dbDate(`${monthsBack(thisMonth, 2)}-01`),
    startDate: null, endDate: null, createdAt: new Date(), createdBy: 'u1', ...over,
  });

  it('posts one ledger entry per month owed, keyed so a rerun adds nothing twice', async () => {
    mockPrisma.campaign.findMany.mockResolvedValue([campaign()]);
    const added = await service.postMonthlyFees('c1');
    expect(added).toBe(3);
    const { data, skipDuplicates } = mockPrisma.campaignSpend.createMany.mock.calls[0][0];
    expect(skipDuplicates).toBe(true);
    expect(data.map((r: any) => r.externalRef)).toEqual(
      [2, 1, 0].map((n) => `monthly-fee:${monthsBack(thisMonth, n)}`),
    );
    expect(data.every((r: any) => r.source === 'RECURRING' && Number(r.amount) === 1500)).toBe(true);
  });

  it('posts nothing more for a completed campaign without an end date', async () => {
    mockPrisma.campaign.findMany.mockResolvedValue([campaign({ status: 'COMPLETED' })]);
    expect(await service.postMonthlyFees('c1')).toBe(0);
    expect(mockPrisma.campaignSpend.createMany).not.toHaveBeenCalled();
  });

  describe('syncMonthlyFees (Ads review, 10 Dec 2026)', () => {
    const posted = (m: string) => ({ id: `s-${m}`, externalRef: `monthly-fee:${m}`, amount: new Prisma.Decimal('1500') });

    it('takes back months before a corrected "Fee starts" and after the end, keeps the rest, and audits it', async () => {
      const start = monthsBack(thisMonth, 1);
      const end = start; // ended last month
      mockPrisma.campaign.findFirst.mockResolvedValue({
        monthlyFee: new Prisma.Decimal('1500'), monthlyFeeFrom: dbDate(`${start}-01`), startDate: null, endDate: dbDate(`${end}-28`),
      });
      mockPrisma.campaignSpend.findMany.mockResolvedValue([
        posted(monthsBack(thisMonth, 3)), posted(monthsBack(thisMonth, 2)), posted(start), posted(thisMonth),
      ]);
      mockPrisma.campaign.findMany.mockResolvedValue([]);

      const res = await service.syncMonthlyFees('c1', 'u1');

      expect(res.removed).toBe(3);
      expect(mockPrisma.campaignSpend.deleteMany).toHaveBeenCalledWith({
        where: { id: { in: [`s-${monthsBack(thisMonth, 3)}`, `s-${monthsBack(thisMonth, 2)}`, `s-${thisMonth}`] } },
      });
      expect(mockAudit.log.mock.calls[0][0]).toMatchObject({
        action: 'DELETE', entity: 'CampaignSpend', oldValues: { total: 4500 },
      });
    });

    it('takes nothing back when every posted month is inside the window', async () => {
      mockPrisma.campaign.findFirst.mockResolvedValue({
        monthlyFee: new Prisma.Decimal('1500'), monthlyFeeFrom: dbDate(`${monthsBack(thisMonth, 1)}-01`), startDate: null, endDate: null,
      });
      mockPrisma.campaignSpend.findMany.mockResolvedValue([posted(monthsBack(thisMonth, 1)), posted(thisMonth)]);
      mockPrisma.campaign.findMany.mockResolvedValue([]);
      expect((await service.syncMonthlyFees('c1', 'u1')).removed).toBe(0);
      expect(mockPrisma.campaignSpend.deleteMany).not.toHaveBeenCalled();
      expect(mockAudit.log).not.toHaveBeenCalled();
    });

    it('keeps fees already paid when the fee is switched off', async () => {
      mockPrisma.campaign.findFirst.mockResolvedValue({ monthlyFee: null, monthlyFeeFrom: null, startDate: null, endDate: null });
      mockPrisma.campaign.findMany.mockResolvedValue([]);
      expect(await service.syncMonthlyFees('c1', 'u1')).toEqual({ added: 0, removed: 0 });
      expect(mockPrisma.campaignSpend.findMany).not.toHaveBeenCalled();
    });
  });

  it('leaves spam and duplicate leads out of a month\'s tracker leads', async () => {
    mockPrisma.campaign.findFirst.mockResolvedValue({
      id: 'c1', cadence: 'MONTHLY', monthlyFee: new Prisma.Decimal('1500'), monthlyFeeFrom: null, startDate: null, createdAt: new Date(),
    });
    for (const m of ['campaignMonth', 'campaignDay']) mockPrisma[m].findMany.mockResolvedValue([]);
    mockPrisma.campaignSpend.findMany.mockResolvedValue([{ amount: new Prisma.Decimal('1500'), spentOn: dbDate(`${thisMonth}-01`) }]);
    const at = new Date();
    mockPrisma.lead.findMany.mockResolvedValue([
      { createdAt: at, quality: null }, { createdAt: at, quality: 'GOOD_FIT' }, { createdAt: at, quality: 'SPAM' }, { createdAt: at, quality: 'DUPLICATE' },
    ]);
    const res = await service.months('c1');
    expect(res.months[0]).toMatchObject({ month: thisMonth, spend: 1500, trackerLeads: 2, costPerLead: 750 });
  });

  it('refuses listing stats for a future month or negative counts', async () => {
    await expect(service.saveMonth('c1', '2999-01', { views: 1 }, 'u1')).rejects.toThrow("Months in the future can't be saved");
    await expect(service.saveMonth('c1', thisMonth, { views: -1 }, 'u1')).rejects.toThrow('whole number');
  });
});
