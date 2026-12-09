import { BadRequestException, NotFoundException } from '@nestjs/common';
import { DealEventService, SaleStageSnapshot } from './deal-event.service';

/**
 * A small in-memory stand-in for the two tables DealEventService touches, so the tests
 * read as "what history does this sale end up with" rather than as a list of mock calls.
 */
function makeDb() {
  let seq = 0;
  const events: any[] = [];
  const sales = new Map<string, any>();
  const byLatest = (a: any, b: any) =>
    b.occurredAt.getTime() - a.occurredAt.getTime() || b.createdAt.getTime() - a.createdAt.getTime();
  const matches = (e: any, where: any) =>
    Object.entries(where).every(([k, v]) =>
      v instanceof Date ? e[k]?.getTime() === v.getTime() : e[k] === v);

  const db: any = {
    dealEvent: {
      create: jest.fn(async ({ data }: any) => {
        const row = {
          id: `e${++seq}`, saleId: null, leaseId: null, fromStatus: null, note: null, source: 'AUTO',
          recordedById: null, createdAt: new Date(Date.now() + seq), ...data,
        };
        events.push(row);
        return row;
      }),
      findFirst: jest.fn(async ({ where }: any) => events.filter((e) => matches(e, where)).sort(byLatest)[0] ?? null),
      findUnique: jest.fn(async ({ where }: any) => events.find((e) => e.id === where.id) ?? null),
      count: jest.fn(async ({ where }: any) => events.filter((e) => matches(e, where)).length),
      update: jest.fn(async ({ where, data }: any) => Object.assign(events.find((e) => e.id === where.id), data)),
      delete: jest.fn(async ({ where }: any) => events.splice(events.findIndex((e) => e.id === where.id), 1)[0]),
    },
    sale: { update: jest.fn(async ({ where, data }: any) => Object.assign(sales.get(where.id) ?? {}, data)) },
    lease: { findFirst: jest.fn(async () => ({ id: 'l1' })) },
    $transaction: jest.fn(async (fn: any) => fn(db)),
  };
  return { db, events, sales };
}

const d = (s: string) => new Date(`${s}T12:00:00.000Z`);
const snap = (over: Partial<SaleStageSnapshot>): SaleStageSnapshot => ({
  status: 'PROSPECT', loiDate: null, contractDate: null, closingDate: null, ...over,
});

describe('DealEventService.recordSaleChange', () => {
  it('writes nothing for a new sale that starts as a prospect', async () => {
    const { db, events } = makeDb();
    await new DealEventService(db).recordSaleChange('s1', null, snap({}), 'u1');
    expect(events).toHaveLength(0);
  });

  it('dates a new sale\'s stage from its own column, and fills in a passed stage that has a date', async () => {
    const { db, events } = makeDb();
    await new DealEventService(db).recordSaleChange(
      's1', null, snap({ status: 'UNDER_CONTRACT', loiDate: d('2026-02-03'), contractDate: d('2026-02-18') }), 'u1',
    );
    const byKind = Object.fromEntries(events.map((e) => [e.kind, e]));
    expect(byKind.UNDER_CONTRACT.occurredAt).toEqual(d('2026-02-18'));
    expect(byKind.UNDER_CONTRACT.recordedById).toBe('u1');
    expect(byKind.LOI_SIGNED.occurredAt).toEqual(d('2026-02-03'));
    expect(events).toHaveLength(2);
  });

  it('does not record an expected closing date as a close the sale has not reached', async () => {
    const { db, events } = makeDb();
    await new DealEventService(db).recordSaleChange(
      's1', null, snap({ status: 'UNDER_CONTRACT', contractDate: d('2026-02-18'), closingDate: d('2026-06-30') }),
    );
    expect(events.map((e) => e.kind)).toEqual(['UNDER_CONTRACT']);
  });

  it('records a move forward with where it came from', async () => {
    const { db, events } = makeDb();
    const svc = new DealEventService(db);
    const before = snap({ status: 'LOI_SIGNED', loiDate: d('2026-02-03') });
    await svc.recordSaleChange('s1', null, before);
    await svc.recordSaleChange('s1', before, { ...before, status: 'UNDER_CONTRACT', contractDate: d('2026-02-18') }, 'u2');
    const uc = events.find((e) => e.kind === 'UNDER_CONTRACT');
    expect(uc).toMatchObject({ fromStatus: 'LOI_SIGNED', occurredAt: d('2026-02-18'), recordedById: 'u2' });
  });

  it('dates a move backwards today, not with the stage\'s original date', async () => {
    const { db, events } = makeDb();
    const svc = new DealEventService(db);
    const uc = snap({ status: 'UNDER_CONTRACT', loiDate: d('2026-02-03'), contractDate: d('2026-02-18') });
    await svc.recordSaleChange('s1', null, uc);
    const before = Date.now();
    await svc.recordSaleChange('s1', uc, { ...uc, status: 'LOI_SIGNED' });
    const loiEvents = events.filter((e) => e.kind === 'LOI_SIGNED');
    expect(loiEvents).toHaveLength(2);
    expect(loiEvents[1].occurredAt.getTime()).toBeGreaterThanOrEqual(before);
    expect(loiEvents[1].fromStatus).toBe('UNDER_CONTRACT');
  });

  it('moves the latest event when its date column is corrected, and drops a stand-in note', async () => {
    const { db, events } = makeDb();
    events.push({
      id: 'bf1', saleId: 's1', kind: 'UNDER_CONTRACT', occurredAt: d('2026-01-01'), createdAt: d('2026-01-01'),
      source: 'BACKFILL', note: 'Date not recorded; shown as the day the sale was entered',
    });
    const before = snap({ status: 'UNDER_CONTRACT' });
    await new DealEventService(db).recordSaleChange('s1', before, { ...before, contractDate: d('2026-02-18') });
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ occurredAt: d('2026-02-18'), note: null });
  });

  it('records a cancellation', async () => {
    const { db, events } = makeDb();
    const before = snap({ status: 'UNDER_CONTRACT', contractDate: d('2026-02-18') });
    await new DealEventService(db).recordSaleChange('s1', before, { ...before, status: 'CANCELLED' }, 'u1');
    expect(events.find((e) => e.kind === 'CANCELLED')).toMatchObject({ fromStatus: 'UNDER_CONTRACT', recordedById: 'u1' });
  });

  it('never fails the request it follows: the sale has already saved', async () => {
    const { db } = makeDb();
    db.dealEvent.create.mockRejectedValueOnce(new Error('db down'));
    await expect(
      new DealEventService(db).recordSaleChange('s1', null, snap({ status: 'CLOSED', closingDate: d('2026-04-30') })),
    ).resolves.toBeUndefined();
  });
});

describe('DealEventService.updateEvent', () => {
  it('writes the sale\'s date column back when the latest event of that kind moves', async () => {
    const { db, events, sales } = makeDb();
    sales.set('s1', { id: 's1' });
    events.push({ id: 'e1', saleId: 's1', kind: 'LOI_SIGNED', occurredAt: d('2026-02-03'), createdAt: d('2026-02-03'), source: 'AUTO' });
    await new DealEventService(db).updateEvent('e1', { occurredAt: '2026-02-01' }, 'sale');
    expect(db.sale.update).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: 's1' },
      data: expect.objectContaining({ loiDate: d('2026-02-01') }),
    }));
    expect(events[0].occurredAt).toEqual(d('2026-02-01'));
  });

  it('moves an earlier visit to a stage on its own, leaving the column to the latest', async () => {
    const { db, events } = makeDb();
    events.push(
      { id: 'old', saleId: 's1', kind: 'UNDER_CONTRACT', occurredAt: d('2026-02-18'), createdAt: d('2026-02-18'), source: 'AUTO' },
      { id: 'new', saleId: 's1', kind: 'UNDER_CONTRACT', occurredAt: d('2026-03-10'), createdAt: d('2026-03-10'), source: 'AUTO' },
    );
    await new DealEventService(db).updateEvent('old', { occurredAt: '2026-02-17' }, 'sale');
    expect(db.sale.update).not.toHaveBeenCalled();
  });

  it('refuses a date in the future', async () => {
    const { db, events } = makeDb();
    events.push({ id: 'e1', saleId: 's1', kind: 'CLOSED', occurredAt: d('2026-02-03'), createdAt: d('2026-02-03'), source: 'AUTO' });
    const next = new Date(Date.now() + 3 * 86_400_000).toISOString().slice(0, 10);
    await expect(new DealEventService(db).updateEvent('e1', { occurredAt: next }, 'sale'))
      .rejects.toBeInstanceOf(BadRequestException);
  });

  it('will not edit a sale step through the lease routes', async () => {
    const { db, events } = makeDb();
    events.push({ id: 'e1', saleId: 's1', kind: 'CLOSED', occurredAt: d('2026-02-03'), createdAt: d('2026-02-03'), source: 'AUTO' });
    await expect(new DealEventService(db).updateEvent('e1', { note: 'x' }, 'lease'))
      .rejects.toBeInstanceOf(NotFoundException);
  });
});

describe('DealEventService lease steps', () => {
  it('enters a lease LOI by hand and lets it be removed', async () => {
    const { db, events } = makeDb();
    const svc = new DealEventService(db);
    const e = await svc.addLeaseEvent('l1', { kind: 'LOI_SIGNED', occurredAt: '2026-11-20', note: ' Signed at the site ' }, 'u1');
    expect(events[0]).toMatchObject({ leaseId: 'l1', kind: 'LOI_SIGNED', source: 'MANUAL', note: 'Signed at the site' });
    await svc.removeEvent((e as any).id, 'lease');
    expect(events).toHaveLength(0);
  });

  it('keeps a step written by a status change: it is corrected, never deleted', async () => {
    const { db, events } = makeDb();
    events.push({ id: 'e1', leaseId: 'l1', kind: 'LEASE_SIGNED', occurredAt: d('2026-02-03'), createdAt: d('2026-02-03'), source: 'AUTO' });
    await expect(new DealEventService(db).removeEvent('e1', 'lease')).rejects.toBeInstanceOf(BadRequestException);
    expect(events).toHaveLength(1);
  });
});
