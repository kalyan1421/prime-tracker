import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { ProjectAccessService } from '../../common/access/project-access.service';
import { SalesService } from '../sales/sales.service';
import { LeasesService } from '../leases/leases.service';
import type { BrokerViewer } from './brokers.service';
import { DEAL_ON_LIVE_PLACE } from './live-place';

/**
 * Broker deals (December plan, phase 6).
 *
 * From the 8 Dec meeting: a broker should open into the property, building and unit of every
 * deal they brought, with its commission, and the same broker can earn 3% at one property and
 * 5% at another. This service owns three things BrokersService does not:
 *
 *  - the deals list behind an expanded broker row, with commission paid and owed per deal;
 *  - a commission rate per broker per project, used before the broker's default rate;
 *  - tagging a broker onto the sale or lease of chosen units or a whole building.
 *
 * Writes to a deal go through SalesService and LeasesService, so the commission is worked
 * out, the installments follow it, and the change is audited exactly as if it had been made
 * on the deal itself.
 */

export type DealKind = 'SALE' | 'LEASE';
export type RateSource = 'DEAL' | 'PROPERTY' | 'BROKER' | null;

export interface BrokerDeal {
  key: string;
  kind: DealKind;
  id: string;
  project: { id: string; name: string };
  building: { id: string; name: string } | null;
  unit: { id: string; unitNumber: string } | null;
  combinedDealRef: string | null;
  party: string;
  status: string;
  /** Sale price, or monthly rent for a lease. */
  value: number | null;
  termMonths: number | null;
  /** Closing, contract or LOI day for a sale; lease start for a lease. */
  date: string | null;
  /** The % the commission is (or would be) worked out at, and where it comes from. */
  pct: number | null;
  pctSource: RateSource;
  basis: string | null;
  /** The commission on record. Null when none has been worked out yet. */
  commission: number | null;
  /** Counts toward earned: a closed sale, or a lease that went live with a commission. */
  earned: boolean;
  /** What the commission would be at `pct`, for a deal that has none on record. */
  estimate: number | null;
  paid: number;
  owed: number;
  installments: { id: string; sequence: number; amount: number; paidAt: string | null; notes: string | null }[];
}

export interface TagInput {
  projectId: string;
  kind: DealKind;
  unitIds?: string[];
  buildingId?: string;
  replace?: boolean;
}

/** A sale a broker can be credited with; a prospect is not a deal yet. */
const SALE_STATUSES = ['LOI_SIGNED', 'UNDER_CONTRACT', 'CLOSED', 'CANCELLED'];
/** The lease on a unit a broker would be tagged onto, best first. */
const LEASE_PREFERENCE = ['ACTIVE', 'DRAFT', 'EXPIRED', 'TERMINATED'];

const num = (v: unknown): number => (v == null ? 0 : Number(v));
const numOrNull = (v: unknown): number | null => (v == null ? null : Number(v));
const round = (n: number) => Math.round(n * 100) / 100;
const iso = (d: Date | null | undefined) => (d ? d.toISOString() : null);

@Injectable()
export class BrokerDealsService {
  constructor(
    private prisma: PrismaService,
    private access: ProjectAccessService,
    private sales: SalesService,
    private leases: LeasesService,
  ) {}

  // ─────── Deals ───────

  async deals(brokerId: string, viewer?: BrokerViewer) {
    const broker = await this.prisma.broker.findFirst({
      where: { id: brokerId, deletedAt: null },
      select: { id: true, name: true, company: true, commissionRate: true, commissionFlat: true },
    });
    if (!broker) throw new NotFoundException('Broker not found');

    const ids = await this.access.listProjectScope(viewer);
    const saleScope: Prisma.SaleWhereInput = ids ? { projectId: { in: ids } } : {};
    const leaseScope: Prisma.LeaseWhereInput = ids
      ? { OR: [{ building: { projectId: { in: ids } } }, { unit: { building: { projectId: { in: ids } } } }] }
      : {};
    // Only this broker's: a deal that changed brokers can still carry the last one's paid
    // installments, which are theirs, not this broker's.
    const installments = {
      where: { brokerId },
      select: { id: true, sequence: true, amount: true, paidAt: true, notes: true },
      orderBy: [{ sequence: 'asc' as const }, { createdAt: 'asc' as const }],
    };
    const place = {
      unit: { select: { id: true, unitNumber: true, building: { select: { id: true, name: true, project: { select: { id: true, name: true } } } } } },
      building: { select: { id: true, name: true, project: { select: { id: true, name: true } } } },
    };

    const [sales, leases, rates, leads, leadCount] = await Promise.all([
      this.prisma.sale.findMany({
        where: { brokerId, deletedAt: null, status: { in: SALE_STATUSES as any }, AND: [DEAL_ON_LIVE_PLACE, saleScope] },
        select: {
          id: true, buyer: true, status: true, salePrice: true, combinedDealRef: true,
          loiDate: true, contractDate: true, closingDate: true,
          brokerCommissionPct: true, brokerCommissionAmt: true,
          commissionInstallments: installments, ...place,
        },
      }),
      this.prisma.lease.findMany({
        where: { brokerId, deletedAt: null, status: { not: 'OWNER_OCCUPIED' }, AND: [DEAL_ON_LIVE_PLACE, leaseScope] },
        select: {
          id: true, tenantName: true, tenantBrand: true, status: true, monthlyRent: true, termMonths: true,
          combinedDealRef: true, leaseStart: true,
          brokerCommissionPct: true, brokerCommissionAmt: true, brokerCommissionBasis: true,
          commissionInstallments: installments, ...place,
        },
      }),
      this.prisma.brokerProjectRate.findMany({
        where: { brokerId, project: { deletedAt: null }, ...(ids ? { projectId: { in: ids } } : {}) },
        select: { projectId: true, ratePct: true, notes: true, project: { select: { name: true } } },
        orderBy: { project: { name: 'asc' } },
      }),
      this.prisma.lead.findMany({
        where: { brokerId, ...(ids ? { projectId: { in: ids } } : {}) },
        select: {
          id: true, name: true, email: true, status: true, createdAt: true,
          project: { select: { id: true, name: true } }, unit: { select: { id: true, unitNumber: true } },
        },
        orderBy: { createdAt: 'desc' },
        take: 20,
      }),
      this.prisma.lead.count({ where: { brokerId, ...(ids ? { projectId: { in: ids } } : {}) } }),
    ]);

    const rateByProject = new Map(rates.map((r) => [r.projectId, Number(r.ratePct)]));
    const brokerRate = numOrNull(broker.commissionRate);
    const pctFor = (own: unknown, projectId: string): { pct: number | null; pctSource: RateSource } => {
      if (own != null) return { pct: Number(own), pctSource: 'DEAL' };
      if (rateByProject.has(projectId)) return { pct: rateByProject.get(projectId)!, pctSource: 'PROPERTY' };
      if (brokerRate != null) return { pct: brokerRate, pctSource: 'BROKER' };
      return { pct: null, pctSource: null };
    };
    const where = (d: { unit: any; building: any }) => {
      const building = d.unit?.building ?? d.building;
      return {
        project: { id: building.project.id, name: building.project.name },
        building: { id: building.id, name: building.name },
        unit: d.unit ? { id: d.unit.id, unitNumber: d.unit.unitNumber } : null,
      };
    };
    const money = (list: { amount: unknown; paidAt: Date | null }[]) => ({
      installments: list,
      paid: round(list.filter((i) => i.paidAt).reduce((t, i) => t + num(i.amount), 0)),
    });

    const deals: BrokerDeal[] = [];
    for (const s of sales) {
      const at = where(s);
      const { pct, pctSource } = pctFor(s.brokerCommissionPct, at.project.id);
      const commission = numOrNull(s.brokerCommissionAmt);
      const { paid } = money(s.commissionInstallments);
      const earned = s.status === 'CLOSED' && commission != null;
      const price = numOrNull(s.salePrice);
      deals.push({
        key: `S:${s.id}`, kind: 'SALE', id: s.id, ...at, combinedDealRef: s.combinedDealRef,
        party: s.buyer?.trim() || 'Buyer not recorded', status: s.status, value: price, termMonths: null,
        date: iso(s.closingDate ?? s.contractDate ?? s.loiDate),
        pct, pctSource, basis: null, commission, earned,
        estimate: commission == null && pct != null && price != null && s.status !== 'CANCELLED' ? round((price * pct) / 100) : null,
        paid, owed: earned ? round(commission! - paid) : 0,
        installments: s.commissionInstallments.map((i) => ({ ...i, amount: num(i.amount), paidAt: iso(i.paidAt) })),
      });
    }
    for (const l of leases) {
      const at = where(l);
      const { pct, pctSource } = pctFor(l.brokerCommissionPct, at.project.id);
      const commission = numOrNull(l.brokerCommissionAmt);
      const { paid } = money(l.commissionInstallments);
      const earned = commission != null && l.status !== 'DRAFT';
      const rent = numOrNull(l.monthlyRent);
      const basis = l.brokerCommissionBasis;
      const estimate = commission != null || pct == null || rent == null || !basis || basis === 'FLAT' ? null
        : basis === 'FIRST_MONTH_RENT' ? round((rent * pct) / 100)
          : l.termMonths ? round((rent * l.termMonths * pct) / 100) : null;
      deals.push({
        key: `L:${l.id}`, kind: 'LEASE', id: l.id, ...at, combinedDealRef: l.combinedDealRef,
        party: l.tenantBrand?.trim() || l.tenantName, status: l.status, value: rent, termMonths: l.termMonths ?? null,
        date: iso(l.leaseStart), pct, pctSource, basis, commission, earned, estimate,
        paid, owed: earned ? round(commission! - paid) : 0,
        installments: l.commissionInstallments.map((i) => ({ ...i, amount: num(i.amount), paidAt: iso(i.paidAt) })),
      });
    }
    deals.sort((a, b) =>
      a.project.name.localeCompare(b.project.name)
      || (a.building?.name ?? '').localeCompare(b.building?.name ?? '')
      || (a.unit?.unitNumber ?? '').localeCompare(b.unit?.unitNumber ?? '', undefined, { numeric: true })
      || a.kind.localeCompare(b.kind));

    const earnedDeals = deals.filter((d) => d.earned);
    return {
      broker: { ...broker, commissionRate: brokerRate, commissionFlat: numOrNull(broker.commissionFlat) },
      totals: {
        deals: deals.length,
        closedValue: round(deals.filter((d) => d.kind === 'SALE' && d.status === 'CLOSED').reduce((t, d) => t + (d.value ?? 0), 0)),
        earned: round(earnedDeals.reduce((t, d) => t + d.commission!, 0)),
        paid: round(earnedDeals.reduce((t, d) => t + d.paid, 0)),
        owed: round(earnedDeals.reduce((t, d) => t + d.owed, 0)),
        // Closed or live deals with no commission on record: the gap the audit found.
        missingCommission: deals.filter((d) => d.commission == null && (d.status === 'CLOSED' || d.status === 'ACTIVE')).length,
        leads: leadCount,
      },
      rates: rates.map((r) => ({ projectId: r.projectId, projectName: r.project.name, ratePct: Number(r.ratePct), notes: r.notes })),
      deals,
      leads: leads.map((l) => ({
        id: l.id, name: l.name?.trim() || l.email?.trim() || 'Unnamed lead', status: l.status,
        createdAt: l.createdAt.toISOString(), project: l.project, unit: l.unit,
      })),
    };
  }

  // ─────── Rates per property ───────

  async setRate(brokerId: string, projectId: string, input: { ratePct: number; notes?: string | null }) {
    await this.assertBroker(brokerId);
    const project = await this.prisma.project.findFirst({ where: { id: projectId, deletedAt: null }, select: { id: true } });
    if (!project) throw new NotFoundException('Project not found');
    if (!(input.ratePct >= 0 && input.ratePct <= 100)) throw new BadRequestException('The rate must be between 0 and 100%');
    const data = { ratePct: input.ratePct, notes: input.notes?.trim() || null };
    return this.prisma.brokerProjectRate.upsert({
      where: { brokerId_projectId: { brokerId, projectId } },
      create: { brokerId, projectId, ...data },
      update: data,
    });
  }

  async removeRate(brokerId: string, projectId: string) {
    await this.assertBroker(brokerId);
    await this.prisma.brokerProjectRate.deleteMany({ where: { brokerId, projectId } });
    return { ok: true };
  }

  // ─────── Tagging a broker onto deals ───────

  /**
   * Credit the broker with the sale or lease of each chosen unit, or of the whole building.
   *
   * A deal already credited to another broker is reported, not taken over, unless `replace`
   * is set: moving a commission between brokers should be a decision, not a side effect. A
   * unit with no deal of that kind is reported as missing, so the screen can offer to record it.
   */
  async tag(brokerId: string, input: TagInput, actor: { userId: string; permissions: string[] }) {
    await this.assertBroker(brokerId);
    const need = input.kind === 'SALE' ? 'sales:edit' : 'lease:edit';
    if (!actor.permissions.includes(need)) {
      throw new ForbiddenException(input.kind === 'SALE' ? 'You cannot edit sales' : 'You cannot edit leases');
    }
    const unitIds = [...new Set(input.unitIds ?? [])];
    if (!unitIds.length && !input.buildingId) throw new BadRequestException('Pick at least one unit, or a whole building');
    if (unitIds.length && input.buildingId) throw new BadRequestException('Pick units or a whole building, not both');
    if (unitIds.length > 100) throw new BadRequestException('Tag at most 100 units at a time');

    // Everything picked has to sit in the project the caller was checked against.
    const targets: { unitId: string | null; buildingId: string | null; label: string }[] = [];
    if (unitIds.length) {
      const units = await this.prisma.unit.findMany({
        where: { id: { in: unitIds }, deletedAt: null, building: { projectId: input.projectId, deletedAt: null } },
        select: { id: true, unitNumber: true },
      });
      if (units.length !== unitIds.length) throw new BadRequestException('Some of those units are not in this project');
      units.sort((a, b) => a.unitNumber.localeCompare(b.unitNumber, undefined, { numeric: true }));
      targets.push(...units.map((u) => ({ unitId: u.id, buildingId: null, label: `Unit ${u.unitNumber}` })));
    } else {
      const building = await this.prisma.building.findFirst({
        where: { id: input.buildingId, projectId: input.projectId, deletedAt: null },
        select: { id: true, name: true },
      });
      if (!building) throw new BadRequestException('That building is not in this project');
      targets.push({ unitId: null, buildingId: building.id, label: building.name });
    }

    const linked: string[] = [];
    const already: string[] = [];
    const conflicts: { label: string; dealId: string; broker: string }[] = [];
    const missing: { label: string; unitId: string | null; buildingId: string | null }[] = [];

    for (const t of targets) {
      const deal = await this.currentDeal(input.kind, t);
      if (!deal) { missing.push(t); continue; }
      if (deal.brokerId === brokerId) { already.push(t.label); continue; }
      if (deal.brokerId && !input.replace) {
        conflicts.push({ label: t.label, dealId: deal.id, broker: deal.broker?.name ?? 'another broker' });
        continue;
      }
      if (deal.brokerId) {
        // Taking a deal over: the last broker's unpaid installments were never money that
        // moved, so they go, and the new broker's commission gets its own. Paid ones stay.
        await this.prisma.commissionInstallment.deleteMany({
          where: { ...(input.kind === 'SALE' ? { saleId: deal.id } : { leaseId: deal.id }), brokerId: deal.brokerId, paidAt: null },
        });
      }
      if (input.kind === 'SALE') await this.sales.update(deal.id, { brokerId }, actor.userId);
      else await this.leases.update(deal.id, { brokerId }, actor.userId);
      linked.push(t.label);
    }
    return { linked, already, conflicts, missing };
  }

  /**
   * Set the commission % on one of the broker's deals. Goes through the deal's own update,
   * which works the amount out from it on a closed sale or a live lease.
   */
  async setDealCommission(
    brokerId: string, kind: DealKind, dealId: string,
    input: { pct: number; basis?: string }, actor: { userId: string; permissions: string[] },
  ) {
    if (!(input.pct >= 0 && input.pct <= 100)) throw new BadRequestException('The rate must be between 0 and 100%');
    if (kind === 'SALE') {
      if (!actor.permissions.includes('sales:edit')) throw new ForbiddenException('You cannot edit sales');
      const sale = await this.prisma.sale.findFirst({ where: { id: dealId, deletedAt: null }, select: { brokerId: true } });
      if (!sale || sale.brokerId !== brokerId) throw new NotFoundException("That sale is not one of this broker's");
      return this.sales.update(dealId, { brokerCommissionPct: input.pct }, actor.userId);
    }
    if (!actor.permissions.includes('lease:edit')) throw new ForbiddenException('You cannot edit leases');
    const lease = await this.prisma.lease.findFirst({
      where: { id: dealId, deletedAt: null }, select: { brokerId: true, brokerCommissionBasis: true },
    });
    if (!lease || lease.brokerId !== brokerId) throw new NotFoundException("That lease is not one of this broker's");
    const basis = input.basis ?? lease.brokerCommissionBasis;
    if (!basis || !['FIRST_MONTH_RENT', 'TOTAL_TERM_RENT'].includes(basis)) {
      throw new BadRequestException("Say what the % is of: the first month's rent or the whole term's rent");
    }
    return this.leases.update(dealId, { brokerCommissionPct: input.pct, brokerCommissionBasis: basis }, actor.userId);
  }

  // ─────── Helpers ───────

  private async assertBroker(id: string) {
    const broker = await this.prisma.broker.findFirst({ where: { id, deletedAt: null }, select: { id: true } });
    if (!broker) throw new NotFoundException('Broker not found');
  }

  /** The sale or lease a broker would be credited on, for one unit or a whole building. */
  private async currentDeal(kind: DealKind, t: { unitId: string | null; buildingId: string | null }) {
    const at = t.unitId ? { unitId: t.unitId } : { buildingId: t.buildingId, unitId: null };
    const select = { id: true, status: true, brokerId: true, broker: { select: { name: true } } };
    if (kind === 'SALE') {
      return this.prisma.sale.findFirst({
        where: { ...at, deletedAt: null, status: { in: ['LOI_SIGNED', 'UNDER_CONTRACT', 'CLOSED'] } },
        select, orderBy: { createdAt: 'desc' },
      });
    }
    const leases = await this.prisma.lease.findMany({
      where: { ...at, deletedAt: null, status: { in: LEASE_PREFERENCE as any } },
      select: { ...select, createdAt: true },
      orderBy: { createdAt: 'desc' },
    });
    return leases.sort((a, b) => LEASE_PREFERENCE.indexOf(a.status) - LEASE_PREFERENCE.indexOf(b.status))[0] ?? null;
  }
}
