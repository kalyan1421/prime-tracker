import { BadRequestException, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { SalePaymentsService } from './sale-payments.service';

const mockPrisma: any = {
  sale: { findFirst: jest.fn() },
  salePayment: {
    deleteMany: jest.fn(),
    findMany: jest.fn(),
    findFirst: jest.fn(),
    findUnique: jest.fn(),
    create: jest.fn(),
    update: jest.fn(),
    updateMany: jest.fn(),
    delete: jest.fn(),
    count: jest.fn(),
    aggregate: jest.fn(),
    findUniqueOrThrow: jest.fn(),
  },
  salePaymentReceipt: {
    create: jest.fn(),
    findFirst: jest.fn(),
    findUnique: jest.fn(),
    delete: jest.fn(),
    aggregate: jest.fn(),
  },
  // Supports both the array form (templates) and the callback form (logPayment).
  $transaction: jest.fn((arg: any) => (Array.isArray(arg) ? Promise.all(arg) : arg(mockPrisma))),
};

const mockBus = { emit: jest.fn() };

function makeService() {
  return new SalePaymentsService(mockPrisma as any, mockBus as any);
}

describe('SalePaymentsService', () => {
  let service: SalePaymentsService;

  beforeEach(() => {
    jest.clearAllMocks();
    service = makeService();
  });

  describe('seedEqualInstallments', () => {
    beforeEach(() => {
      mockPrisma.sale.findFirst.mockResolvedValue({ id: 's1', salePrice: 1000 });
      mockPrisma.salePayment.count.mockResolvedValue(0);
      mockPrisma.salePayment.create.mockImplementation((a: any) => Promise.resolve(a.data));
    });

    it('splits the price into N undated parts that sum to it exactly', async () => {
      mockPrisma.sale.findFirst.mockResolvedValue({ id: 's1', salePrice: 100 });
      const rows: any[] = await service.seedEqualInstallments('s1', 3);
      expect(rows.map((r) => r.amount)).toEqual([33.33, 33.33, 33.34]);
      expect(rows.reduce((s, r) => s + r.amount, 0)).toBeCloseTo(100, 2);
      expect(rows.every((r) => r.trigger === 'FIXED_DATE' && r.dueDate === undefined)).toBe(true);
    });

    it('refuses a count outside 1-60, a missing price, and an existing schedule', async () => {
      await expect(service.seedEqualInstallments('s1', 0)).rejects.toBeInstanceOf(BadRequestException);
      await expect(service.seedEqualInstallments('s1', 61)).rejects.toBeInstanceOf(BadRequestException);
      mockPrisma.sale.findFirst.mockResolvedValue({ id: 's1', salePrice: null });
      await expect(service.seedEqualInstallments('s1', 2)).rejects.toBeInstanceOf(BadRequestException);
      mockPrisma.sale.findFirst.mockResolvedValue({ id: 's1', salePrice: 1000 });
      mockPrisma.salePayment.count.mockResolvedValue(2);
      await expect(service.seedEqualInstallments('s1', 2)).rejects.toBeInstanceOf(BadRequestException);
    });
  });

  describe('seedCustomInstallments — partial schedule', () => {
    beforeEach(() => {
      mockPrisma.sale.findFirst.mockResolvedValue({ id: 's1', salePrice: 1000 });
      mockPrisma.salePayment.count.mockResolvedValue(0);
      mockPrisma.salePayment.create.mockImplementation((a: any) => Promise.resolve(a.data));
    });

    it('keeps the uncovered remainder as a pending, undated Balance installment', async () => {
      const rows: any[] = await service.seedCustomInstallments('s1', [{ label: 'First', amount: 400, received: true }]);
      expect(rows).toHaveLength(2);
      expect(rows[0]).toEqual(expect.objectContaining({ amount: 400, paidAmount: 400, status: 'PAID' }));
      expect(rows[1]).toEqual(expect.objectContaining({ label: 'Balance', amount: 600, dueDate: null }));
      expect(rows[1].status).toBeUndefined(); // column default SCHEDULED
    });

    it('adds no Balance row when the schedule covers the price', async () => {
      const rows: any[] = await service.seedCustomInstallments('s1', [{ label: 'All', amount: 1000 }]);
      expect(rows).toHaveLength(1);
    });

    it('refuses a schedule over the price, but not one under it', () => {
      expect(() => service.assertScheduleFitsPrice([{ amount: 1001 }], 1000)).toThrow(/more than the sale price/);
      expect(() => service.assertScheduleFitsPrice([{ amount: 400 }], 1000)).not.toThrow();
    });
  });

  describe('clearSchedule', () => {
    beforeEach(() => mockPrisma.sale.findFirst.mockResolvedValue({ id: 's1', salePrice: 1000 }));

    it('removes every installment when nothing has been collected', async () => {
      mockPrisma.salePayment.count.mockResolvedValue(0);
      mockPrisma.salePayment.deleteMany.mockResolvedValue({ count: 3 });
      await expect(service.clearSchedule('s1')).resolves.toEqual({ removed: 3 });
    });

    it('refuses once money is logged against any installment', async () => {
      mockPrisma.salePayment.count.mockResolvedValue(1);
      await expect(service.clearSchedule('s1')).rejects.toThrow(/money logged/);
      expect(mockPrisma.salePayment.deleteMany).not.toHaveBeenCalled();
    });
  });

  describe('addPayment', () => {
    it('throws when the sale does not exist', async () => {
      mockPrisma.sale.findFirst.mockResolvedValue(null);
      await expect(service.addPayment('s1', { label: 'Deposit', amount: 100 })).rejects.toBeInstanceOf(
        NotFoundException,
      );
    });

    it('requires a milestoneId for ON_MILESTONE installments', async () => {
      mockPrisma.sale.findFirst.mockResolvedValue({ id: 's1', salePrice: 1000 });
      await expect(
        service.addPayment('s1', { label: 'Foundation', amount: 100, trigger: 'ON_MILESTONE' }),
      ).rejects.toBeInstanceOf(BadRequestException);
    });

    it('accepts a FIXED_DATE installment with no dueDate (stored undated)', async () => {
      mockPrisma.sale.findFirst.mockResolvedValue({ id: 's1', salePrice: 1000 });
      mockPrisma.salePayment.findFirst.mockResolvedValue(null);
      mockPrisma.salePayment.create.mockResolvedValue({ id: 'p1' });
      await service.addPayment('s1', { label: 'Slab', amount: 100, trigger: 'FIXED_DATE' });
      expect(mockPrisma.salePayment.create).toHaveBeenCalledWith(
        expect.objectContaining({ data: expect.objectContaining({ dueDate: null }) }),
      );
    });

    it('computes amount from percentOfPrice when no explicit amount is given', async () => {
      mockPrisma.sale.findFirst.mockResolvedValue({ id: 's1', salePrice: 1000 });
      mockPrisma.salePayment.findFirst.mockResolvedValue(null); // nextSequence → 0
      mockPrisma.salePayment.create.mockResolvedValue({ id: 'p1' });
      await service.addPayment('s1', { label: 'Deposit', percentOfPrice: 10, trigger: 'ON_SIGNING' });
      expect(mockPrisma.salePayment.create).toHaveBeenCalledWith(
        expect.objectContaining({ data: expect.objectContaining({ amount: 100, sequence: 0 }) }),
      );
    });

    it('rejects when neither amount nor percentOfPrice is provided', async () => {
      mockPrisma.sale.findFirst.mockResolvedValue({ id: 's1', salePrice: 1000 });
      mockPrisma.salePayment.findFirst.mockResolvedValue(null);
      await expect(
        service.addPayment('s1', { label: 'Mystery', trigger: 'ON_SIGNING' }),
      ).rejects.toBeInstanceOf(BadRequestException);
    });
  });

  describe('applyTemplate', () => {
    it('seeds installments from the 10-40-50 template against the sale price', async () => {
      mockPrisma.sale.findFirst.mockResolvedValue({ id: 's1', salePrice: 1000 });
      mockPrisma.salePayment.count.mockResolvedValue(0);
      mockPrisma.salePayment.create.mockImplementation((args: any) => Promise.resolve(args.data));
      const result = await service.applyTemplate('s1', '10-40-50');
      expect(result).toHaveLength(3);
      expect(result.map((r: any) => r.amount)).toEqual([100, 400, 500]);
      expect(result.map((r: any) => r.sequence)).toEqual([0, 1, 2]);
    });

    it('refuses to apply a template when a schedule already exists', async () => {
      mockPrisma.sale.findFirst.mockResolvedValue({ id: 's1', salePrice: 1000 });
      mockPrisma.salePayment.count.mockResolvedValue(2);
      await expect(service.applyTemplate('s1', '10-40-50')).rejects.toBeInstanceOf(BadRequestException);
    });
  });

  describe('logPayment (partial-aware)', () => {
    it('marks PARTIALLY_PAID when the payment is less than the total', async () => {
      mockPrisma.salePayment.findUnique
        .mockResolvedValueOnce({ id: 'p1', saleId: 's1', amount: 1000, paidAmount: 0, status: 'DUE' })
        .mockResolvedValueOnce({ id: 'p1', saleId: 's1', amount: 1000, paidAmount: 400, status: 'PARTIALLY_PAID', paidAt: null });
      mockPrisma.salePayment.updateMany.mockResolvedValue({ count: 1 });
      const res: any = await service.logPayment('p1', { amount: 400 });
      expect(res.status).toBe('PARTIALLY_PAID');
      expect(Number(res.paidAmount)).toBe(400);
      expect(res.paidAt).toBeNull();
      expect(mockPrisma.salePayment.updateMany).toHaveBeenCalledWith(
        expect.objectContaining({ where: { id: 'p1', paidAmount: 0 } }),
      );
      expect(mockBus.emit).toHaveBeenCalledWith(expect.objectContaining({ type: 'salePayment.paid', amount: 400 }));
    });

    it('marks PAID and stamps paidAt when cumulative payments reach the total', async () => {
      mockPrisma.salePayment.findUnique
        .mockResolvedValueOnce({ id: 'p1', saleId: 's1', amount: 1000, paidAmount: 600, status: 'PARTIALLY_PAID' })
        .mockResolvedValueOnce({ id: 'p1', saleId: 's1', amount: 1000, paidAmount: 1000, status: 'PAID', paidAt: new Date() });
      mockPrisma.salePayment.updateMany.mockResolvedValue({ count: 1 });
      const res: any = await service.logPayment('p1', { amount: 400 });
      expect(res.status).toBe('PAID');
      expect(Number(res.paidAmount)).toBe(1000);
      expect(res.paidAt).toBeInstanceOf(Date);
    });

    it('rejects a non-positive payment', async () => {
      await expect(service.logPayment('p1', { amount: 0 })).rejects.toBeInstanceOf(BadRequestException);
    });

    it('rejects overpayment beyond the outstanding balance', async () => {
      mockPrisma.salePayment.findUnique.mockResolvedValue({ id: 'p1', saleId: 's1', amount: 1000, paidAmount: 800, status: 'PARTIALLY_PAID' });
      await expect(service.logPayment('p1', { amount: 500 })).rejects.toBeInstanceOf(BadRequestException);
      expect(mockPrisma.salePayment.updateMany).not.toHaveBeenCalled();
    });

    it('rejects logging against an already-settled (PAID) installment', async () => {
      mockPrisma.salePayment.findUnique.mockResolvedValue({ id: 'p1', saleId: 's1', amount: 1000, paidAmount: 1000, status: 'PAID' });
      await expect(service.logPayment('p1', { amount: 100 })).rejects.toBeInstanceOf(BadRequestException);
      expect(mockPrisma.salePayment.updateMany).not.toHaveBeenCalled();
    });
  });

  describe('payment receipts (phase 3)', () => {
    it('records a back-dated receipt with method and reference, and dates the settlement from it', async () => {
      mockPrisma.salePayment.findUnique
        .mockResolvedValueOnce({ id: 'p1', saleId: 's1', amount: 1000, paidAmount: 600, status: 'PARTIALLY_PAID' })
        .mockResolvedValueOnce({ id: 'p1', saleId: 's1', amount: 1000, paidAmount: 1000, status: 'PAID' });
      mockPrisma.salePayment.updateMany.mockResolvedValue({ count: 1 });
      mockPrisma.salePaymentReceipt.findFirst.mockResolvedValue({ paidAt: new Date('2026-11-02T12:00:00.000Z') });

      await service.logPayment('p1', { amount: 400, paidAt: '2026-11-02', method: 'WIRE', reference: ' FT123 ' }, 'u1');

      expect(mockPrisma.salePaymentReceipt.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          salePaymentId: 'p1', saleId: 's1', amount: 400, method: 'WIRE', reference: 'FT123', recordedById: 'u1',
          paidAt: new Date('2026-11-02T12:00:00.000Z'),
        }),
      });
      expect(mockPrisma.salePayment.updateMany).toHaveBeenCalledWith(expect.objectContaining({
        data: expect.objectContaining({ status: 'PAID', paidAt: new Date('2026-11-02T12:00:00.000Z') }),
      }));
    });

    it('refuses a payment dated in the future', async () => {
      const next = new Date(Date.now() + 3 * 86_400_000).toISOString().slice(0, 10);
      await expect(service.logPayment('p1', { amount: 100, paidAt: next })).rejects.toBeInstanceOf(BadRequestException);
      expect(mockPrisma.salePaymentReceipt.create).not.toHaveBeenCalled();
    });

    it('rebuilds the installment from the receipts left when one is taken back', async () => {
      mockPrisma.salePaymentReceipt.findUnique.mockResolvedValue({ id: 'r2', salePaymentId: 'p1', sale: { status: 'UNDER_CONTRACT' } });
      mockPrisma.salePayment.findUniqueOrThrow.mockResolvedValue({
        id: 'p1', amount: 1000, status: 'PAID', dueDate: new Date('2030-01-01'), effectiveDueDate: null,
      });
      mockPrisma.salePaymentReceipt.aggregate.mockResolvedValue({ _sum: { amount: 600 } });

      await service.removeReceipt('r2');

      expect(mockPrisma.salePaymentReceipt.delete).toHaveBeenCalledWith({ where: { id: 'r2' } });
      expect(mockPrisma.salePayment.update).toHaveBeenCalledWith({
        where: { id: 'p1' },
        data: expect.objectContaining({ status: 'PARTIALLY_PAID', paidAt: null }),
      });
      expect(Number(mockPrisma.salePayment.update.mock.calls[0][0].data.paidAmount)).toBe(600);
    });

    it('marks an emptied installment overdue when its due date has passed', async () => {
      mockPrisma.salePaymentReceipt.findUnique.mockResolvedValue({ id: 'r1', salePaymentId: 'p1', sale: { status: 'CLOSED' } });
      mockPrisma.salePayment.findUniqueOrThrow.mockResolvedValue({
        id: 'p1', amount: 1000, status: 'PAID', dueDate: new Date('2026-01-01'), effectiveDueDate: null,
      });
      mockPrisma.salePaymentReceipt.aggregate.mockResolvedValue({ _sum: { amount: null } });

      await service.removeReceipt('r1');

      expect(mockPrisma.salePayment.update).toHaveBeenCalledWith(expect.objectContaining({
        data: expect.objectContaining({ status: 'OVERDUE', paidAt: null }),
      }));
    });

    it('will not take back money on a cancelled sale: the refund record settled against it', async () => {
      mockPrisma.salePaymentReceipt.findUnique.mockResolvedValue({ id: 'r1', salePaymentId: 'p1', sale: { status: 'CANCELLED' } });
      await expect(service.removeReceipt('r1')).rejects.toBeInstanceOf(BadRequestException);
      expect(mockPrisma.salePaymentReceipt.delete).not.toHaveBeenCalled();
    });
  });

  describe('applyMilestoneCompletion', () => {
    it('stamps effectiveDueDate and flips linked SCHEDULED installments to DUE', async () => {
      const completedAt = new Date('2026-06-02T00:00:00Z');
      mockPrisma.salePayment.findMany.mockResolvedValue([
        { id: 'p1', saleId: 's1' },
        { id: 'p2', saleId: 's1' },
      ]);
      mockPrisma.salePayment.update.mockResolvedValue({});
      const count = await service.applyMilestoneCompletion('m1', completedAt);
      expect(count).toBe(2);
      expect(mockPrisma.salePayment.update).toHaveBeenCalledWith(
        expect.objectContaining({ data: { effectiveDueDate: completedAt, status: 'DUE' } }),
      );
      expect(mockBus.emit).toHaveBeenCalledWith(expect.objectContaining({ type: 'salePayment.due' }));
    });

    it('only targets ON_MILESTONE + SCHEDULED rows for the milestone', async () => {
      mockPrisma.salePayment.findMany.mockResolvedValue([]);
      await service.applyMilestoneCompletion('m1', new Date());
      expect(mockPrisma.salePayment.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { milestoneId: 'm1', trigger: 'ON_MILESTONE', status: 'SCHEDULED' },
        }),
      );
    });
  });

  describe('receivables', () => {
    it('returns only rows due within the horizon, with outstanding computed, sorted by due date', async () => {
      const soon = new Date(Date.now() + 3 * 86_400_000);
      const later = new Date(Date.now() + 90 * 86_400_000);
      mockPrisma.salePayment.findMany.mockResolvedValue([
        { id: 'far', saleId: 's1', label: 'Late', amount: 500, paidAmount: 0, status: 'SCHEDULED', dueDate: later, effectiveDueDate: null, sale: { id: 's1', buyer: 'B', projectId: 'pr1' } },
        { id: 'near', saleId: 's1', label: 'Soon', amount: 200, paidAmount: 50, status: 'DUE', dueDate: soon, effectiveDueDate: null, sale: { id: 's1', buyer: 'B', projectId: 'pr1' } },
      ]);
      const res = await service.receivables(4);
      expect(res).toHaveLength(1);
      expect(res[0].id).toBe('near');
      expect(res[0].outstanding).toBe(150);
    });
  });

  // ─────────────────────────────────────────────────────────────────────────
  // S1 — the sale-cancellation side of the schedule.
  //
  // The counterpart to SaleCancellation: the ledger accounts for what was COLLECTED,
  // and these two methods handle what was merely SCHEDULED.
  // ─────────────────────────────────────────────────────────────────────────

  describe('sumCollected', () => {
    it('sums paidAmount across the whole schedule as a Decimal', async () => {
      mockPrisma.salePayment.aggregate.mockResolvedValue({
        _sum: { paidAmount: new Prisma.Decimal('12500.50') },
      });

      const total = await service.sumCollected(mockPrisma, 's1');

      expect(total.toString()).toBe('12500.5');
      expect(mockPrisma.salePayment.aggregate).toHaveBeenCalledWith({
        where: { saleId: 's1' },
        _sum: { paidAmount: true },
      });
    });

    it('returns 0, not null, for a sale nobody has paid a cent against', async () => {
      // Prisma returns _sum.paidAmount = null when no rows match. Handing that straight
      // to the invariant would compare against null and pass everything.
      mockPrisma.salePayment.aggregate.mockResolvedValue({ _sum: { paidAmount: null } });

      const total = await service.sumCollected(mockPrisma, 's1');

      expect(total.toString()).toBe('0');
    });
  });

  describe('voidScheduleOnCancellation', () => {
    it('cancels the unpaid remainder and never touches money already collected', async () => {
      mockPrisma.salePayment.updateMany.mockResolvedValue({ count: 3 });

      const count = await service.voidScheduleOnCancellation(mockPrisma, 's1');

      expect(count).toBe(3);
      const args = mockPrisma.salePayment.updateMany.mock.calls[0][0];
      // Only the scaffolding: SCHEDULED / DUE / OVERDUE with nothing collected.
      expect(args.where.status).toEqual({ in: ['SCHEDULED', 'DUE', 'OVERDUE'] });
      // The load-bearing guard. PAID and PARTIALLY_PAID rows are the record of what a
      // buyer actually handed over; the refund/penalty ledger accounts for those.
      expect(args.where.paidAmount).toBe(0);
      expect(args.where.status.in).not.toContain('PAID');
      expect(args.where.status.in).not.toContain('PARTIALLY_PAID');
    });

    it('CANCELS rather than WAIVES — void is not the same as forgiven', async () => {
      // WAIVED means Prime let the buyer off an installment they owed, which is a real
      // commercial concession. An installment on a dead sale was never owed at all.
      mockPrisma.salePayment.updateMany.mockResolvedValue({ count: 1 });

      await service.voidScheduleOnCancellation(mockPrisma, 's1');

      expect(mockPrisma.salePayment.updateMany.mock.calls[0][0].data).toEqual({
        status: 'CANCELLED',
      });
    });

    it('DELETES nothing', async () => {
      mockPrisma.salePayment.updateMany.mockResolvedValue({ count: 2 });

      await service.voidScheduleOnCancellation(mockPrisma, 's1');

      expect(mockPrisma.salePayment.delete).not.toHaveBeenCalled();
    });
  });

  describe('logPayment on a cancelled installment', () => {
    it('refuses collection, and says why rather than claiming it was settled', async () => {
      mockPrisma.salePayment.findUnique.mockResolvedValue({
        id: 'p1', saleId: 's1', amount: 1000, paidAmount: 0, status: 'CANCELLED',
      });

      await expect(service.logPayment('p1', { amount: 100 })).rejects.toThrow(/cancelled with its sale/);
      expect(mockPrisma.salePayment.updateMany).not.toHaveBeenCalled();
    });
  });
});

// GET /sales/receivables is Finance's portfolio-wide widget; a scoped caller (a multi-role
// user holding financial:view) is narrowed to installments on their member projects.
describe('SalePaymentsService.receivables — member-project scope', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockPrisma.salePayment.findMany.mockResolvedValue([]);
  });

  it('filters by the sale\'s project when scoped', async () => {
    await makeService().receivables(4, { in: ['p1'] });
    expect(mockPrisma.salePayment.findMany.mock.calls[0][0].where.sale).toEqual({ projectId: { in: ['p1'] } });
  });

  it('adds no project condition when unscoped', async () => {
    await makeService().receivables(4);
    expect(mockPrisma.salePayment.findMany.mock.calls[0][0].where.sale).toBeUndefined();
  });
});
