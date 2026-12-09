import { BadRequestException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { parsePastDate } from './past-date';

type Db = Prisma.TransactionClient | PrismaService;

/** The fields of a sale that its stage history follows. */
export interface SaleStageSnapshot {
  status: string;
  loiDate: Date | null;
  contractDate: Date | null;
  closingDate: Date | null;
}

/** A sale stage that has its own date column, and that column. */
const STAGE_DATE: ReadonlyArray<{ kind: 'LOI_SIGNED' | 'UNDER_CONTRACT' | 'CLOSED'; field: keyof SaleStageSnapshot }> = [
  { kind: 'LOI_SIGNED', field: 'loiDate' },
  { kind: 'UNDER_CONTRACT', field: 'contractDate' },
  { kind: 'CLOSED', field: 'closingDate' },
];

/** How far along the pipeline each stage is. CANCELLED is off the ladder. */
const STAGE_RANK: Record<string, number> = { PROSPECT: 0, LOI_SIGNED: 1, UNDER_CONTRACT: 2, CLOSED: 3 };

export const LEASE_EVENT_KINDS = ['LOI_SIGNED', 'LEASE_SIGNED'] as const;
export type LeaseEventKind = (typeof LEASE_EVENT_KINDS)[number];

const sameDay = (a: Date | null, b: Date | null) =>
  (a?.getTime() ?? null) === (b?.getTime() ?? null);

const EVENT_SELECT = {
  id: true, saleId: true, leaseId: true, kind: true, fromStatus: true, occurredAt: true,
  source: true, note: true, createdAt: true, updatedAt: true,
  recordedBy: { select: { id: true, name: true } },
} satisfies Prisma.DealEventSelect;

/**
 * The dated stage history of sales and leases (December plan, phase 3).
 *
 * Sale events are not entered by hand. SalesService calls recordSaleChange after every
 * write that can move a sale, and the history follows the sale:
 *   - a status change writes one event for the stage moved into, dated from that stage's
 *     own date column when it has one (LOI date, contract date, closing date), else now;
 *   - a stage the sale has reached whose date is filled in but has no event yet (a sale
 *     created straight at Under contract with an LOI date) gets one;
 *   - a corrected date column moves the latest event of that kind with it.
 * Correcting an event's date (updateEvent) writes the column back, so the two never
 * disagree about when the contract was signed.
 *
 * Lease events are lighter: LEASE_SIGNED is written when a lease becomes ACTIVE, and an
 * LOI on a lease (which has no LOI stage of its own) is entered by hand.
 *
 * Depends only on PrismaService, so it is provided directly where needed, the same way as
 * CommissionInstallmentService.
 */
@Injectable()
export class DealEventService {
  private readonly logger = new Logger(DealEventService.name);

  constructor(private prisma: PrismaService) {}

  listForSale(saleId: string) {
    return this.prisma.dealEvent.findMany({
      where: { saleId },
      orderBy: [{ occurredAt: 'asc' }, { createdAt: 'asc' }],
      select: EVENT_SELECT,
    });
  }

  listForLease(leaseId: string) {
    return this.prisma.dealEvent.findMany({
      where: { leaseId },
      orderBy: [{ occurredAt: 'asc' }, { createdAt: 'asc' }],
      select: EVENT_SELECT,
    });
  }

  /**
   * Bring a sale's history in step with a write. `before` is null for a sale just created.
   * Never throws: the sale write it follows has already committed, and failing the request
   * now would tell the user a saved change did not save. A miss is logged instead.
   */
  async recordSaleChange(
    saleId: string,
    before: SaleStageSnapshot | null,
    after: SaleStageSnapshot,
    userId?: string | null,
    db: Db = this.prisma,
  ) {
    try {
      await this.applySaleChange(db, saleId, before, after, userId ?? null);
    } catch (e) {
      this.logger.error(`Could not record stage history for sale ${saleId}: ${(e as Error).message}`);
    }
  }

  private async applySaleChange(
    db: Db,
    saleId: string,
    before: SaleStageSnapshot | null,
    after: SaleStageSnapshot,
    userId: string | null,
  ) {
    const dateFor = (kind: string): Date | null =>
      STAGE_DATE.find((s) => s.kind === kind) ? (after[STAGE_DATE.find((s) => s.kind === kind)!.field] as Date | null) : null;

    // 1. The status moved: one event for the stage it moved into. A new sale that starts
    //    as a prospect has moved nowhere yet.
    const statusMoved = before ? before.status !== after.status : after.status !== 'PROSPECT';
    if (statusMoved) {
      // Dated from the stage's own column, except when that date already belongs to an
      // earlier visit to the same stage (the deal went back and has come forward again
      // without the date being changed), or the move is backwards: then it is today.
      const movingBack = !!before && (STAGE_RANK[after.status] ?? -1) < (STAGE_RANK[before.status] ?? -1);
      let occurredAt = movingBack ? null : dateFor(after.status);
      if (occurredAt) {
        const reused = await db.dealEvent.count({ where: { saleId, kind: after.status, occurredAt } });
        if (reused > 0) occurredAt = null;
      }
      await db.dealEvent.create({
        data: {
          saleId,
          kind: after.status,
          fromStatus: before?.status ?? null,
          occurredAt: occurredAt ?? new Date(),
          source: 'AUTO',
          recordedById: userId,
        },
      });
    }

    for (const { kind, field } of STAGE_DATE) {
      const date = after[field] as Date | null;
      const latest = await db.dealEvent.findFirst({
        where: { saleId, kind },
        orderBy: [{ occurredAt: 'desc' }, { createdAt: 'desc' }],
        select: { id: true, occurredAt: true, source: true },
      });

      // 2. A stage the sale has passed, with its date filled in, but no event for it.
      //    Only on the ladder: a cancelled sale's dates may be expectations that never
      //    happened, and the closing date is an EXPECTED date until the sale closes.
      const reached = (STAGE_RANK[after.status] ?? -1) >= STAGE_RANK[kind];
      if (!latest) {
        if (date && reached) {
          await db.dealEvent.create({
            data: { saleId, kind, occurredAt: date, source: 'AUTO', recordedById: userId },
          });
        }
        continue;
      }

      // 3. The date column was corrected: the latest event of that kind follows it.
      if (before && date && !sameDay(before[field] as Date | null, date) && !sameDay(latest.occurredAt, date)) {
        await db.dealEvent.update({
          where: { id: latest.id },
          // A backfilled step's note explains a stand-in date; a real one makes it untrue.
          data: { occurredAt: date, ...(latest.source === 'BACKFILL' ? { note: null } : {}) },
        });
      }
    }
  }

  /**
   * A lease became ACTIVE: the day it was signed. Dated today; corrected afterwards from
   * the lease's history if it was signed earlier. Never throws, for the same reason as
   * recordSaleChange.
   */
  async recordLeaseSigned(leaseId: string, fromStatus: string | null, userId?: string | null, db: Db = this.prisma) {
    try {
      await db.dealEvent.create({
        data: {
          leaseId, kind: 'LEASE_SIGNED', fromStatus, occurredAt: new Date(), source: 'AUTO',
          recordedById: userId ?? null,
        },
      });
    } catch (e) {
      this.logger.error(`Could not record the signing of lease ${leaseId}: ${(e as Error).message}`);
    }
  }

  /** Enter a step on a lease by hand: an LOI, or a signing date the system missed. */
  async addLeaseEvent(
    leaseId: string,
    input: { kind: LeaseEventKind; occurredAt: string; note?: string },
    userId?: string | null,
  ) {
    const lease = await this.prisma.lease.findFirst({ where: { id: leaseId, deletedAt: null }, select: { id: true } });
    if (!lease) throw new NotFoundException('Lease not found');
    const occurredAt = this.parseDate(input.occurredAt);
    return this.prisma.dealEvent.create({
      data: {
        leaseId, kind: input.kind, occurredAt, source: 'MANUAL', note: input.note?.trim() || null,
        recordedById: userId ?? null,
      },
      select: EVENT_SELECT,
    });
  }

  /**
   * Correct the date or note of a step. For a sale stage with its own date column, the
   * latest event of that kind is the one the column describes, so moving it writes the
   * column too, in the same transaction. Earlier events of the same kind (a deal that went
   * back and came forward again) are history and move alone.
   */
  async updateEvent(id: string, input: { occurredAt?: string; note?: string | null }, scope: 'sale' | 'lease') {
    const event = await this.prisma.dealEvent.findUnique({ where: { id } });
    // Scoped to the controller it came through, so a lease step can't be edited with
    // sales rights or the other way round.
    if (!event || (scope === 'sale' ? !event.saleId : !event.leaseId)) throw new NotFoundException('Stage not found');
    const occurredAt = input.occurredAt !== undefined ? this.parseDate(input.occurredAt) : undefined;
    const note = input.note === undefined ? undefined : (input.note?.trim() || null);

    return this.prisma.$transaction(async (tx) => {
      if (occurredAt && event.saleId) {
        const stage = STAGE_DATE.find((s) => s.kind === event.kind);
        if (stage) {
          const latest = await tx.dealEvent.findFirst({
            where: { saleId: event.saleId, kind: event.kind },
            orderBy: [{ occurredAt: 'desc' }, { createdAt: 'desc' }],
            select: { id: true },
          });
          if (latest?.id === id) {
            await tx.sale.update({
              where: { id: event.saleId },
              data: { [stage.field]: occurredAt, lastActivityAt: new Date() },
            });
          }
        }
      }
      // A backfilled step's note explains a stand-in date; correcting the date makes it
      // untrue, so it goes unless the same request writes a note of its own.
      const clearStandInNote = occurredAt && note === undefined && event.source === 'BACKFILL';
      return tx.dealEvent.update({
        where: { id },
        data: {
          ...(occurredAt ? { occurredAt } : {}),
          ...(note !== undefined ? { note } : clearStandInNote ? { note: null } : {}),
        },
        select: EVENT_SELECT,
      });
    });
  }

  /**
   * Remove a step entered by hand. One written by a status change is the record of that
   * change; it is corrected, never deleted, so the history cannot be edited into a story
   * that did not happen.
   */
  async removeEvent(id: string, scope: 'sale' | 'lease') {
    const event = await this.prisma.dealEvent.findUnique({
      where: { id }, select: { id: true, source: true, saleId: true, leaseId: true },
    });
    if (!event || (scope === 'sale' ? !event.saleId : !event.leaseId)) throw new NotFoundException('Stage not found');
    if (event.source !== 'MANUAL') {
      throw new BadRequestException('Only a step entered by hand can be removed. Correct its date instead.');
    }
    await this.prisma.dealEvent.delete({ where: { id } });
    return { removed: true };
  }

  private parseDate(value: string): Date {
    return parsePastDate(value, 'A step that has happened cannot be dated in the future');
  }
}
