import { DrawEventHandlers } from './draw-event-handlers.service';

/**
 * A funded draw posts an Actual. Its date is the draw's funded date, so a draw entered
 * weeks after the lender paid still lands in the month the money moved.
 */
function makeHandlers() {
  const handlers: Record<string, (e: any) => Promise<void>> = {};
  const created: any[] = [];
  const prisma: any = {
    actual: {
      findFirst: jest.fn(async () => null),
      create: jest.fn(async ({ data }: any) => { created.push(data); return data; }),
    },
    drawRequest: { findUnique: jest.fn(async () => null) },
  };
  const bus: any = { on: (type: string, fn: any) => { handlers[type] = fn; } };
  const dashboard: any = { invalidate: jest.fn() };
  const notifications: any = { notifyDrawRequest: jest.fn() };
  new DrawEventHandlers(prisma, bus, dashboard, notifications).onModuleInit();
  return { fire: (e: any) => handlers['drawRequest.funded'](e), created };
}

describe('DrawEventHandlers — drawRequest.funded', () => {
  it('dates the Actual by the funded date', async () => {
    const h = makeHandlers();
    const paid = new Date('2025-12-23');
    await h.fire({ type: 'drawRequest.funded', drawId: 'd1', loanId: 'l1', projectId: 'p1', amount: 135108.68, fundedAt: paid });
    expect(h.created).toHaveLength(1);
    expect(h.created[0]).toMatchObject({ projectId: 'p1', amount: 135108.68, txnDate: paid, qbTxnId: 'draw:d1' });
  });

  it('falls back to now for an event without a funded date', async () => {
    const h = makeHandlers();
    const before = Date.now();
    await h.fire({ type: 'drawRequest.funded', drawId: 'd1', loanId: 'l1', projectId: 'p1', amount: 10 });
    expect(h.created[0].txnDate.getTime()).toBeGreaterThanOrEqual(before);
  });
});
