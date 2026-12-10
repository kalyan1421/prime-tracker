import { Injectable, NotFoundException, BadRequestException, ConflictException } from '@nestjs/common';
import { otherName } from '../../common/channels/channels';
import { PrismaService } from '../../prisma/prisma.service';
import { ProjectAccessService } from '../../common/access/project-access.service';
import { Prisma, CampaignCadence, CampaignChannel, CampaignStatus, CampaignSpendSource } from '@prisma/client';
import { isExpected } from './campaign-days.service';
import { addDays, centralToday, dayOfDb, dbDate } from './central-time';

// Stage probabilities (matches the May 5 walkthrough's sales pipeline weighting).
// Lead status → win-probability used in CPL/CPA calculations. NEGOTIATING is the
// highest active stage; CONVERTED leads are a separate path through sales.
/** A lease that was actually signed. DRAFT is agreed but not signed; OWNER_OCCUPIED isn't a deal. */
export const SIGNED_LEASE_STATUSES = ['ACTIVE', 'EXPIRED', 'TERMINATED'];
/** Sales still open: pipeline, not return (R11). */
export const OPEN_SALE_STATUSES = ['LOI_SIGNED', 'UNDER_CONTRACT'];

/** A lease's first-year rent, the figure campaign ROI credits it with. */
export function firstYearRent(l: { monthlyRent: unknown; termMonths: number | null }): number {
  const months = l.termMonths && l.termMonths > 0 ? Math.min(12, l.termMonths) : 12;
  return Number(l.monthlyRent ?? 0) * months;
}

const LEAD_STAGE_PROBABILITY: Record<string, number> = {
  NEW:           0.05,
  CONTACTED:     0.15,
  QUALIFIED:     0.30,
  PROPOSAL_SENT: 0.50,
  NEGOTIATING:   0.75,
  CONVERTED:     1.0,
};

/** The fields of the signed-in user that the lead drill-down's project scoping reads. */
export interface CampaignViewer {
  userId: string;
  role: string;
  roles?: string[];
}

/**
 * Campaigns are PORTFOLIO-LEVEL (client, 8 Dec 2026): everyone given Ads & Campaigns sees
 * every campaign and the same totals, whatever projects they are a member of. Lists and
 * aggregates here therefore apply no project-membership filter — only an explicit
 * `?projectId=` narrows them.
 *
 * They used to run through ProjectAccessService.listProjectScope, which kept only campaigns
 * linked to one of the viewer's member projects. A portfolio-wide campaign (no project
 * link) never matched, so 24 of the 32 people with access saw 8 of 11 campaigns and $0 of
 * the $2,000 recorded spend.
 *
 * Individual leads are still project data: leads() below scopes them to the viewer's
 * member projects and reports how many it held back.
 */
/**
 * `stoppedOn` after a status change: today (Central) when a running campaign is paused or
 * completed, null when it runs again, unchanged otherwise (PAUSED → COMPLETED keeps the
 * day it actually stopped).
 */
export function stoppedOnAfter(was: CampaignStatus, next: CampaignStatus | undefined, current: Date | null): Date | null | undefined {
  if (!next || next === was) return undefined;
  const stopped = (s: CampaignStatus) => s === 'PAUSED' || s === 'COMPLETED';
  if (!stopped(next)) return null;
  return stopped(was) && current ? undefined : dbDate(centralToday());
}

@Injectable()
export class CampaignsService {
  constructor(private prisma: PrismaService, private access: ProjectAccessService) {}

  // ---- CRUD ----

  async findAll(params: { projectId?: string; status?: CampaignStatus; channel?: CampaignChannel } = {}) {
    const where: Prisma.CampaignWhereInput = { deletedAt: null };
    // `project: { deletedAt: null }` alongside the projectId match — a campaign linked
    // only to an archived project otherwise kept showing in the filtered/scoped views.
    // (A campaign with no project link at all, or one also linked to a live project, is
    // unaffected — this only narrows the `some` match itself.)
    if (params.projectId) {
      where.projects = { some: { projectId: params.projectId, project: { deletedAt: null } } };
    }
    if (params.status) where.status = params.status;
    if (params.channel) where.channel = params.channel;

    const campaigns = await this.prisma.campaign.findMany({
      where,
      include: {
        projects: { include: { project: { select: { id: true, name: true } } } },
        createdByUser: { select: { id: true, name: true } },
        _count: { select: { leads: true, spend: true } },
        // The two latest days are enough to tell whether yesterday is in: days are unique
        // per campaign and none is later than today.
        days: { select: { date: true }, orderBy: { date: 'desc' }, take: 2 },
      },
      orderBy: { updatedAt: 'desc' },
    });

    // The "No update for yesterday" chip on the campaign list (PRD R6).
    const today = centralToday();
    const yesterday = addDays(today, -1);
    return campaigns.map(({ days, ...c }) => {
      const recent = days.map((d) => dayOfDb(d.date));
      return {
        ...c,
        lastDayDate: recent[0] ?? null,
        missingYesterday: isExpected(c, yesterday, yesterday) && !recent.includes(yesterday),
      };
    });
  }

  /** Daily-update spend per campaign, optionally within [from, to] (days, inclusive). */
  private async daySpendByCampaign(campaignIds: string[], from?: string, to?: string) {
    if (campaignIds.length === 0) return new Map<string, number>();
    const sums = await this.prisma.campaignDay.groupBy({
      by: ['campaignId'],
      where: {
        campaignId: { in: campaignIds },
        ...(from || to ? { date: { ...(from ? { gte: dbDate(from.slice(0, 10)) } : {}), ...(to ? { lte: dbDate(to.slice(0, 10)) } : {}) } } : {}),
      },
      _sum: { spend: true },
    });
    return new Map(sums.map((r) => [r.campaignId, Number(r._sum.spend ?? 0)]));
  }

  async findById(id: string) {
    const campaign = await this.prisma.campaign.findFirst({
      where: { id, deletedAt: null },
      include: {
        projects: { include: { project: { select: { id: true, name: true } } } },
        createdByUser: { select: { id: true, name: true } },
        spend: {
          orderBy: { spentOn: 'desc' },
          include: { recordedByUser: { select: { id: true, name: true } } },
        },
        _count: { select: { leads: true } },
      },
    });
    if (!campaign) throw new NotFoundException('Campaign not found');
    return campaign;
  }

  async create(data: {
    projectIds?: string[];
    name: string;
    channel: CampaignChannel;
    channelOther?: string | null;
    externalId?: string;
    status?: CampaignStatus;
    startDate?: string;
    endDate?: string;
    notes?: string;
    cadence?: CampaignCadence;
    monthlyFee?: number | null;
    monthlyFeeFrom?: string | null;
    createdBy: string;
  }) {
    const projectIds = Array.from(new Set(data.projectIds ?? []));
    if (projectIds.length > 0) {
      const found = await this.prisma.project.findMany({
        where: { id: { in: projectIds }, deletedAt: null },
        select: { id: true },
      });
      if (found.length !== projectIds.length) throw new BadRequestException('One or more projects not found');
    }
    return this.prisma.campaign.create({
      data: {
        name: data.name,
        channel: data.channel,
        channelOther: otherName('channel', data.channel, undefined, data.channelOther) ?? null,
        externalId: data.externalId,
        status: data.status ?? 'PLANNED',
        stoppedOn: data.status === 'PAUSED' || data.status === 'COMPLETED' ? dbDate(centralToday()) : null,
        cadence: data.cadence ?? 'DAILY',
        monthlyFee: data.monthlyFee ?? null,
        monthlyFeeFrom: data.monthlyFeeFrom ? dbDate(data.monthlyFeeFrom.slice(0, 10)) : null,
        startDate: data.startDate ? new Date(data.startDate) : null,
        endDate: data.endDate ? new Date(data.endDate) : null,
        notes: data.notes,
        createdBy: data.createdBy,
        projects: { create: projectIds.map((projectId) => ({ projectId })) },
      },
      include: {
        projects: { include: { project: { select: { id: true, name: true } } } },
        createdByUser: { select: { id: true, name: true } },
      },
    });
  }

  async update(id: string, data: {
    projectIds?: string[];
    name?: string;
    channel?: CampaignChannel;
    channelOther?: string | null;
    externalId?: string;
    status?: CampaignStatus;
    startDate?: string;
    endDate?: string;
    notes?: string;
    cadence?: CampaignCadence;
    monthlyFee?: number | null;
    monthlyFeeFrom?: string | null;
  }) {
    const current = await this.findById(id);

    // projectIds is a full replacement of the link set, not a merge: whatever the
    // caller sends becomes the campaign's projects. `undefined` leaves them alone,
    // `[]` clears them (portfolio-wide). Validated the same way create() does so an
    // unknown or soft-deleted project can't be linked.
    const { projectIds, ...scalars } = data;
    let relinked: string[] | undefined;
    if (projectIds !== undefined) {
      relinked = Array.from(new Set(projectIds));
      if (relinked.length > 0) {
        const found = await this.prisma.project.findMany({
          where: { id: { in: relinked }, deletedAt: null },
          select: { id: true },
        });
        if (found.length !== relinked.length) throw new BadRequestException('One or more projects not found');
      }
    }

    const addingFee = (scalars.monthlyFee ?? 0) > 0 && !(Number(current.monthlyFee ?? 0) > 0);
    const scalarData = {
      ...scalars,
      startDate: scalars.startDate !== undefined
        ? (scalars.startDate ? new Date(scalars.startDate) : null)
        : undefined,
      endDate: scalars.endDate !== undefined
        ? (scalars.endDate ? new Date(scalars.endDate) : null)
        : undefined,
      monthlyFeeFrom: scalars.monthlyFeeFrom
        ? dbDate(scalars.monthlyFeeFrom.slice(0, 10))
        // Adding a fee to a campaign that had none, with "Fee starts" empty: bill from this
        // month, not back to a start date that may be years ago (Ads review, 10 Dec 2026).
        : addingFee && !current.monthlyFeeFrom
          ? dbDate(`${centralToday().slice(0, 7)}-01`)
          : scalars.monthlyFeeFrom === undefined ? undefined : null,
      // When it stopped running: the daily reminder stops chasing it after that day.
      stoppedOn: stoppedOnAfter(current.status, scalars.status, current.stoppedOn),
      channelOther: otherName('channel', scalars.channel, current.channel, scalars.channelOther),
    };

    // Swap the join rows and the scalars together — a half-applied re-link would
    // leave the campaign attributed to the wrong projects.
    return this.prisma.$transaction(async (tx) => {
      if (relinked !== undefined) {
        await tx.campaignProject.deleteMany({ where: { campaignId: id } });
        if (relinked.length > 0) {
          await tx.campaignProject.createMany({
            data: relinked.map((projectId) => ({ campaignId: id, projectId })),
          });
        }
      }
      return tx.campaign.update({
        where: { id },
        data: scalarData,
        include: {
          projects: { include: { project: { select: { id: true, name: true } } } },
          createdByUser: { select: { id: true, name: true } },
        },
      });
    });
  }

  /**
   * Soft-delete preserves attribution history. Linked leads keep their utm* fields
   * (via Lead.campaignId ON DELETE SET NULL behaviour at the FK level) so the raw
   * marketing signal is never lost.
   */
  async delete(id: string) {
    await this.findById(id);
    return this.prisma.campaign.update({
      where: { id },
      data: { deletedAt: new Date() },
    });
  }

  // ---- Spend ledger (append-only) ----

  async recordSpend(campaignId: string, data: {
    amount: number;
    currency?: string;
    spentOn: string;
    source?: CampaignSpendSource;
    externalRef?: string;
    recordedBy: string;
  }) {
    await this.findById(campaignId); // guards against soft-deleted or missing
    try {
      return await this.prisma.campaignSpend.create({
        data: {
          campaignId,
          amount: data.amount,
          currency: data.currency ?? 'USD',
          spentOn: new Date(data.spentOn),
          source: data.source ?? 'MANUAL',
          externalRef: data.externalRef ?? null,
          recordedBy: data.recordedBy,
        },
        include: { recordedByUser: { select: { id: true, name: true } } },
      });
    } catch (err: any) {
      // P2002: unique constraint violation on (campaignId, source, externalRef)
      // — same external row already imported.
      if (err?.code === 'P2002') {
        throw new ConflictException('This spend entry has already been recorded (duplicate externalRef)');
      }
      throw err;
    }
  }

  async listSpend(campaignId: string) {
    await this.findById(campaignId);
    return this.prisma.campaignSpend.findMany({
      where: { campaignId },
      orderBy: { spentOn: 'desc' },
      include: { recordedByUser: { select: { id: true, name: true } } },
    });
  }

  /**
   * Monthly spend trend grouped by channel. Powers the Ads Dashboard chart —
   * `monthsBack` months of history (default 6), with one row per (month, channel).
   * Months with no spend on a channel are emitted as zero so the line chart has
   * continuous data points instead of gaps.
   */
  async spendTrend(params: { projectId?: string; monthsBack?: number } = {}) {
    const monthsBack = Math.max(1, Math.min(24, params.monthsBack ?? 6));
    const now = new Date();
    const startMonth = new Date(now.getFullYear(), now.getMonth() - (monthsBack - 1), 1);

    const campaignWhere: Prisma.CampaignWhereInput = { deletedAt: null };
    if (params.projectId) campaignWhere.projects = { some: { projectId: params.projectId, project: { deletedAt: null } } };

    const [ledger, days] = await Promise.all([
      this.prisma.campaignSpend.findMany({
        where: {
          spentOn: { gte: startMonth },
          campaign: campaignWhere,
        },
        select: {
          amount: true,
          spentOn: true,
          campaign: { select: { channel: true } },
        },
      }),
      // Daily-update rows count too (phase 1, 9 Dec 2026). Their date is a calendar day.
      this.prisma.campaignDay.findMany({
        where: {
          date: { gte: dbDate(`${startMonth.getFullYear()}-${String(startMonth.getMonth() + 1).padStart(2, '0')}-01`) },
          campaign: campaignWhere,
        },
        select: { spend: true, date: true, campaign: { select: { channel: true } } },
      }),
    ]);
    const spend = [
      ...ledger,
      ...days.map((d) => ({
        amount: d.spend,
        // Noon UTC keeps getMonth() on the right month in any server time zone.
        spentOn: new Date(`${dayOfDb(d.date)}T12:00:00.000Z`),
        campaign: d.campaign,
      })),
    ];

    // Bucket by (YYYY-MM, channel) summing amounts.
    const buckets = new Map<string, Map<string, number>>(); // month → channel → total
    const channelsSeen = new Set<string>();
    for (let i = 0; i < monthsBack; i++) {
      const m = new Date(startMonth.getFullYear(), startMonth.getMonth() + i, 1);
      const key = `${m.getFullYear()}-${String(m.getMonth() + 1).padStart(2, '0')}`;
      buckets.set(key, new Map());
    }
    for (const s of spend) {
      const m = `${s.spentOn.getFullYear()}-${String(s.spentOn.getMonth() + 1).padStart(2, '0')}`;
      const ch = s.campaign.channel;
      channelsSeen.add(ch);
      const monthMap = buckets.get(m);
      if (!monthMap) continue; // outside range (shouldn't happen given startMonth filter)
      monthMap.set(ch, (monthMap.get(ch) ?? 0) + Number(s.amount));
    }

    const channels = Array.from(channelsSeen).sort();
    const series = Array.from(buckets.entries()).map(([month, channelMap]) => {
      const row: Record<string, string | number> = { month };
      for (const ch of channels) row[ch] = channelMap.get(ch) ?? 0;
      row['_total'] = channels.reduce((sum, ch) => sum + (channelMap.get(ch) ?? 0), 0);
      return row;
    });

    return { months: monthsBack, channels, series };
  }

  /**
   * Total spend per campaign (all non-deleted campaigns, including $0-spend ones).
   * Powers the "Spend by campaign" bar chart — unlike spendTrend() (channel/month
   * buckets, last N months only), this always includes every campaign so it's
   * visible even before any spend has been logged.
   */
  async spendByCampaign(params: { projectId?: string; from?: string; to?: string } = {}) {
    const where: Prisma.CampaignWhereInput = { deletedAt: null };
    // `project: { deletedAt: null }` alongside the projectId match — a campaign linked
    // only to an archived project otherwise kept showing in the filtered/scoped views.
    // (A campaign with no project link at all, or one also linked to a live project, is
    // unaffected — this only narrows the `some` match itself.)
    if (params.projectId) {
      where.projects = { some: { projectId: params.projectId, project: { deletedAt: null } } };
    }

    const spentOn = params.from || params.to
      ? {
        ...(params.from ? { gte: new Date(params.from) } : {}),
        ...(params.to ? { lte: new Date(params.to) } : {}),
      }
      : undefined;
    const campaigns = await this.prisma.campaign.findMany({
      where,
      select: {
        id: true, name: true, channel: true, channelOther: true, status: true,
        spend: { where: spentOn ? { spentOn } : undefined, select: { amount: true } },
      },
    });
    const daySpend = await this.daySpendByCampaign(campaigns.map((c) => c.id), params.from, params.to);

    return campaigns
      .map((c) => ({
        campaignId: c.id,
        name: c.name,
        channel: c.channel,
        channelOther: c.channelOther,
        status: c.status,
        totalSpend: c.spend.reduce((sum, s) => sum + Number(s.amount), 0) + (daySpend.get(c.id) ?? 0),
      }))
      .sort((a, b) => b.totalSpend - a.totalSpend);
  }

  // ---- Drill-down: the people a campaign brought in ----

  /**
   * Every lead tagged to the campaign, newest first, with the deal each one turned into,
   * plus the deals credited to the campaign. A lead counts whether the campaign is its
   * main one or one of several tags (`isMain` says which). Leads and deals are project
   * data, so a project-scoped viewer (PM / Construction / Sales / Marketing) gets only
   * their member projects'; `hiddenCount` and `hiddenDealCount` say how many were held
   * back so the panel can say so instead of silently showing a short list.
   */
  async leads(campaignId: string, viewer?: CampaignViewer) {
    const campaign = await this.prisma.campaign.findFirst({
      where: { id: campaignId, deletedAt: null },
      select: { id: true },
    });
    if (!campaign) throw new NotFoundException('Campaign not found');

    const base: Prisma.LeadWhereInput = {
      OR: [{ campaignId }, { tags: { some: { campaignId } } }],
      project: { deletedAt: null },
    };
    const scopeIds = await this.access.listProjectScope(viewer);
    const where: Prisma.LeadWhereInput = scopeIds ? { ...base, projectId: { in: scopeIds } } : base;

    const saleBase: Prisma.SaleWhereInput = { campaignId, deletedAt: null, project: { deletedAt: null } };
    const saleWhere: Prisma.SaleWhereInput = scopeIds ? { ...saleBase, projectId: { in: scopeIds } } : saleBase;
    // A lease reaches its project through its unit's building, or its building directly.
    const leaseBase: Prisma.LeaseWhereInput = { campaignId, deletedAt: null };
    const leaseWhere: Prisma.LeaseWhereInput = scopeIds
      ? {
        ...leaseBase,
        OR: [
          { unit: { building: { projectId: { in: scopeIds } } } },
          { building: { projectId: { in: scopeIds } } },
        ],
      }
      : leaseBase;
    const unitSelect = { select: { id: true, unitNumber: true, building: { select: { id: true, name: true } } } };

    const [leads, total, sales, leases, saleTotal, leaseTotal] = await Promise.all([
      this.prisma.lead.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        select: {
          id: true,
          name: true,
          email: true,
          phone: true,
          status: true,
          source: true,
          via: true,
          campaignId: true,
          quality: true,
          qualityReason: true,
          createdAt: true,
          project: { select: { id: true, name: true } },
          unit: { select: { id: true, unitNumber: true, building: { select: { id: true, name: true } } } },
          building: { select: { id: true, name: true } },
          assignedUser: { select: { id: true, name: true } },
          convertedToSale: {
            select: { id: true, status: true, salePrice: true, contractDate: true, closingDate: true },
          },
        },
      }),
      scopeIds ? this.prisma.lead.count({ where: base }) : Promise.resolve(null),
      this.prisma.sale.findMany({
        where: saleWhere,
        orderBy: { createdAt: 'desc' },
        select: {
          id: true, status: true, buyer: true, salePrice: true, contractDate: true, closingDate: true,
          project: { select: { id: true, name: true } },
          unit: unitSelect,
          building: { select: { id: true, name: true } },
        },
      }),
      this.prisma.lease.findMany({
        where: leaseWhere,
        orderBy: { leaseStart: 'desc' },
        select: {
          id: true, status: true, tenantName: true, monthlyRent: true, termMonths: true,
          leaseStart: true, leaseEnd: true,
          unit: { select: { id: true, unitNumber: true, building: { select: { id: true, name: true, projectId: true } } } },
          building: { select: { id: true, name: true, projectId: true } },
        },
      }),
      scopeIds ? this.prisma.sale.count({ where: saleBase }) : Promise.resolve(null),
      scopeIds ? this.prisma.lease.count({ where: leaseBase }) : Promise.resolve(null),
    ]);

    const deals = [
      ...sales.map((d) => ({
        kind: 'SALE' as const,
        id: d.id,
        status: d.status,
        party: d.buyer,
        amount: d.salePrice != null ? Number(d.salePrice) : null,
        date: d.closingDate ?? d.contractDate ?? null,
        projectId: d.project.id,
        unit: d.unit,
        building: d.building,
      })),
      ...leases.map((d) => ({
        kind: 'LEASE' as const,
        id: d.id,
        status: d.status,
        party: d.tenantName,
        // What ROI credits a lease with: its first year of rent.
        amount: firstYearRent(d),
        monthlyRent: Number(d.monthlyRent),
        date: d.leaseStart,
        projectId: d.unit?.building.projectId ?? d.building?.projectId ?? null,
        unit: d.unit ? { id: d.unit.id, unitNumber: d.unit.unitNumber, building: { id: d.unit.building.id, name: d.unit.building.name } } : null,
        building: d.building ? { id: d.building.id, name: d.building.name } : null,
      })),
    ];

    return {
      leads: leads.map(({ campaignId: mainCampaignId, ...l }) => ({
        ...l,
        isMain: mainCampaignId === campaignId,
        convertedToSale: l.convertedToSale
          ? { ...l.convertedToSale, salePrice: l.convertedToSale.salePrice ? Number(l.convertedToSale.salePrice) : null }
          : null,
      })),
      hiddenCount: total === null ? 0 : Math.max(0, total - leads.length),
      deals,
      hiddenDealCount: saleTotal === null || leaseTotal === null
        ? 0
        : Math.max(0, saleTotal + leaseTotal - deals.length),
    };
  }

  // ---- Performance / attribution report ----

  /**
   * Performance summary — leads + qualified + converted + revenue + spend + CPL + CPA + ROI.
   * Optionally scoped to a project and a date range. Spend is the ledger plus the daily-update rows
   * (never overwritten).
   *
   * Since the December tags (phase 2): a lead counts once for EVERY campaign it is tagged
   * with, main or not, so one lead can appear under two campaigns. A deal is credited to
   * exactly one campaign, the one on the sale or lease, so revenue is never double-counted
   * across campaigns. Won = closed sales plus signed leases; a lease contributes its first
   * year of rent.
   */
  async performance(params: { projectId?: string; from?: string; to?: string } = {}) {
    const where: Prisma.CampaignWhereInput = { deletedAt: null };
    // `project: { deletedAt: null }` alongside the projectId match — a campaign linked
    // only to an archived project otherwise kept showing in the filtered/scoped views.
    // (A campaign with no project link at all, or one also linked to a live project, is
    // unaffected — this only narrows the `some` match itself.)
    if (params.projectId) {
      where.projects = { some: { projectId: params.projectId, project: { deletedAt: null } } };
    }

    const campaigns = await this.prisma.campaign.findMany({
      where,
      include: {
        spend: params.from || params.to ? {
          where: {
            spentOn: {
              ...(params.from ? { gte: new Date(params.from) } : {}),
              ...(params.to ? { lte: new Date(params.to) } : {}),
            },
          },
        } : true,
        // Main-campaign leads (Lead.campaignId mirrors the main tag) and every tagged lead.
        leads: { where: { project: { deletedAt: null } }, select: { id: true, status: true, quality: true } },
        leadTags: { where: { lead: { project: { deletedAt: null } } }, select: { lead: { select: { id: true, campaignId: true } } } },
        // Closed sales are won; LOI and under-contract sales are pipeline (R11).
        sales: { where: { status: { in: ['CLOSED', ...OPEN_SALE_STATUSES] }, deletedAt: null }, select: { salePrice: true, status: true } },
        // Signed leases are won; draft leases are pipeline at first-year rent.
        leases: {
          where: { status: { in: [...SIGNED_LEASE_STATUSES, 'DRAFT'] }, deletedAt: null },
          select: { monthlyRent: true, termMonths: true, status: true },
        },
        projects: { include: { project: { select: { id: true, name: true } } } },
      },
    });
    // Daily-update rows (phase 1) add to the ledger's spend.
    const daySpend = await this.daySpendByCampaign(campaigns.map((c) => c.id), params.from, params.to);

    return campaigns.map((c) => {
      const totalSpend = c.spend.reduce((sum, s) => sum + Number(s.amount), 0) + (daySpend.get(c.id) ?? 0);
      // R15: a lead counts for its main campaign; other campaigns it carries show it as
      // assisted, never added. R10: spam and duplicates leave the count and cost per lead.
      const main = c.leads ?? [];
      const isJunk = (q: string | null) => q === 'SPAM' || q === 'DUPLICATE';
      const counted = main.filter((l) => !isJunk(l.quality));
      const leadCount = counted.length;
      const assistedCount = new Set((c.leadTags ?? []).filter((t) => t.lead.campaignId !== c.id).map((t) => t.lead.id)).size;
      const junkCount = main.length - counted.length;
      const reviewedCount = main.filter((l) => l.quality).length;
      const goodCount = main.filter((l) => l.quality === 'GOOD_FIT').length;
      const byStatus: Record<string, number> = {};
      let weightedLeads = 0;
      for (const l of counted) {
        byStatus[l.status] = (byStatus[l.status] ?? 0) + 1;
        weightedLeads += LEAD_STAGE_PROBABILITY[l.status] ?? 0;
      }
      const closed = (c.sales ?? []).filter((d) => d.status === 'CLOSED');
      const openSales = (c.sales ?? []).filter((d) => d.status !== 'CLOSED');
      const signed = (c.leases ?? []).filter((d) => d.status !== 'DRAFT');
      const draft = (c.leases ?? []).filter((d) => d.status === 'DRAFT');
      const closedSales = closed.length;
      const saleRevenue = closed.reduce((sum, d) => sum + Number(d.salePrice ?? 0), 0);
      const signedLeases = signed.length;
      const leaseRevenue = signed.reduce((sum, d) => sum + firstYearRent(d), 0);
      const pipelineValue = openSales.reduce((sum, d) => sum + Number(d.salePrice ?? 0), 0) + draft.reduce((sum, d) => sum + firstYearRent(d), 0);
      const pipelineDeals = openSales.length + draft.length;
      const convertedCount = closedSales + signedLeases;
      const convertedRevenue = saleRevenue + leaseRevenue;
      return {
        campaignId: c.id,
        name: c.name,
        channel: c.channel,
        channelOther: c.channelOther,
        status: c.status,
        projects: c.projects.map((cp) => cp.project),
        cadence: c.cadence,
        monthlyFee: c.monthlyFee == null ? null : Number(c.monthlyFee),
        totalSpend,
        leadCount,
        assistedCount,
        junkCount,
        reviewedCount,
        goodCount,
        qualityRate: reviewedCount > 0 ? goodCount / reviewedCount : null,
        cpgl: goodCount > 0 && totalSpend > 0 ? totalSpend / goodCount : null,
        // Open deals at their value, per dollar spent, beside closed return (R11). A deal is
        // open or closed, never both, so the two never count the same deal.
        pipelineValue,
        pipelineDeals,
        pipelineRoi: totalSpend > 0 && pipelineValue > 0 ? pipelineValue / totalSpend : null,
        byStatus,
        convertedCount,
        convertedRevenue,
        closedSales,
        saleRevenue,
        signedLeases,
        leaseRevenue,
        // Cost-per-lead, cost-per-acquisition, return on ad spend.
        // null when denominator is 0 to avoid divide-by-zero in the report UI.
        cpl: leadCount > 0 && totalSpend > 0 ? totalSpend / leadCount : null,
        cpa: convertedCount > 0 && totalSpend > 0 ? totalSpend / convertedCount : null,
        roi: totalSpend > 0 ? convertedRevenue / totalSpend : null,
        weightedLeads: Math.round(weightedLeads * 10) / 10,
      };
    });
  }
}
