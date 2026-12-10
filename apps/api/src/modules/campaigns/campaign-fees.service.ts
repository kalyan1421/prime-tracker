import { BadRequestException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { AuditService } from '../../common/utils/audit.service';
import { centralDateOf, centralDayStartUtc, centralToday, dayOfDb, dbDate } from './central-time';

/**
 * Fixed-fee channels (PRD R13): listing subscriptions such as LoopNet, events and broker
 * fees. A campaign's monthly fee is written to the spend ledger on the 1st of every month
 * from its start month until it ends, so every spend total counts it. Each month's entry
 * carries the externalRef `monthly-fee:YYYY-MM`, which the ledger's unique key makes
 * idempotent: running this twice, or after a missed night, adds each month once.
 *
 * Monthly listing stats (views and inquiries from the listing dashboard) live in
 * CampaignMonth, one row per campaign per month.
 */

const isMonth = (m: string) => /^\d{4}-(0[1-9]|1[0-2])$/.test(m);
const nextMonth = (m: string) => {
  const y = Number(m.slice(0, 4)); const mo = Number(m.slice(5, 7));
  return mo === 12 ? `${y + 1}-01` : `${y}-${String(mo + 1).padStart(2, '0')}`;
};

/**
 * The first and last month a campaign's fee is owed for: from its "Fee starts" month (or
 * its start date's), to the month it ends — `end` null while it runs.
 */
export function feeWindow(
  c: { monthlyFeeFrom: Date | null; startDate: Date | null; endDate: Date | null },
  today: string,
): { from: string; end: string | null } {
  const from = (c.monthlyFeeFrom ? dayOfDb(c.monthlyFeeFrom) : c.startDate ? dayOfDb(c.startDate) : today).slice(0, 7);
  return { from, end: c.endDate ? dayOfDb(c.endDate).slice(0, 7) : null };
}

const FEE_REF = 'monthly-fee:';

/** The months a fee is owed for, oldest first: from `from` to `upTo`, stopping after `end`. */
export function feeMonths(from: string, upTo: string, end: string | null): string[] {
  const out: string[] = [];
  let m = from;
  const stop = end && end < upTo ? end : upTo;
  while (m <= stop && out.length < 240) { out.push(m); m = nextMonth(m); }
  return out;
}

@Injectable()
export class CampaignFeesService {
  private readonly logger = new Logger(CampaignFeesService.name);

  constructor(private prisma: PrismaService, private audit: AuditService) {}

  /** Write any monthly-fee entries that are due. Runs nightly and after a campaign is saved. */
  @Cron('15 0 * * *', { timeZone: 'America/Chicago' })
  async postMonthlyFees(campaignId?: string): Promise<number> {
    try {
      const today = centralToday();
      const campaigns = await this.prisma.campaign.findMany({
        where: {
          deletedAt: null,
          monthlyFee: { gt: 0 },
          status: { in: ['ACTIVE', 'PAUSED', 'COMPLETED'] },
          ...(campaignId ? { id: campaignId } : {}),
        },
        select: { id: true, status: true, monthlyFee: true, monthlyFeeFrom: true, startDate: true, endDate: true, createdAt: true, createdBy: true },
      });
      let added = 0;
      for (const c of campaigns) {
        const { from, end } = feeWindow(c, today);
        // A completed campaign with no end date stops at the months already posted.
        if (c.status === 'COMPLETED' && !c.endDate) continue;
        const months = feeMonths(from, today.slice(0, 7), end);
        if (months.length === 0) continue;
        const res = await this.prisma.campaignSpend.createMany({
          data: months.map((m) => ({
            campaignId: c.id,
            amount: c.monthlyFee as Prisma.Decimal,
            spentOn: dbDate(`${m}-01`),
            source: 'RECURRING' as const,
            externalRef: `${FEE_REF}${m}`,
            recordedBy: c.createdBy,
          })),
          skipDuplicates: true,
        });
        added += res.count;
      }
      if (added) this.logger.log(`Posted ${added} monthly fee entr${added === 1 ? 'y' : 'ies'}`);
      return added;
    } catch (err) {
      this.logger.error(`Monthly fees failed: ${err}`);
      return 0;
    }
  }

  /**
   * After a campaign is saved: take back fee months that now fall outside its fee window
   * (a "Fee starts" or end date corrected), then post any that are due. Without this, a
   * fee first saved with the wrong start month left months of spend nobody could remove
   * (Ads review, 10 Dec 2026). Months inside the window keep the amount they were posted
   * at, since a fee that changes doesn't change what was already paid.
   */
  async syncMonthlyFees(campaignId: string, userId: string): Promise<{ added: number; removed: number }> {
    const c = await this.prisma.campaign.findFirst({
      where: { id: campaignId, deletedAt: null },
      select: { monthlyFee: true, monthlyFeeFrom: true, startDate: true, endDate: true },
    });
    if (!c) return { added: 0, removed: 0 };
    let removed = 0;
    if (c.monthlyFee && Number(c.monthlyFee) > 0) {
      const { from, end } = feeWindow(c, centralToday());
      const posted = await this.prisma.campaignSpend.findMany({
        where: { campaignId, source: 'RECURRING', externalRef: { startsWith: FEE_REF } },
        select: { id: true, externalRef: true, amount: true },
      });
      const outside = posted.filter((p) => {
        const m = p.externalRef!.slice(FEE_REF.length);
        return m < from || (end != null && m > end);
      });
      if (outside.length) {
        await this.prisma.campaignSpend.deleteMany({ where: { id: { in: outside.map((o) => o.id) } } });
        await this.audit.log({
          userId,
          action: 'DELETE',
          entity: 'CampaignSpend',
          entityId: campaignId,
          oldValues: {
            months: outside.map((o) => o.externalRef!.slice(FEE_REF.length)).sort(),
            total: outside.reduce((n, o) => n + Number(o.amount), 0),
          },
          metadata: { reason: 'Monthly fee months outside the campaign’s fee dates', from, end },
        });
        removed = outside.length;
      }
    }
    const added = await this.postMonthlyFees(campaignId);
    return { added, removed };
  }

  /** GET /campaigns/:id/months — fee, listing views, inquiries and tracker leads per month. */
  async months(campaignId: string, count = 12) {
    const campaign = await this.prisma.campaign.findFirst({
      where: { id: campaignId, deletedAt: null },
      select: { id: true, cadence: true, monthlyFee: true, monthlyFeeFrom: true, startDate: true, createdAt: true },
    });
    if (!campaign) throw new NotFoundException('Campaign not found');
    const today = centralToday();
    // Months before the campaign began are all blank; start at whichever came first of its
    // start date, the fee's first month, or the day it was added (a backdated campaign).
    const began = [campaign.startDate, campaign.monthlyFeeFrom].filter((d): d is Date => !!d).map(dayOfDb)
      .concat(centralDateOf(campaign.createdAt)).sort()[0].slice(0, 7);
    const list: string[] = [];
    let m = today.slice(0, 7);
    for (let i = 0; i < Math.min(Math.max(count, 1), 36) && m >= began; i++) {
      list.unshift(m);
      const y = Number(m.slice(0, 4)); const mo = Number(m.slice(5, 7));
      m = mo === 1 ? `${y - 1}-12` : `${y}-${String(mo - 1).padStart(2, '0')}`;
    }
    if (list.length === 0) list.push(today.slice(0, 7));
    const from = `${list[0]}-01`;
    const [stats, ledger, days, leads] = await Promise.all([
      this.prisma.campaignMonth.findMany({ where: { campaignId, month: { gte: dbDate(from) } } }),
      this.prisma.campaignSpend.findMany({ where: { campaignId, spentOn: { gte: dbDate(from) } }, select: { amount: true, spentOn: true } }),
      this.prisma.campaignDay.findMany({ where: { campaignId, date: { gte: dbDate(from) } }, select: { spend: true, date: true } }),
      this.prisma.lead.findMany({
        where: { campaignId, createdAt: { gte: centralDayStartUtc(from) }, project: { deletedAt: null } },
        select: { createdAt: true, quality: true },
      }),
    ]);
    const spend = new Map<string, number>();
    for (const s of ledger) spend.set(dayOfDb(s.spentOn).slice(0, 7), (spend.get(dayOfDb(s.spentOn).slice(0, 7)) ?? 0) + Number(s.amount));
    for (const d of days) spend.set(dayOfDb(d.date).slice(0, 7), (spend.get(dayOfDb(d.date).slice(0, 7)) ?? 0) + Number(d.spend));
    const leadCount = new Map<string, number>();
    for (const l of leads) {
      if (l.quality === 'SPAM' || l.quality === 'DUPLICATE') continue;
      const k = centralDateOf(l.createdAt).slice(0, 7);
      leadCount.set(k, (leadCount.get(k) ?? 0) + 1);
    }
    const byMonth = new Map(stats.map((s) => [dayOfDb(s.month).slice(0, 7), s]));
    return {
      monthlyFee: campaign.monthlyFee == null ? null : Number(campaign.monthlyFee),
      months: list.reverse().map((mo) => {
        const s = byMonth.get(mo);
        const sp = Math.round((spend.get(mo) ?? 0) * 100) / 100;
        const inquiries = s?.inquiries ?? null;
        const ld = leadCount.get(mo) ?? 0;
        return {
          month: mo,
          spend: sp,
          views: s?.views ?? null,
          inquiries,
          note: s?.note ?? null,
          trackerLeads: ld,
          costPerInquiry: inquiries && sp > 0 ? sp / inquiries : null,
          costPerLead: ld && sp > 0 ? sp / ld : null,
        };
      }),
    };
  }

  /** PUT /campaigns/:id/months/:month — listing views and inquiries for one month. */
  async saveMonth(campaignId: string, month: string, input: { views?: number | null; inquiries?: number | null; note?: string | null }, userId: string) {
    if (!isMonth(month)) throw new BadRequestException('month must be YYYY-MM');
    if (month > centralToday().slice(0, 7)) throw new BadRequestException("Months in the future can't be saved");
    for (const [k, v] of Object.entries({ views: input.views, inquiries: input.inquiries })) {
      if (v != null && (!Number.isInteger(v) || v < 0)) throw new BadRequestException(`${k} must be a whole number, 0 or more`);
    }
    if (input.note != null && input.note.length > 500) throw new BadRequestException('Keep notes under 500 characters');
    const campaign = await this.prisma.campaign.findFirst({ where: { id: campaignId, deletedAt: null }, select: { id: true } });
    if (!campaign) throw new NotFoundException('Campaign not found');
    const key = { campaignId_month: { campaignId, month: dbDate(`${month}-01`) } };
    const prev = await this.prisma.campaignMonth.findUnique({ where: key });
    const data = {
      views: input.views === undefined ? prev?.views ?? null : input.views,
      inquiries: input.inquiries === undefined ? prev?.inquiries ?? null : input.inquiries,
      note: input.note === undefined ? prev?.note ?? null : (input.note?.trim() || null),
      enteredBy: userId,
    };
    const saved = await this.prisma.campaignMonth.upsert({ where: key, create: { campaignId, month: dbDate(`${month}-01`), ...data }, update: data });
    await this.audit.log({
      userId, action: prev ? 'UPDATE' : 'CREATE', entity: 'CampaignMonth', entityId: saved.id,
      oldValues: prev ? { views: prev.views, inquiries: prev.inquiries, note: prev.note } : undefined,
      newValues: { views: data.views, inquiries: data.inquiries, note: data.note },
      metadata: { campaignId, month },
    });
    return { month, views: saved.views, inquiries: saved.inquiries, note: saved.note };
  }
}
