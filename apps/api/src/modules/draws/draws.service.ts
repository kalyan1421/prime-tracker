import { Injectable, NotFoundException, BadRequestException, ForbiddenException } from '@nestjs/common';
import type {
  DrawStatus, DrawApprovalStep, DrawApprovalAction, DrawDocType, Prisma,
} from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { EncryptionService } from '../../common/encryption/encryption.service';
import { EventBus } from '../../common/events/event-bus.service';
import {
  canTransition, getTransition, actionReaching, APPROVAL_ACTIONS, DrawAction,
} from './draw-state-machine';

/**
 * Draw Request workflow service.
 *
 * Owns:
 *   - State machine transitions (validated against draw-state-machine.ts)
 *   - Approval log (audit trail of who acted at each step)
 *   - Document attachments (lender package)
 *   - Auto-creating Actuals when a draw is FUNDED — closes the loop
 *
 * The vanilla CRUD lives in LoansService; this service is for *workflow* actions.
 */
/** AuditEvent.action for a date correction on a locked draw. */
export const DRAW_DATES_CORRECTED = 'DRAW_DATES_CORRECTED';

@Injectable()
export class DrawsService {
  constructor(
    private prisma: PrismaService,
    private bus: EventBus,
    private encryption: EncryptionService,
  ) {}

  // ─────── Transitions ───────

  async submit(drawId: string, actorId: string, comment?: string) {
    const updated = await this.transition(drawId, 'submit', actorId, 'INTERNAL_FINANCE', 'APPROVED', comment);
    this.bus.emit({ type: 'drawRequest.submitted', drawId, step: 'INTERNAL_REVIEW' });
    return updated;
  }

  /**
   * `approvedAmount` is only passed by the legacy PATCH /loans/draws/:id/status route, which
   * has always let the approver record less than was requested; markFunded already posts
   * `approvedAmount ?? amount`. approvedDate/approvedById are the row's own record of the
   * sign-off: the legacy route always wrote them and /draws/:id/approve-internal never did,
   * so now that both run through here, both do.
   */
  async approveInternal(drawId: string, actorId: string, comment?: string, approvedAmount?: number) {
    const updated = await this.transition(
      drawId, 'approveInternal', actorId, 'INTERNAL_FOUNDER', 'APPROVED', comment,
      { approvedDate: new Date(), approvedById: actorId, ...(approvedAmount !== undefined && { approvedAmount }) },
    );
    this.bus.emit({ type: 'drawRequest.approved', drawId, approverId: actorId });
    return updated;
  }

  async returnForInfo(drawId: string, actorId: string, comment?: string) {
    return this.transition(drawId, 'returnForInfo', actorId, 'INTERNAL_FOUNDER', 'RETURNED_FOR_INFO', comment);
  }

  async submitToLender(drawId: string, actorId: string, canViewFinancial: boolean, comment?: string) {
    // Records that finance forwarded to lender. State stays APPROVED.
    const draw = await this.findById(drawId);
    if (draw.status !== 'APPROVED') {
      throw new BadRequestException('Draw must be APPROVED before submitting to lender');
    }
    await this.recordApproval(drawId, 'LENDER_SUBMITTED', 'APPROVED', actorId, comment);
    await this.prisma.drawRequest.update({
      where: { id: drawId },
      data: { submittedToLenderAt: new Date() },
    });
    this.bus.emit({ type: 'drawRequest.submitted', drawId, step: 'LENDER_SUBMITTED' });
    // Route is gated draw:edit, which PROJECT_MANAGER holds without loan:view/
    // financial:view — the response below must respect that, same as GET /draws/:id.
    return this.findById(drawId, canViewFinancial);
  }

  async markFunded(drawId: string, actorId: string, fundedAt?: Date) {
    const draw = await this.findById(drawId);
    if (!canTransition(draw.status, 'markFunded')) {
      throw new BadRequestException(`Cannot mark funded from status ${draw.status}`);
    }
    const fundedDate = fundedAt ?? new Date();
    if (Number.isNaN(fundedDate.getTime())) {
      throw new BadRequestException('fundedAt is not a valid date');
    }
    // A bare "YYYY-MM-DD" arrives as UTC midnight, which is already "tomorrow" in UTC on a
    // Texas evening — so allow a day of slack, and refuse anything beyond it.
    if (fundedDate.getTime() > Date.now() + 24 * 60 * 60 * 1000) {
      throw new BadRequestException('Funded date cannot be in the future');
    }

    const [updated] = await this.prisma.$transaction([
      this.prisma.drawRequest.update({
        where: { id: drawId },
        data: { status: 'FUNDED', fundedAt: fundedDate },
      }),
      this.prisma.drawApproval.create({
        data: {
          drawRequestId: drawId,
          step: 'LENDER_FUNDED',
          action: 'APPROVED',
          actorId,
          comment: 'Funds wired by lender',
        },
      }),
    ]);

    // Slice 9 wire-up: emit funded event so handlers can create Actuals + invalidate cache
    this.bus.emit({
      type: 'drawRequest.funded',
      drawId,
      loanId: draw.loanId,
      projectId: draw.projectId ?? '',
      amount: Number(draw.approvedAmount ?? draw.amount),
      fundedAt: fundedDate,
    });
    return updated;
  }

  /**
   * Correct the dates on a draw that has left DRAFT and is therefore locked (client
   * meeting, 16 Dec 2026: POW Leander Draw #1 carried a request date after Draw #2, and
   * every funded date was the day the draws were typed in). Only the dates move — the
   * amounts stay locked. Each correction is written to the audit log with the old and new
   * dates and the reason, and moving the funded date moves the funded spending entry
   * (the Actual posted for the draw) with it, so the cost lands in the right month.
   */
  async correctDates(
    drawId: string,
    actorId: string,
    input: { requestDate?: Date; fundedAt?: Date; reason: string },
  ) {
    const reason = input.reason?.trim();
    if (!reason) throw new BadRequestException('A reason is required to correct dates');
    if (!input.requestDate && !input.fundedAt) {
      throw new BadRequestException('Give the request date, the funded date, or both');
    }
    for (const [label, d] of [['Request date', input.requestDate], ['Funded date', input.fundedAt]] as const) {
      if (!d) continue;
      if (Number.isNaN(d.getTime())) throw new BadRequestException(`${label} is not a valid date`);
      // Same day of slack as markFunded: "YYYY-MM-DD" is UTC midnight.
      if (d.getTime() > Date.now() + 24 * 60 * 60 * 1000) {
        throw new BadRequestException(`${label} cannot be in the future`);
      }
    }

    const draw = await this.prisma.drawRequest.findUnique({
      where: { id: drawId },
      select: { id: true, status: true, drawNumber: true, loanId: true, projectId: true, requestDate: true, fundedAt: true },
    });
    if (!draw) throw new NotFoundException('Draw request not found');
    if (!['SUBMITTED', 'APPROVED', 'FUNDED'].includes(draw.status)) {
      throw new BadRequestException(
        draw.status === 'DRAFT'
          ? 'A draft draw is edited directly — open it and change the date'
          : `Dates cannot be corrected on a ${draw.status.toLowerCase()} draw`,
      );
    }
    if (input.fundedAt && draw.status !== 'FUNDED') {
      throw new BadRequestException('Only a funded draw has a funded date to correct');
    }

    const sameDay = (a?: Date | null, b?: Date | null) =>
      !!a && !!b && a.toISOString().slice(0, 10) === b.toISOString().slice(0, 10);
    const requestChanged = !!input.requestDate && !sameDay(input.requestDate, draw.requestDate);
    const fundedChanged = !!input.fundedAt && !sameDay(input.fundedAt, draw.fundedAt);
    if (!requestChanged && !fundedChanged) {
      throw new BadRequestException('Those are already the dates on this draw');
    }

    const newRequest = requestChanged ? input.requestDate! : draw.requestDate;
    const newFunded = fundedChanged ? input.fundedAt! : draw.fundedAt;
    if (newFunded && newRequest.getTime() > newFunded.getTime()) {
      throw new BadRequestException('The funded date cannot be before the request date');
    }

    const day = (d?: Date | null) => (d ? d.toISOString().slice(0, 10) : null);
    const [updated] = await this.prisma.$transaction([
      this.prisma.drawRequest.update({
        where: { id: drawId },
        data: {
          ...(requestChanged ? { requestDate: newRequest } : {}),
          ...(fundedChanged ? { fundedAt: newFunded } : {}),
        },
      }),
      this.prisma.auditEvent.create({
        data: {
          userId: actorId,
          action: DRAW_DATES_CORRECTED,
          entity: 'DrawRequest',
          entityId: drawId,
          oldValues: { requestDate: day(draw.requestDate), fundedAt: day(draw.fundedAt) },
          newValues: { requestDate: day(newRequest), fundedAt: day(newFunded) },
          metadata: { reason, drawNumber: draw.drawNumber, loanId: draw.loanId },
        },
      }),
      // The Actual posted when the draw was funded (draw-event-handlers onDrawFunded).
      // updateMany: a draw on a loan with no project never got one, and that is fine.
      ...(fundedChanged
        ? [this.prisma.actual.updateMany({ where: { qbTxnId: `draw:${drawId}` }, data: { txnDate: newFunded! } })]
        : []),
    ]);

    this.bus.emit({ type: 'drawRequest.datesCorrected', drawId, projectId: draw.projectId, fundedAtChanged: fundedChanged });
    return updated;
  }

  async reject(drawId: string, actorId: string, reason: string) {
    if (!reason?.trim()) {
      throw new BadRequestException('Rejection reason is required');
    }
    const draw = await this.findById(drawId);
    if (!canTransition(draw.status, 'reject')) {
      throw new BadRequestException(`Cannot reject from status ${draw.status}`);
    }
    const step: DrawApprovalStep =
      draw.status === 'SUBMITTED' ? 'INTERNAL_FOUNDER' : 'LENDER_FUNDED';
    return this.prisma.$transaction(async (tx) => {
      await tx.drawRequest.update({
        where: { id: drawId },
        data: { status: 'REJECTED', rejectionReason: reason },
      });
      return tx.drawApproval.create({
        data: { drawRequestId: drawId, step, action: 'REJECTED', actorId, comment: reason },
      });
    });
  }

  async cancel(drawId: string, actorId: string, comment?: string) {
    const draw = await this.findById(drawId);
    if (!canTransition(draw.status, 'cancel')) {
      throw new BadRequestException(`Cannot cancel from status ${draw.status}`);
    }
    return this.prisma.$transaction(async (tx) => {
      await tx.drawRequest.update({ where: { id: drawId }, data: { status: 'CANCELLED' } });
      return tx.drawApproval.create({
        data: {
          drawRequestId: drawId,
          step: 'INTERNAL_FOUNDER',
          action: 'REJECTED',
          actorId,
          comment: comment ?? 'Cancelled',
        },
      });
    });
  }

  /**
   * Drive the machine by TARGET status, for the deprecated PATCH /loans/draws/:id/status.
   *
   * That route used to write `status` straight onto the row behind only draw:edit, so a
   * Project Manager could take a draft to APPROVED with any approvedAmount, or to FUNDED —
   * which posts an Actual — with no document gate, no approval log and no draw:approve.
   * It now resolves the one action the machine allows towards that status and runs the
   * same method /draws/:id/* would, so the transition rules and the approval permission
   * live here only. `canApprove` is the caller's draw:approve.
   */
  async transitionTo(
    drawId: string,
    status: DrawStatus,
    actorId: string,
    opts: { canApprove: boolean; approvedAmount?: number; rejectionReason?: string },
  ) {
    const draw = await this.findById(drawId);
    const action = actionReaching(draw.status as DrawStatus, status);
    if (!action) {
      throw new BadRequestException(`Cannot move a draw from ${draw.status} to ${status}`);
    }
    if (APPROVAL_ACTIONS.has(action) && !opts.canApprove) {
      // Same wording PermissionsGuard uses, since this is the check it makes on /draws/:id/*.
      throw new ForbiddenException('Missing permissions: draw:approve');
    }
    switch (action) {
      case 'submit': return this.submit(drawId, actorId);
      case 'approveInternal': return this.approveInternal(drawId, actorId, undefined, opts.approvedAmount);
      case 'returnForInfo': return this.returnForInfo(drawId, actorId);
      case 'markFunded': return this.markFunded(drawId, actorId);
      case 'reject': return this.reject(drawId, actorId, opts.rejectionReason ?? '');
      case 'cancel': return this.cancel(drawId, actorId);
      // REJECTED → DRAFT has no route of its own; it lands where returnForInfo does.
      case 'revise': return this.transition(drawId, 'revise', actorId, 'INTERNAL_FOUNDER', 'RETURNED_FOR_INFO');
    }
  }

  // ─────── Documents ───────

  async attachDocument(input: {
    drawRequestId: string;
    documentType: DrawDocType;
    storagePath: string;
    filename: string;
    uploadedById: string;
  }) {
    return this.prisma.drawDocument.create({ data: input });
  }

  async removeDocument(documentId: string) {
    // Hard-delete — append-only doesn't apply to attachments since they're files
    return this.prisma.drawDocument.delete({ where: { id: documentId } });
  }

  async renameDocument(documentId: string, filename: string) {
    const trimmed = filename.trim();
    if (!trimmed) throw new BadRequestException('filename is required');
    const doc = await this.prisma.drawDocument.findUnique({ where: { id: documentId } });
    if (!doc) throw new NotFoundException('Document not found');
    return this.prisma.drawDocument.update({ where: { id: documentId }, data: { filename: trimmed } });
  }

  /**
   * Document checklist for a draw.
   * Returns each required type and whether at least one file of that type
   * has been uploaded. Drives the red-flag UI on the draw detail page.
   */
  async checklist(drawId: string): Promise<Array<{ type: DrawDocType; required: boolean; uploaded: number }>> {
    const REQUIRED: DrawDocType[] = ['LIEN_WAIVER', 'INSPECTION_REPORT', 'SWORN_STATEMENT', 'VENDOR_INVOICE'];
    const docs = await this.prisma.drawDocument.findMany({
      where: { drawRequestId: drawId },
      select: { documentType: true },
    });
    const counts: Record<string, number> = {};
    for (const d of docs) counts[d.documentType] = (counts[d.documentType] ?? 0) + 1;
    return REQUIRED.map((t) => ({ type: t, required: true, uploaded: counts[t] ?? 0 }));
  }

  // ─────── Reads ───────

  // Internal reuse (transition handlers below) always passes true — they're gated on
  // draw:approve/draw:edit already (stricter than plain draw:view) and only read
  // draw.status/draw.loanId, never forward loan financials to an HTTP response
  // themselves. Only the GET /draws/:id controller computes this from the caller's
  // real permissions.
  async findById(id: string, canViewFinancial = true) {
    const draw = await this.prisma.drawRequest.findUnique({
      where: { id },
      include: {
        // lender is encrypted — select the blob so it can be rehydrated below.
        loan: { select: { id: true, lender: true, projectId: true, encryptedFields: true } },
        approvals: {
          orderBy: { createdAt: 'asc' },
          include: { actor: { select: { id: true, name: true, email: true } } },
        },
        documents: {
          orderBy: { uploadedAt: 'desc' },
          include: { uploadedBy: { select: { id: true, name: true } } },
        },
      },
    });
    if (!draw) throw new NotFoundException('Draw request not found');
    const dateCorrections = await this.dateCorrections(id);
    if (!draw.loan) return { ...draw, dateCorrections };
    // This route is gated only on draw:view — CONSTRUCTION and PROJECT_MANAGER both
    // hold it without financial:view/loan:view ("Construction is fully blind to
    // financials"). lender/principalAmt/interestRate/currentBalance all live ONLY in
    // encryptedFields (the plain columns are left NULL on purpose — see the Loan
    // model) and decrypt together as one blob, so getting lender at all means
    // decrypting first, THEN dropping the financial fields for a viewer who
    // shouldn't see them — returning the raw (null) columns instead would just make
    // lender blank for everyone, which is what findDrawsByProject() below used to do.
    const decrypted = this.encryption.decryptLoan(draw.loan);
    const loan = canViewFinancial ? decrypted : { id: decrypted.id, lender: decrypted.lender };
    return { ...draw, loan, dateCorrections };
  }

  /** The date corrections made on a draw, newest first — shown as its history. */
  private async dateCorrections(drawId: string) {
    const rows = await this.prisma.auditEvent.findMany({
      where: { entity: 'DrawRequest', entityId: drawId, action: DRAW_DATES_CORRECTED },
      orderBy: { createdAt: 'desc' },
      select: {
        id: true, createdAt: true, oldValues: true, newValues: true, metadata: true,
        user: { select: { id: true, name: true } },
      },
    });
    return rows.map((r) => ({
      id: r.id,
      at: r.createdAt,
      by: r.user,
      from: r.oldValues as { requestDate: string | null; fundedAt: string | null } | null,
      to: r.newValues as { requestDate: string | null; fundedAt: string | null } | null,
      reason: (r.metadata as { reason?: string } | null)?.reason ?? null,
    }));
  }

  // ─────── Internal ───────

  private async transition(
    drawId: string,
    action: DrawAction,
    actorId: string,
    step: DrawApprovalStep,
    actionOnAudit: DrawApprovalAction,
    comment?: string,
    extra: Prisma.DrawRequestUncheckedUpdateInput = {},
  ) {
    const draw = await this.findById(drawId);
    const t = getTransition(draw.status as DrawStatus, action);
    if (!t) {
      throw new BadRequestException(`Cannot ${action} from status ${draw.status}`);
    }

    // Required-doc gate
    if (t.requiredDocs?.length) {
      const docs = await this.prisma.drawDocument.findMany({
        where: { drawRequestId: drawId },
        select: { documentType: true },
      });
      const haveTypes = new Set(docs.map((d) => d.documentType));
      const missing = t.requiredDocs.filter((rt) => !haveTypes.has(rt as DrawDocType));
      if (missing.length) {
        throw new BadRequestException(
          `Missing required documents to ${action}: ${missing.join(', ')}`,
        );
      }
    }

    return this.prisma.$transaction(async (tx) => {
      const updated = await tx.drawRequest.update({
        where: { id: drawId },
        data: { ...extra, status: t.to },
      });
      await tx.drawApproval.create({
        data: {
          drawRequestId: drawId,
          step,
          action: actionOnAudit,
          actorId,
          comment,
        },
      });
      return updated;
    });
  }

  private async recordApproval(
    drawId: string,
    step: DrawApprovalStep,
    actionOnAudit: DrawApprovalAction,
    actorId: string,
    comment?: string,
  ) {
    return this.prisma.drawApproval.create({
      data: { drawRequestId: drawId, step, action: actionOnAudit, actorId, comment },
    });
  }
}
