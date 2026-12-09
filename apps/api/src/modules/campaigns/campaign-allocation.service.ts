import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { PlaceRef, Share, sharesOn, SplitMethod, SplitVersion } from './campaign-allocation';
import { dayOfDb, dbDate, addDays } from './central-time';

/** One spend amount: a daily row or a ledger entry (one-off, monthly fee). */
export interface SpendItem {
  campaignId: string;
  day: string;
  amount: number;
  impressions: number | null;
  clicks: number | null;
  platformLeads: number | null;
  /** The day was put on one place (daily rows only). */
  pin: PlaceRef | null;
  kind: 'day' | 'ledger';
}

/** Everything needed to share a set of campaigns' spend. */
export interface AllocationContext {
  sharesFor(campaignId: string, day: string, pin?: PlaceRef | null): Share[];
  /** 'project:<id>' | 'building:<id>' | 'unit:<id>' → display name ("Unit 101"). */
  names: Map<string, string>;
  versions: Map<string, SplitVersion[]>;
}

const TARGET_PLACE = {
  projectId: true, buildingId: true, unitId: true, pct: true, fixedMonthly: true,
  project: { select: { name: true } },
  building: { select: { name: true, projectId: true, project: { select: { name: true } } } },
  unit: { select: { unitNumber: true, buildingId: true, building: { select: { name: true, projectId: true, project: { select: { name: true } } } } } },
} as const;

@Injectable()
export class CampaignAllocationService {
  constructor(private prisma: PrismaService) {}

  /** Splits, linked projects and place names for these campaigns, plus any pinned places. */
  async context(campaignIds: string[], pins: PlaceRef[] = []): Promise<AllocationContext> {
    const names = new Map<string, string>();
    const versions = new Map<string, SplitVersion[]>();
    const fallback = new Map<string, string[]>();
    if (campaignIds.length === 0) return { sharesFor: () => [{ place: null, share: 1 }], names, versions };

    const [splits, links] = await Promise.all([
      this.prisma.campaignSplit.findMany({
        where: { campaignId: { in: campaignIds } },
        orderBy: { effectiveFrom: 'asc' },
        select: { campaignId: true, effectiveFrom: true, method: true, targets: { select: TARGET_PLACE } },
      }),
      this.prisma.campaignProject.findMany({
        where: { campaignId: { in: campaignIds }, project: { deletedAt: null } },
        select: { campaignId: true, projectId: true, project: { select: { name: true } } },
      }),
    ]);

    for (const l of links) {
      names.set(`project:${l.projectId}`, l.project.name);
      fallback.set(l.campaignId, [...(fallback.get(l.campaignId) ?? []), l.projectId]);
    }
    for (const s of splits) {
      const list = versions.get(s.campaignId) ?? [];
      list.push({
        effectiveFrom: dayOfDb(s.effectiveFrom),
        method: s.method as SplitMethod,
        targets: s.targets.map((t) => {
          const place = this.placeOfTarget(t, names);
          return { ...place, pct: t.pct == null ? null : Number(t.pct), fixedMonthly: t.fixedMonthly == null ? null : Number(t.fixedMonthly) };
        }),
      });
      versions.set(s.campaignId, list);
    }
    await this.nameAll(pins, names);

    return {
      names,
      versions,
      sharesFor: (campaignId, day, pin) => sharesOn(versions.get(campaignId) ?? [], fallback.get(campaignId) ?? [], day, pin),
    };
  }

  /** A target's place with its ancestors filled in, recording names on the way. */
  private placeOfTarget(
    t: {
      projectId: string | null; buildingId: string | null; unitId: string | null;
      project: { name: string } | null;
      building: { name: string; projectId: string; project: { name: string } } | null;
      unit: { unitNumber: string; buildingId: string; building: { name: string; projectId: string; project: { name: string } } } | null;
    },
    names: Map<string, string>,
  ): PlaceRef {
    if (t.unit && t.unitId) {
      names.set(`unit:${t.unitId}`, `Unit ${t.unit.unitNumber}`);
      names.set(`building:${t.unit.buildingId}`, t.unit.building.name);
      names.set(`project:${t.unit.building.projectId}`, t.unit.building.project.name);
      return { projectId: t.unit.building.projectId, buildingId: t.unit.buildingId, unitId: t.unitId };
    }
    if (t.building && t.buildingId) {
      names.set(`building:${t.buildingId}`, t.building.name);
      names.set(`project:${t.building.projectId}`, t.building.project.name);
      return { projectId: t.building.projectId, buildingId: t.buildingId, unitId: null };
    }
    if (t.project && t.projectId) names.set(`project:${t.projectId}`, t.project.name);
    return { projectId: t.projectId, buildingId: null, unitId: null };
  }

  /** Names for pinned places (their ancestors are already resolved by resolvePin). */
  private async nameAll(places: PlaceRef[], names: Map<string, string>) {
    const unitIds = [...new Set(places.map((p) => p.unitId).filter((x): x is string => !!x && !names.has(`unit:${x}`)))];
    const buildingIds = [...new Set(places.map((p) => p.buildingId).filter((x): x is string => !!x && !names.has(`building:${x}`)))];
    const projectIds = [...new Set(places.map((p) => p.projectId).filter((x): x is string => !!x && !names.has(`project:${x}`)))];
    const [units, buildings, projects] = await Promise.all([
      unitIds.length ? this.prisma.unit.findMany({ where: { id: { in: unitIds } }, select: { id: true, unitNumber: true } }) : [],
      buildingIds.length ? this.prisma.building.findMany({ where: { id: { in: buildingIds } }, select: { id: true, name: true } }) : [],
      projectIds.length ? this.prisma.project.findMany({ where: { id: { in: projectIds } }, select: { id: true, name: true } }) : [],
    ]);
    for (const u of units) names.set(`unit:${u.id}`, `Unit ${u.unitNumber}`);
    for (const b of buildings) names.set(`building:${b.id}`, b.name);
    for (const p of projects) names.set(`project:${p.id}`, p.name);
  }

  /**
   * Daily rows and ledger entries for these campaigns in [from, to] (either may be open).
   * Pinned places come back with their building and project filled in.
   */
  async spendItems(campaignIds: string[], from?: string, to?: string): Promise<SpendItem[]> {
    if (campaignIds.length === 0) return [];
    const dayRange = { ...(from ? { gte: dbDate(from) } : {}), ...(to ? { lte: dbDate(to) } : {}) };
    const ledgerRange = { ...(from ? { gte: dbDate(from) } : {}), ...(to ? { lt: dbDate(addDays(to, 1)) } : {}) };
    const [days, ledger] = await Promise.all([
      this.prisma.campaignDay.findMany({
        where: { campaignId: { in: campaignIds }, ...(from || to ? { date: dayRange } : {}) },
        select: {
          campaignId: true, date: true, spend: true, impressions: true, clicks: true, platformLeads: true,
          pinProjectId: true, pinBuildingId: true, pinUnitId: true,
        },
      }),
      this.prisma.campaignSpend.findMany({
        where: { campaignId: { in: campaignIds }, ...(from || to ? { spentOn: ledgerRange } : {}) },
        select: { campaignId: true, spentOn: true, amount: true },
      }),
    ]);
    const pinOf = await this.pinResolver(days);
    return [
      ...days.map((d) => ({
        campaignId: d.campaignId, day: dayOfDb(d.date), amount: Number(d.spend),
        impressions: d.impressions, clicks: d.clicks, platformLeads: d.platformLeads,
        pin: pinOf(d), kind: 'day' as const,
      })),
      ...ledger.map((s) => ({
        campaignId: s.campaignId, day: dayOfDb(s.spentOn), amount: Number(s.amount),
        impressions: null, clicks: null, platformLeads: null, pin: null, kind: 'ledger' as const,
      })),
    ];
  }

  /** Turns a row's pin ids into a place with ancestors. */
  async pinResolver(rows: { pinProjectId: string | null; pinBuildingId: string | null; pinUnitId: string | null }[]) {
    const unitIds = [...new Set(rows.map((r) => r.pinUnitId).filter((x): x is string => !!x))];
    const buildingIds = [...new Set(rows.map((r) => r.pinBuildingId).filter((x): x is string => !!x))];
    const [units, buildings] = await Promise.all([
      unitIds.length ? this.prisma.unit.findMany({ where: { id: { in: unitIds } }, select: { id: true, buildingId: true, building: { select: { projectId: true } } } }) : [],
      buildingIds.length ? this.prisma.building.findMany({ where: { id: { in: buildingIds } }, select: { id: true, projectId: true } }) : [],
    ]);
    const unitMap = new Map(units.map((u) => [u.id, u]));
    const buildingMap = new Map(buildings.map((b) => [b.id, b]));
    return (r: { pinProjectId: string | null; pinBuildingId: string | null; pinUnitId: string | null }): PlaceRef | null => {
      if (r.pinUnitId) {
        const u = unitMap.get(r.pinUnitId);
        return u ? { projectId: u.building.projectId, buildingId: u.buildingId, unitId: u.id } : null;
      }
      if (r.pinBuildingId) {
        const b = buildingMap.get(r.pinBuildingId);
        return b ? { projectId: b.projectId, buildingId: b.id, unitId: null } : null;
      }
      if (r.pinProjectId) return { projectId: r.pinProjectId, buildingId: null, unitId: null };
      return null;
    };
  }
}
