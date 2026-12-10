import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { AuditService } from '../../common/utils/audit.service';
import { versionOn } from './campaign-allocation';
import { CampaignAllocationService } from './campaign-allocation.service';
import {
  addDays, centralDateOf, centralDayStartUtc, centralToday, dayCount, dayOfDb, daysBetween, dbDate, isDay,
} from './central-time';

/**
 * The daily ledger (Ads & Campaigns phase 1, PRD R2/R3/R6, 9 Dec 2026): one CampaignDay per
 * campaign per US Central day, entered by Prime's ad agency each morning from Meta and
 * Google Ads Manager. CampaignSpend stays for one-off and monthly costs.
 */

export interface ExpectableCampaign {
  status: string;
  /** MONTHLY campaigns (listing fees, events) are never chased for daily numbers. */
  cadence?: string | null;
  startDate: Date | null;
  endDate: Date | null;
  /** Central day it was paused or completed (null while running). */
  stoppedOn?: Date | null;
  deletedAt?: Date | null;
}

/**
 * Should this campaign have numbers for `day`?
 *
 * ACTIVE: from its start to its end (or open-ended). PAUSED/COMPLETED: up to the day it
 * was stopped (`stoppedOn`, which still ran) or its end date, whichever comes first; with
 * neither it is never chased. PLANNED: never. Nothing is expected after `lastDay`.
 *
 * Callers pass YESTERDAY as `lastDay`: ad platforms settle a day's numbers the morning
 * after, so today is never "missing".
 */
export function isExpected(c: ExpectableCampaign, day: string, lastDay: string): boolean {
  if (c.deletedAt) return false;
  if (c.cadence === 'MONTHLY') return false;
  if (day > lastDay) return false;
  if (c.startDate && day < dayOfDb(c.startDate)) return false;
  const end = c.endDate ? dayOfDb(c.endDate) : null;
  if (c.status === 'ACTIVE') return !end || day <= end;
  if (c.status === 'PAUSED' || c.status === 'COMPLETED') {
    const stopped = c.stoppedOn ? dayOfDb(c.stoppedOn) : null;
    const last = [end, stopped].filter((d): d is string => !!d).sort()[0];
    return !!last && day <= last;
  }
  return false;
}

export interface DayRowInput {
  campaignId: string;
  date: string;
  /** Leaving it out keeps the stored figure (so a note-only edit can't put back an old one); a new day needs it. */
  spend?: number;
  impressions?: number | null;
  reach?: number | null;
  clicks?: number | null;
  platformLeads?: number | null;
  note?: string | null;
  /** Put this day's spend on one place instead of the split. undefined keeps; null clears. */
  pin?: DayPin | null;
}

export interface DayPin {
  kind: 'project' | 'building' | 'unit';
  id: string;
}

const COUNT_FIELDS = ['impressions', 'reach', 'clicks', 'platformLeads'] as const;
type CountField = (typeof COUNT_FIELDS)[number];

const DAY_SELECT = {
  id: true, campaignId: true, date: true, spend: true, impressions: true, reach: true, clicks: true,
  platformLeads: true, note: true, source: true, updatedAt: true,
  pinProjectId: true, pinBuildingId: true, pinUnitId: true,
  enteredByUser: { select: { id: true, name: true } },
} satisfies Prisma.CampaignDaySelect;

type DayRecord = Prisma.CampaignDayGetPayload<{ select: typeof DAY_SELECT }>;

function pinOf(r: { pinProjectId: string | null; pinBuildingId: string | null; pinUnitId: string | null }): DayPin | null {
  if (r.pinUnitId) return { kind: 'unit', id: r.pinUnitId };
  if (r.pinBuildingId) return { kind: 'building', id: r.pinBuildingId };
  if (r.pinProjectId) return { kind: 'project', id: r.pinProjectId };
  return null;
}

function toDayValue(r: DayRecord) {
  return {
    pin: pinOf(r),
    id: r.id,
    spend: Number(r.spend),
    impressions: r.impressions,
    reach: r.reach,
    clicks: r.clicks,
    platformLeads: r.platformLeads,
    note: r.note,
    source: r.source,
    enteredBy: r.enteredByUser,
    updatedAt: r.updatedAt.toISOString(),
  };
}

/** The comparable, audit-friendly shape of a day's values (numbers, not Decimals). */
type DayValues = {
  spend: number; impressions: number | null; reach: number | null; clicks: number | null; platformLeads: number | null; note: string | null;
  pinProjectId: string | null; pinBuildingId: string | null; pinUnitId: string | null;
};

function valuesOf(r: {
  spend: Prisma.Decimal | number; impressions: number | null; reach: number | null; clicks: number | null; platformLeads: number | null; note: string | null;
  pinProjectId?: string | null; pinBuildingId?: string | null; pinUnitId?: string | null;
}): DayValues {
  return {
    spend: Number(r.spend), impressions: r.impressions, reach: r.reach, clicks: r.clicks,
    platformLeads: r.platformLeads, note: r.note,
    pinProjectId: r.pinProjectId ?? null, pinBuildingId: r.pinBuildingId ?? null, pinUnitId: r.pinUnitId ?? null,
  };
}

/** Audit shape: pins only when set, so phase 1 style rows read the same as before. */
function auditValues(v: DayValues) {
  const { pinProjectId, pinBuildingId, pinUnitId, ...rest } = v;
  return { ...rest, ...(pinProjectId || pinBuildingId || pinUnitId ? { pinProjectId, pinBuildingId, pinUnitId } : {}) };
}

function sameValues(a: DayValues, b: DayValues): boolean {
  return Math.round(a.spend * 100) === Math.round(b.spend * 100)
    && COUNT_FIELDS.every((f) => a[f] === b[f])
    && (a.note ?? null) === (b.note ?? null)
    && a.pinProjectId === b.pinProjectId && a.pinBuildingId === b.pinBuildingId && a.pinUnitId === b.pinUnitId;
}

const ratio = (num: number, den: number) => (den > 0 && num > 0 ? num / den : null);

/** Above these a typo, not a day's numbers — and past the database columns' range. */
const MAX_SPEND = 10_000_000;
const MAX_COUNT = 2_000_000_000;

@Injectable()
export class CampaignDaysService {
  constructor(private prisma: PrismaService, private audit: AuditService, private alloc: CampaignAllocationService) {}

  /**
   * Leads created on each Central day whose main campaign is each campaign, leaving out
   * spam and duplicates — the same leads the funnel and Overview count, so cost per lead
   * agrees across screens. Leads that only carry the campaign as an extra tag don't count.
   */
  async trackerLeadCounts(campaignIds: string[], from: string, to: string): Promise<Map<string, Map<string, number>>> {
    const out = new Map<string, Map<string, number>>();
    if (campaignIds.length === 0) return out;
    const leads = await this.prisma.lead.findMany({
      where: {
        createdAt: { gte: centralDayStartUtc(from), lt: centralDayStartUtc(addDays(to, 1)) },
        project: { deletedAt: null },
        campaignId: { in: campaignIds },
        OR: [{ quality: null }, { quality: { notIn: ['SPAM', 'DUPLICATE'] } }],
      },
      select: { createdAt: true, campaignId: true },
    });
    for (const l of leads) {
      if (!l.campaignId) continue;
      const day = centralDateOf(l.createdAt);
      const byDay = out.get(l.campaignId) ?? new Map<string, number>();
      byDay.set(day, (byDay.get(day) ?? 0) + 1);
      out.set(l.campaignId, byDay);
    }
    return out;
  }

  /** GET /campaigns/days — the sheet behind the daily update screen. */
  async sheet(from: string, to: string) {
    if (!isDay(from) || !isDay(to)) throw new BadRequestException('from and to must be dates (YYYY-MM-DD)');
    if (from > to) throw new BadRequestException('from must not be after to');
    if (dayCount(from, to) > 31) throw new BadRequestException('Pick 31 days or fewer');

    const today = centralToday();
    const lastDue = addDays(today, -1);
    const dates = daysBetween(from, to);

    const [campaigns, rows] = await Promise.all([
      this.prisma.campaign.findMany({
        where: { deletedAt: null },
        select: { id: true, name: true, channel: true, channelOther: true, status: true, startDate: true, endDate: true, stoppedOn: true, cadence: true },
        orderBy: { name: 'asc' },
      }),
      this.prisma.campaignDay.findMany({
        where: { date: { gte: dbDate(from), lte: dbDate(to) }, campaign: { deletedAt: null } },
        select: DAY_SELECT,
      }),
    ]);

    const byKey = new Map(rows.map((r) => [`${r.campaignId}|${dayOfDb(r.date)}`, r]));
    const listed = campaigns.filter((c) =>
      dates.some((d) => byKey.has(`${c.id}|${d}`) || isExpected(c, d, lastDue)));
    const ids = listed.map((c) => c.id);

    const [previous, leadCounts] = await Promise.all([
      ids.length === 0 ? Promise.resolve([]) : this.prisma.campaignDay.findMany({
        where: { campaignId: { in: ids }, date: { lt: dbDate(from) } },
        orderBy: [{ campaignId: 'asc' }, { date: 'desc' }],
        distinct: ['campaignId'],
        select: { campaignId: true, spend: true, impressions: true, clicks: true, platformLeads: true },
      }),
      this.trackerLeadCounts(ids, from, to),
    ]);
    const prevById = new Map(previous.map((p) => [p.campaignId, p]));

    // Where a day can be put (R9): the places in the split in force at the end of the range.
    const ctx = await this.alloc.context(ids, rows.map((r) => {
      const pin = pinOf(r);
      return pin ? { projectId: pin.kind === 'project' ? pin.id : null, buildingId: pin.kind === 'building' ? pin.id : null, unitId: pin.kind === 'unit' ? pin.id : null } : null;
    }).filter((x): x is NonNullable<typeof x> => !!x));
    const label = (pin: DayPin) => ctx.names.get(`${pin.kind}:${pin.id}`) ?? pin.kind;
    const targetsOf = (campaignId: string) => {
      const v = versionOn(ctx.versions.get(campaignId) ?? [], to);
      if (!v) return [];
      return v.targets.map((t) => {
        const pin: DayPin = t.unitId ? { kind: 'unit', id: t.unitId } : t.buildingId ? { kind: 'building', id: t.buildingId } : { kind: 'project', id: t.projectId! };
        return { ...pin, label: label(pin) };
      });
    };

    return {
      from, to, today, dates,
      rows: listed.map((c) => {
        const p = prevById.get(c.id);
        const leads = leadCounts.get(c.id);
        return {
          campaign: {
            id: c.id, name: c.name, channel: c.channel, channelOther: c.channelOther, status: c.status,
            startDate: c.startDate ? dayOfDb(c.startDate) : null,
            endDate: c.endDate ? dayOfDb(c.endDate) : null,
          },
          days: Object.fromEntries(dates.map((d) => {
            const r = byKey.get(`${c.id}|${d}`);
            if (!r) return [d, null];
            const v = toDayValue(r);
            return [d, { ...v, pin: v.pin ? { ...v.pin, label: label(v.pin) } : null }];
          })),
          targets: targetsOf(c.id),
          expected: Object.fromEntries(dates.map((d) => [d, isExpected(c, d, lastDue)])),
          trackerLeads: Object.fromEntries(dates.map((d) => [d, leads?.get(d) ?? 0])),
          previous: p
            ? { spend: Number(p.spend), impressions: p.impressions, clicks: p.clicks, platformLeads: p.platformLeads }
            : null,
        };
      }),
    };
  }

  /**
   * PUT /campaigns/days — upsert many days in one transaction. A field left out of a row
   * keeps its stored value; null clears it. Identical rows are not written, so saving the
   * same screen twice adds nothing to the audit log.
   */
  async save(rows: DayRowInput[], userId: string) {
    if (!Array.isArray(rows) || rows.length === 0) throw new BadRequestException('Nothing to save');
    if (rows.length > 400) throw new BadRequestException('Save at most 400 days at once');

    const today = centralToday();
    const seen = new Set<string>();
    for (const r of rows) {
      if (!isDay(r.date)) throw new BadRequestException(`"${r.date}" is not a date (use YYYY-MM-DD)`);
      if (r.date > today) throw new BadRequestException("Days in the future can't be saved");
      if (r.spend !== undefined) {
        if (typeof r.spend !== 'number' || !Number.isFinite(r.spend) || r.spend < 0 || r.spend > MAX_SPEND) {
          throw new BadRequestException('Spend must be between $0 and $10,000,000');
        }
        if (Math.abs(r.spend * 100 - Math.round(r.spend * 100)) > 1e-6) {
          throw new BadRequestException('Spend can have at most 2 decimal places');
        }
      }
      for (const f of COUNT_FIELDS) {
        const v = r[f];
        if (v != null && (!Number.isInteger(v) || v < 0 || v > MAX_COUNT)) {
          throw new BadRequestException(`${f} must be a whole number from 0 to 2,000,000,000`);
        }
      }
      if (r.note != null && r.note.length > 500) throw new BadRequestException('Keep notes under 500 characters');
      const key = `${r.campaignId}|${r.date}`;
      if (seen.has(key)) throw new BadRequestException('The same campaign and day appear twice');
      seen.add(key);
      if (r.pin && (!['project', 'building', 'unit'].includes(r.pin.kind) || !r.pin.id)) {
        throw new BadRequestException('A day can be put on one project, building or unit');
      }
    }
    await this.checkPins(rows.map((r) => r.pin).filter((p): p is DayPin => !!p));

    const ids = [...new Set(rows.map((r) => r.campaignId))];
    const found = await this.prisma.campaign.findMany({
      where: { id: { in: ids }, deletedAt: null },
      select: { id: true },
    });
    if (found.length !== ids.length) throw new BadRequestException('One or more campaigns were not found or are deleted');

    const dates = [...new Set(rows.map((r) => r.date))];
    return this.prisma.$transaction(async (tx) => {
      const existing = await tx.campaignDay.findMany({
        where: { campaignId: { in: ids }, date: { in: dates.map(dbDate) } },
      });
      const byKey = new Map(existing.map((e) => [`${e.campaignId}|${dayOfDb(e.date)}`, e]));
      let created = 0, updated = 0, unchanged = 0;

      for (const r of rows) {
        const prev = byKey.get(`${r.campaignId}|${r.date}`);
        const base: DayValues = prev
          ? valuesOf(prev)
          : { spend: 0, impressions: null, reach: null, clicks: null, platformLeads: null, note: null, pinProjectId: null, pinBuildingId: null, pinUnitId: null };
        if (!prev && r.spend === undefined) {
          throw new BadRequestException(`Enter spend for ${r.date} (0 if nothing ran)`);
        }
        const next: DayValues = { ...base };
        if (r.spend !== undefined) next.spend = Math.round(r.spend * 100) / 100;
        for (const f of COUNT_FIELDS) if (r[f] !== undefined) next[f as CountField] = r[f] ?? null;
        if (r.note !== undefined) next.note = r.note?.trim() ? r.note.trim() : null;
        if (r.pin !== undefined) {
          next.pinProjectId = r.pin?.kind === 'project' ? r.pin.id : null;
          next.pinBuildingId = r.pin?.kind === 'building' ? r.pin.id : null;
          next.pinUnitId = r.pin?.kind === 'unit' ? r.pin.id : null;
        }

        if (prev && sameValues(base, next)) { unchanged++; continue; }

        const data = {
          spend: new Prisma.Decimal(next.spend.toFixed(2)),
          impressions: next.impressions, reach: next.reach, clicks: next.clicks,
          platformLeads: next.platformLeads, note: next.note, enteredBy: userId,
          pinProjectId: next.pinProjectId, pinBuildingId: next.pinBuildingId, pinUnitId: next.pinUnitId,
          // Typed by hand now: a later import treats it as a manual day, not its own.
          source: 'MANUAL' as const, importBatchId: null,
        };
        const saved = prev
          ? await tx.campaignDay.update({ where: { id: prev.id }, data })
          : await tx.campaignDay.create({ data: { ...data, campaignId: r.campaignId, date: dbDate(r.date) } });
        await this.audit.log({
          userId,
          action: prev ? 'UPDATE' : 'CREATE',
          entity: 'CampaignDay',
          entityId: saved.id,
          oldValues: prev ? auditValues(base) : undefined,
          newValues: auditValues(next),
          metadata: { campaignId: r.campaignId, date: r.date },
        }, tx);
        if (prev) updated++; else created++;
      }
      return { created, updated, unchanged };
    }, { timeout: 30_000, maxWait: 10_000 });
  }

  /** Pinned places must exist and not be archived. */
  private async checkPins(pins: DayPin[]) {
    if (pins.length === 0) return;
    const ids = (k: DayPin['kind']) => [...new Set(pins.filter((p) => p.kind === k).map((p) => p.id))];
    const [p, b, u] = await Promise.all([
      this.prisma.project.count({ where: { id: { in: ids('project') }, deletedAt: null } }),
      this.prisma.building.count({ where: { id: { in: ids('building') }, deletedAt: null } }),
      this.prisma.unit.count({ where: { id: { in: ids('unit') }, deletedAt: null } }),
    ]);
    if (p !== ids('project').length || b !== ids('building').length || u !== ids('unit').length) {
      throw new BadRequestException('A day is put on a project, building or unit that was not found');
    }
  }

  /** DELETE /campaigns/:id/days/:date — remove one day's numbers (entered by mistake). */
  async remove(campaignId: string, day: string, userId: string) {
    if (!isDay(day)) throw new BadRequestException(`"${day}" is not a date (use YYYY-MM-DD)`);
    const row = await this.prisma.campaignDay.findUnique({
      where: { campaignId_date: { campaignId, date: dbDate(day) } },
    });
    if (!row) throw new NotFoundException('No numbers are saved for that campaign and day');
    await this.prisma.$transaction(async (tx) => {
      await tx.campaignDay.delete({ where: { id: row.id } });
      await this.audit.log({
        userId, action: 'DELETE', entity: 'CampaignDay', entityId: row.id,
        oldValues: { ...valuesOf(row) }, metadata: { campaignId, date: day },
      }, tx);
    });
    return { deleted: true };
  }

  /** GET /campaigns/:id/daily — one campaign's last N days, oldest first. */
  async campaignDaily(campaignId: string, days = 30) {
    const campaign = await this.prisma.campaign.findFirst({
      where: { id: campaignId, deletedAt: null },
      select: { id: true, status: true, startDate: true, endDate: true, stoppedOn: true, deletedAt: true, cadence: true },
    });
    if (!campaign) throw new NotFoundException('Campaign not found');

    const n = Math.max(1, Math.min(90, Number.isFinite(days) ? Math.floor(days) : 30));
    const today = centralToday();
    const from = addDays(today, -(n - 1));
    const [rows, leadCounts] = await Promise.all([
      this.prisma.campaignDay.findMany({
        where: { campaignId, date: { gte: dbDate(from), lte: dbDate(today) } },
        select: DAY_SELECT,
      }),
      this.trackerLeadCounts([campaignId], from, today),
    ]);
    const byDay = new Map(rows.map((r) => [dayOfDb(r.date), r]));
    const leads = leadCounts.get(campaignId);

    const totals = { spend: 0, impressions: 0, clicks: 0, platformLeads: 0, trackerLeads: 0 };
    let missingDays = 0;
    const out = daysBetween(from, today).map((date) => {
      const r = byDay.get(date);
      const trackerLeads = leads?.get(date) ?? 0;
      const expected = isExpected(campaign, date, addDays(today, -1));
      totals.trackerLeads += trackerLeads;
      if (!r) {
        if (expected) missingDays++;
        return {
          date, entered: false, expected, spend: null, impressions: null, clicks: null, platformLeads: null,
          trackerLeads, note: null, ctr: null, cpc: null, cpl: null,
        };
      }
      const spend = Number(r.spend);
      totals.spend += spend;
      totals.impressions += r.impressions ?? 0;
      totals.clicks += r.clicks ?? 0;
      totals.platformLeads += r.platformLeads ?? 0;
      return {
        date, entered: true, expected, spend, impressions: r.impressions, clicks: r.clicks,
        platformLeads: r.platformLeads, trackerLeads, note: r.note,
        ctr: r.clicks != null && r.impressions ? r.clicks / r.impressions : null,
        cpc: r.clicks ? ratio(spend, r.clicks) : null,
        cpl: ratio(spend, trackerLeads),
      };
    });

    return {
      campaignId, from, to: today, rows: out,
      totals: {
        ...totals,
        spend: Math.round(totals.spend * 100) / 100,
        ctr: totals.impressions > 0 ? totals.clicks / totals.impressions : null,
        cpc: ratio(totals.spend, totals.clicks),
        cpl: ratio(totals.spend, totals.trackerLeads),
      },
      missingDays,
    };
  }

  /** Running campaigns with no numbers for `day` — the reminder's list. */
  async missingFor(day: string) {
    const lastDue = addDays(centralToday(), -1);
    const campaigns = await this.prisma.campaign.findMany({
      where: { deletedAt: null, status: { in: ['ACTIVE', 'PAUSED', 'COMPLETED'] } },
      select: {
        id: true, name: true, status: true, startDate: true, endDate: true, stoppedOn: true, cadence: true,
        days: { where: { date: dbDate(day) }, select: { id: true } },
      },
      orderBy: { name: 'asc' },
    });
    return campaigns
      .filter((c) => c.days.length === 0 && isExpected(c, day, lastDue))
      .map((c) => ({ id: c.id, name: c.name }));
  }
}
