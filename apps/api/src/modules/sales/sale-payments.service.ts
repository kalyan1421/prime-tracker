import { Injectable, NotFoundException, BadRequestException, ConflictException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import type { SalePaymentStatus, SalePaymentTrigger } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { parsePastDate } from '../../common/utils/past-date';
import { EventBus } from '../../common/events/event-bus.service';
import type { ProjectIdFilter } from '../../common/access/project-access.service';

/**
 * Sale Payment Schedule — milestone-linked installments on a Sale.
 *
 * Owns:
 *   - The installment schedule under a sale (CRUD + templates).
 *   - Payment receipts: each payment received is its own row with the day it arrived, the
 *     method and the reference (December plan, phase 3). paidAmount is kept equal to the
 *     sum of an installment's receipts and drives PARTIALLY_PAID / PAID as before.
 *   - Milestone-completion automation: stamps effectiveDueDate + flips SCHEDULED→DUE.
 *   - Interior-handover automation: flips the ON_HANDOVER (TI) installment to DUE.
 *   - The Finance "upcoming receivables" view (feeds the cashflow forecast).
 *
 * Symmetric with DrawSchedule (the outflow side); see SALE_PAYMENT_SCHEDULE_DESIGN.md.
 */
@Injectable()
export class SalePaymentsService {
  constructor(private prisma: PrismaService, private bus: EventBus) {}

  // ─────── Reads ───────

  async listForSale(saleId: string) {
    return this.prisma.salePayment.findMany({
      where: { saleId },
      orderBy: { sequence: 'asc' },
      include: {
        milestone: { select: { id: true, title: true, status: true, dueDate: true } },
        receipts: {
          orderBy: [{ paidAt: 'asc' }, { createdAt: 'asc' }],
          include: { recordedBy: { select: { id: true, name: true } } },
        },
      },
    });
  }

  /**
   * Upcoming + overdue receivables within `weeks` weeks. Drives the Finance
   * "receivables next 2/4 weeks" widget and the cashflow inflows.
   */
  async receivables(weeks = 4, projectId?: ProjectIdFilter) {
    const horizon = new Date(Date.now() + weeks * 7 * 86_400_000);
    const rows = await this.prisma.salePayment.findMany({
      where: {
        status: { in: ['SCHEDULED', 'DUE', 'PARTIALLY_PAID', 'OVERDUE'] },
        // Portfolio-wide by design for Finance; a scoped caller's member projects only.
        ...(projectId !== undefined && { sale: { projectId } }),
      },
      include: { sale: { select: { id: true, buyer: true, projectId: true } } },
    });
    return rows
      .map((p) => ({ ...p, due: p.effectiveDueDate ?? p.dueDate }))
      .filter((p) => p.due != null && p.due <= horizon)
      .sort((a, b) => (a.due!.getTime() - b.due!.getTime()))
      .map((p) => ({
        id: p.id,
        saleId: p.saleId,
        buyer: p.sale.buyer,
        projectId: p.sale.projectId,
        label: p.label,
        due: p.due,
        amount: Number(p.amount),
        paidAmount: Number(p.paidAmount),
        outstanding: Number(p.amount) - Number(p.paidAmount),
        status: p.status,
      }));
  }

  // ─────── Create / Update / Delete ───────

  async addPayment(
    saleId: string,
    input: {
      label: string;
      amount?: number;
      percentOfPrice?: number;
      trigger?: SalePaymentTrigger;
      dueDate?: string;
      milestoneId?: string;
      interiorProjectId?: string;
      sequence?: number;
      notes?: string;
    },
  ) {
    const sale = await this.getSale(saleId);
    const trigger = input.trigger ?? 'FIXED_DATE';

    // A milestone-triggered payment needs a milestone. A fixed-date one does NOT need a
    // date: the schedule is often agreed before the dates are (client request 2026-10-27).
    // An undated installment has no due date, so the forecast, overdue alerts and the
    // due-soon list all skip it until a date is set — they already tolerate a null.
    if (trigger === 'ON_MILESTONE' && !input.milestoneId) {
      throw new BadRequestException('ON_MILESTONE payments require a milestoneId');
    }

    const amount = this.resolveAmount(input.amount, input.percentOfPrice, sale.salePrice);
    const sequence = input.sequence ?? (await this.nextSequence(saleId));

    return this.prisma.salePayment.create({
      data: {
        saleId,
        label: input.label,
        sequence,
        trigger,
        dueDate: input.dueDate ? new Date(input.dueDate) : null,
        milestoneId: input.milestoneId ?? null,
        amount,
        percentOfPrice: input.percentOfPrice ?? null,
        interiorProjectId: input.interiorProjectId ?? null,
        notes: input.notes,
      },
    });
  }

  /**
   * Seed a schedule from one of Prime's standard templates. Percentages are
   * applied to the sale's salePrice. 10/40/50 and 30/40/30 are Prime's confirmed
   * standard splits (client, 2026-08-14); a deal that needs anything else is built
   * installment-by-installment through addPayment, which takes either a flat amount
   * or a percentOfPrice.
   */
  async applyTemplate(saleId: string, templateKey: keyof typeof PAYMENT_TEMPLATES) {
    const sale = await this.getSale(saleId);
    const template = PAYMENT_TEMPLATES[templateKey];
    if (!template) throw new BadRequestException(`Unknown payment template: ${templateKey}`);

    const existing = await this.prisma.salePayment.count({ where: { saleId } });
    if (existing > 0) {
      throw new BadRequestException('Sale already has a payment schedule; clear it before applying a template');
    }

    return this.prisma.$transaction(
      template.map((row, i) =>
        this.prisma.salePayment.create({
          data: {
            saleId,
            label: row.label,
            sequence: i,
            trigger: row.trigger,
            percentOfPrice: row.percentOfPrice,
            amount: this.resolveAmount(undefined, row.percentOfPrice, sale.salePrice),
          },
        }),
      ),
    );
  }

  /**
   * Seed N equal, undated installments ("Payment 1 of N"…). The last absorbs the cent
   * remainder so the schedule sums to the sale price exactly. Undated because the dates
   * are usually agreed later; each can be dated afterwards. Refuses on a sale that
   * already has a schedule, like applyTemplate.
   */
  async seedEqualInstallments(saleId: string, count: number) {
    if (!Number.isInteger(count) || count < 1 || count > 60) {
      throw new BadRequestException('Number of payments must be a whole number from 1 to 60');
    }
    const sale = await this.getSale(saleId);
    if (sale.salePrice == null || !(Number(sale.salePrice) > 0)) {
      throw new BadRequestException('Set a sale price before splitting it into payments');
    }
    if ((await this.prisma.salePayment.count({ where: { saleId } })) > 0) {
      throw new BadRequestException('Sale already has a payment schedule; clear it first');
    }
    const cents = Math.round(Number(sale.salePrice) * 100);
    const base = Math.floor(cents / count);
    const last = cents - base * (count - 1);
    return this.prisma.$transaction(
      Array.from({ length: count }, (_, i) =>
        this.prisma.salePayment.create({
          data: {
            saleId,
            label: `Payment ${i + 1} of ${count}`,
            sequence: i,
            trigger: 'FIXED_DATE',
            amount: (i === count - 1 ? last : base) / 100,
            percentOfPrice: Math.round((((i === count - 1 ? last : base) / cents) * 100) * 100) / 100,
          },
        }),
      ),
    );
  }

  /**
   * Throws if the entered installments EXCEED the sale price. Falling short is fine and
   * expected — a deal is often entered with the total and only its first payment (half, 40%…);
   * seedCustomInstallments records the remainder as a pending "Balance" installment.
   */
  assertScheduleFitsPrice(rows: { amount: number }[], salePrice: number | null | undefined) {
    const total = Math.round(rows.reduce((s, r) => s + r.amount, 0) * 100);
    const price = Math.round(Number(salePrice ?? 0) * 100);
    if (!(price > 0)) throw new BadRequestException('Enter a sale price before adding a payment schedule');
    if (total > price) {
      const usd = (c: number) => (c / 100).toLocaleString('en-US', { style: 'currency', currency: 'USD' });
      throw new BadRequestException(`The installments add up to ${usd(total)}, which is more than the sale price of ${usd(price)}.`);
    }
  }

  /**
   * Write an entered schedule against an existing sale. Rows marked `received` are stored
   * as already collected. Whatever part of the price the rows do not cover becomes one
   * undated, still-pending "Balance" installment, so the money owed is never silently lost.
   */
  async seedCustomInstallments(
    saleId: string,
    rows: { label: string; amount: number; dueDate?: string; received?: boolean }[],
    userId?: string,
  ) {
    const sale = await this.getSale(saleId);
    if ((await this.prisma.salePayment.count({ where: { saleId } })) > 0) {
      throw new BadRequestException('Sale already has a payment schedule; clear it first');
    }
    const now = new Date();
    // A row marked received was paid on its own date when one was given (that is the
    // date the person typed next to it), otherwise today. It used to be today always.
    const receivedOn = (r: { dueDate?: string }) => (r.dueDate ? new Date(r.dueDate) : now);
    const data = rows.map((r, i) => ({
      saleId, label: r.label, sequence: i, trigger: 'FIXED_DATE' as SalePaymentTrigger, amount: r.amount,
      dueDate: r.dueDate ? new Date(r.dueDate) : null,
      ...(r.received ? {
        paidAmount: r.amount, paidAt: receivedOn(r), status: 'PAID' as const,
        receipts: { create: [{ saleId, amount: r.amount, paidAt: receivedOn(r), recordedById: userId ?? null }] },
      } : {}),
    }));
    const covered = Math.round(rows.reduce((s, r) => s + r.amount, 0) * 100);
    const remainder = Math.round(Number(sale.salePrice ?? 0) * 100) - covered;
    if (remainder > 0) {
      data.push({
        saleId, label: 'Balance', sequence: rows.length, trigger: 'FIXED_DATE' as SalePaymentTrigger,
        amount: remainder / 100, dueDate: null,
      } as (typeof data)[number]);
    }
    return this.prisma.$transaction(data.map((d) => this.prisma.salePayment.create({ data: d })));
  }

  /**
   * Remove the whole schedule in one go. Refused if any money has been collected against
   * it — paidAmount is a record of what a buyer handed over, and deleting the row it hangs
   * on destroys that record. Single installments are removed one at a time (removePayment).
   */
  async clearSchedule(saleId: string) {
    await this.getSale(saleId);
    const paid = await this.prisma.salePayment.count({
      where: { saleId, OR: [{ paidAmount: { gt: 0 } }, { status: 'PAID' }] },
    });
    if (paid > 0) {
      throw new ConflictException(
        'Some installments already have money logged against them, so the schedule cannot be cleared. Remove the unpaid ones individually.',
      );
    }
    const { count } = await this.prisma.salePayment.deleteMany({ where: { saleId } });
    return { removed: count };
  }

  async updatePayment(
    id: string,
    input: { label?: string; amount?: number; dueDate?: string; milestoneId?: string | null; sequence?: number; notes?: string },
  ) {
    const payment = await this.getPayment(id);
    if (input.amount != null) {
      if (!(input.amount > 0)) throw new BadRequestException('Installment amount must be positive');
      if (new Prisma.Decimal(input.amount).lessThan(payment.paidAmount)) {
        throw new BadRequestException('Installment amount cannot be lower than the amount already paid');
      }
    }
    const data: Prisma.SalePaymentUpdateInput = {
      label: input.label,
      amount: input.amount,
      sequence: input.sequence,
      notes: input.notes,
      dueDate: input.dueDate ? new Date(input.dueDate) : undefined,
    };
    if (input.milestoneId !== undefined) {
      data.milestone = input.milestoneId ? { connect: { id: input.milestoneId } } : { disconnect: true };
    }
    return this.prisma.salePayment.update({ where: { id }, data });
  }

  async removePayment(id: string) {
    await this.getPayment(id);
    return this.prisma.salePayment.delete({ where: { id } });
  }

  // ─────── Payment logging (partial-aware) ───────

  /**
   * Record one payment received against an installment: a receipt with the day it arrived
   * (back-dating allowed, never the future), the method and the reference. paidAmount
   * moves by the amount and the status follows; once the installment is covered, paidAt
   * is the day of the latest receipt, which is the day it became fully paid.
   */
  async logPayment(id: string, input: LogPaymentInput, userId?: string) {
    const payAmount = input.amount;
    if (!(payAmount > 0)) throw new BadRequestException('Payment amount must be positive');
    const paidAt = parsePaidAt(input.paidAt);

    // Money math is done in Prisma.Decimal (not JS floats), inside a transaction with
    // optimistic concurrency, so two concurrent logs can't lose an update or overpay.
    const result = await this.prisma.$transaction(async (tx) => {
      const payment = await tx.salePayment.findUnique({ where: { id } });
      if (!payment) throw new NotFoundException('Sale payment not found');
      if (payment.status === 'PAID' || payment.status === 'WAIVED') {
        throw new BadRequestException('This installment is already settled');
      }
      // Separate message on purpose: "already settled" would read as though the money
      // arrived. It did not — the sale it belonged to was cancelled, and collecting
      // against it now would create money the refund/penalty ledger never accounted for.
      if (payment.status === 'CANCELLED') {
        throw new BadRequestException(
          'This installment was cancelled with its sale and can no longer be collected',
        );
      }

      const total = new Prisma.Decimal(payment.amount);
      const newPaid = new Prisma.Decimal(payment.paidAmount).plus(payAmount);
      if (newPaid.greaterThan(total)) {
        throw new BadRequestException(
          `Payment exceeds the outstanding balance (${total.minus(payment.paidAmount).toString()})`,
        );
      }
      const fullyPaid = newPaid.greaterThanOrEqualTo(total);

      await tx.salePaymentReceipt.create({
        data: {
          salePaymentId: id,
          saleId: payment.saleId,
          amount: payAmount,
          paidAt,
          method: input.method ?? null,
          reference: input.reference?.trim() || null,
          notes: input.notes?.trim() || null,
          recordedById: userId ?? null,
        },
      });
      const settledOn = fullyPaid ? await this.latestReceiptDate(tx, id) : null;

      // Guard on the paidAmount we read: if another payment landed first, count=0 → retry.
      const res = await tx.salePayment.updateMany({
        where: { id, paidAmount: payment.paidAmount },
        data: {
          paidAmount: newPaid,
          status: fullyPaid ? 'PAID' : 'PARTIALLY_PAID',
          paidAt: settledOn,
        },
      });
      if (res.count === 0) {
        throw new ConflictException('Payment was updated concurrently — please retry');
      }
      return tx.salePayment.findUnique({ where: { id } });
    });

    this.bus.emit({ type: 'salePayment.paid', salePaymentId: id, saleId: result!.saleId, amount: payAmount });
    return result;
  }

  /**
   * Take back a receipt logged by mistake (wrong installment, wrong amount). The
   * installment's paidAmount and status are rebuilt from the receipts that remain. Refused
   * on a cancelled sale: what was collected there is what the refund ledger settled
   * against, and moving it now would unbalance that record.
   */
  async removeReceipt(receiptId: string) {
    return this.prisma.$transaction(async (tx) => {
      const receipt = await tx.salePaymentReceipt.findUnique({
        where: { id: receiptId },
        include: { sale: { select: { status: true } } },
      });
      if (!receipt) throw new NotFoundException('Payment not found');
      if (receipt.sale.status === 'CANCELLED') {
        throw new BadRequestException(
          'This sale was cancelled; its collected payments are part of the cancellation record and cannot be removed',
        );
      }
      await tx.salePaymentReceipt.delete({ where: { id: receiptId } });
      const payment = await tx.salePayment.findUniqueOrThrow({ where: { id: receipt.salePaymentId } });
      const agg = await tx.salePaymentReceipt.aggregate({
        where: { salePaymentId: payment.id },
        _sum: { amount: true },
      });
      const paid = new Prisma.Decimal(agg._sum.amount ?? 0);
      const fullyPaid = paid.greaterThanOrEqualTo(payment.amount);
      let status: SalePaymentStatus;
      if (payment.status === 'WAIVED') status = 'WAIVED';
      else if (fullyPaid) status = 'PAID';
      else if (paid.greaterThan(0)) status = 'PARTIALLY_PAID';
      else status = unpaidStatus(payment);
      return tx.salePayment.update({
        where: { id: payment.id },
        data: {
          paidAmount: paid,
          status,
          paidAt: fullyPaid ? await this.latestReceiptDate(tx, payment.id) : null,
        },
      });
    });
  }

  private async latestReceiptDate(tx: Prisma.TransactionClient, salePaymentId: string): Promise<Date | null> {
    const last = await tx.salePaymentReceipt.findFirst({
      where: { salePaymentId },
      orderBy: [{ paidAt: 'desc' }, { createdAt: 'desc' }],
      select: { paidAt: true },
    });
    return last?.paidAt ?? null;
  }

  // ─────── Automation (called by event handlers) ───────

  /**
   * When a milestone completes, stamp effectiveDueDate and flip SCHEDULED→DUE for
   * every ON_MILESTONE installment linked to it. This is the "installments linked
   * to construction milestones" behavior the client asked for. Idempotent.
   */
  async applyMilestoneCompletion(milestoneId: string, completedAt: Date) {
    const payments = await this.prisma.salePayment.findMany({
      where: { milestoneId, trigger: 'ON_MILESTONE', status: 'SCHEDULED' },
      select: { id: true, saleId: true },
    });
    for (const p of payments) {
      await this.prisma.salePayment.update({
        where: { id: p.id },
        data: { effectiveDueDate: completedAt, status: 'DUE' },
      });
      this.bus.emit({ type: 'salePayment.due', salePaymentId: p.id, saleId: p.saleId });
    }
    return payments.length;
  }

  /** When an interior project hands over, flip its TI (ON_HANDOVER) installment to DUE. */
  async applyInteriorHandover(interiorProjectId: string, at: Date) {
    const payments = await this.prisma.salePayment.findMany({
      where: { interiorProjectId, trigger: 'ON_HANDOVER', status: 'SCHEDULED' },
      select: { id: true, saleId: true },
    });
    for (const p of payments) {
      await this.prisma.salePayment.update({
        where: { id: p.id },
        data: { effectiveDueDate: at, status: 'DUE' },
      });
      this.bus.emit({ type: 'salePayment.due', salePaymentId: p.id, saleId: p.saleId });
    }
    return payments.length;
  }

  /**
   * A fit-out was cancelled before handover, so its TI installment no longer has a
   * trigger to be due. Revert UNPAID installments (DUE/OVERDUE, nothing collected)
   * back to SCHEDULED. Installments with money against them (PARTIALLY_PAID / PAID /
   * WAIVED) are left untouched — unwinding collected money is a separate refund concern.
   */
  async applyInteriorCancelled(interiorProjectId: string) {
    const reverted = await this.prisma.salePayment.updateMany({
      where: {
        interiorProjectId,
        trigger: 'ON_HANDOVER',
        status: { in: ['DUE', 'OVERDUE'] },
        paidAmount: 0,
      },
      data: { status: 'SCHEDULED', effectiveDueDate: null },
    });
    return reverted.count;
  }

  // ─────── Sale cancellation (S1) ───────

  /**
   * Total actually collected against this sale, as a Decimal.
   *
   * Called INSIDE the cancelling transaction so the figure the ledger reconciles against
   * is the figure that was true at that instant — a payment logged a millisecond later
   * belongs to the next decision, not this one. The result is then SNAPSHOTTED onto
   * SaleCancellation.totalCollected and never recomputed on read.
   */
  async sumCollected(tx: Prisma.TransactionClient, saleId: string): Promise<Prisma.Decimal> {
    const agg = await tx.salePayment.aggregate({
      where: { saleId },
      _sum: { paidAmount: true },
    });
    return new Prisma.Decimal(agg._sum.paidAmount ?? 0);
  }

  /**
   * Void the remainder of a cancelled sale's schedule.
   *
   * CANCELLED, not WAIVED: WAIVED means Prime FORGAVE an installment the buyer owed, and
   * that is a real commercial concession someone has to sign off. An installment on a
   * dead sale was never owed — the trigger it was waiting for will never fire. Bucketing
   * the two together would put cancelled scaffolding into the concessions report.
   *
   * Nothing is DELETED and nothing with money against it is touched: `paidAmount > 0` is
   * the record of what a buyer actually handed over, and the refund/penalty ledger is
   * what accounts for it. This is the same boundary applyInteriorCancelled draws above,
   * and this method is the "separate refund concern" that comment defers to.
   */
  async voidScheduleOnCancellation(
    tx: Prisma.TransactionClient,
    saleId: string,
  ): Promise<number> {
    const voided = await tx.salePayment.updateMany({
      where: {
        saleId,
        // PARTIALLY_PAID is absent by design as well as by the paidAmount guard: an
        // installment someone has part-paid is a live balance the ledger settles, not
        // scaffolding to void.
        status: { in: ['SCHEDULED', 'DUE', 'OVERDUE'] },
        paidAmount: 0,
      },
      data: { status: 'CANCELLED' },
    });
    return voided.count;
  }

  // ─────── Internal ───────

  private async getSale(saleId: string) {
    const sale = await this.prisma.sale.findFirst({
      where: { id: saleId, deletedAt: null },
      select: { id: true, salePrice: true },
    });
    if (!sale) throw new NotFoundException('Sale not found');
    return sale;
  }

  private async getPayment(id: string) {
    const payment = await this.prisma.salePayment.findUnique({ where: { id } });
    if (!payment) throw new NotFoundException('Sale payment not found');
    return payment;
  }

  private async nextSequence(saleId: string): Promise<number> {
    const last = await this.prisma.salePayment.findFirst({
      where: { saleId },
      orderBy: { sequence: 'desc' },
      select: { sequence: true },
    });
    return last ? last.sequence + 1 : 0;
  }

  /** Resolve an installment amount from an explicit amount or a % of the sale price. */
  private resolveAmount(
    amount: number | undefined,
    percentOfPrice: number | undefined,
    salePrice: Prisma.Decimal | null,
  ): number {
    if (amount != null) {
      if (!(amount > 0)) throw new BadRequestException('Installment amount must be positive');
      return amount;
    }
    if (percentOfPrice != null) {
      if (!(percentOfPrice > 0)) throw new BadRequestException('Installment percentage must be positive');
      if (salePrice == null) {
        throw new BadRequestException('Sale has no salePrice; cannot compute a percentage installment');
      }
      return (Number(salePrice) * percentOfPrice) / 100;
    }
    throw new BadRequestException('Provide either amount or percentOfPrice');
  }
}

/**
 * Prime's standard installment templates (percentages of salePrice), confirmed by the
 * client on 2026-08-14. Customisation is per-installment via addPayment rather than a
 * third template — a bespoke deal is a bespoke schedule, not another fixed split.
 */
export const PAYMENT_TEMPLATES = {
  '10-40-50': [
    { label: 'Deposit', percentOfPrice: 10, trigger: 'ON_SIGNING' as SalePaymentTrigger },
    { label: 'Construction', percentOfPrice: 40, trigger: 'FIXED_DATE' as SalePaymentTrigger },
    { label: 'Handover', percentOfPrice: 50, trigger: 'ON_HANDOVER' as SalePaymentTrigger },
  ],
  '30-40-30': [
    { label: 'Signing', percentOfPrice: 30, trigger: 'ON_SIGNING' as SalePaymentTrigger },
    { label: 'Structure', percentOfPrice: 40, trigger: 'FIXED_DATE' as SalePaymentTrigger },
    { label: 'Handover', percentOfPrice: 30, trigger: 'ON_HANDOVER' as SalePaymentTrigger },
  ],
} as const;

/** One payment received, as POST /sales/payments/:paymentId/log takes it. */
export interface LogPaymentInput {
  amount: number;
  /** The day the money arrived. Defaults to now; may be earlier, never later than today. */
  paidAt?: string;
  method?: string;
  reference?: string;
  notes?: string;
}

/** A payment date as the client sends it; see parsePastDate. Left out means now. */
export function parsePaidAt(value?: string): Date {
  if (!value) return new Date();
  return parsePastDate(value, 'A payment received cannot be dated in the future');
}

/**
 * What an installment with nothing paid against it is, from its dates: overdue once its
 * due date has passed, due once a milestone or handover has stamped one, otherwise still
 * scheduled. The same reading the daily payments check applies.
 */
function unpaidStatus(p: { dueDate: Date | null; effectiveDueDate: Date | null }): SalePaymentStatus {
  const due = p.effectiveDueDate ?? p.dueDate;
  if (due && due < new Date()) return 'OVERDUE';
  if (p.effectiveDueDate) return 'DUE';
  return 'SCHEDULED';
}
