import { UnitTimelineService } from './unit-timeline.service';

/**
 * The unit timeline reads ten sources. What matters is that each is read only for a viewer
 * who could read it through its own route, that the result is one newest-first list, and
 * that one broken source costs that source rather than the whole thread.
 */
function makePrisma() {
  const empty = jest.fn(async () => []);
  return {
    unit: { findFirst: jest.fn(async () => ({ id: 'u1' })) },
    lead: { findMany: jest.fn(async () => []) },
    siteVisit: { findMany: empty },
    dealEvent: { findMany: jest.fn(async () => []) },
    lease: { findMany: jest.fn(async () => []) },
    salePaymentReceipt: { findMany: jest.fn(async () => []) },
    leaseRentInvoice: { findMany: jest.fn(async () => []) },
    leaseObligationPayment: { findMany: jest.fn(async () => []) },
    commissionInstallment: { findMany: jest.fn(async () => []) },
    dailyLog: { findMany: jest.fn(async () => []) },
    unitComment: { findMany: jest.fn(async () => []) },
    updateBoardPost: { findMany: jest.fn(async () => []) },
    document: { findMany: jest.fn(async () => []) },
  } as any;
}

const ALL = [
  'lead:view', 'siteVisit:view', 'sales:view', 'lease:view', 'broker:view',
  'dailylog:view', 'comment:view', 'updateBoard:view', 'document:view',
];
const storage = { signedUrl: jest.fn(async (k: string) => `https://signed/${k}`) } as any;

describe('UnitTimelineService', () => {
  it('reads only what the viewer may see: no buyers or payments for site staff', async () => {
    const prisma = makePrisma();
    await new UnitTimelineService(prisma, storage).getTimeline('u1', {
      userId: 'x', role: 'CONSTRUCTION', permissions: ['dailylog:view', 'comment:view'],
    });
    expect(prisma.dailyLog.findMany).toHaveBeenCalled();
    expect(prisma.unitComment.findMany).toHaveBeenCalled();
    for (const m of ['lead', 'dealEvent', 'salePaymentReceipt', 'lease', 'leaseRentInvoice', 'commissionInstallment', 'document', 'updateBoardPost']) {
      expect(prisma[m].findMany).not.toHaveBeenCalled();
    }
  });

  it('applies the board\'s "Leadership Only" rule to Updates posts', async () => {
    const prisma = makePrisma();
    const svc = new UnitTimelineService(prisma, storage);
    await svc.getTimeline('u1', { userId: 'me', role: 'SALES', permissions: ['updateBoard:view'] });
    expect(prisma.updateBoardPost.findMany.mock.calls[0][0].where.OR).toEqual([
      { restricted: false }, { createdById: 'me' }, { assignments: { some: { userId: 'me' } } },
    ]);
    await svc.getTimeline('u1', { userId: 'boss', role: 'FOUNDER', permissions: ['updateBoard:view'] });
    expect(prisma.updateBoardPost.findMany.mock.calls[1][0].where).not.toHaveProperty('OR');
  });

  it('pays commission out only on the deal kinds the viewer can see', async () => {
    const prisma = makePrisma();
    await new UnitTimelineService(prisma, storage).getTimeline('u1', {
      userId: 'x', role: 'FINANCE', permissions: ['broker:view', 'lease:view'],
    });
    expect(prisma.commissionInstallment.findMany.mock.calls[0][0].where.OR).toEqual([
      { lease: { unitId: 'u1', deletedAt: null } },
    ]);
  });

  it('merges every source into one list, newest first, with a count per filter', async () => {
    const prisma = makePrisma();
    prisma.dealEvent.findMany.mockResolvedValue([{
      id: 'e1', kind: 'LOI_SIGNED', occurredAt: new Date('2026-02-03'), note: null, source: 'AUTO',
      recordedBy: { id: 'k', name: 'Kalyan' }, sale: { id: 's1', buyer: 'Coastal', salePrice: 410000 },
    }]);
    prisma.salePaymentReceipt.findMany.mockResolvedValue([{
      id: 'r1', amount: 82000, paidAt: new Date('2026-02-19'), method: 'WIRE', reference: 'FT1', notes: null,
      source: 'MANUAL', recordedBy: { id: 'k', name: 'Kalyan' }, salePayment: { label: 'Deposit' }, sale: { id: 's1', buyer: 'Coastal' },
    }]);
    prisma.dailyLog.findMany.mockResolvedValue([{
      id: 'd1', logDate: new Date('2026-01-20'), notes: 'Slab poured', source: 'MOBILE',
      author: { id: 'p', name: 'PM' }, stage: { label: 'Foundation' },
      photos: [{ id: 'ph1', storagePath: 'logs/a.jpg', caption: null }], _count: { replies: 2 },
    }]);
    const res = await new UnitTimelineService(prisma, storage).getTimeline('u1', { userId: 'x', role: 'FOUNDER', permissions: ALL });

    expect(res.entries.map((e) => e.title)).toEqual([
      '$82,000 received · Deposit',
      'LOI signed, $410,000',
      'Site update · Foundation',
    ]);
    expect(res.entries[0].detail).toBe('From Coastal · Wire · Ref FT1');
    expect(res.entries[2].extra).toMatchObject({ fromSite: true, replyCount: 2, photoCount: 1, photos: [{ url: 'https://signed/logs/a.jpg' }] });
    expect(res.counts).toMatchObject({ PAYMENTS: 1, DEAL: 1, SITE: 1, LEADS: 0 });
    expect(res.partial).toBe(false);
  });

  it('keeps the rest of the thread when one source fails, and says so', async () => {
    const prisma = makePrisma();
    prisma.document.findMany.mockRejectedValue(new Error('db down'));
    prisma.unitComment.findMany.mockResolvedValue([{
      id: 'c1', content: 'Signage approved', commentType: 'MARKETING', createdAt: new Date('2026-03-01'), user: { id: 'm', name: 'Mo' },
    }]);
    const res = await new UnitTimelineService(prisma, storage).getTimeline('u1', { userId: 'x', role: 'FOUNDER', permissions: ALL });
    expect(res.partial).toBe(true);
    expect(res.entries.map((e) => e.title)).toEqual(['Marketing note']);
  });

  it('shows a lease that has started, and not a draft or one starting later', async () => {
    const prisma = makePrisma();
    const lease = (id: string, status: string, start: string) => ({
      id, tenantName: id, tenantBrand: null, monthlyRent: 1800, status,
      leaseStart: new Date(start), leaseEnd: new Date('2030-01-01'), terminationDate: null, terminationReason: null, events: [],
    });
    prisma.lease.findMany.mockResolvedValue([
      lease('Running', 'ACTIVE', '2026-03-01'), lease('Drafted', 'DRAFT', '2026-03-01'), lease('Later', 'ACTIVE', '2099-01-01'),
    ]);
    const res = await new UnitTimelineService(prisma, storage).getTimeline('u1', { userId: 'x', role: 'FOUNDER', permissions: ['lease:view'] });
    expect(res.entries.map((e) => e.title)).toEqual(['Lease started · Running']);
    expect(res.entries[0].detail).toBe('$1,800/mo · until Jan 1, 2030');
  });
});
