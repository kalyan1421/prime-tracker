import { BadRequestException, Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { firstYearRent, SIGNED_LEASE_STATUSES } from './campaigns.service';
import { inFilter, PlaceRef, shareIn } from './campaign-allocation';
import { CampaignAllocationService } from './campaign-allocation.service';
import { ProjectAccessService } from '../../common/access/project-access.service';
import type { CampaignViewer } from './campaigns.service';
import {
  addDays, centralDateOf, centralDayStartUtc, centralToday, dayCount, dayOfDb, daysBetween, dbDate, isDay,
} from './central-time';

/**
 * Spend → leads → won → site visits → deals, for any date range, totalled or grouped by
 * campaign, project, building, unit or day (Ads & Campaigns phase 1, PRD R1/R4/R5).
 *
 * Each step is counted by its own date: spend by its day, leads by when they were created,
 * visits by when they happen, deals by closing date (sales) or lease start. "Won" is the
 * period's campaign leads whose status is now CONVERTED (shown as "Won"): there is no
 * reliable won-on date, so it is a cohort figure, not a count of wins in the period.
 *
 * Campaigns are portfolio-level (see CampaignsService), so these are portfolio figures:
 * counts only, no individual leads.
 *
 * Phase 2 (R9, R10, R15): spend reaches buildings and units through each campaign's split
 * (see campaign-allocation.ts), so every level has spend, with "Whole project" and "Whole
 * building" rows for spend not split further. A lead counts for its main campaign only;
 * other campaigns it carries count it as assisted, shown beside and never added. Leads
 * marked spam or duplicate leave the lead count and cost per lead.
 */

export const FUNNEL_GROUPS = ['total', 'campaign', 'project', 'building', 'unit', 'day'] as const;
export type FunnelGroupBy = (typeof FUNNEL_GROUPS)[number];

export interface FunnelQuery {
  from?: string;
  to?: string;
  groupBy?: string;
  campaignId?: string;
  projectId?: string;
  buildingId?: string;
  compare?: boolean;
  /** Who is asking: deal values stay inside the projects a scoped viewer is on. */
  viewer?: CampaignViewer;
}

export interface FunnelRow {
  key: string;
  label: string;
  sublabel: string | null;
  spend: number | null;
  /** Spend records behind this row (daily rows + ledger entries). 0 = nothing entered, as opposed to $0 entered. */
  entries: number;
  impressions: number;
  clicks: number;
  platformLeads: number;
  /** Main-credit leads, without spam and duplicates. */
  leads: number;
  /** Leads that carry the campaign without it being their main one (R15). Never in cost per lead. */
  assisted: number;
  /** Leads marked spam or duplicate (R10): out of leads and cost per lead. */
  junk: number;
  /** Leads sales has reviewed, and those marked a good fit (R10). */
  reviewed: number;
  good: number;
  won: number;
  visits: number;
  deals: number;
  sales: number;
  leases: number;
  /** null when it would show deal values from a project the viewer isn't on (`revenueHidden`). */
  revenue: number | null;
  revenueHidden?: boolean;
  cpl: number | null;
  /** Cost per good-fit lead. */
  cpgl: number | null;
  /** good ÷ reviewed */
  qualityRate: number | null;
  cpw: number | null;
  cpv: number | null;
  cpd: number | null;
  roi: number | null;
  ctr: number | null;
  cpc: number | null;
}

export interface Acc {
  spend: number;
  entries: number;
  impressions: number;
  clicks: number;
  platformLeads: number;
  leads: Set<string>;
  assisted: Set<string>;
  junk: Set<string>;
  reviewed: Set<string>;
  good: Set<string>;
  won: Set<string>;
  visits: Set<string>;
  sales: Set<string>;
  leases: Set<string>;
  revenue: number;
}

export function emptyAcc(): Acc {
  return {
    spend: 0, entries: 0, impressions: 0, clicks: 0, platformLeads: 0,
    leads: new Set(), assisted: new Set(), junk: new Set(), reviewed: new Set(), good: new Set(), won: new Set(), visits: new Set(), sales: new Set(), leases: new Set(), revenue: 0,
  };
}

export interface FunnelResult {
  from: string;
  to: string;
  groupBy: FunnelGroupBy;
  /** Always true since phase 2: splits carry spend down to buildings and units. */
  spendAllocated: boolean;
  totals: FunnelRow;
  /** The same totals for the period just before, of equal length (with compare). */
  previous?: FunnelRow;
  rows: FunnelRow[];
}

const per = (spend: number | null, n: number) => (spend != null && spend > 0 && n > 0 ? spend / n : null);
const round2 = (n: number) => Math.round(n * 100) / 100;

/** The row a group's tallies turn into. `spendKnown` false = spend cannot be split this fine. */
export function toFunnelRow(key: string, label: string, sublabel: string | null, a: Acc, spendKnown = true): FunnelRow {
  const spend = spendKnown ? round2(a.spend) : null;
  const deals = a.sales.size + a.leases.size;
  return {
    key, label, sublabel,
    spend,
    entries: a.entries,
    impressions: a.impressions,
    clicks: a.clicks,
    platformLeads: a.platformLeads,
    leads: a.leads.size,
    assisted: a.assisted.size,
    junk: a.junk.size,
    reviewed: a.reviewed.size,
    good: a.good.size,
    won: a.won.size,
    visits: a.visits.size,
    deals,
    sales: a.sales.size,
    leases: a.leases.size,
    revenue: round2(a.revenue),
    cpl: per(spend, a.leads.size),
    cpgl: per(spend, a.good.size),
    qualityRate: a.reviewed.size > 0 ? a.good.size / a.reviewed.size : null,
    cpw: per(spend, a.won.size),
    cpv: per(spend, a.visits.size),
    cpd: per(spend, deals),
    roi: spend != null && spend > 0 ? a.revenue / spend : null,
    ctr: a.impressions > 0 ? a.clicks / a.impressions : null,
    cpc: per(spend, a.clicks),
  };
}

type Place = {
  projectId: string | null;
  projectName: string | null;
  buildingId: string | null;
  buildingName: string | null;
  unitId: string | null;
  unitNumber: string | null;
};

type UnitSel = { id: string; unitNumber: string; buildingId: string; building: { name: string; projectId: string; project: { name: string } } } | null;
type BuildingSel = { id: string; name: string; projectId: string; project: { name: string } } | null;

function placeOf(p: { projectId?: string | null; project?: { name: string } | null; unit: UnitSel; building: BuildingSel }): Place {
  return {
    projectId: p.projectId ?? p.unit?.building.projectId ?? p.building?.projectId ?? null,
    projectName: p.project?.name ?? p.unit?.building.project.name ?? p.building?.project.name ?? null,
    buildingId: p.unit?.buildingId ?? p.building?.id ?? null,
    buildingName: p.unit?.building.name ?? p.building?.name ?? null,
    unitId: p.unit?.id ?? null,
    unitNumber: p.unit?.unitNumber ?? null,
  };
}

const UNIT_SELECT = {
  select: {
    id: true, unitNumber: true, buildingId: true,
    building: { select: { name: true, projectId: true, project: { select: { name: true } } } },
  },
} as const;
const BUILDING_SELECT = { select: { id: true, name: true, projectId: true, project: { select: { name: true } } } } as const;

@Injectable()
export class CampaignFunnelService {
  constructor(private prisma: PrismaService, private alloc: CampaignAllocationService, private access: ProjectAccessService) {}

  async funnel(q: FunnelQuery): Promise<FunnelResult> {
    const today = centralToday();
    const to = q.to || today;
    const from = q.from || `${today.slice(0, 7)}-01`;
    if (!isDay(from) || !isDay(to)) throw new BadRequestException('from and to must be dates (YYYY-MM-DD)');
    if (from > to) throw new BadRequestException('from must not be after to');
    if (dayCount(from, to) > 400) throw new BadRequestException('Pick 400 days or fewer');
    const groupBy = (q.groupBy || 'total') as FunnelGroupBy;
    if (!FUNNEL_GROUPS.includes(groupBy)) throw new BadRequestException(`groupBy must be one of ${FUNNEL_GROUPS.join(', ')}`);
    if (groupBy === 'building' && !q.projectId) throw new BadRequestException('Grouping by building needs a projectId');
    if (groupBy === 'unit' && !q.buildingId) throw new BadRequestException('Grouping by unit needs a buildingId');

    const filters = { campaignId: q.campaignId || undefined, projectId: q.projectId || undefined, buildingId: q.buildingId || undefined };
    const current = this.scoped(await this.compute(from, to, groupBy, filters), groupBy, await this.revenueRule(q, filters));
    if (!q.compare) return { from, to, groupBy, ...current };

    const n = dayCount(from, to);
    const previous = this.scoped(await this.compute(addDays(from, -n), addDays(from, -1), 'total', filters), 'total', await this.revenueRule(q, filters));
    return { from, to, groupBy, ...current, previous: previous.totals };
  }

  /**
   * Campaign totals are portfolio-level (8 Dec 2026), but deal values are project data: a
   * project-scoped viewer (PM, Construction, Sales, Marketing) doesn't see the revenue of a
   * project they aren't on — the same rule as the campaign's leads panel. With no place
   * filter, totals and campaign/day rows stay as they are and only project rows outside
   * their projects are blanked; narrowed to such a project, building or unit, every figure
   * there is that project's, so all revenue is blanked.
   */
  private async revenueRule(
    q: FunnelQuery, f: { projectId?: string; buildingId?: string },
  ): Promise<{ all: boolean; projects: Set<string> } | null> {
    const scope = await this.access.listProjectScope(q.viewer);
    if (!scope) return null;
    const mine = new Set(scope);
    let filtered = f.projectId ?? null;
    if (!filtered && f.buildingId) {
      const b = await this.prisma.building.findUnique({ where: { id: f.buildingId }, select: { projectId: true } });
      filtered = b?.projectId ?? null;
    }
    return { all: !!filtered && !mine.has(filtered), projects: mine };
  }

  private scoped<T extends { totals: FunnelRow; rows: FunnelRow[] }>(
    r: T, groupBy: FunnelGroupBy, rule: { all: boolean; projects: Set<string> } | null,
  ): T {
    if (!rule) return r;
    const hide = (row: FunnelRow): FunnelRow => ({ ...row, revenue: null, roi: null, revenueHidden: true });
    if (rule.all) return { ...r, totals: hide(r.totals), rows: r.rows.map(hide) };
    if (groupBy !== 'project') return r;
    return { ...r, rows: r.rows.map((row) => (row.key !== 'unallocated' && !rule.projects.has(row.key) ? hide(row) : row)) };
  }

  private async compute(
    from: string, to: string, groupBy: FunnelGroupBy,
    f: { campaignId?: string; projectId?: string; buildingId?: string },
  ) {
    const instantRange = { gte: centralDayStartUtc(from), lt: centralDayStartUtc(addDays(to, 1)) };
    // Dates typed as dates are stored at UTC midnight: compare them as days.
    const dateRange = { gte: dbDate(from), lt: dbDate(addDays(to, 1)) };

    const campaigns = await this.prisma.campaign.findMany({
      where: { deletedAt: null, ...(f.campaignId ? { id: f.campaignId } : {}) },
      select: {
        id: true, name: true, channel: true,
        projects: {
          where: { project: { deletedAt: null } },
          select: { projectId: true, project: { select: { name: true } } },
        },
      },
      orderBy: { name: 'asc' },
    });
    const ids = campaigns.map((c) => c.id);
    const wanted = new Set(ids);
    const carriesCampaign: Prisma.LeadWhereInput = {
      OR: [{ campaignId: { in: ids } }, { tags: { some: { campaignId: { in: ids } } } }],
    };
    const inBuilding = (buildingId: string) => ({ OR: [{ buildingId }, { unit: { buildingId } }] });

    const spendKnown = true;
    if (ids.length === 0) {
      const none = emptyAcc();
      return {
        spendAllocated: spendKnown,
        totals: toFunnelRow('total', 'Total', null, none, spendKnown),
        rows: groupBy === 'day' ? daysBetween(from, to).map((d) => toFunnelRow(d, d, null, emptyAcc(), spendKnown)) : [],
      };
    }

    const [spendItems, leads, visits, sales, leases] = await Promise.all([
      this.alloc.spendItems(ids, from, to),
      this.prisma.lead.findMany({
        where: {
          AND: [
            carriesCampaign,
            { createdAt: instantRange, project: { deletedAt: null } },
            f.projectId ? { projectId: f.projectId } : {},
            f.buildingId ? inBuilding(f.buildingId) : {},
          ],
        },
        select: {
          id: true, status: true, quality: true, createdAt: true, campaignId: true, projectId: true,
          project: { select: { name: true } },
          unit: UNIT_SELECT, building: BUILDING_SELECT,
          tags: { where: { campaignId: { in: ids } }, select: { campaignId: true } },
        },
      }),
      this.prisma.siteVisit.findMany({
        where: {
          AND: [
            { startsAt: instantRange, project: { deletedAt: null }, lead: carriesCampaign },
            { OR: [{ status: 'COMPLETED' }, { status: 'CONFIRMED', startsAt: { lte: new Date() } }] },
            f.projectId ? { projectId: f.projectId } : {},
            f.buildingId ? inBuilding(f.buildingId) : {},
          ],
        },
        select: {
          id: true, startsAt: true, projectId: true,
          project: { select: { name: true } },
          unit: UNIT_SELECT, building: BUILDING_SELECT,
          lead: { select: { campaignId: true, tags: { where: { campaignId: { in: ids } }, select: { campaignId: true } } } },
        },
      }),
      this.prisma.sale.findMany({
        where: {
          AND: [
            { campaignId: { in: ids }, status: 'CLOSED', deletedAt: null, project: { deletedAt: null } },
            { OR: [{ closingDate: dateRange }, { closingDate: null, contractDate: dateRange }] },
            f.projectId ? { projectId: f.projectId } : {},
            f.buildingId ? inBuilding(f.buildingId) : {},
          ],
        },
        select: {
          id: true, campaignId: true, salePrice: true, closingDate: true, contractDate: true, projectId: true,
          project: { select: { name: true } },
          unit: UNIT_SELECT, building: BUILDING_SELECT,
        },
      }),
      this.prisma.lease.findMany({
        where: {
          AND: [
            { campaignId: { in: ids }, status: { in: SIGNED_LEASE_STATUSES }, deletedAt: null, leaseStart: dateRange },
            // Leases hang off a unit or a building, never a project: skip archived projects that way.
            { OR: [{ unit: { building: { project: { deletedAt: null } } } }, { building: { project: { deletedAt: null } } }] },
            f.projectId ? { OR: [{ unit: { building: { projectId: f.projectId } } }, { building: { projectId: f.projectId } }] } : {},
            f.buildingId ? inBuilding(f.buildingId) : {},
          ],
        },
        select: {
          id: true, campaignId: true, monthlyRent: true, termMonths: true, leaseStart: true,
          unit: UNIT_SELECT, building: BUILDING_SELECT,
        },
      }),
    ]);

    // ---- Who a spend dollar belongs to: the campaign's split (or its linked projects) ----
    const ctx = await this.alloc.context(ids, spendItems.map((i) => i.pin).filter((p): p is PlaceRef => !!p));
    const placeFilter = { projectId: f.projectId, buildingId: f.buildingId };

    // ---- Accumulators ----
    const total = emptyAcc();
    const groups = new Map<string, { label: string; sublabel: string | null; acc: Acc }>();
    const group = (key: string, label: string, sublabel: string | null = null) => {
      let g = groups.get(key);
      if (!g) { g = { label, sublabel, acc: emptyAcc() }; groups.set(key, g); }
      return g.acc;
    };
    if (groupBy === 'campaign') for (const c of campaigns) group(c.id, c.name, c.channel);
    if (groupBy === 'day') for (const d of daysBetween(from, to)) group(d, d);
    const campaignName = new Map(campaigns.map((c) => [c.id, c]));

    /** The groups an item at a place, on a day, for some campaigns, belongs to. */
    const placeGroups = (pl: Place, day: string, campaignIds: string[]): Acc[] => {
      switch (groupBy) {
        case 'campaign': return campaignIds.filter((id) => wanted.has(id)).map((id) => group(id, campaignName.get(id)!.name, campaignName.get(id)!.channel));
        case 'project': return [pl.projectId ? group(pl.projectId, pl.projectName ?? 'Project') : group('unallocated', 'Portfolio-wide')];
        case 'building': return [pl.buildingId ? group(pl.buildingId, pl.buildingName ?? 'Building') : group('none', 'Whole project')];
        case 'unit': return [pl.unitId ? group(pl.unitId, `Unit ${pl.unitNumber}`) : group('none', 'Whole building')];
        case 'day': return [group(day, day)];
        default: return [];
      }
    };

    // ---- Spend: daily rows + one-off/monthly ledger, shared by the split in force that day ----
    for (const item of spendItems) {
      const shares = ctx.sharesFor(item.campaignId, item.day, item.pin);
      const inside = shareIn(shares, placeFilter);
      if (inside <= 0) continue;
      const add = (a: Acc, s: number) => {
        a.spend += item.amount * s;
        a.entries += 1;
        if (item.kind === 'day') {
          a.impressions += Math.round((item.impressions ?? 0) * s);
          a.clicks += Math.round((item.clicks ?? 0) * s);
          a.platformLeads += Math.round((item.platformLeads ?? 0) * s);
        }
      };
      add(total, inside);
      if (groupBy === 'campaign') add(group(item.campaignId, campaignName.get(item.campaignId)!.name, campaignName.get(item.campaignId)!.channel), inside);
      else if (groupBy === 'day') add(group(item.day, item.day), inside);
      else if (groupBy === 'project' || groupBy === 'building' || groupBy === 'unit') {
        for (const sh of shares) {
          if (!inFilter(sh.place, placeFilter)) continue;
          const pl = sh.place;
          if (groupBy === 'project') {
            if (pl?.projectId) add(group(pl.projectId, ctx.names.get(`project:${pl.projectId}`) ?? 'Project'), sh.share);
            else add(group('unallocated', 'Portfolio-wide'), sh.share);
          } else if (groupBy === 'building') {
            if (pl?.buildingId) add(group(pl.buildingId, ctx.names.get(`building:${pl.buildingId}`) ?? 'Building'), sh.share);
            else add(group('none', 'Whole project'), sh.share);
          } else {
            if (pl?.unitId) add(group(pl.unitId, ctx.names.get(`unit:${pl.unitId}`) ?? 'Unit'), sh.share);
            else add(group('none', 'Whole building'), sh.share);
          }
        }
      }
    }

    // ---- Leads: main credit, assisted beside it; spam and duplicates set apart ----
    for (const l of leads) {
      const main = l.campaignId && wanted.has(l.campaignId) ? l.campaignId : null;
      const others = [...new Set(l.tags.map((t) => t.campaignId).filter((x): x is string => !!x && wanted.has(x) && x !== main))];
      if (!main && others.length === 0) continue;
      const junk = l.quality === 'SPAM' || l.quality === 'DUPLICATE';
      const won = l.status === 'CONVERTED';
      const tally = (a: Acc, asMain: boolean) => {
        if (!asMain) { a.assisted.add(l.id); return; }
        if (l.quality) a.reviewed.add(l.id);
        if (junk) { a.junk.add(l.id); return; }
        a.leads.add(l.id);
        if (l.quality === 'GOOD_FIT') a.good.add(l.id);
        if (won) a.won.add(l.id);
      };
      tally(total, !!main);
      if (groupBy === 'campaign') {
        if (main) for (const a of placeGroups(placeOf(l), '', [main])) tally(a, true);
        for (const a of placeGroups(placeOf(l), '', others)) tally(a, false);
      } else {
        for (const a of placeGroups(placeOf(l), centralDateOf(l.createdAt), [])) tally(a, !!main);
      }
    }

    // ---- Site visits held, credited to the lead's main campaign ----
    for (const v of visits) {
      const main = v.lead.campaignId && wanted.has(v.lead.campaignId) ? v.lead.campaignId : null;
      if (!main) continue;
      for (const a of [total, ...placeGroups(placeOf(v), centralDateOf(v.startsAt), [main])]) a.visits.add(v.id);
    }

    // ---- Deals: closed sales and signed leases, each under the one campaign it names ----
    for (const s of sales) {
      if (!s.campaignId) continue;
      const day = dayOfDb((s.closingDate ?? s.contractDate)!);
      const amount = Number(s.salePrice ?? 0);
      for (const a of [total, ...placeGroups(placeOf(s), day, [s.campaignId])]) { a.sales.add(s.id); a.revenue += amount; }
    }
    for (const l of leases) {
      if (!l.campaignId) continue;
      const amount = firstYearRent(l);
      for (const a of [total, ...placeGroups(placeOf({ projectId: null, project: null, unit: l.unit, building: l.building }), dayOfDb(l.leaseStart), [l.campaignId])]) {
        a.leases.add(l.id); a.revenue += amount;
      }
    }

    const rows = [...groups.entries()].map(([key, g]) => toFunnelRow(key, g.label, g.sublabel, g.acc, spendKnown));
    if (groupBy === 'day') rows.sort((a, b) => a.key.localeCompare(b.key));
    else if (groupBy === 'building' || groupBy === 'unit') {
      rows.sort((a, b) => (a.key === 'none' ? 1 : b.key === 'none' ? -1 : a.label.localeCompare(b.label, 'en', { numeric: true })));
    } else {
      rows.sort((a, b) => (b.spend ?? 0) - (a.spend ?? 0) || b.leads - a.leads || a.label.localeCompare(b.label));
    }

    return {
      spendAllocated: spendKnown,
      totals: toFunnelRow('total', 'Total', null, total, spendKnown),
      rows: groupBy === 'total' ? [] : rows,
    };
  }
}
