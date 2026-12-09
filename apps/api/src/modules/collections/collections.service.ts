import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import type { ProjectIdFilter } from '../../common/access/project-access.service';
import { LeaseRentInvoiceService } from '../leases/lease-rent-invoice.service';
import { addMonthsUtc, startOfUtcDay } from '../leases/lease-rent-period.service';

/**
 * Deals & Collections (December plan, phase 5).
 *
 * One read model over every deal that brings money in: the sale installments with their
 * dated receipts, the monthly rent ledger, and the tenant's deposits and other one-off
 * charges. Each row is one deal (or one multi-unit deal), each column a month, so the
 * team can see at a glance who has paid what and when — the "attendance sheet" Renya
 * asked for on 8 Dec.
 *
 * Read-only. Payments are recorded through the endpoints that already own them (the sale
 * payment log and the rent ledger), so a payment entered here is the same record, with the
 * same checks, as one entered on the sale or the lease.
 *
 * States are derived here from dates and amounts rather than read from the stored status
 * columns: SalePayment.status is only moved by events (milestones, handover) and goes
 * stale, and nothing flips a rent month to overdue. "Overdue" means the due day has
 * passed (UTC) and money is still owed — the same rule the rent-overdue notification uses.
 */

export type ItemState = 'PAID' | 'PARTIAL' | 'DUE' | 'OVERDUE' | 'SCHEDULED' | 'WAIVED' | 'FREE' | 'UNBILLED';
export type RowState = 'OVERDUE' | 'DUE' | 'PAID_UP' | 'FULLY_PAID' | 'NO_SCHEDULE' | 'ENDED';
export type DealKind = 'SALE' | 'LEASE';

export interface CollectionItem {
  /** Installment, invoice or obligation id; `proj:<leaseId>:<YYYY-MM>` for a month not billed yet. */
  id: string;
  source: 'INSTALLMENT' | 'RENT' | 'OBLIGATION';
  dealId: string;
  /** Which unit, on a row that groups several. */
  unitLabel: string | null;
  label: string;
  /** YYYY-MM the item falls in: the rent month, or the month it is due. Null = no date yet. */
  month: string | null;
  dueDate: string | null;
  amount: number;
  paid: number;
  /** The latest payment against it. */
  paidAt: string | null;
  method: string | null;
  reference: string | null;
  state: ItemState;
  /** Computed from the lease terms; no ledger row exists yet. */
  projected: boolean;
  /** Money Prime pays out (a TI allowance), not money owed to Prime. Never counted as owed. */
  outgoing?: boolean;
  receipts?: { amount: number; paidAt: string; method: string | null; reference: string | null }[];
}

export interface DepositPosition {
  amount: number;
  /** Null when the deposit is a headline term with no ledger behind it. */
  paid: number | null;
  state: 'PAID' | 'PARTIAL' | 'OPEN' | 'WAIVED' | 'UNTRACKED';
}

export interface CollectionRow {
  key: string;
  kind: DealKind;
  dealIds: string[];
  combinedDealRef: string | null;
  project: { id: string; name: string };
  building: { id: string; name: string } | null;
  units: { id: string; unitNumber: string; unitType: string; sqft: number | null }[];
  /** The deal is on the whole building, not on units. */
  wholeBuilding: boolean;
  party: string;
  dealStatus: string;
  /** Sale price, or the contracted monthly rent. */
  price: number | null;
  paidToDate: number;
  /** Still owed: the rest of the sale schedule, or billed rent and charges not yet paid. */
  balance: number;
  /** Sales: the part of the price no installment covers yet, so a short schedule is not read as paid off. */
  unscheduled: number;
  overdue: number;
  overdueSince: string | null;
  /** Owed now but not late yet: due this month. */
  dueNow: number;
  nextDue: string | null;
  paidCount: number;
  count: number;
  lastPaidAt: string | null;
  /** Leases: the last month with every month up to it settled. */
  paidThrough: string | null;
  deposit: DepositPosition | null;
  /** Leases: rent paid ahead of its due day, plus any overpayment. */
  prepaid: number | null;
  collectedThisMonth: number;
  state: RowState;
  dates: { closing: string | null; leaseEnd: string | null; endedOn: string | null };
  months: Record<string, CollectionItem[]>;
  undated: CollectionItem[];
  /** Items before the window that are still owed — so an old debt is not hidden by scrolling. */
  earlier: { count: number; open: number };
}

export interface MissingRecord {
  unitId: string;
  unitNumber: string;
  unitType: string;
  sqft: number | null;
  status: string;
  need: DealKind;
  building: { id: string; name: string };
  project: { id: string; name: string };
}

export interface FeedOptions {
  from?: string;
  to?: string;
  projectId?: ProjectIdFilter;
  buildingId?: string;
  kind?: DealKind;
  canSeeSales: boolean;
  canSeeLeases: boolean;
  now?: Date;
}

const SALE_STATUSES = ['LOI_SIGNED', 'UNDER_CONTRACT', 'CLOSED'];

/**
 * A deal has a place on the sheet only while its unit, building and project still exist.
 * Deleting a unit or building is a soft delete that leaves its deals behind (a duplicate
 * building deleted in September left 19 running leases on it locally); those would show
 * as rows whose unit cannot be opened. A deal on neither a unit nor a building has no place.
 */
const LIVE_BUILDING = { deletedAt: null, project: { deletedAt: null } };
const SALE_ON_LIVE_PLACE: Prisma.SaleWhereInput = {
  OR: [{ unit: { deletedAt: null, building: LIVE_BUILDING } }, { unitId: null, building: LIVE_BUILDING }],
};
const LEASE_ON_LIVE_PLACE: Prisma.LeaseWhereInput = {
  OR: [{ unit: { deletedAt: null, building: LIVE_BUILDING } }, { unitId: null, building: LIVE_BUILDING }],
};
const DEPOSIT_LABEL = /deposit|earnest|token|booking|advance/i;
const MAX_WINDOW = 24;
const OBLIGATION_LABEL: Record<string, string> = {
  SECURITY_DEPOSIT: 'Security deposit',
  TI_ALLOWANCE: 'TI allowance',
  NNN: 'NNN charge',
  OTHER: 'Other charge',
};

const num = (v: Prisma.Decimal | number | string | null | undefined) => (v == null ? 0 : Number(v));
const round = (n: number) => Math.round(n * 100) / 100;
export const monthKey = (d: Date) => d.toISOString().slice(0, 7);
const iso = (d: Date | null | undefined) => (d ? d.toISOString() : null);
/** Still owed on an item. Settled states owe nothing, whatever the amounts say. */
const left = (i: CollectionItem) =>
  i.state === 'PAID' || i.state === 'WAIVED' || i.state === 'FREE' ? 0 : Math.max(0, i.amount - i.paid);

/** "2026-12" → 1 Dec 2026 UTC. */
export function parseMonth(value: string, label: string): Date {
  const m = /^(\d{4})-(0[1-9]|1[0-2])$/.exec(value);
  if (!m) throw new BadRequestException(`${label} must be a month written as YYYY-MM`);
  return new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, 1));
}

/** The months shown, oldest first. Default: three back, two ahead. */
export function windowMonths(from: string | undefined, to: string | undefined, now: Date): string[] {
  const thisMonth = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
  const start = from ? parseMonth(from, 'from') : addMonthsUtc(thisMonth, -3);
  const end = to ? parseMonth(to, 'to') : addMonthsUtc(thisMonth, 2);
  if (end < start) throw new BadRequestException('The window ends before it starts');
  const out: string[] = [];
  for (let d = start; d <= end; d = addMonthsUtc(d, 1)) {
    out.push(monthKey(d));
    if (out.length > MAX_WINDOW) throw new BadRequestException(`Show at most ${MAX_WINDOW} months at a time`);
  }
  return out;
}

/**
 * The state of one thing owed, from its dates and amounts. Order matters: settled
 * beats late, late beats part-paid, and a month that has started is due.
 */
export function deriveState(
  { amount, paid, due, waived }: { amount: number; paid: number; due: Date | null; waived?: boolean },
  today: Date,
): ItemState {
  if (waived) return 'WAIVED';
  if (amount <= 0) return 'FREE';
  if (paid >= amount) return 'PAID';
  if (due && due < today) return 'OVERDUE';
  if (paid > 0) return 'PARTIAL';
  if (due && monthKey(due) <= monthKey(today)) return 'DUE';
  return 'SCHEDULED';
}

type SaleRecord = Prisma.SaleGetPayload<{ select: typeof SALE_SELECT }>;
type LeaseRecord = Prisma.LeaseGetPayload<{ select: typeof LEASE_SELECT }>;

const UNIT_SELECT = {
  id: true, unitNumber: true, unitType: true, sqft: true, status: true,
  building: { select: { id: true, name: true, project: { select: { id: true, name: true } } } },
} as const;
const BUILDING_SELECT = { id: true, name: true, project: { select: { id: true, name: true } } } as const;

const SALE_SELECT = {
  id: true, buyer: true, status: true, salePrice: true, depositAmt: true, combinedDealRef: true,
  loiDate: true, contractDate: true, closingDate: true, expectedCloseDate: true,
  brokerCommissionPct: true, brokerCommissionAmt: true,
  broker: { select: { id: true, name: true } },
  campaign: { select: { id: true, name: true } },
  unit: { select: UNIT_SELECT },
  building: { select: BUILDING_SELECT },
  payments: {
    orderBy: { sequence: 'asc' as const },
    select: {
      id: true, label: true, sequence: true, dueDate: true, effectiveDueDate: true, amount: true,
      paidAmount: true, paidAt: true, status: true, trigger: true,
      receipts: {
        orderBy: [{ paidAt: 'asc' as const }, { createdAt: 'asc' as const }],
        select: { amount: true, paidAt: true, method: true, reference: true },
      },
    },
  },
} satisfies Prisma.SaleSelect;

const LEASE_SELECT = {
  id: true, tenantName: true, tenantBrand: true, status: true, monthlyRent: true, combinedDealRef: true,
  leaseStart: true, rentStartDate: true, leaseEnd: true, terminationDate: true, rentDueDay: true,
  holdoverRatePct: true, escalationPct: true, escalationFreq: true, securityDeposit: true, tiAllowance: true,
  unitId: true,
  broker: { select: { id: true, name: true } },
  campaign: { select: { id: true, name: true } },
  unit: { select: UNIT_SELECT },
  building: { select: BUILDING_SELECT },
  rentPeriods: {
    orderBy: [{ startDate: 'asc' as const }, { sequence: 'asc' as const }],
    select: { id: true, startDate: true, endDate: true, monthlyRent: true, isFreeRent: true },
  },
  rentInvoices: {
    orderBy: { periodMonth: 'asc' as const },
    select: {
      id: true, periodMonth: true, dueDate: true, amountDue: true, amountPaid: true, paidAt: true,
      status: true, method: true, reference: true,
    },
  },
  obligations: {
    orderBy: { createdAt: 'asc' as const },
    select: {
      id: true, kind: true, direction: true, totalAmount: true, paidAmount: true, dueDate: true, status: true,
      payments: {
        orderBy: { paidAt: 'asc' as const },
        select: { amount: true, paidAt: true, method: true, reference: true },
      },
    },
  },
} satisfies Prisma.LeaseSelect;

@Injectable()
export class CollectionsService {
  constructor(private prisma: PrismaService, private rent: LeaseRentInvoiceService) {}

  // ─────── Feed ───────

  async feed(opts: FeedOptions) {
    const now = opts.now ?? new Date();
    const today = startOfUtcDay(now);
    const months = windowMonths(opts.from, opts.to, now);
    const windowEnd = addMonthsUtc(parseMonth(months[months.length - 1], 'to'), 1);

    const wantSales = opts.canSeeSales && opts.kind !== 'LEASE';
    const wantLeases = opts.canSeeLeases && opts.kind !== 'SALE';

    const [sales, leases] = await Promise.all([
      wantSales ? this.loadSales(opts.projectId, opts.buildingId) : Promise.resolve([] as SaleRecord[]),
      wantLeases
        ? this.loadLeases(opts.projectId, opts.buildingId, {
            from: parseMonth(months[0], 'from'), to: windowEnd, today,
          })
        : Promise.resolve([] as LeaseRecord[]),
    ]);

    const rows = [
      ...groupDeals(sales, (s) => projectOf(s).id).map((g) => this.saleRow(g, today, months)),
      ...groupDeals(leases, (l) => projectOf(l).id).map((g) => this.leaseRow(g, today, months, windowEnd)),
    ].sort(compareRows);

    const missing = await this.missingRecords(opts, wantSales, wantLeases);

    return {
      today: today.toISOString().slice(0, 10),
      months,
      rows,
      missing,
      canSeeSales: opts.canSeeSales,
      canSeeLeases: opts.canSeeLeases,
      totals: {
        overdue: round(rows.reduce((s, r) => s + r.overdue, 0)),
        dueNow: round(rows.reduce((s, r) => s + r.dueNow, 0)),
        collectedThisMonth: round(rows.reduce((s, r) => s + r.collectedThisMonth, 0)),
        deals: rows.length,
        missing: missing.length,
      },
    };
  }

  // ─────── One deal, in full (the side panel) ───────

  /**
   * Everything about one row: the deal terms and every installment or rent month, past
   * and future. `ids` are the sales or leases on the row (several on a multi-unit deal).
   */
  async deal(kind: DealKind, ids: string[], projectId: ProjectIdFilter, now: Date = new Date()) {
    const today = startOfUtcDay(now);
    if (ids.length === 0) throw new BadRequestException('Name the deal to open');
    if (kind === 'SALE') {
      const sales = await this.prisma.sale.findMany({
        where: { id: { in: ids }, deletedAt: null, ...(projectId !== undefined && { projectId }) },
        select: SALE_SELECT,
      });
      if (sales.length === 0) throw new NotFoundException('Deal not found');
      const row = this.saleRow(sales, today, null);
      return {
        row,
        sales: sales.map((s) => ({
          id: s.id, buyer: s.buyer, status: s.status, salePrice: s.salePrice == null ? null : num(s.salePrice),
          depositAmt: s.depositAmt == null ? null : num(s.depositAmt),
          loiDate: iso(s.loiDate), contractDate: iso(s.contractDate), closingDate: iso(s.closingDate),
          expectedCloseDate: iso(s.expectedCloseDate),
          broker: s.broker, campaign: s.campaign,
          brokerCommissionPct: s.brokerCommissionPct == null ? null : num(s.brokerCommissionPct),
          brokerCommissionAmt: s.brokerCommissionAmt == null ? null : num(s.brokerCommissionAmt),
          unit: s.unit ? { id: s.unit.id, unitNumber: s.unit.unitNumber, status: s.unit.status } : null,
        })),
        leases: [],
      };
    }

    const leases = await this.prisma.lease.findMany({
      where: { id: { in: ids }, deletedAt: null, ...leaseProjectWhere(projectId) },
      select: LEASE_SELECT,
    });
    if (leases.length === 0) throw new NotFoundException('Deal not found');
    // The whole term, so the panel can show every month still to come.
    const termEnd = leases.reduce((max, l) => (l.leaseEnd > max ? l.leaseEnd : max), today);
    const row = this.leaseRow(leases, today, null, addMonthsUtc(new Date(Date.UTC(
      termEnd.getUTCFullYear(), termEnd.getUTCMonth(), 1,
    )), 1));
    return {
      row,
      sales: [],
      leases: leases.map((l) => ({
        id: l.id, tenantName: l.tenantName, tenantBrand: l.tenantBrand, status: l.status,
        monthlyRent: num(l.monthlyRent), leaseStart: iso(l.leaseStart), rentStartDate: iso(l.rentStartDate),
        leaseEnd: iso(l.leaseEnd), terminationDate: iso(l.terminationDate), rentDueDay: l.rentDueDay,
        escalationPct: l.escalationPct == null ? null : num(l.escalationPct), escalationFreq: l.escalationFreq,
        securityDeposit: l.securityDeposit == null ? null : num(l.securityDeposit),
        tiAllowance: l.tiAllowance == null ? null : num(l.tiAllowance),
        broker: l.broker, campaign: l.campaign,
        unit: l.unit ? { id: l.unit.id, unitNumber: l.unit.unitNumber, status: l.unit.status } : null,
      })),
    };
  }

  // ─────── Loading ───────

  private loadSales(projectId: ProjectIdFilter, buildingId?: string) {
    return this.prisma.sale.findMany({
      where: {
        deletedAt: null,
        status: { in: SALE_STATUSES },
        ...SALE_ON_LIVE_PLACE,
        ...(projectId !== undefined && { projectId }),
        ...(buildingId && { AND: [{ OR: [{ buildingId }, { unit: { buildingId } }] }] }),
      },
      select: SALE_SELECT,
    });
  }

  /**
   * Running leases, plus ended ones that still matter in this window: rent billed in it,
   * or money still owed. An old tenancy that was paid off long ago stays out.
   */
  private loadLeases(
    projectId: ProjectIdFilter,
    buildingId: string | undefined,
    w: { from: Date; to: Date; today: Date },
  ) {
    return this.prisma.lease.findMany({
      where: {
        deletedAt: null,
        AND: [
          LEASE_ON_LIVE_PLACE,
          leaseProjectWhere(projectId),
          buildingId ? { OR: [{ buildingId }, { unit: { buildingId } }] } : {},
          {
            OR: [
              { status: 'ACTIVE', terminationDate: null, NOT: { unit: { status: 'SOLD' } } },
              {
                status: { in: ['ACTIVE', 'EXPIRED', 'TERMINATED'] },
                OR: [
                  { rentInvoices: { some: { periodMonth: { gte: w.from, lt: w.to }, status: { not: 'VOID' } } } },
                  { rentInvoices: { some: { status: { in: ['DUE', 'PARTIAL'] }, dueDate: { lt: w.today } } } },
                ],
              },
            ],
          },
        ],
      },
      select: LEASE_SELECT,
    });
  }

  // ─────── Rows ───────

  private saleRow(group: SaleRecord[], today: Date, months: string[] | null): CollectionRow {
    const grouped = group.length > 1;
    const items: CollectionItem[] = [];
    let deposit: DepositPosition | null = null;

    for (const sale of group) {
      const unitLabel = grouped && sale.unit ? sale.unit.unitNumber : null;
      const live = sale.payments.filter((p) => p.status !== 'CANCELLED');
      for (const p of live) {
        const due = p.effectiveDueDate ?? p.dueDate;
        const amount = num(p.amount);
        const paid = num(p.paidAmount);
        const last = p.receipts[p.receipts.length - 1];
        const paidAt = last?.paidAt ?? p.paidAt;
        items.push({
          id: p.id, source: 'INSTALLMENT', dealId: sale.id, unitLabel, label: p.label,
          // An installment waiting on a milestone has no date of its own; once money has
          // come in against it, it sits in the month the money arrived.
          month: due ? monthKey(due) : paid > 0 && paidAt ? monthKey(paidAt) : null, dueDate: iso(due), amount, paid,
          paidAt: iso(paidAt), method: last?.method ?? null, reference: last?.reference ?? null,
          // A schedule row marked PAID by hand before receipts existed still reads as paid.
          state: p.status === 'PAID' && paid < amount
            ? 'PAID'
            : deriveState({ amount, paid, due, waived: p.status === 'WAIVED' }, today),
          projected: false,
          receipts: p.receipts.map((r) => ({ amount: num(r.amount), paidAt: r.paidAt.toISOString(), method: r.method, reference: r.reference })),
        });
      }
      const dep = live.find((p) => DEPOSIT_LABEL.test(p.label));
      const position: DepositPosition | null = dep
        ? {
            amount: num(dep.amount), paid: num(dep.paidAmount),
            state: dep.status === 'WAIVED' ? 'WAIVED' : num(dep.paidAmount) >= num(dep.amount) ? 'PAID' : num(dep.paidAmount) > 0 ? 'PARTIAL' : 'OPEN',
          }
        : sale.depositAmt != null && num(sale.depositAmt) > 0
          ? { amount: num(sale.depositAmt), paid: null, state: 'UNTRACKED' }
          : null;
      deposit = mergeDeposit(deposit, position);
    }

    const first = group[0];
    const summary = summarise(items, today);
    const allClosed = group.every((s) => s.status === 'CLOSED');
    const price = group.some((s) => s.salePrice != null) ? round(group.reduce((t, s) => t + num(s.salePrice), 0)) : null;
    // A waived installment still counts as covered: the price was settled without it.
    const gap = price == null || items.length === 0 ? 0 : round(price - items.reduce((t, i) => t + i.amount, 0));
    const unscheduled = gap >= 1 ? gap : 0;
    const state: RowState =
      items.length === 0 ? 'NO_SCHEDULE'
        : summary.count > 0 && summary.paidCount === summary.count && unscheduled === 0 ? 'FULLY_PAID'
          : summary.overdue > 0 ? 'OVERDUE'
            : summary.dueNow > 0 ? 'DUE'
              : 'PAID_UP';
    const closing = latest(group.map((s) => s.closingDate));

    return {
      key: grouped ? `SG:${projectOf(first).id}:${first.combinedDealRef}` : `S:${first.id}`,
      kind: 'SALE',
      dealIds: group.map((s) => s.id),
      combinedDealRef: first.combinedDealRef,
      ...placeOf(group),
      party: first.buyer?.trim() || 'Buyer not recorded',
      dealStatus: allClosed ? 'CLOSED' : leastAdvanced(group.map((s) => s.status)),
      price,
      ...summary,
      unscheduled,
      paidThrough: null,
      deposit,
      prepaid: null,
      collectedThisMonth: round(items.reduce((t, i) => t + receivedIn(i, monthKey(today)), 0)),
      state,
      dates: { closing: iso(closing), leaseEnd: null, endedOn: null },
      ...spread(items, months),
    };
  }

  private leaseRow(group: LeaseRecord[], today: Date, months: string[] | null, projectTo: Date): CollectionRow {
    const grouped = group.length > 1;
    const items: CollectionItem[] = [];
    let deposit: DepositPosition | null = null;
    let prepaid = 0;
    const thisMonth = monthKey(today);

    for (const lease of group) {
      const unitLabel = grouped && lease.unit ? lease.unit.unitNumber : null;
      const billed = new Set<string>();
      for (const inv of lease.rentInvoices) {
        if (inv.status === 'VOID') continue;
        const month = monthKey(inv.periodMonth);
        billed.add(month);
        const amount = num(inv.amountDue);
        const paid = num(inv.amountPaid);
        items.push({
          id: inv.id, source: 'RENT', dealId: lease.id, unitLabel, label: amount <= 0 ? 'Rent (free month)' : 'Rent',
          month, dueDate: iso(inv.dueDate), amount, paid, paidAt: iso(inv.paidAt), method: inv.method,
          reference: inv.reference,
          state: inv.status === 'FREE' ? 'FREE' : deriveState({ amount, paid, due: inv.dueDate, waived: inv.status === 'WAIVED' }, today),
          projected: false,
        });
        // Paid before it was due, or more than was due: money held ahead of the rent.
        if (inv.status !== 'WAIVED') prepaid += inv.dueDate > today ? paid : Math.max(0, paid - amount);
      }

      // Months the ledger has not reached yet, at the rate the terms give. Only for a
      // tenancy still running on a unit Prime still owns — the cron bills nothing else.
      if (isBilling(lease)) {
        const preview = this.rent.previewSchedule(
          {
            id: lease.id, leaseStart: lease.leaseStart, rentStartDate: lease.rentStartDate, leaseEnd: lease.leaseEnd,
            monthlyRent: lease.monthlyRent, rentDueDay: lease.rentDueDay, unitId: lease.unitId,
            terminationDate: lease.terminationDate, holdoverRatePct: lease.holdoverRatePct, status: lease.status,
          },
          lease.rentPeriods,
          new Date(projectTo.getTime() - 1),
        );
        for (const p of preview) {
          const month = monthKey(p.periodMonth);
          if (billed.has(month)) continue;
          const amount = num(p.amountDue);
          items.push({
            id: `proj:${lease.id}:${month}`, source: 'RENT', dealId: lease.id, unitLabel,
            label: p.isFreeRent ? 'Rent (free month)' : 'Rent', month, dueDate: iso(p.dueDate), amount, paid: 0,
            paidAt: null, method: null, reference: null,
            // A month that has started but has no ledger row was missed by the cron, or the
            // lease never had its ledger generated. Not late: nobody billed it.
            state: amount <= 0 ? 'FREE' : month <= thisMonth ? 'UNBILLED' : 'SCHEDULED',
            projected: true,
          });
        }
      }

      for (const o of lease.obligations) {
        const outgoing = o.direction === 'TO_TENANT';
        const amount = num(o.totalAmount);
        const paid = num(o.paidAmount);
        const last = o.payments[o.payments.length - 1];
        items.push({
          id: o.id, source: 'OBLIGATION', dealId: lease.id, unitLabel,
          label: outgoing ? `${OBLIGATION_LABEL[o.kind] ?? 'Payment'} (paid to tenant)` : OBLIGATION_LABEL[o.kind] ?? 'Charge',
          month: o.dueDate ? monthKey(o.dueDate) : paid > 0 && last ? monthKey(last.paidAt) : null, dueDate: iso(o.dueDate), amount, paid,
          paidAt: iso(last?.paidAt), method: last?.method ?? null, reference: last?.reference ?? null,
          state: deriveState({ amount, paid, due: o.dueDate, waived: o.status === 'WAIVED' }, today),
          projected: false,
          outgoing,
          receipts: o.payments.map((r) => ({ amount: num(r.amount), paidAt: r.paidAt.toISOString(), method: r.method, reference: r.reference })),
        });
      }

      const deposits = lease.obligations.filter((o) => o.kind === 'SECURITY_DEPOSIT' && o.direction === 'FROM_TENANT');
      let position: DepositPosition | null = null;
      if (deposits.length > 0) {
        const amount = deposits.reduce((t, o) => t + num(o.totalAmount), 0);
        const paid = deposits.reduce((t, o) => t + num(o.paidAmount), 0);
        position = {
          amount: round(amount), paid: round(paid),
          state: deposits.every((o) => o.status === 'WAIVED') ? 'WAIVED' : paid >= amount ? 'PAID' : paid > 0 ? 'PARTIAL' : 'OPEN',
        };
      } else if (lease.securityDeposit != null && num(lease.securityDeposit) > 0) {
        position = { amount: num(lease.securityDeposit), paid: null, state: 'UNTRACKED' };
      }
      deposit = mergeDeposit(deposit, position);
    }

    const first = group[0];
    const owed = items.filter((i) => !i.outgoing);
    const summary = summarise(owed, today);
    const running = group.some((l) => l.status === 'ACTIVE' && !l.terminationDate);
    const state: RowState =
      owed.length === 0 ? 'NO_SCHEDULE'
        : summary.overdue > 0 ? 'OVERDUE'
          : summary.dueNow > 0 ? 'DUE'
            : !running && summary.balance === 0 ? 'ENDED'
              : 'PAID_UP';

    return {
      key: grouped ? `LG:${projectOf(first).id}:${first.combinedDealRef}` : `L:${first.id}`,
      kind: 'LEASE',
      dealIds: group.map((l) => l.id),
      combinedDealRef: first.combinedDealRef,
      ...placeOf(group),
      party: first.tenantBrand?.trim() || first.tenantName,
      dealStatus: running ? 'ACTIVE' : first.status,
      price: round(group.reduce((t, l) => t + num(l.monthlyRent), 0)),
      ...summary,
      unscheduled: 0,
      paidThrough: paidThrough(owed.filter((i) => i.source === 'RENT')),
      deposit,
      prepaid: round(prepaid),
      collectedThisMonth: round(owed.reduce((t, i) => t + receivedIn(i, thisMonth), 0)),
      state,
      dates: {
        closing: null,
        leaseEnd: iso(latest(group.map((l) => l.leaseEnd))),
        endedOn: running ? null : iso(latest(group.map((l) => l.terminationDate ?? l.leaseEnd))),
      },
      ...spread(items, months),
    };
  }

  // ─────── Missing records ───────

  /**
   * Units whose status says a deal happened, with no deal behind it: sold with no closed
   * sale, under contract with no live sale, leased with no running lease. A deal on the
   * whole building counts for every unit in it.
   */
  private async missingRecords(opts: FeedOptions, wantSales: boolean, wantLeases: boolean): Promise<MissingRecord[]> {
    const statuses = [
      ...(wantSales ? ['SOLD', 'UNDER_CONTRACT'] : []),
      ...(wantLeases ? ['LEASED'] : []),
    ];
    if (statuses.length === 0) return [];

    const units = await this.prisma.unit.findMany({
      where: {
        deletedAt: null,
        mergedIntoId: null,
        status: { in: statuses as any },
        building: {
          deletedAt: null,
          project: { deletedAt: null },
          ...(opts.projectId !== undefined && { projectId: opts.projectId }),
          ...(opts.buildingId && { id: opts.buildingId }),
        },
      },
      orderBy: [{ building: { name: 'asc' } }, { unitNumber: 'asc' }],
      select: {
        id: true, unitNumber: true, unitType: true, sqft: true, status: true, buildingId: true,
        building: { select: { id: true, name: true, project: { select: { id: true, name: true } } } },
        sales: { where: { deletedAt: null, status: { in: SALE_STATUSES } }, select: { status: true } },
        leases: { where: { deletedAt: null, status: { in: ['ACTIVE', 'DRAFT', 'OWNER_OCCUPIED'] } }, select: { status: true } },
      },
    });
    if (units.length === 0) return [];

    const buildingIds = [...new Set(units.map((u) => u.buildingId))];
    const [buildingSales, buildingLeases] = await Promise.all([
      this.prisma.sale.findMany({
        where: { deletedAt: null, buildingId: { in: buildingIds }, status: { in: SALE_STATUSES } },
        select: { buildingId: true, status: true },
      }),
      this.prisma.lease.findMany({
        where: { deletedAt: null, buildingId: { in: buildingIds }, status: { in: ['ACTIVE', 'DRAFT', 'OWNER_OCCUPIED'] } },
        select: { buildingId: true },
      }),
    ]);
    const soldBuildings = new Set(buildingSales.filter((s) => s.status === 'CLOSED').map((s) => s.buildingId));
    const contractedBuildings = new Set(buildingSales.map((s) => s.buildingId));
    const leasedBuildings = new Set(buildingLeases.map((l) => l.buildingId));

    const out: MissingRecord[] = [];
    for (const u of units) {
      let need: DealKind | null = null;
      if (u.status === 'SOLD' && !u.sales.some((s) => s.status === 'CLOSED') && !soldBuildings.has(u.buildingId)) need = 'SALE';
      if (u.status === 'UNDER_CONTRACT' && u.sales.length === 0 && !contractedBuildings.has(u.buildingId)) need = 'SALE';
      if (u.status === 'LEASED' && u.leases.length === 0 && !leasedBuildings.has(u.buildingId)) need = 'LEASE';
      if (!need) continue;
      out.push({
        unitId: u.id, unitNumber: u.unitNumber, unitType: u.unitType, sqft: u.sqft, status: u.status, need,
        building: { id: u.building.id, name: u.building.name }, project: u.building.project,
      });
    }
    return out;
  }
}

// ─────── Helpers (pure) ───────

function leaseProjectWhere(projectId: ProjectIdFilter): Prisma.LeaseWhereInput {
  if (projectId === undefined) return {};
  return { OR: [{ unit: { building: { projectId } } }, { building: { projectId } }] };
}

type Placed = { unit: SaleRecord['unit']; building: SaleRecord['building'] };

function projectOf(d: Placed): { id: string; name: string } {
  return d.unit?.building.project ?? d.building?.project ?? { id: '', name: '' };
}

/** Deals sold or let together share a row; everything else is a row of its own. */
export function groupDeals<T extends Placed & { id: string; combinedDealRef: string | null }>(
  deals: T[],
  project: (d: T) => string,
): T[][] {
  const groups = new Map<string, T[]>();
  for (const d of deals) {
    const key = d.combinedDealRef ? `${project(d)}:${d.combinedDealRef}` : `id:${d.id}`;
    const list = groups.get(key);
    if (list) list.push(d);
    else groups.set(key, [d]);
  }
  return [...groups.values()].map((g) =>
    g.sort((a, b) => (a.unit?.unitNumber ?? '').localeCompare(b.unit?.unitNumber ?? '', undefined, { numeric: true })),
  );
}

function placeOf(group: Placed[]) {
  const first = group[0];
  const units = group
    .filter((d) => d.unit)
    .map((d) => ({ id: d.unit!.id, unitNumber: d.unit!.unitNumber, unitType: d.unit!.unitType, sqft: d.unit!.sqft }));
  const building = first.unit?.building ?? first.building;
  return {
    project: projectOf(first),
    building: building ? { id: building.id, name: building.name } : null,
    units,
    wholeBuilding: units.length === 0,
  };
}

function isBilling(l: LeaseRecord): boolean {
  return l.status === 'ACTIVE' && !l.terminationDate && l.unit?.status !== 'SOLD';
}

const STAGE_ORDER = ['LOI_SIGNED', 'UNDER_CONTRACT', 'CLOSED'];
function leastAdvanced(statuses: string[]): string {
  return statuses.reduce((a, b) => (STAGE_ORDER.indexOf(b) < STAGE_ORDER.indexOf(a) ? b : a));
}

function latest(dates: (Date | null)[]): Date | null {
  return dates.reduce<Date | null>((max, d) => (d && (!max || d > max) ? d : max), null);
}

function mergeDeposit(a: DepositPosition | null, b: DepositPosition | null): DepositPosition | null {
  if (!a) return b;
  if (!b) return a;
  const amount = round(a.amount + b.amount);
  const paid = a.paid == null || b.paid == null ? (a.paid ?? b.paid) : round(a.paid + b.paid);
  const state: DepositPosition['state'] =
    a.state === b.state ? a.state
      : paid == null ? 'UNTRACKED'
        : paid >= amount ? 'PAID' : paid > 0 ? 'PARTIAL' : 'OPEN';
  return { amount, paid, state };
}

/** Money received in a calendar month, from the item's receipts or its last payment date. */
function receivedIn(i: CollectionItem, month: string): number {
  if (i.receipts) return i.receipts.filter((r) => r.paidAt.slice(0, 7) === month).reduce((t, r) => t + r.amount, 0);
  return i.paidAt && i.paidAt.slice(0, 7) === month ? i.paid : 0;
}

export function summarise(items: CollectionItem[], today: Date) {
  const billed = items.filter((i) => !i.projected && i.state !== 'WAIVED' && i.state !== 'FREE');
  const overdueItems = billed.filter((i) => i.state === 'OVERDUE');
  const open = billed.filter((i) => left(i) > 0);
  const upcoming = open
    .filter((i) => i.state !== 'OVERDUE' && i.dueDate)
    .map((i) => i.dueDate!)
    .sort();
  // A month not billed yet is still the next thing due, when nothing billed comes first.
  const projectedNext = items
    .filter((i) => i.projected && i.state === 'SCHEDULED' && i.amount > 0 && i.dueDate)
    .map((i) => i.dueDate!)
    .sort()[0];
  const paidDates = items.filter((i) => i.paid > 0 && i.paidAt).map((i) => i.paidAt!).sort();
  return {
    paidToDate: round(items.reduce((t, i) => t + (i.projected ? 0 : i.paid), 0)),
    balance: round(open.reduce((t, i) => t + left(i), 0)),
    overdue: round(overdueItems.reduce((t, i) => t + left(i), 0)),
    overdueSince: overdueItems.map((i) => i.dueDate!).filter(Boolean).sort()[0] ?? null,
    dueNow: round(billed.filter((i) => i.state === 'DUE' || (i.state === 'PARTIAL' && (i.month ?? '9999') <= monthKey(today)))
      .reduce((t, i) => t + left(i), 0)),
    nextDue: upcoming[0] ?? projectedNext ?? null,
    paidCount: billed.filter((i) => i.state === 'PAID').length,
    count: billed.length,
    lastPaidAt: paidDates[paidDates.length - 1] ?? null,
  };
}

/** The last month up to which every rent month is settled; null when the first is not. */
export function paidThrough(rent: CollectionItem[]): string | null {
  const byMonth = new Map<string, boolean>();
  for (const i of rent) {
    if (i.projected || !i.month) continue;
    const settled = i.state === 'PAID' || i.state === 'WAIVED' || i.state === 'FREE';
    byMonth.set(i.month, (byMonth.get(i.month) ?? true) && settled);
  }
  let through: string | null = null;
  for (const m of [...byMonth.keys()].sort()) {
    if (!byMonth.get(m)) break;
    through = m;
  }
  return through;
}

/** Lay items out by month for the window; null window = every item (the side panel). */
function spread(items: CollectionItem[], months: string[] | null) {
  const byMonth: Record<string, CollectionItem[]> = {};
  const undated: CollectionItem[] = [];
  let earlierCount = 0;
  let earlierOpen = 0;
  const inWindow = months ? new Set(months) : null;
  const first = months?.[0];
  const sorted = [...items].sort((a, b) => (a.dueDate ?? '').localeCompare(b.dueDate ?? ''));
  for (const i of sorted) {
    if (!i.month) {
      undated.push(i);
      continue;
    }
    if (!inWindow || inWindow.has(i.month)) {
      (byMonth[i.month] ??= []).push(i);
    } else if (first && i.month < first && !i.outgoing && left(i) > 0 && i.state !== 'WAIVED' && !i.projected) {
      earlierCount += 1;
      earlierOpen += left(i);
    }
  }
  return { months: byMonth, undated, earlier: { count: earlierCount, open: round(earlierOpen) } };
}

const STATE_RANK: Record<RowState, number> = { OVERDUE: 0, DUE: 1, NO_SCHEDULE: 2, PAID_UP: 3, FULLY_PAID: 4, ENDED: 5 };

/** Project, then building, then unit — the order the sheet is read in. */
function compareRows(a: CollectionRow, b: CollectionRow): number {
  return (
    a.project.name.localeCompare(b.project.name)
    || (a.building?.name ?? '').localeCompare(b.building?.name ?? '', undefined, { numeric: true })
    || (a.units[0]?.unitNumber ?? '').localeCompare(b.units[0]?.unitNumber ?? '', undefined, { numeric: true })
    || STATE_RANK[a.state] - STATE_RANK[b.state]
  );
}
