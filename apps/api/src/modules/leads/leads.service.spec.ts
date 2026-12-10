import { BadRequestException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { LeadsService } from './leads.service';

const mockPrisma: any = {
  lead: { findUnique: jest.fn(), findMany: jest.fn(), update: jest.fn(), updateMany: jest.fn(), create: jest.fn() },
  leadTag: { deleteMany: jest.fn(), createMany: jest.fn(), updateMany: jest.fn() },
  campaign: { count: jest.fn(), findFirst: jest.fn(), findUnique: jest.fn(), findMany: jest.fn() },
  broker: { findFirst: jest.fn() },
  building: { findFirst: jest.fn() },
  sale: { create: jest.fn() },
  // Interactive transactions get the same mock as the client; array form resolves each.
  $transaction: jest.fn((arg: any) => (typeof arg === 'function' ? arg(mockPrisma) : Promise.all(arg))),
  leadActivity: { create: jest.fn(), findMany: jest.fn(), groupBy: jest.fn(), findUnique: jest.fn(), update: jest.fn() },
  leadComment: { create: jest.fn(), findMany: jest.fn(), findUnique: jest.fn(), update: jest.fn(), delete: jest.fn() },
  user: { findMany: jest.fn() },
  unit: { findUnique: jest.fn(), findFirst: jest.fn(), updateMany: jest.fn() },
  leadUnitInterest: { upsert: jest.fn(), delete: jest.fn(), findMany: jest.fn(), findUnique: jest.fn() },
};

const mockNotifications: any = {
  notifyLeadCommentMention: jest.fn(),
};

const mockLeases: any = { create: jest.fn() };
const mockDealEvents: any = { recordSaleChange: jest.fn() };
const mockAccess: any = { listProjectScope: jest.fn(async () => undefined) };

function makeService() {
  // ProjectAccessService stub: no scoping in unit tests (undefined = unrestricted).
  return new LeadsService(
    mockPrisma as any,
    mockAccess as any,
    mockNotifications as any,
    mockLeases as any,
    mockDealEvents as any,
  );
}

describe('LeadsService — multi-unit interest / waitlist', () => {
  let service: LeadsService;

  beforeEach(() => {
    jest.clearAllMocks();
    service = makeService();
  });

  describe('addInterest', () => {
    it('requires a unitId', async () => {
      await expect(service.addInterest('l1', '')).rejects.toBeInstanceOf(BadRequestException);
    });

    it('throws NotFound when the lead is missing', async () => {
      mockPrisma.lead.findUnique.mockResolvedValue(null);
      mockPrisma.unit.findUnique.mockResolvedValue({ id: 'u1' });
      await expect(service.addInterest('l1', 'u1')).rejects.toBeInstanceOf(NotFoundException);
    });

    it('throws NotFound when the unit is missing', async () => {
      mockPrisma.lead.findUnique.mockResolvedValue({ id: 'l1' });
      mockPrisma.unit.findUnique.mockResolvedValue(null);
      await expect(service.addInterest('l1', 'u1')).rejects.toBeInstanceOf(NotFoundException);
    });

    it('upserts the interest (idempotent on lead+unit)', async () => {
      mockPrisma.lead.findUnique.mockResolvedValue({ id: 'l1' });
      mockPrisma.unit.findUnique.mockResolvedValue({ id: 'u1' });
      mockPrisma.leadUnitInterest.upsert.mockResolvedValue({ id: 'i1', leadId: 'l1', unitId: 'u1' });
      await service.addInterest('l1', 'u1', 'wants ground floor');
      expect(mockPrisma.leadUnitInterest.upsert).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { leadId_unitId: { leadId: 'l1', unitId: 'u1' } },
          create: expect.objectContaining({ leadId: 'l1', unitId: 'u1', note: 'wants ground floor' }),
        }),
      );
    });
  });

  describe('unitWaitlist', () => {
    it('requires a unitId', async () => {
      await expect(service.unitWaitlist('')).rejects.toBeInstanceOf(BadRequestException);
    });

    it('returns interested leads in waitlist order with positions', async () => {
      mockPrisma.leadUnitInterest.findMany.mockResolvedValue([
        { id: 'i1', note: null, createdAt: new Date('2026-05-01'), lead: { id: 'l1', name: 'Early Bird' } },
        { id: 'i2', note: 'backup', createdAt: new Date('2026-05-10'), lead: { id: 'l2', name: 'Later' } },
      ]);
      const res = await service.unitWaitlist('u1');
      expect(res).toHaveLength(2);
      expect(res[0]).toMatchObject({ position: 1, lead: { name: 'Early Bird' } });
      expect(res[1]).toMatchObject({ position: 2, note: 'backup' });
      expect(mockPrisma.leadUnitInterest.findMany).toHaveBeenCalledWith(
        expect.objectContaining({ where: { unitId: 'u1', unit: { deletedAt: null } }, orderBy: { createdAt: 'asc' } }),
      );
    });
  });

  describe('removeInterest', () => {
    it('deletes by join-row id when it exists', async () => {
      mockPrisma.leadUnitInterest.findUnique.mockResolvedValue({ id: 'i1' });
      mockPrisma.leadUnitInterest.delete.mockResolvedValue({ id: 'i1' });
      await service.removeInterest('i1');
      expect(mockPrisma.leadUnitInterest.delete).toHaveBeenCalledWith({ where: { id: 'i1' } });
    });

    it('throws NotFound when the interest does not exist', async () => {
      mockPrisma.leadUnitInterest.findUnique.mockResolvedValue(null);
      await expect(service.removeInterest('nope')).rejects.toBeInstanceOf(NotFoundException);
      expect(mockPrisma.leadUnitInterest.delete).not.toHaveBeenCalled();
    });
  });
});


// ---------------------------------------------------------------------------
// findAll filters.
//
// These exist because `source` was a PHANTOM filter: the web hook's param type accepted
// it, the controller never forwarded it, and the service never read it — so filtering by
// source silently returned EVERY lead. A filter that quietly widens its result set is
// worse than a missing one, because the UI looks like it worked. The last test in this
// block is the general guard against that shape of bug recurring on any filter.
// ---------------------------------------------------------------------------
describe('LeadsService.findAll — filters', () => {
  let service: LeadsService;

  beforeEach(() => {
    jest.clearAllMocks();
    service = makeService();
    mockPrisma.lead.findMany.mockResolvedValue([]);
  });

  const whereOf = () => mockPrisma.lead.findMany.mock.calls[0][0].where;

  it('narrows by source — the main one or any source tag', async () => {
    await service.findAll({ source: 'LOOPNET' });
    expect(whereOf().AND).toEqual([
      { OR: [{ source: 'LOOPNET' }, { tags: { some: { source: 'LOOPNET' } } }] },
    ]);
  });

  it('rejects an unknown source instead of returning everything', async () => {
    await expect(service.findAll({ source: 'NOT_A_SOURCE' }))
      .rejects.toBeInstanceOf(BadRequestException);
    expect(mockPrisma.lead.findMany).not.toHaveBeenCalled();
  });

  it('narrows by via', async () => {
    await service.findAll({ via: 'FAVORITED' });
    expect(whereOf().via).toBe('FAVORITED');
  });

  it('treats followUpBefore as an inclusive upper bound and excludes undated leads', async () => {
    await service.findAll({ followUpBefore: '2026-09-30' });
    expect(whereOf().followUpDate).toEqual({ not: null, lte: new Date('2026-09-30') });
  });

  it('rejects an unparseable followUpBefore', async () => {
    await expect(service.findAll({ followUpBefore: 'soon' }))
      .rejects.toBeInstanceOf(BadRequestException);
  });

  it('applies campaignId — the main campaign or any campaign tag', async () => {
    await service.findAll({ campaignId: 'c1' });
    expect(whereOf().AND).toEqual([
      { OR: [{ campaignId: 'c1' }, { tags: { some: { campaignId: 'c1' } } }] },
    ]);
  });

  it('keeps search and the tag filters apart, so neither widens the other', async () => {
    await service.findAll({ campaignId: 'c1', search: 'ann' });
    const where = whereOf();
    expect(where.OR).toHaveLength(3);
    expect(where.AND).toHaveLength(1);
  });

  it('adds no narrowing key when a filter is absent', async () => {
    await service.findAll({});
    const where = whereOf();
    for (const key of ['source', 'via', 'followUpDate', 'campaignId', 'status', 'brokerId', 'AND']) {
      expect(where[key]).toBeUndefined();
    }
  });
});


// ---------------------------------------------------------------------------
// Call tracking.
//
// Built on LeadActivity rather than a new table — it already records type/note/author,
// and a second store for calls would immediately disagree with the timeline. The one
// thing it lacked was WHEN IT HAPPENED as distinct from when it was typed.
// ---------------------------------------------------------------------------
describe('LeadsService — activities and call history', () => {
  let service: LeadsService;

  beforeEach(() => {
    jest.clearAllMocks();
    service = makeService();
    mockPrisma.lead.findUnique.mockResolvedValue({ id: 'l1', name: 'Rahul' });
    mockPrisma.lead.update.mockResolvedValue({});
    mockPrisma.leadActivity.create.mockResolvedValue({ id: 'a1' });
  });

  describe('addActivity — back-dating', () => {
    it('omits occurredAt entirely when none is given, so the column default applies', async () => {
      await service.addActivity('l1', 'u1', 'CALL' as any, 'rang them');
      const { data } = mockPrisma.leadActivity.create.mock.calls[0][0];
      expect(data).not.toHaveProperty('occurredAt');
    });

    it('records a call against the day it actually happened', async () => {
      await service.addActivity('l1', 'u1', 'CALL' as any, 'rang them', '2026-09-15T12:00:00.000Z');
      const { data } = mockPrisma.leadActivity.create.mock.calls[0][0];
      expect(data.occurredAt).toEqual(new Date('2026-09-15T12:00:00.000Z'));
    });

    it('refuses a future date — a call cannot have happened tomorrow', async () => {
      const tomorrow = new Date(Date.now() + 86_400_000).toISOString();
      await expect(service.addActivity('l1', 'u1', 'CALL' as any, 'x', tomorrow))
        .rejects.toBeInstanceOf(BadRequestException);
      expect(mockPrisma.leadActivity.create).not.toHaveBeenCalled();
    });

    it('rejects an unparseable date rather than storing Invalid Date', async () => {
      await expect(service.addActivity('l1', 'u1', 'CALL' as any, 'x', 'last tuesday'))
        .rejects.toBeInstanceOf(BadRequestException);
    });
  });

  describe('updateActivity', () => {
    beforeEach(() => {
      mockPrisma.leadActivity.findUnique.mockResolvedValue({ id: 'a1', leadId: 'l1', createdBy: 'u1' });
      mockPrisma.leadActivity.update.mockResolvedValue({ id: 'a1' });
    });

    it('lets the author correct the type, note and date', async () => {
      await service.updateActivity('l1', 'a1', 'u1', {
        type: 'EMAIL' as any, note: '  sent brochure  ', occurredAt: '2026-09-15T12:00:00.000Z',
      });
      const { where, data } = mockPrisma.leadActivity.update.mock.calls[0][0];
      expect(where).toEqual({ id: 'a1' });
      expect(data).toEqual({
        type: 'EMAIL', note: 'sent brochure', occurredAt: new Date('2026-09-15T12:00:00.000Z'),
      });
    });

    it('only writes the fields that were sent', async () => {
      await service.updateActivity('l1', 'a1', 'u1', { note: 'fixed typo' });
      const { data } = mockPrisma.leadActivity.update.mock.calls[0][0];
      expect(data).toEqual({ note: 'fixed typo' });
    });

    it('does not bump the lead — fixing a note is not contact, and must not hide a stale lead', async () => {
      await service.updateActivity('l1', 'a1', 'u1', { note: 'fixed typo' });
      expect(mockPrisma.lead.update).not.toHaveBeenCalled();
    });

    it("refuses to edit someone else's activity", async () => {
      await expect(service.updateActivity('l1', 'a1', 'someone-else', { note: 'x' }))
        .rejects.toBeInstanceOf(ForbiddenException);
      expect(mockPrisma.leadActivity.update).not.toHaveBeenCalled();
    });

    it('404s an activity that belongs to a different lead than the URL', async () => {
      await expect(service.updateActivity('other-lead', 'a1', 'u1', { note: 'x' }))
        .rejects.toBeInstanceOf(NotFoundException);
      expect(mockPrisma.leadActivity.update).not.toHaveBeenCalled();
    });

    it('404s a missing activity', async () => {
      mockPrisma.leadActivity.findUnique.mockResolvedValue(null);
      await expect(service.updateActivity('l1', 'nope', 'u1', { note: 'x' }))
        .rejects.toBeInstanceOf(NotFoundException);
    });

    it('rejects a whitespace-only note', async () => {
      await expect(service.updateActivity('l1', 'a1', 'u1', { note: '   ' }))
        .rejects.toBeInstanceOf(BadRequestException);
    });

    it('applies the same no-future-dates rule as logging', async () => {
      const tomorrow = new Date(Date.now() + 86_400_000).toISOString();
      await expect(service.updateActivity('l1', 'a1', 'u1', { occurredAt: tomorrow }))
        .rejects.toBeInstanceOf(BadRequestException);
      expect(mockPrisma.leadActivity.update).not.toHaveBeenCalled();
    });
  });

  describe('getActivities', () => {
    it('orders by when it HAPPENED, so a back-dated call sorts into the past', async () => {
      mockPrisma.leadActivity.findMany.mockResolvedValue([]);
      await service.getActivities('l1');
      const { orderBy } = mockPrisma.leadActivity.findMany.mock.calls[0][0];
      expect(orderBy[0]).toEqual({ occurredAt: 'desc' });
    });
  });

  describe('getCalls', () => {
    const act = (type: string, occurredAt: string, note = 'n') => ({
      id: `${type}-${occurredAt}`, type, note,
      occurredAt: new Date(occurredAt), createdByUser: { name: 'Priya' },
    });

    it('counts only calls, but dates every activity for the calendar', async () => {
      mockPrisma.leadActivity.findMany.mockResolvedValue([
        act('CALL', '2026-09-18T12:00:00Z', 'asked for the floor plan'),
        act('EMAIL', '2026-09-18T13:00:00Z'),
        act('CALL', '2026-09-12T12:00:00Z'),
      ]);
      const res = await service.getCalls('l1');
      expect(res.callCount).toBe(2);
      // toMatchObject, not toEqual: byDate also carries `items` for the calendar hover,
      // and pinning the exact shape here made adding that a test failure rather than a
      // decision.
      expect(res.byDate['2026-09-18']).toMatchObject({ calls: 1, total: 2 });
      expect(res.byDate['2026-09-12']).toMatchObject({ calls: 1, total: 1 });
    });

    it('carries each day\u2019s type and note, so hovering a date says WHAT happened', async () => {
      mockPrisma.leadActivity.findMany.mockResolvedValue([
        act('CALL', '2026-09-18T12:00:00Z', 'asked for the floor plan'),
        act('EMAIL', '2026-09-18T13:00:00Z', 'sent the brochure'),
      ]);
      const res = await service.getCalls('l1');
      expect(res.byDate['2026-09-18'].items).toEqual([
        { type: 'CALL', note: 'asked for the floor plan', by: 'Priya' },
        { type: 'EMAIL', note: 'sent the brochure', by: 'Priya' },
      ]);
    });

    it('returns the most recent call with its note', async () => {
      mockPrisma.leadActivity.findMany.mockResolvedValue([
        act('CALL', '2026-09-18T12:00:00Z', 'asked for the floor plan'),
        act('CALL', '2026-09-12T12:00:00Z', 'older'),
      ]);
      const res = await service.getCalls('l1');
      expect(res.lastCall?.note).toBe('asked for the floor plan');
      expect(res.lastCall?.by).toBe('Priya');
    });

    it('reports no calls rather than throwing when there are none', async () => {
      mockPrisma.leadActivity.findMany.mockResolvedValue([act('NOTE', '2026-09-18T12:00:00Z')]);
      const res = await service.getCalls('l1');
      expect(res.callCount).toBe(0);
      expect(res.lastCall).toBeNull();
    });
  });

  describe('withCallSummary (via findAll)', () => {
    it('uses two aggregate queries, not one per lead', async () => {
      mockPrisma.lead.findMany.mockResolvedValue([{ id: 'l1' }, { id: 'l2' }, { id: 'l3' }]);
      mockPrisma.leadActivity.groupBy.mockResolvedValue([{ leadId: 'l1', _count: { _all: 4 } }]);
      mockPrisma.leadActivity.findMany.mockResolvedValue([
        { leadId: 'l1', occurredAt: new Date('2026-09-18T12:00:00Z'), note: 'latest' },
      ]);
      const res: any[] = await service.findAll({});
      expect(mockPrisma.leadActivity.groupBy).toHaveBeenCalledTimes(1);
      expect(mockPrisma.leadActivity.findMany).toHaveBeenCalledTimes(1);
      expect(res.find((l) => l.id === 'l1').callCount).toBe(4);
      expect(res.find((l) => l.id === 'l1').lastCall.note).toBe('latest');
    });

    it('reports zero for leads that were never called, not undefined', async () => {
      mockPrisma.lead.findMany.mockResolvedValue([{ id: 'l2' }]);
      mockPrisma.leadActivity.groupBy.mockResolvedValue([]);
      mockPrisma.leadActivity.findMany.mockResolvedValue([]);
      const res: any[] = await service.findAll({});
      expect(res[0].callCount).toBe(0);
      expect(res[0].lastCall).toBeNull();
    });

    it('skips the aggregate queries entirely on an empty list', async () => {
      mockPrisma.lead.findMany.mockResolvedValue([]);
      await service.findAll({});
      expect(mockPrisma.leadActivity.groupBy).not.toHaveBeenCalled();
    });

    it('takes the latest call per lead via a distinct read', async () => {
      mockPrisma.lead.findMany.mockResolvedValue([{ id: 'l1' }]);
      mockPrisma.leadActivity.groupBy.mockResolvedValue([{ leadId: 'l1', _count: { _all: 2 } }]);
      mockPrisma.leadActivity.findMany.mockResolvedValue([]);
      await service.findAll({});
      const args = mockPrisma.leadActivity.findMany.mock.calls[0][0];
      // leadId must lead the ordering or Postgres cannot use DISTINCT ON.
      expect(args.distinct).toEqual(['leadId']);
      expect(args.orderBy[0]).toEqual({ leadId: 'asc' });
      expect(args.orderBy[1]).toEqual({ occurredAt: 'desc' });
    });
  });
});


// ---------------------------------------------------------------------------
// Lead discussion thread (R14).
//
// Conversation ABOUT a lead, separate from the activity log which records what was DONE
// to it. Mentions reuse the shared resolveMentions() parser — these assert the wiring,
// not the parsing (mentions.spec.ts already covers that).
// ---------------------------------------------------------------------------
describe('LeadsService — discussion thread', () => {
  let service: LeadsService;

  const ROSTER = [
    { id: 'u-sarah', name: 'Sarah Chen', email: 'sarah@prime.dev' },
    { id: 'u-raj', name: 'Raj Patel', email: 'raj@prime.dev' },
    { id: 'author', name: 'Priya', email: 'priya@prime.dev' },
  ];

  beforeEach(() => {
    jest.clearAllMocks();
    service = makeService();
    mockPrisma.lead.findUnique.mockResolvedValue({ id: 'l1', name: 'Rahul' });
    mockPrisma.leadComment.create.mockResolvedValue({ id: 'c1' });
    mockPrisma.user.findMany.mockResolvedValue(ROSTER);
  });

  describe('addComment', () => {
    it('rejects an empty body', async () => {
      await expect(service.addComment('l1', 'author', '   '))
        .rejects.toBeInstanceOf(BadRequestException);
      expect(mockPrisma.leadComment.create).not.toHaveBeenCalled();
    });

    it('trims before storing', async () => {
      await service.addComment('l1', 'author', '  needs a callback  ');
      expect(mockPrisma.leadComment.create.mock.calls[0][0].data.content).toBe('needs a callback');
    });

    it('notifies everyone named in the body', async () => {
      await service.addComment('l1', 'author', '@Sarah Chen and @Raj Patel can one of you call?');
      expect(mockNotifications.notifyLeadCommentMention).toHaveBeenCalledWith(
        expect.objectContaining({ mentionedUserIds: ['u-sarah', 'u-raj'], leadName: 'Rahul' }));
    });

    it('stays silent when nobody is mentioned', async () => {
      await service.addComment('l1', 'author', 'no mentions here');
      expect(mockNotifications.notifyLeadCommentMention).not.toHaveBeenCalled();
    });

    it('still posts when the notification blows up — the comment is the user’s work', async () => {
      mockNotifications.notifyLeadCommentMention.mockRejectedValueOnce(new Error('smtp down'));
      await expect(service.addComment('l1', 'author', '@Sarah Chen look')).resolves.toBeDefined();
      expect(mockPrisma.leadComment.create).toHaveBeenCalled();
    });

    it('offers only active users as mention candidates', async () => {
      await service.addComment('l1', 'author', '@Sarah Chen');
      expect(mockPrisma.user.findMany).toHaveBeenCalledWith(
        expect.objectContaining({ where: { isActive: true } }));
    });
  });

  describe('updateComment / deleteComment — author only', () => {
    beforeEach(() => {
      mockPrisma.leadComment.findUnique.mockResolvedValue({ id: 'c1', authorId: 'author' });
      mockPrisma.leadComment.update.mockResolvedValue({ id: 'c1' });
      mockPrisma.leadComment.delete.mockResolvedValue({ id: 'c1' });
    });

    it('lets the author edit, and stamps editedAt', async () => {
      await service.updateComment('c1', 'author', 'revised');
      const { data } = mockPrisma.leadComment.update.mock.calls[0][0];
      expect(data.content).toBe('revised');
      expect(data.editedAt).toBeInstanceOf(Date);
    });

    it('refuses to let someone else rewrite your words', async () => {
      await expect(service.updateComment('c1', 'someone-else', 'sneaky'))
        .rejects.toBeInstanceOf(ForbiddenException);
      expect(mockPrisma.leadComment.update).not.toHaveBeenCalled();
    });

    it('refuses to let someone else delete your words', async () => {
      await expect(service.deleteComment('c1', 'someone-else'))
        .rejects.toBeInstanceOf(ForbiddenException);
      expect(mockPrisma.leadComment.delete).not.toHaveBeenCalled();
    });

    it('404s on a missing comment rather than silently succeeding', async () => {
      mockPrisma.leadComment.findUnique.mockResolvedValue(null);
      await expect(service.deleteComment('nope', 'author')).rejects.toBeInstanceOf(NotFoundException);
    });

    it('rejects editing to an empty body', async () => {
      await expect(service.updateComment('c1', 'author', '  '))
        .rejects.toBeInstanceOf(BadRequestException);
    });
  });

  describe('getComments', () => {
    it('reads oldest first — a conversation is read top to bottom', async () => {
      mockPrisma.leadComment.findMany.mockResolvedValue([]);
      await service.getComments('l1');
      expect(mockPrisma.leadComment.findMany.mock.calls[0][0].orderBy).toEqual({ createdAt: 'asc' });
    });
  });
});


// ---------------------------------------------------------------------------
// Campaign and source tags (December plan, phase 2).
//
// A lead carries several campaigns and sources; the main one of each is mirrored into
// Lead.campaignId / Lead.source, which every older report reads. These tests hold that
// mirror in place, because the moment the two disagree a lead is counted under one
// campaign on the Leads page and another on Campaigns.
// ---------------------------------------------------------------------------
describe('LeadsService — campaign and source tags', () => {
  let service: LeadsService;

  const tag = (over: any) => ({ id: `t-${over.campaignId ?? over.source}`, campaignId: null, source: null, isPrimary: false, ...over });
  const leadWith = (over: any = {}) => ({
    id: 'l1', projectId: 'p1', status: 'NEW', name: 'Ann', email: 'ann@x.test', phone: '555',
    campaignId: 'c1', source: 'WEBSITE', brokerId: null, unitId: null, buildingId: null,
    tags: [
      tag({ kind: 'CAMPAIGN', campaignId: 'c1', isPrimary: true }),
      tag({ kind: 'CAMPAIGN', campaignId: 'c3' }),
      tag({ kind: 'SOURCE', source: 'WEBSITE', isPrimary: true }),
    ],
    ...over,
  });

  beforeEach(() => {
    jest.clearAllMocks();
    mockAccess.listProjectScope.mockResolvedValue(undefined);
    mockPrisma.$transaction.mockImplementation((arg: any) => (typeof arg === 'function' ? arg(mockPrisma) : Promise.all(arg)));
    service = makeService();
    mockPrisma.lead.findUnique.mockResolvedValue(leadWith());
    mockPrisma.lead.update.mockImplementation(async (a: any) => ({ ...leadWith(), ...a.data }));
    mockPrisma.campaign.count.mockImplementation(async (a: any) => a.where.id.in.length);
    // Each campaign's channel: a lead's main campaign sets its main source (10 Dec 2026).
    mockPrisma.campaign.findUnique.mockImplementation(async (a: any) => (CHANNEL[a.where.id] ? { channel: CHANNEL[a.where.id], channelOther: null } : null));
    mockPrisma.campaign.findMany.mockImplementation(async (a: any) => a.where.id.in
      .filter((id: string) => CHANNEL[id]).map((id: string) => ({ id, channel: CHANNEL[id], channelOther: null })));
    mockPrisma.campaign.findFirst.mockImplementation(async (a: any) => (CHANNEL[a.where?.id] ? { id: a.where.id, channel: CHANNEL[a.where.id], channelOther: a.where.id === 'c-other' ? 'Radio' : null } : null));
  });

  const CHANNEL: Record<string, string> = { c1: 'WEBSITE', c2: 'META', c3: 'SIGNAGE', 'c-other': 'OTHER' };

  describe('reading', () => {
    it('lists the main campaign and source for a lead that has no tag rows yet', async () => {
      mockPrisma.lead.findUnique.mockResolvedValue(leadWith({ tags: [], campaign: { id: 'c1', name: 'Loopnet', channel: 'OTHER' } }));
      const lead: any = await service.findById('l1');
      expect(lead.tags).toEqual([
        expect.objectContaining({ kind: 'SOURCE', source: 'WEBSITE', isPrimary: true }),
        expect.objectContaining({ kind: 'CAMPAIGN', campaignId: 'c1', isPrimary: true, campaign: expect.objectContaining({ name: 'Loopnet' }) }),
      ]);
    });

    it("takes the lead's own columns as the main tags, whatever the rows say", async () => {
      mockPrisma.lead.findUnique.mockResolvedValue(leadWith({
        campaignId: 'c3',
        tags: [tag({ kind: 'CAMPAIGN', campaignId: 'c1', isPrimary: true }), tag({ kind: 'CAMPAIGN', campaignId: 'c3' })],
      }));
      const lead: any = await service.findById('l1');
      const main = lead.tags.filter((t: any) => t.kind === 'CAMPAIGN' && t.isPrimary).map((t: any) => t.campaignId);
      expect(main).toEqual(['c3']);
    });
  });

  describe('setTags', () => {
    it('replaces the set and mirrors the main ones onto the lead', async () => {
      await service.setTags('l1', {
        campaignIds: ['c2', 'c1'], primaryCampaignId: 'c2', sources: ['WEBSITE', 'REFERRAL'],
      }, 'u1');

      // c3 is gone, c2 and REFERRAL are new; c1 and WEBSITE stay. The main campaign c2 runs
      // on Meta, so Meta becomes the main source without being picked.
      expect(mockPrisma.leadTag.deleteMany).toHaveBeenCalledWith({ where: { id: { in: ['t-c3'] } } });
      expect(mockPrisma.leadTag.createMany.mock.calls[0][0].data).toEqual([
        expect.objectContaining({ kind: 'CAMPAIGN', campaignId: 'c2', createdBy: 'u1' }),
        expect.objectContaining({ kind: 'SOURCE', source: 'META', createdBy: 'u1' }),
        expect.objectContaining({ kind: 'SOURCE', source: 'REFERRAL', createdBy: 'u1' }),
      ]);
      expect(mockPrisma.lead.update).toHaveBeenCalledWith({
        where: { id: 'l1' }, data: { campaignId: 'c2', source: 'META', sourceOther: null },
      });
    });

    it('only checks campaigns the lead did not already have', async () => {
      await service.setTags('l1', { campaignIds: ['c1', 'c2'], sources: ['WEBSITE'] });
      expect(mockPrisma.campaign.count).toHaveBeenCalledWith({ where: { id: { in: ['c2'] }, deletedAt: null } });
    });

    it('lets a campaign archived after tagging stay on the lead', async () => {
      await service.setTags('l1', { campaignIds: ['c1'], sources: ['WEBSITE', 'SIGNAGE'] });
      expect(mockPrisma.campaign.count).not.toHaveBeenCalled();
    });

    it('refuses a new campaign that is deleted', async () => {
      mockPrisma.campaign.count.mockResolvedValue(0);
      await expect(service.setTags('l1', { campaignIds: ['gone'], sources: ['WEBSITE'] }))
        .rejects.toBeInstanceOf(BadRequestException);
      expect(mockPrisma.lead.update).not.toHaveBeenCalled();
    });

    it('refuses a main campaign that is not in the list', async () => {
      await expect(service.setTags('l1', { campaignIds: ['c1'], primaryCampaignId: 'c9', sources: ['WEBSITE'] }))
        .rejects.toBeInstanceOf(BadRequestException);
    });

    it('takes the first in the list as main when none is named', async () => {
      await service.setTags('l1', { campaignIds: ['c3', 'c1'], sources: ['REFERRAL', 'WEBSITE'] });
      expect(mockPrisma.lead.update).toHaveBeenCalledWith({
        where: { id: 'l1' }, data: { campaignId: 'c3', source: 'SIGNAGE', sourceOther: null },
      });
    });

    it('clears the main campaign when the last campaign tag goes', async () => {
      await service.setTags('l1', { campaignIds: [], sources: ['WEBSITE'] });
      expect(mockPrisma.lead.update).toHaveBeenCalledWith({
        where: { id: 'l1' }, data: { campaignId: null, source: 'WEBSITE', sourceOther: null },
      });
    });

    it("takes a campaign's typed channel name as the lead's source name", async () => {
      mockPrisma.campaign.findUnique.mockResolvedValue({ channel: 'OTHER', channelOther: 'Radio' });
      await service.setTags('l1', { campaignIds: ['c1'], sources: ['WEBSITE'] });
      expect(mockPrisma.lead.update.mock.calls[0][0].data).toEqual({ campaignId: 'c1', source: 'OTHER', sourceOther: 'Radio' });
    });

    it('reads the old "Email campaign" source as Email', async () => {
      await service.setTags('l1', { campaignIds: [], sources: ['EMAIL_CAMPAIGN' as any] });
      expect(mockPrisma.lead.update.mock.calls[0][0].data.source).toBe('EMAIL');
    });
  });

  describe('update — the form edits the MAIN campaign', () => {
    it('swaps the main campaign and keeps the other tags', async () => {
      await service.update('l1', { campaignId: 'c2' }, 'u1');
      const mirror = mockPrisma.lead.update.mock.calls.find((c: any) => 'campaignId' in c[0].data);
      expect(mirror[0].data).toEqual({ campaignId: 'c2', source: 'META', sourceOther: null });
      expect(mockPrisma.leadTag.deleteMany).toHaveBeenCalledWith({ where: { id: { in: ['t-c1'] } } });
    });

    it('touches no tags when the form posts the same campaign back', async () => {
      await service.update('l1', { campaignId: 'c1', source: 'WEBSITE' as any, name: 'Ann B' });
      expect(mockPrisma.leadTag.createMany).not.toHaveBeenCalled();
      expect(mockPrisma.leadTag.deleteMany).not.toHaveBeenCalled();
    });

    it('promotes the next campaign tag when the main one is cleared', async () => {
      await service.update('l1', { campaignId: null });
      const mirror = mockPrisma.lead.update.mock.calls.find((c: any) => 'campaignId' in c[0].data);
      expect(mirror[0].data.campaignId).toBe('c3');
    });

    it('keeps the typed name when a lead with no campaign is set to Other', async () => {
      mockPrisma.lead.findUnique.mockResolvedValue(leadWith({ campaignId: null, tags: [tag({ kind: 'SOURCE', source: 'WEBSITE', isPrimary: true })] }));
      await service.update('l1', { campaignId: null, source: 'OTHER' as any, sourceOther: 'Radio' });
      const last = mockPrisma.lead.update.mock.calls.at(-1)[0].data;
      expect(last.sourceOther).toBe('Radio');
      await expect(service.update('l1', { campaignId: null, source: 'OTHER' as any, sourceOther: '' }))
        .rejects.toThrow("Type the source's name");
    });

    it('takes the source from the campaign when a channel lead is given one', async () => {
      mockPrisma.lead.findUnique.mockResolvedValue(leadWith({ campaignId: null, tags: [tag({ kind: 'SOURCE', source: 'OTHER', isPrimary: true })] }));
      await service.update('l1', { campaignId: 'c2', source: 'OTHER' as any, sourceOther: 'Radio' });
      const mirror = mockPrisma.lead.update.mock.calls.find((c: any) => 'campaignId' in c[0].data)[0].data;
      expect(mirror).toEqual({ campaignId: 'c2', source: 'META', sourceOther: null });
      expect(mockPrisma.lead.update.mock.calls.at(-1)[0].data).not.toHaveProperty('sourceOther');
    });

    it('checks a newly named broker exists', async () => {
      mockPrisma.broker.findFirst.mockResolvedValue(null);
      await expect(service.update('l1', { brokerId: 'b-gone' })).rejects.toBeInstanceOf(BadRequestException);
    });
  });

  describe('bulkTag', () => {
    beforeEach(() => {
      mockPrisma.lead.findMany.mockResolvedValue([
        { id: 'l1', campaignId: 'c1', source: 'WEBSITE' },
        { id: 'l2', campaignId: null, source: 'REFERRAL' },
      ]);
    });

    it('needs something to add', async () => {
      await expect(service.bulkTag({ leadIds: ['l1'] })).rejects.toBeInstanceOf(BadRequestException);
    });

    it('refuses the whole batch if any lead is outside the viewer’s projects', async () => {
      mockAccess.listProjectScope.mockResolvedValue(['p1']);
      mockPrisma.lead.findMany.mockResolvedValue([{ id: 'l1', campaignId: null, source: 'WEBSITE' }]);
      await expect(service.bulkTag({ leadIds: ['l1', 'l2'], campaignIds: ['c2'] }, { userId: 'u', role: 'SALES' }))
        .rejects.toBeInstanceOf(NotFoundException);
      expect(mockPrisma.lead.findMany.mock.calls[0][0].where.projectId).toEqual({ in: ['p1'] });
      expect(mockPrisma.leadTag.createMany).not.toHaveBeenCalled();
    });

    it('adds without removing, and gives a lead with no campaign the first one as main', async () => {
      const res = await service.bulkTag({ leadIds: ['l1', 'l2'], campaignIds: ['c2'], sources: ['SIGNAGE'] });
      expect(res).toEqual({ updated: 2 });

      const { data, skipDuplicates } = mockPrisma.leadTag.createMany.mock.calls[0][0];
      expect(skipDuplicates).toBe(true);
      const c2 = data.filter((r: any) => r.campaignId === 'c2');
      expect(c2).toEqual([
        expect.objectContaining({ leadId: 'l1', isPrimary: false }),
        expect.objectContaining({ leadId: 'l2', isPrimary: true }),
      ]);
      expect(mockPrisma.leadTag.deleteMany).not.toHaveBeenCalled();
      // l2 had no campaign: c2 becomes its main, and c2's channel (Meta) its main source,
      // with Referral kept as a second source.
      expect(data).toContainEqual(expect.objectContaining({ leadId: 'l2', kind: 'SOURCE', source: 'META', isPrimary: true }));
      expect(data).not.toContainEqual(expect.objectContaining({ leadId: 'l1', source: 'META' }));
      expect(mockPrisma.lead.updateMany).toHaveBeenCalledWith({
        where: { id: { in: ['l2'] }, campaignId: null }, data: { campaignId: 'c2', source: 'META', sourceOther: null },
      });
      expect(mockPrisma.leadTag.updateMany).toHaveBeenCalledWith({
        where: { leadId: { in: ['l2'] }, kind: 'SOURCE', source: { not: 'META' } }, data: { isPrimary: false },
      });
    });
  });

  describe('create — one list for where a lead came from (10 Dec 2026)', () => {
    const base = { projectId: 'p1', name: 'Ann', createdBy: 'u1' };
    beforeEach(() => {
      mockPrisma.lead.create.mockImplementation(async (a: any) => ({ id: 'new', unitId: null, ...a.data, tags: [] }));
    });

    it("takes the source from the campaign's channel, keeping a different one sent as a second source", async () => {
      await service.create({ ...base, campaignId: 'c2', source: 'WEBSITE' as any });
      const data = mockPrisma.lead.create.mock.calls[0][0].data;
      expect(data).toMatchObject({ campaignId: 'c2', source: 'META', sourceOther: null });
      expect(data.tags.create).toEqual([
        expect.objectContaining({ kind: 'SOURCE', source: 'META', isPrimary: true }),
        expect.objectContaining({ kind: 'SOURCE', source: 'WEBSITE', isPrimary: false }),
        expect.objectContaining({ kind: 'CAMPAIGN', campaignId: 'c2', isPrimary: true }),
      ]);
    });

    it('needs no source when a campaign is picked', async () => {
      await service.create({ ...base, campaignId: 'c-other' });
      expect(mockPrisma.lead.create.mock.calls[0][0].data).toMatchObject({ source: 'OTHER', sourceOther: 'Radio' });
    });

    it('needs a campaign or a source', async () => {
      await expect(service.create({ ...base })).rejects.toThrow('Pick where the lead came from');
    });

    it('needs the name typed for Other', async () => {
      await expect(service.create({ ...base, source: 'OTHER' as any })).rejects.toThrow("Type the source's name for Other");
      await service.create({ ...base, source: 'OTHER' as any, sourceOther: ' Billboard ' });
      expect(mockPrisma.lead.create.mock.calls[0][0].data).toMatchObject({ source: 'OTHER', sourceOther: 'Billboard' });
    });
  });

  describe('convertToSale', () => {
    it('credits the sale to the lead’s main campaign and carries the broker', async () => {
      mockPrisma.lead.findUnique.mockResolvedValue(leadWith({ brokerId: 'b1' }));
      mockPrisma.unit.findUnique.mockResolvedValue({ id: 'u1', building: { projectId: 'p1' } });
      mockPrisma.unit.updateMany.mockResolvedValue({ count: 1 });
      mockPrisma.sale.create.mockResolvedValue({ id: 's1' });
      await service.convertToSale('l1', 'user', { unitId: 'u1', buyer: 'Ann', salePrice: 100 });
      expect(mockPrisma.sale.create.mock.calls[0][0].data).toEqual(
        expect.objectContaining({ campaignId: 'c1', brokerId: 'b1' }),
      );
    });
  });

  describe('convertToLease', () => {
    const body = { tenantName: 'Ann LLC', monthlyRent: 2000, leaseStart: '2027-01-01', leaseEnd: '2027-12-31' };

    beforeEach(() => {
      mockPrisma.unit.findFirst.mockResolvedValue({ id: 'u1' });
      mockLeases.create.mockResolvedValue({ id: 'lease1' });
    });

    it('needs exactly one of unit or building', async () => {
      await expect(service.convertToLease('l1', 'user', body)).rejects.toBeInstanceOf(BadRequestException);
      await expect(service.convertToLease('l1', 'user', { ...body, unitId: 'u1', buildingId: 'b1' }))
        .rejects.toBeInstanceOf(BadRequestException);
    });

    it('refuses a unit on another project', async () => {
      mockPrisma.unit.findFirst.mockResolvedValue(null);
      await expect(service.convertToLease('l1', 'user', { ...body, unitId: 'u9' })).rejects.toBeInstanceOf(BadRequestException);
      expect(mockLeases.create).not.toHaveBeenCalled();
    });

    it('creates the lease through LeasesService with the lead, its campaign and broker', async () => {
      mockPrisma.lead.findUnique.mockResolvedValue(leadWith({ brokerId: 'b1' }));
      const res: any = await service.convertToLease('l1', 'user', { ...body, unitId: 'u1' });

      expect(mockLeases.create).toHaveBeenCalledWith(expect.objectContaining({
        unitId: 'u1', buildingId: null, tenantName: 'Ann LLC', monthlyRent: 2000, status: 'DRAFT',
        leadId: 'l1', campaignId: 'c1', brokerId: 'b1', tenantEmail: 'ann@x.test',
      }), 'user');
      expect(mockPrisma.lead.update).toHaveBeenCalledWith({ where: { id: 'l1' }, data: { status: 'CONVERTED' } });
      expect(mockPrisma.leadActivity.create.mock.calls[0][0].data.note).toMatch(/draft lease for Ann LLC/);
      expect(res.lease).toEqual({ id: 'lease1' });
    });

    it('refuses a lead that is already converted', async () => {
      mockPrisma.lead.findUnique.mockResolvedValue(leadWith({ status: 'CONVERTED' }));
      await expect(service.convertToLease('l1', 'user', { ...body, unitId: 'u1' })).rejects.toBeInstanceOf(BadRequestException);
    });
  });
});
