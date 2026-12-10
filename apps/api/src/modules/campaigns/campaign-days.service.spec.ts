import { BadRequestException, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { CampaignDaysService, isExpected } from './campaign-days.service';
import { addDays, centralToday, dbDate } from './central-time';

const mockPrisma: any = {
  campaign: { findMany: jest.fn(), findFirst: jest.fn() },
  campaignDay: { findMany: jest.fn(), findUnique: jest.fn(), create: jest.fn(), update: jest.fn(), delete: jest.fn() },
  lead: { findMany: jest.fn() },
  $transaction: jest.fn((cb: any) => cb(mockPrisma)),
};
const mockAudit = { log: jest.fn() };

const today = centralToday();
const yesterday = addDays(today, -1);

function stored(over: Partial<Record<string, unknown>> = {}) {
  return {
    id: 'd1', campaignId: 'c1', date: dbDate(yesterday), spend: new Prisma.Decimal('42.10'),
    impressions: 5820, reach: null, clicks: 96, platformLeads: 4, note: null, ...over,
  };
}

const mockAlloc = {
  context: jest.fn().mockResolvedValue({ names: new Map(), versions: new Map(), sharesFor: () => [{ place: null, share: 1 }] }),
};

describe('isExpected', () => {
  const d = (s: string) => new Date(`${s}T00:00:00.000Z`);
  const T = '2026-12-09';

  it('expects an active campaign from its start, up to today', () => {
    const c = { status: 'ACTIVE', startDate: d('2026-12-01'), endDate: null };
    expect(isExpected(c, '2026-11-30', T)).toBe(false);
    expect(isExpected(c, '2026-12-01', T)).toBe(true);
    expect(isExpected(c, T, T)).toBe(true);
    expect(isExpected(c, '2026-12-10', T)).toBe(false);
  });

  it('stops at an end date', () => {
    const c = { status: 'ACTIVE', startDate: null, endDate: d('2026-12-05') };
    expect(isExpected(c, '2026-12-05', T)).toBe(true);
    expect(isExpected(c, '2026-12-06', T)).toBe(false);
  });

  it('chases a paused or completed campaign only up to its end date', () => {
    expect(isExpected({ status: 'PAUSED', startDate: null, endDate: null }, '2026-12-01', T)).toBe(false);
    expect(isExpected({ status: 'COMPLETED', startDate: null, endDate: d('2026-12-03') }, '2026-12-02', T)).toBe(true);
    expect(isExpected({ status: 'COMPLETED', startDate: null, endDate: d('2026-12-03') }, '2026-12-04', T)).toBe(false);
  });

  it('stops chasing a paused campaign the day after it was paused, though its end date is later (Ads review)', () => {
    const c = { status: 'PAUSED', startDate: d('2026-12-01'), endDate: d('2026-12-31'), stoppedOn: d('2026-12-05') };
    expect(isExpected(c, '2026-12-05', T)).toBe(true);
    expect(isExpected(c, '2026-12-06', T)).toBe(false);
    expect(isExpected(c, '2026-12-09', T)).toBe(false);
    // No end date: the pause day is the last one.
    expect(isExpected({ ...c, endDate: null }, '2026-12-04', T)).toBe(true);
    expect(isExpected({ ...c, endDate: null }, '2026-12-06', T)).toBe(false);
    // Ended before it was marked completed: the end date wins.
    expect(isExpected({ status: 'COMPLETED', startDate: null, endDate: d('2026-12-03'), stoppedOn: d('2026-12-08') }, '2026-12-04', T)).toBe(false);
  });

  it('never expects a planned or deleted campaign', () => {
    expect(isExpected({ status: 'PLANNED', startDate: null, endDate: null }, '2026-12-01', T)).toBe(false);
    expect(isExpected({ status: 'ACTIVE', startDate: null, endDate: null, deletedAt: new Date() }, '2026-12-01', T)).toBe(false);
  });
});

describe('CampaignDaysService.save', () => {
  let service: CampaignDaysService;

  beforeEach(() => {
    jest.clearAllMocks();
    service = new CampaignDaysService(mockPrisma, mockAudit as any, mockAlloc as any);
    mockPrisma.campaign.findMany.mockResolvedValue([{ id: 'c1' }]);
    mockPrisma.campaignDay.findMany.mockResolvedValue([]);
    mockPrisma.campaignDay.create.mockImplementation(({ data }: any) => Promise.resolve({ id: 'new', ...data }));
    mockPrisma.campaignDay.update.mockImplementation(({ data }: any) => Promise.resolve({ id: 'd1', ...data }));
  });

  it('refuses a day in the future', async () => {
    await expect(service.save([{ campaignId: 'c1', date: addDays(today, 1), spend: 10 }], 'u1'))
      .rejects.toThrow("Days in the future can't be saved");
  });

  it('refuses negative spend and more than 2 decimals', async () => {
    await expect(service.save([{ campaignId: 'c1', date: yesterday, spend: -1 }], 'u1')).rejects.toThrow(BadRequestException);
    await expect(service.save([{ campaignId: 'c1', date: yesterday, spend: 1.005 }], 'u1')).rejects.toThrow('2 decimal');
  });

  it('refuses the same campaign and day twice in one save', async () => {
    await expect(service.save([
      { campaignId: 'c1', date: yesterday, spend: 1 },
      { campaignId: 'c1', date: yesterday, spend: 2 },
    ], 'u1')).rejects.toThrow('appear twice');
  });

  it('refuses an unknown or deleted campaign', async () => {
    mockPrisma.campaign.findMany.mockResolvedValue([]);
    await expect(service.save([{ campaignId: 'gone', date: yesterday, spend: 1 }], 'u1')).rejects.toThrow('not found');
  });

  it('creates a new day and audits it', async () => {
    const res = await service.save([{ campaignId: 'c1', date: yesterday, spend: 42.1, clicks: 96 }], 'u1');
    expect(res).toEqual({ created: 1, updated: 0, unchanged: 0 });
    const data = mockPrisma.campaignDay.create.mock.calls[0][0].data;
    expect(data.date).toEqual(dbDate(yesterday));
    expect(Number(data.spend)).toBe(42.1);
    expect(data.enteredBy).toBe('u1');
    expect(mockAudit.log.mock.calls[0][0]).toMatchObject({ action: 'CREATE', entity: 'CampaignDay', newValues: { spend: 42.1, clicks: 96 } });
  });

  it('updates the stored day instead of adding a second, with old and new values audited', async () => {
    mockPrisma.campaignDay.findMany.mockResolvedValue([stored()]);
    const res = await service.save([{ campaignId: 'c1', date: yesterday, spend: 50 }], 'u2');
    expect(res).toEqual({ created: 0, updated: 1, unchanged: 0 });
    expect(mockPrisma.campaignDay.create).not.toHaveBeenCalled();
    // Counts left out of the row keep their stored values.
    expect(mockPrisma.campaignDay.update.mock.calls[0][0].data).toMatchObject({ impressions: 5820, clicks: 96, enteredBy: 'u2' });
    expect(mockAudit.log.mock.calls[0][0]).toMatchObject({
      action: 'UPDATE', oldValues: { spend: 42.1 }, newValues: { spend: 50, clicks: 96 },
    });
  });

  it('writes nothing for a row identical to what is stored', async () => {
    mockPrisma.campaignDay.findMany.mockResolvedValue([stored()]);
    const res = await service.save([{ campaignId: 'c1', date: yesterday, spend: 42.1, impressions: 5820, clicks: 96 }], 'u1');
    expect(res).toEqual({ created: 0, updated: 0, unchanged: 1 });
    expect(mockPrisma.campaignDay.update).not.toHaveBeenCalled();
    expect(mockAudit.log).not.toHaveBeenCalled();
  });

  it('clears a count sent as null', async () => {
    mockPrisma.campaignDay.findMany.mockResolvedValue([stored()]);
    await service.save([{ campaignId: 'c1', date: yesterday, spend: 42.1, clicks: null }], 'u1');
    expect(mockPrisma.campaignDay.update.mock.calls[0][0].data.clicks).toBeNull();
  });

  it('keeps the stored spend when a row leaves it out, so a note-only edit cannot put back an old figure (Ads review)', async () => {
    mockPrisma.campaignDay.findMany.mockResolvedValue([stored({ spend: new Prisma.Decimal('42.10') })]);
    const res = await service.save([{ campaignId: 'c1', date: yesterday, note: 'Paused ad set B' }], 'u2');
    expect(res.updated).toBe(1);
    const data = mockPrisma.campaignDay.update.mock.calls[0][0].data;
    expect(Number(data.spend)).toBe(42.1);
    expect(data.note).toBe('Paused ad set B');
    expect(mockAudit.log.mock.calls[0][0]).toMatchObject({ oldValues: { spend: 42.1 }, newValues: { spend: 42.1, note: 'Paused ad set B' } });
  });

  it('needs spend for a day not entered yet', async () => {
    await expect(service.save([{ campaignId: 'c1', date: yesterday, clicks: 3 }], 'u1')).rejects.toThrow('Enter spend');
    expect(mockPrisma.campaignDay.create).not.toHaveBeenCalled();
  });

  it('refuses figures too large to be a day of ads', async () => {
    await expect(service.save([{ campaignId: 'c1', date: yesterday, spend: 10_000_000.01 }], 'u1')).rejects.toThrow('$10,000,000');
    await expect(service.save([{ campaignId: 'c1', date: yesterday, spend: 1, impressions: 3_000_000_000 }], 'u1')).rejects.toThrow('2,000,000,000');
  });

  it('marks an imported day edited by hand as manual, so a later import does not treat it as its own', async () => {
    mockPrisma.campaignDay.findMany.mockResolvedValue([stored({ source: 'CSV', importBatchId: 'b1' })]);
    await service.save([{ campaignId: 'c1', date: yesterday, spend: 45 }], 'u1');
    expect(mockPrisma.campaignDay.update.mock.calls[0][0].data).toMatchObject({ source: 'MANUAL', importBatchId: null });
  });

  it('saves "nothing ran" as $0', async () => {
    const res = await service.save([{ campaignId: 'c1', date: yesterday, spend: 0 }], 'u1');
    expect(res.created).toBe(1);
    expect(Number(mockPrisma.campaignDay.create.mock.calls[0][0].data.spend)).toBe(0);
  });
});

describe('CampaignDaysService reads', () => {
  let service: CampaignDaysService;
  beforeEach(() => {
    jest.clearAllMocks();
    service = new CampaignDaysService(mockPrisma, mockAudit as any, mockAlloc as any);
  });

  it('refuses a sheet longer than 31 days', async () => {
    await expect(service.sheet('2026-10-01', '2026-12-01')).rejects.toThrow('31 days');
  });

  it('lists running campaigns with their gaps, tracker leads and grey hints', async () => {
    mockPrisma.campaign.findMany.mockResolvedValue([
      { id: 'c1', name: 'RRC 902 A', channel: 'META', status: 'ACTIVE', startDate: null, endDate: null },
      { id: 'c2', name: 'Old flyer', channel: 'OTHER', status: 'PLANNED', startDate: null, endDate: null },
    ]);
    mockPrisma.campaignDay.findMany
      .mockResolvedValueOnce([]) // the range
      .mockResolvedValueOnce([{ campaignId: 'c1', spend: new Prisma.Decimal('25'), impressions: 100, clicks: 3, platformLeads: 1 }]);
    mockPrisma.lead.findMany.mockResolvedValue([
      // 15:00Z is 09:00 Central the same day.
      { createdAt: new Date(`${yesterday}T15:00:00Z`), campaignId: 'c1', tags: [{ campaignId: 'c1' }] },
    ]);
    const sheet = await service.sheet(yesterday, yesterday);
    expect(sheet.rows.map((r) => r.campaign.id)).toEqual(['c1']);
    expect(sheet.rows[0].days[yesterday]).toBeNull();
    expect(sheet.rows[0].expected[yesterday]).toBe(true);
    expect(sheet.rows[0].trackerLeads[yesterday]).toBe(1);
    // The same leads as the funnel: main campaign only, spam and duplicates out (Ads review).
    const where = mockPrisma.lead.findMany.mock.calls[0][0].where;
    expect(where.campaignId).toEqual({ in: ['c1'] });
    expect(where.tags).toBeUndefined();
    expect(where.OR).toEqual([{ quality: null }, { quality: { notIn: ['SPAM', 'DUPLICATE'] } }]);
    expect(sheet.rows[0].previous).toEqual({ spend: 25, impressions: 100, clicks: 3, platformLeads: 1 });
  });

  it('works out CTR, cost per click and cost per lead, with — for a zero divisor', async () => {
    mockPrisma.campaign.findFirst.mockResolvedValue({ id: 'c1', status: 'ACTIVE', startDate: null, endDate: null, deletedAt: null });
    mockPrisma.campaignDay.findMany.mockResolvedValue([
      { ...stored({ id: 'a', date: dbDate(yesterday), spend: new Prisma.Decimal('40'), impressions: 1000, clicks: 20 }), source: 'MANUAL', updatedAt: new Date(), enteredByUser: { id: 'u', name: 'U' } },
    ]);
    mockPrisma.lead.findMany.mockResolvedValue([{ createdAt: new Date(`${yesterday}T15:00:00Z`), campaignId: 'c1', tags: [] }]);
    const res = await service.campaignDaily('c1', 3);
    const y = res.rows.find((r) => r.date === yesterday)!;
    expect(y.ctr).toBeCloseTo(0.02);
    expect(y.cpc).toBe(2);
    expect(y.cpl).toBe(40);
    const t = res.rows.find((r) => r.date === today)!;
    expect(t.entered).toBe(false);
    expect(t.cpl).toBeNull();
    // Only the day before yesterday is missing: today's numbers aren't due until tomorrow.
    expect(t.expected).toBe(false);
    expect(res.missingDays).toBe(1);
    expect(res.totals.spend).toBe(40);
  });

  it('404s a missing day on delete', async () => {
    mockPrisma.campaignDay.findUnique.mockResolvedValue(null);
    await expect(service.remove('c1', yesterday, 'u1')).rejects.toThrow(NotFoundException);
  });

  it('lists only running campaigns with no row as missing', async () => {
    mockPrisma.campaign.findMany.mockResolvedValue([
      { id: 'c1', name: 'A', status: 'ACTIVE', startDate: null, endDate: null, days: [] },
      { id: 'c2', name: 'B', status: 'ACTIVE', startDate: null, endDate: null, days: [{ id: 'x' }] },
      { id: 'c3', name: 'C', status: 'PAUSED', startDate: null, endDate: null, days: [] },
    ]);
    await expect(service.missingFor(yesterday)).resolves.toEqual([{ id: 'c1', name: 'A' }]);
  });
});

describe('isExpected and monthly campaigns (phase 2)', () => {
  it('never expects daily numbers from a MONTHLY campaign', () => {
    expect(isExpected({ status: 'ACTIVE', cadence: 'MONTHLY', startDate: null, endDate: null }, '2026-12-08', '2026-12-08')).toBe(false);
    expect(isExpected({ status: 'ACTIVE', cadence: 'DAILY', startDate: null, endDate: null }, '2026-12-08', '2026-12-08')).toBe(true);
  });
});
