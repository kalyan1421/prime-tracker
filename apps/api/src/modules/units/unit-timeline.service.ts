import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { StorageService } from '../../common/storage/storage.service';
import { LEADERSHIP_ROLES } from '../notifications/notifications.service';

/**
 * One thread per unit, from the first enquiry to the last payment (December plan, phase 4).
 *
 * The story of a unit used to be split four ways: the sale card on Overview, site updates
 * and comments on Activity, tenancies on History, enquiries on Leads, and nothing at all
 * for LOI dates, part payments, rent received or posts on the Updates board. This merges
 * them, newest first, into entries of one shape.
 *
 * Every source is read only when the viewer could read it through its own endpoint: the
 * permission checks below are the same ones those routes declare, and "Leadership Only"
 * Updates posts follow the board's own rule. A viewer without sales rights sees the
 * unit's site updates and notes, not its buyers or what they paid.
 *
 * Read-only. Writing still goes through each record's own route (a note is a unit
 * comment, a payment is a receipt, a stage is a sale update), so the checks and side
 * effects of those routes still apply; the web composer just puts them in one place.
 */

export type TimelineCategory = 'LEADS' | 'DEAL' | 'PAYMENTS' | 'SITE' | 'NOTES' | 'FILES';
export const TIMELINE_CATEGORIES: TimelineCategory[] = ['LEADS', 'DEAL', 'PAYMENTS', 'SITE', 'NOTES', 'FILES'];

export interface TimelineEntry {
  /** Unique across sources: `${type}:${rowId}`. */
  id: string;
  type:
    | 'lead' | 'lead_activity' | 'lead_comment' | 'site_visit'
    | 'deal_stage' | 'lease_started' | 'lease_ended'
    | 'sale_receipt' | 'rent_payment' | 'obligation_payment' | 'commission_payment'
    | 'site_update' | 'comment' | 'update_post' | 'document';
  category: TimelineCategory;
  at: Date;
  title: string;
  detail: string | null;
  actor: { id: string; name: string } | null;
  amount: number | null;
  /** The record the entry is about, for a link. */
  ref: { kind: string; id: string } | null;
  extra?: Record<string, unknown>;
}

export interface TimelineViewer {
  userId: string;
  role: string;
  permissions: string[];
}

/** Rows read per source. A unit has tens of each, not thousands; the cap guards a runaway. */
const PER_SOURCE = 300;
const PHOTOS_PER_UPDATE = 4;

const STAGE_TITLE: Record<string, string> = {
  PROSPECT: 'Sale back to prospect',
  LOI_SIGNED: 'LOI signed',
  UNDER_CONTRACT: 'Under contract',
  CLOSED: 'Sale closed',
  CANCELLED: 'Sale cancelled',
  LEASE_SIGNED: 'Lease signed',
};

const VISIT_TITLE: Record<string, string> = {
  REQUESTED: 'Site visit requested',
  CONFIRMED: 'Site visit booked',
  COMPLETED: 'Site visit done',
  NO_SHOW: 'Site visit: no-show',
  REJECTED: 'Site visit declined',
  CANCELLED: 'Site visit cancelled',
  RESCHEDULED: 'Site visit moved',
};

const ACTIVITY_TITLE: Record<string, string> = {
  CALL: 'Call', EMAIL: 'Email', MEETING: 'Meeting', SITE_VISIT: 'Site visit',
  FOLLOW_UP: 'Follow-up', NOTE: 'Note', STATUS_CHANGE: 'Status changed',
};

const OBLIGATION_TITLE: Record<string, string> = {
  SECURITY_DEPOSIT: 'Security deposit',
  TI_ALLOWANCE: 'TI allowance',
  OTHER: 'Lease payment',
};

const METHOD_LABEL: Record<string, string> = {
  WIRE: 'Wire', ACH: 'ACH', CHECK: 'Check', CASH: 'Cash', CARD: 'Card', OTHER: 'Other', ADJUSTMENT: 'Adjustment',
};

const titleCase = (s: string) =>
  s.toLowerCase().split('_').map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join(' ');

const money = (n: number) =>
  `$${n.toLocaleString('en-US', { minimumFractionDigits: n % 1 ? 2 : 0, maximumFractionDigits: 2 })}`;

const joinParts = (...parts: Array<string | null | undefined | false>) =>
  parts.filter(Boolean).join(' · ') || null;

const dayLabel = (d: Date) =>
  d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });

const monthLabel = (d: Date) =>
  d.toLocaleDateString('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' });

const person = (u: { id: string; name: string | null } | null | undefined) =>
  u ? { id: u.id, name: u.name ?? 'Someone' } : null;

@Injectable()
export class UnitTimelineService {
  private readonly logger = new Logger(UnitTimelineService.name);

  constructor(private prisma: PrismaService, private storage: StorageService) {}

  async getTimeline(unitId: string, viewer: TimelineViewer) {
    const unit = await this.prisma.unit.findFirst({
      where: { id: unitId, deletedAt: null },
      select: { id: true },
    });
    if (!unit) throw new NotFoundException('Unit not found');

    const can = (p: string) => viewer.permissions.includes(p);
    const sources: Array<Promise<TimelineEntry[]>> = [];
    if (can('lead:view')) sources.push(this.leads(unitId));
    if (can('siteVisit:view')) sources.push(this.siteVisits(unitId));
    if (can('sales:view')) sources.push(this.saleStages(unitId), this.saleReceipts(unitId));
    if (can('lease:view')) sources.push(this.leaseSteps(unitId), this.rentPayments(unitId), this.obligationPayments(unitId));
    if (can('broker:view')) sources.push(this.commissionPayments(unitId, can('sales:view'), can('lease:view')));
    if (can('dailylog:view')) sources.push(this.siteUpdates(unitId));
    if (can('comment:view')) sources.push(this.comments(unitId));
    if (can('updateBoard:view')) sources.push(this.updatePosts(unitId, viewer));
    if (can('document:view')) sources.push(this.documents(unitId));

    // One source failing (a storage outage while signing photos, say) should cost that
    // source, not the whole thread.
    const settled = await Promise.allSettled(sources);
    const entries: TimelineEntry[] = [];
    let partial = false;
    for (const r of settled) {
      if (r.status === 'fulfilled') entries.push(...r.value);
      else {
        partial = true;
        this.logger.error(`Unit ${unitId} timeline: a source failed: ${(r.reason as Error)?.message ?? r.reason}`);
      }
    }
    entries.sort((a, b) => b.at.getTime() - a.at.getTime() || a.id.localeCompare(b.id));

    const counts = Object.fromEntries(TIMELINE_CATEGORIES.map((c) => [c, 0])) as Record<TimelineCategory, number>;
    for (const e of entries) counts[e.category] += 1;
    return { entries, counts, partial };
  }

  // ── Leads ────────────────────────────────────────────────────────────────

  /** Enquiries on this unit, by its own unit or as one of several units of interest. */
  private leadWhere(unitId: string): Prisma.LeadWhereInput {
    return { OR: [{ unitId }, { unitInterests: { some: { unitId } } }] };
  }

  private async leads(unitId: string): Promise<TimelineEntry[]> {
    const leads = await this.prisma.lead.findMany({
      where: this.leadWhere(unitId),
      take: PER_SOURCE,
      orderBy: { createdAt: 'desc' },
      select: {
        id: true, name: true, source: true, status: true, createdAt: true,
        campaign: { select: { name: true } },
        broker: { select: { name: true } },
        assignedUser: { select: { id: true, name: true } },
        createdByUser: { select: { id: true, name: true } },
        activities: {
          take: PER_SOURCE, orderBy: { occurredAt: 'desc' },
          select: { id: true, type: true, note: true, occurredAt: true, createdByUser: { select: { id: true, name: true } } },
        },
        comments: {
          take: PER_SOURCE, orderBy: { createdAt: 'desc' },
          select: { id: true, content: true, createdAt: true, author: { select: { id: true, name: true } } },
        },
      },
    });
    const out: TimelineEntry[] = [];
    for (const l of leads) {
      const who = l.name || 'Unnamed lead';
      const ref = { kind: 'lead', id: l.id };
      out.push({
        id: `lead:${l.id}`, type: 'lead', category: 'LEADS', at: l.createdAt,
        title: `New lead: ${who}`,
        detail: joinParts(
          l.campaign?.name ? `From ${l.campaign.name}` : `Source: ${titleCase(l.source)}`,
          l.broker?.name && `Broker ${l.broker.name}`,
          l.assignedUser?.name && `Assigned to ${l.assignedUser.name}`,
        ),
        actor: person(l.createdByUser), amount: null, ref, extra: { leadStatus: l.status },
      });
      for (const a of l.activities) {
        out.push({
          id: `lead_activity:${a.id}`, type: 'lead_activity', category: 'LEADS', at: a.occurredAt,
          title: `${ACTIVITY_TITLE[a.type] ?? titleCase(a.type)} · ${who}`,
          detail: a.note || null, actor: person(a.createdByUser), amount: null, ref,
        });
      }
      for (const c of l.comments) {
        out.push({
          id: `lead_comment:${c.id}`, type: 'lead_comment', category: 'LEADS', at: c.createdAt,
          title: `Note on ${who}`, detail: c.content, actor: person(c.author), amount: null, ref,
        });
      }
    }
    return out;
  }

  private async siteVisits(unitId: string): Promise<TimelineEntry[]> {
    const visits = await this.prisma.siteVisit.findMany({
      where: { unitId },
      take: PER_SOURCE,
      orderBy: { startsAt: 'desc' },
      select: {
        id: true, status: true, startsAt: true, completedAt: true, outcomeNote: true, requestNote: true,
        lead: { select: { id: true, name: true } },
        host: { select: { id: true, name: true } },
      },
    });
    return visits.map((v) => ({
      id: `site_visit:${v.id}`, type: 'site_visit' as const, category: 'LEADS' as const,
      at: v.completedAt ?? v.startsAt,
      title: `${VISIT_TITLE[v.status] ?? 'Site visit'}${v.lead?.name ? ` · ${v.lead.name}` : ''}`,
      detail: v.outcomeNote || v.requestNote || null,
      actor: person(v.host), amount: null,
      ref: v.lead ? { kind: 'lead', id: v.lead.id } : null,
      extra: { visitStatus: v.status, startsAt: v.startsAt },
    }));
  }

  // ── Deal ─────────────────────────────────────────────────────────────────

  private async saleStages(unitId: string): Promise<TimelineEntry[]> {
    const events = await this.prisma.dealEvent.findMany({
      where: { sale: { unitId, deletedAt: null } },
      take: PER_SOURCE,
      orderBy: { occurredAt: 'desc' },
      select: {
        id: true, kind: true, occurredAt: true, note: true, source: true,
        recordedBy: { select: { id: true, name: true } },
        sale: { select: { id: true, buyer: true, salePrice: true } },
      },
    });
    return events.map((e) => {
      const price = e.sale?.salePrice != null ? Number(e.sale.salePrice) : null;
      const withPrice = ['LOI_SIGNED', 'UNDER_CONTRACT', 'CLOSED'].includes(e.kind);
      return {
        id: `deal_stage:${e.id}`, type: 'deal_stage' as const, category: 'DEAL' as const, at: e.occurredAt,
        title: `${STAGE_TITLE[e.kind] ?? titleCase(e.kind)}${withPrice && price ? `, ${money(price)}` : ''}`,
        detail: joinParts(e.sale?.buyer && `Buyer ${e.sale.buyer}`, e.note),
        actor: person(e.recordedBy), amount: null,
        ref: e.sale ? { kind: 'sale', id: e.sale.id } : null,
        extra: { stage: e.kind, source: e.source, eventId: e.id },
      };
    });
  }

  /** Lease steps (LOI, signing), the start of each tenancy, and how each one ended. */
  private async leaseSteps(unitId: string): Promise<TimelineEntry[]> {
    const now = new Date();
    const leases = await this.prisma.lease.findMany({
      where: { unitId, deletedAt: null },
      take: PER_SOURCE,
      select: {
        id: true, tenantName: true, tenantBrand: true, monthlyRent: true, status: true,
        leaseStart: true, leaseEnd: true, terminationDate: true, terminationReason: true,
        events: {
          orderBy: { occurredAt: 'desc' },
          select: { id: true, kind: true, occurredAt: true, note: true, source: true, recordedBy: { select: { id: true, name: true } } },
        },
      },
    });
    const out: TimelineEntry[] = [];
    for (const l of leases) {
      const tenant = l.tenantBrand || l.tenantName || 'Tenant';
      const rent = l.monthlyRent != null ? `${money(Number(l.monthlyRent))}/mo` : null;
      const ref = { kind: 'lease', id: l.id };
      for (const e of l.events) {
        out.push({
          id: `deal_stage:${e.id}`, type: 'deal_stage', category: 'DEAL', at: e.occurredAt,
          title: `${e.kind === 'LOI_SIGNED' ? 'Lease LOI signed' : STAGE_TITLE[e.kind] ?? titleCase(e.kind)} · ${tenant}`,
          detail: joinParts(rent, e.note), actor: person(e.recordedBy), amount: null, ref,
          extra: { stage: e.kind, source: e.source, eventId: e.id },
        });
      }
      // A draft has not started anything, and a start in the future has not happened yet.
      if (l.status !== 'DRAFT' && l.leaseStart <= now) {
        out.push({
          id: `lease_started:${l.id}`, type: 'lease_started', category: 'DEAL', at: l.leaseStart,
          title: `Lease started · ${tenant}`,
          detail: joinParts(rent, `until ${dayLabel(l.leaseEnd)}`),
          actor: null, amount: null, ref,
        });
      }
      const ended = l.terminationDate ?? (l.status === 'EXPIRED' ? l.leaseEnd : null);
      if (ended && ended <= now) {
        out.push({
          id: `lease_ended:${l.id}`, type: 'lease_ended', category: 'DEAL', at: ended,
          title: `${l.terminationDate ? 'Tenancy ended' : 'Lease expired'} · ${tenant}`,
          detail: l.terminationReason ? titleCase(l.terminationReason) : null,
          actor: null, amount: null, ref,
        });
      }
    }
    return out;
  }

  // ── Payments ─────────────────────────────────────────────────────────────

  private async saleReceipts(unitId: string): Promise<TimelineEntry[]> {
    const receipts = await this.prisma.salePaymentReceipt.findMany({
      where: { sale: { unitId, deletedAt: null } },
      take: PER_SOURCE,
      orderBy: { paidAt: 'desc' },
      select: {
        id: true, amount: true, paidAt: true, method: true, reference: true, notes: true, source: true,
        recordedBy: { select: { id: true, name: true } },
        salePayment: { select: { label: true } },
        sale: { select: { id: true, buyer: true } },
      },
    });
    return receipts.map((r) => ({
      id: `sale_receipt:${r.id}`, type: 'sale_receipt' as const, category: 'PAYMENTS' as const, at: r.paidAt,
      title: `${money(Number(r.amount))} received${r.salePayment?.label ? ` · ${r.salePayment.label}` : ''}`,
      detail: joinParts(
        r.sale?.buyer && `From ${r.sale.buyer}`,
        r.method && (METHOD_LABEL[r.method] ?? r.method),
        r.reference && `Ref ${r.reference}`,
        r.source === 'BACKFILL' ? 'Recorded before receipts were kept; the date is approximate' : r.notes,
      ),
      actor: r.source === 'BACKFILL' ? null : person(r.recordedBy),
      amount: Number(r.amount),
      ref: r.sale ? { kind: 'sale', id: r.sale.id } : null,
      extra: { source: r.source },
    }));
  }

  private async rentPayments(unitId: string): Promise<TimelineEntry[]> {
    const invoices = await this.prisma.leaseRentInvoice.findMany({
      where: { lease: { unitId, deletedAt: null }, amountPaid: { gt: 0 }, paidAt: { not: null }, voidedAt: null },
      take: PER_SOURCE,
      orderBy: { paidAt: 'desc' },
      select: {
        id: true, periodMonth: true, amountDue: true, amountPaid: true, paidAt: true, method: true, reference: true,
        recordedBy: { select: { id: true, name: true } },
        lease: { select: { id: true, tenantName: true, tenantBrand: true } },
      },
    });
    return invoices.map((i) => {
      const part = Number(i.amountPaid) < Number(i.amountDue);
      return {
        id: `rent_payment:${i.id}`, type: 'rent_payment' as const, category: 'PAYMENTS' as const, at: i.paidAt!,
        title: `${part ? 'Part rent' : 'Rent'} for ${monthLabel(i.periodMonth)} received, ${money(Number(i.amountPaid))}`,
        detail: joinParts(
          i.lease && `From ${i.lease.tenantBrand || i.lease.tenantName}`,
          i.method && (METHOD_LABEL[i.method] ?? i.method),
          i.reference && `Ref ${i.reference}`,
          part && `${money(Number(i.amountDue) - Number(i.amountPaid))} still due`,
        ),
        actor: person(i.recordedBy), amount: Number(i.amountPaid),
        ref: i.lease ? { kind: 'lease', id: i.lease.id } : null,
      };
    });
  }

  private async obligationPayments(unitId: string): Promise<TimelineEntry[]> {
    const payments = await this.prisma.leaseObligationPayment.findMany({
      where: { obligation: { lease: { unitId, deletedAt: null } } },
      take: PER_SOURCE,
      orderBy: { paidAt: 'desc' },
      select: {
        id: true, amount: true, paidAt: true, method: true, reference: true, notes: true,
        recordedBy: { select: { id: true, name: true } },
        obligation: {
          select: {
            kind: true, direction: true,
            lease: { select: { id: true, tenantName: true, tenantBrand: true } },
          },
        },
      },
    });
    return payments.map((p) => {
      const what = OBLIGATION_TITLE[p.obligation.kind] ?? 'Lease payment';
      const toTenant = p.obligation.direction === 'TO_TENANT';
      const tenant = p.obligation.lease.tenantBrand || p.obligation.lease.tenantName;
      return {
        id: `obligation_payment:${p.id}`, type: 'obligation_payment' as const, category: 'PAYMENTS' as const, at: p.paidAt,
        title: `${what} ${toTenant ? 'paid out' : 'received'}, ${money(Number(p.amount))}`,
        detail: joinParts(
          tenant && `${toTenant ? 'To' : 'From'} ${tenant}`,
          p.method && (METHOD_LABEL[p.method] ?? p.method),
          p.reference && `Ref ${p.reference}`,
          p.notes,
        ),
        actor: person(p.recordedBy), amount: Number(p.amount),
        ref: { kind: 'lease', id: p.obligation.lease.id },
        extra: { direction: p.obligation.direction },
      };
    });
  }

  /** Commission paid on this unit's deals. Only the deal kinds the viewer can see. */
  private async commissionPayments(unitId: string, sales: boolean, leases: boolean): Promise<TimelineEntry[]> {
    const or: Prisma.CommissionInstallmentWhereInput[] = [
      ...(sales ? [{ sale: { unitId, deletedAt: null } }] : []),
      ...(leases ? [{ lease: { unitId, deletedAt: null } }] : []),
    ];
    if (or.length === 0) return [];
    const rows = await this.prisma.commissionInstallment.findMany({
      where: { paidAt: { not: null }, OR: or },
      take: PER_SOURCE,
      orderBy: { paidAt: 'desc' },
      select: {
        id: true, amount: true, paidAt: true, notes: true, saleId: true, leaseId: true,
        broker: { select: { id: true, name: true } },
      },
    });
    return rows.map((c) => ({
      id: `commission_payment:${c.id}`, type: 'commission_payment' as const, category: 'PAYMENTS' as const, at: c.paidAt!,
      title: `Commission paid to ${c.broker.name}, ${money(Number(c.amount))}`,
      detail: c.notes || null, actor: null, amount: Number(c.amount),
      ref: { kind: 'broker', id: c.broker.id },
      extra: { saleId: c.saleId, leaseId: c.leaseId },
    }));
  }

  // ── Site, notes, files ───────────────────────────────────────────────────

  private async siteUpdates(unitId: string): Promise<TimelineEntry[]> {
    const logs = await this.prisma.dailyLog.findMany({
      where: { unitId, parentId: null },
      take: PER_SOURCE,
      orderBy: { logDate: 'desc' },
      select: {
        id: true, logDate: true, notes: true, source: true,
        author: { select: { id: true, name: true } },
        stage: { select: { label: true } },
        photos: { orderBy: { uploadedAt: 'asc' }, select: { id: true, storagePath: true, caption: true } },
        _count: { select: { replies: true } },
      },
    });
    return Promise.all(logs.map(async (l) => ({
      id: `site_update:${l.id}`, type: 'site_update' as const, category: 'SITE' as const, at: l.logDate,
      title: l.stage?.label ? `Site update · ${l.stage.label}` : 'Site update',
      detail: l.notes || null, actor: person(l.author), amount: null,
      ref: { kind: 'dailyLog', id: l.id },
      extra: {
        fromSite: l.source === 'MOBILE',
        replyCount: l._count.replies,
        photoCount: l.photos.length,
        photos: await Promise.all(l.photos.slice(0, PHOTOS_PER_UPDATE).map(async (p) => ({
          id: p.id, caption: p.caption, url: await this.storage.signedUrl(p.storagePath, 3600).catch(() => ''),
        }))),
      },
    })));
  }

  private async comments(unitId: string): Promise<TimelineEntry[]> {
    const rows = await this.prisma.unitComment.findMany({
      where: { unitId },
      take: PER_SOURCE,
      orderBy: { createdAt: 'desc' },
      select: { id: true, content: true, commentType: true, createdAt: true, user: { select: { id: true, name: true } } },
    });
    return rows.map((c) => ({
      id: `comment:${c.id}`, type: 'comment' as const, category: 'NOTES' as const, at: c.createdAt,
      title: `${titleCase(c.commentType)} note`, detail: c.content, actor: person(c.user), amount: null,
      ref: null, extra: { commentType: c.commentType },
    }));
  }

  /** Updates posts tagged to this unit, under the board's own "Leadership Only" rule. */
  private async updatePosts(unitId: string, viewer: TimelineViewer): Promise<TimelineEntry[]> {
    const leadership = (LEADERSHIP_ROLES as readonly string[]).includes(viewer.role);
    const posts = await this.prisma.updateBoardPost.findMany({
      where: {
        unitId,
        deletedAt: null,
        ...(leadership ? {} : {
          OR: [
            { restricted: false },
            { createdById: viewer.userId },
            { assignments: { some: { userId: viewer.userId } } },
          ],
        }),
      },
      take: PER_SOURCE,
      orderBy: { createdAt: 'desc' },
      select: {
        id: true, title: true, body: true, status: true, restricted: true, createdAt: true, filedToUnitAt: true,
        createdBy: { select: { id: true, name: true } },
        comments: {
          orderBy: { createdAt: 'desc' }, take: 1,
          select: { content: true, createdAt: true, author: { select: { name: true } } },
        },
        _count: { select: { comments: true } },
      },
    });
    return posts.map((p) => {
      const last = p.comments[0];
      return {
        id: `update_post:${p.id}`, type: 'update_post' as const, category: 'NOTES' as const, at: p.createdAt,
        title: p.title, detail: p.body || null, actor: person(p.createdBy), amount: null,
        ref: { kind: 'update', id: p.id },
        extra: {
          status: p.status,
          restricted: p.restricted,
          filedToUnit: !!p.filedToUnitAt,
          replyCount: p._count.comments,
          lastReply: last ? { at: last.createdAt, by: last.author?.name ?? null, text: last.content } : null,
        },
      };
    });
  }

  private async documents(unitId: string): Promise<TimelineEntry[]> {
    const docs = await this.prisma.document.findMany({
      where: { unitId, deletedAt: null },
      take: PER_SOURCE,
      orderBy: { createdAt: 'desc' },
      select: { id: true, fileName: true, category: true, createdAt: true, uploadedBy: { select: { id: true, name: true } } },
    });
    return docs.map((d) => ({
      id: `document:${d.id}`, type: 'document' as const, category: 'FILES' as const, at: d.createdAt,
      title: `${d.category === 'GENERAL' ? 'File' : titleCase(d.category).replace(/^Loi$/, 'LOI').replace(/^Noc$/, 'NOC')} uploaded`,
      detail: d.fileName, actor: person(d.uploadedBy), amount: null,
      ref: { kind: 'document', id: d.id }, extra: { category: d.category },
    }));
  }
}
