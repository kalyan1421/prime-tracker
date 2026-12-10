import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { BudgetScope, NotificationType, Prisma } from '@prisma/client';
import { effectivePermissions } from '@prime-tracker/shared';
import { PrismaService } from '../../prisma/prisma.service';
import { AuditService } from '../../common/utils/audit.service';
import { NotificationsService } from '../notifications/notifications.service';
import { addToScopes, pacing, Pacing } from './campaign-allocation';
import { CampaignAllocationService } from './campaign-allocation.service';
import { centralToday, dbDate } from './central-time';

/**
 * Monthly budgets and lifetime caps for the portfolio, projects, buildings, units and
 * campaigns, with pacing and one-time alerts at 80% and 100% (PRD R8, R9).
 *
 * Spend against a place is what the campaigns' splits put there (campaign-allocation.ts):
 * a unit's spend is in its building's, a building's in its project's, and every dollar is
 * in the portfolio's. A campaign's own budget counts all of its spend.
 *
 * The tracker warns; it cannot stop Meta or Google spending.
 */

export const BUDGET_SCOPES = ['PORTFOLIO', 'PROJECT', 'BUILDING', 'UNIT', 'CAMPAIGN'] as const;

export interface BudgetLine {
  scope: BudgetScope;
  scopeId: string;
  label: string;
  /** Parent row's key ('portfolio', 'project:<id>', 'building:<id>'), null for top rows. */
  parentKey: string | null;
  key: string;
  /** Campaign rows: channel and status. */
  meta: { channel?: string; channelOther?: string | null; status?: string; unitCount?: number } | null;
  monthly: (Pacing & { alert80At: string | null; alert100At: string | null }) | null;
  lifetime: { amount: number; spent: number; used: number; alert80At: string | null; alert100At: string | null } | null;
  spentMonth: number;
  spentAllTime: number;
  /** Sum of the children's monthly budgets, to compare with this row's. */
  childrenMonthly: number | null;
}

export interface BudgetSheet {
  month: string;
  daysInMonth: number;
  daysGone: number;
  lines: BudgetLine[];
}

export interface BudgetSaveRow {
  scope: BudgetScope;
  scopeId: string;
  /** undefined: leave as is; null: remove; number: set. */
  monthly?: number | null;
  lifetime?: number | null;
}

const isMonth = (m: string) => /^\d{4}-(0[1-9]|1[0-2])$/.test(m);
const firstOf = (m: string) => `${m}-01`;
const daysIn = (m: string) => new Date(Date.UTC(Number(m.slice(0, 4)), Number(m.slice(5, 7)), 0)).getUTCDate();
const lastOf = (m: string) => `${m}-${String(daysIn(m)).padStart(2, '0')}`;
const prevMonth = (m: string) => {
  const y = Number(m.slice(0, 4)); const mo = Number(m.slice(5, 7));
  return mo === 1 ? `${y - 1}-12` : `${y}-${String(mo - 1).padStart(2, '0')}`;
};
const keyOf = (scope: BudgetScope, scopeId: string) => (scope === 'PORTFOLIO' ? 'portfolio' : `${scope.toLowerCase()}:${scopeId}`);
const money = (n: number) => `$${Math.round(n).toLocaleString('en-US')}`;
const monthName = (m: string) => new Date(`${m}-01T12:00:00Z`).toLocaleString('en-US', { month: 'long', timeZone: 'UTC' });

/** Complete days of a month as of today (Central): through yesterday now, all of a past month, none of a future one. */
export function daysGoneIn(month: string, today: string): number {
  const cur = today.slice(0, 7);
  if (month < cur) return daysIn(month);
  if (month > cur) return 0;
  return Number(today.slice(8, 10)) - 1;
}

@Injectable()
export class CampaignBudgetsService {
  private readonly logger = new Logger(CampaignBudgetsService.name);

  constructor(
    private prisma: PrismaService,
    private alloc: CampaignAllocationService,
    private audit: AuditService,
    private notifications: NotificationsService,
  ) {}

  /** Spend per scope key in [from, to] (open ends allowed), shared by the splits. */
  async spendByScope(from?: string, to?: string): Promise<Map<string, number>> {
    const campaigns = await this.prisma.campaign.findMany({ where: { deletedAt: null }, select: { id: true } });
    const ids = campaigns.map((c) => c.id);
    const items = await this.alloc.spendItems(ids, from, to);
    const ctx = await this.alloc.context(ids, items.map((i) => i.pin).filter((p): p is NonNullable<typeof p> => !!p));
    const totals = new Map<string, number>();
    for (const i of items) addToScopes(totals, i.campaignId, i.amount, ctx.sharesFor(i.campaignId, i.day, i.pin));
    return totals;
  }

  /** Every place and campaign with its budget, cap, spend and pacing for one month. */
  async sheet(month?: string): Promise<BudgetSheet> {
    const today = centralToday();
    const m = month || today.slice(0, 7);
    if (!isMonth(m)) throw new BadRequestException('month must be YYYY-MM');
    const dim = daysIn(m);
    const gone = daysGoneIn(m, today);

    const [projects, campaigns, budgets, spentMonth, spentAll] = await Promise.all([
      this.prisma.project.findMany({
        where: { deletedAt: null },
        orderBy: { name: 'asc' },
        select: {
          id: true, name: true,
          buildings: {
            where: { deletedAt: null },
            orderBy: { name: 'asc' },
            select: { id: true, name: true, units: { where: { deletedAt: null }, select: { id: true, unitNumber: true } } },
          },
        },
      }),
      this.prisma.campaign.findMany({
        where: { deletedAt: null },
        orderBy: { name: 'asc' },
        select: { id: true, name: true, channel: true, channelOther: true, status: true },
      }),
      this.prisma.marketingBudget.findMany({ where: { OR: [{ month: dbDate(firstOf(m)) }, { month: null }] } }),
      this.spendByScope(firstOf(m), lastOf(m)),
      this.spendByScope(),
    ]);

    const monthly = new Map<string, (typeof budgets)[number]>();
    const lifetime = new Map<string, (typeof budgets)[number]>();
    for (const b of budgets) (b.month ? monthly : lifetime).set(keyOf(b.scope, b.scopeId), b);

    const lines: BudgetLine[] = [];
    const line = (scope: BudgetScope, scopeId: string, label: string, parentKey: string | null, meta: BudgetLine['meta'] = null) => {
      const key = keyOf(scope, scopeId);
      const mb = monthly.get(key);
      const lb = lifetime.get(key);
      const sm = Math.round((spentMonth.get(key) ?? 0) * 100) / 100;
      const sa = Math.round((spentAll.get(key) ?? 0) * 100) / 100;
      lines.push({
        scope, scopeId, label, parentKey, key, meta,
        monthly: mb ? { ...pacing(Number(mb.amount), sm, gone, dim), alert80At: mb.alert80At?.toISOString() ?? null, alert100At: mb.alert100At?.toISOString() ?? null } : null,
        lifetime: lb ? {
          amount: Number(lb.amount), spent: sa, used: Number(lb.amount) > 0 ? sa / Number(lb.amount) : 0,
          alert80At: lb.alert80At?.toISOString() ?? null, alert100At: lb.alert100At?.toISOString() ?? null,
        } : null,
        spentMonth: sm,
        spentAllTime: sa,
        childrenMonthly: null,
      });
    };

    line('PORTFOLIO', 'portfolio', 'All projects', null);
    for (const p of projects) {
      line('PROJECT', p.id, p.name, 'portfolio');
      for (const b of p.buildings) {
        line('BUILDING', b.id, b.name, `project:${p.id}`, { unitCount: b.units.length });
        const units = [...b.units].sort((x, y) => x.unitNumber.localeCompare(y.unitNumber, 'en', { numeric: true }));
        for (const u of units) line('UNIT', u.id, `Unit ${u.unitNumber}`, `building:${b.id}`);
      }
    }
    for (const c of campaigns) line('CAMPAIGN', c.id, c.name, null, { channel: c.channel, channelOther: c.channelOther, status: c.status });

    // Children's budgets beside each parent's, so a mismatch shows.
    const byKey = new Map(lines.map((l) => [l.key, l]));
    for (const l of lines) {
      if (!l.parentKey || !l.monthly) continue;
      const parent = byKey.get(l.parentKey);
      if (parent) parent.childrenMonthly = (parent.childrenMonthly ?? 0) + l.monthly.amount;
    }

    return { month: m, daysInMonth: dim, daysGone: gone, lines };
  }

  /** Set or remove monthly budgets (for `month`) and lifetime caps. */
  async save(month: string, rows: BudgetSaveRow[], userId: string) {
    if (!isMonth(month)) throw new BadRequestException('month must be YYYY-MM');
    if (!Array.isArray(rows) || rows.length === 0) throw new BadRequestException('Nothing to save');
    const problems: string[] = [];
    for (const r of rows) {
      if (!BUDGET_SCOPES.includes(r.scope as (typeof BUDGET_SCOPES)[number])) problems.push(`Unknown scope ${r.scope}`);
      if (r.scope === 'PORTFOLIO' && r.scopeId !== 'portfolio') problems.push('The portfolio row has scopeId "portfolio"');
      for (const v of [r.monthly, r.lifetime]) {
        if (v != null && (!Number.isFinite(v) || v < 0 || v > 100_000_000)) problems.push(`Budget for ${r.scope.toLowerCase()} must be between $0 and $100,000,000`);
      }
    }
    await this.checkScopesExist(rows, problems);
    if (problems.length) throw new BadRequestException(problems.join('; '));

    const monthDate = dbDate(firstOf(month));
    let changed = 0;
    await this.prisma.$transaction(async (tx) => {
      for (const r of rows) {
        for (const [value, m] of [[r.monthly, monthDate], [r.lifetime, null]] as [number | null | undefined, Date | null][]) {
          if (value === undefined) continue;
          const existing = await tx.marketingBudget.findFirst({ where: { scope: r.scope, scopeId: r.scopeId, month: m } });
          const what = m ? `${monthName(month)} budget` : 'lifetime cap';
          if (value === null) {
            if (!existing) continue;
            await tx.marketingBudget.delete({ where: { id: existing.id } });
            await this.audit.log({ userId, action: 'DELETE', entity: 'MarketingBudget', entityId: existing.id, oldValues: { scope: r.scope, scopeId: r.scopeId, month: m ? month : null, amount: Number(existing.amount), what } }, tx);
            changed++;
          } else if (!existing) {
            const created = await tx.marketingBudget.create({ data: { scope: r.scope, scopeId: r.scopeId, month: m, amount: value, updatedBy: userId } });
            await this.audit.log({ userId, action: 'CREATE', entity: 'MarketingBudget', entityId: created.id, newValues: { scope: r.scope, scopeId: r.scopeId, month: m ? month : null, amount: value, what } }, tx);
            changed++;
          } else if (Number(existing.amount) !== value) {
            // A changed budget re-arms its alerts: crossing 80% or 100% of the new amount is news.
            await tx.marketingBudget.update({ where: { id: existing.id }, data: { amount: value, updatedBy: userId, alert80At: null, alert100At: null } });
            await this.audit.log({ userId, action: 'UPDATE', entity: 'MarketingBudget', entityId: existing.id, oldValues: { amount: Number(existing.amount) }, newValues: { amount: value, what } }, tx);
            changed++;
          }
        }
      }
    });
    // A budget set below what is already spent alerts straight away, like any other crossing.
    await this.checkAlerts();
    return { changed };
  }

  private async checkScopesExist(rows: BudgetSaveRow[], problems: string[]) {
    const ids = (s: BudgetScope) => [...new Set(rows.filter((r) => r.scope === s).map((r) => r.scopeId))];
    const [p, b, u, c] = await Promise.all([
      this.prisma.project.findMany({ where: { id: { in: ids('PROJECT') }, deletedAt: null }, select: { id: true } }),
      this.prisma.building.findMany({ where: { id: { in: ids('BUILDING') }, deletedAt: null }, select: { id: true } }),
      this.prisma.unit.findMany({ where: { id: { in: ids('UNIT') }, deletedAt: null }, select: { id: true } }),
      this.prisma.campaign.findMany({ where: { id: { in: ids('CAMPAIGN') }, deletedAt: null }, select: { id: true } }),
    ]);
    const found = new Set([...p, ...b, ...u, ...c].map((x) => x.id));
    for (const r of rows) if (r.scope !== 'PORTFOLIO' && !found.has(r.scopeId)) problems.push(`${r.scope.toLowerCase()} ${r.scopeId} not found`);
  }

  /**
   * Fire the 80% and 100% alerts that are due, each once per budget row. Called after
   * daily numbers, budgets, a split or an import are saved, and every morning as a backstop.
   */
  @Cron('5 10 * * *', { timeZone: 'America/Chicago' })
  async checkAlerts(): Promise<number> {
    try {
      const today = centralToday();
      const m = today.slice(0, 7);
      // Last month too: the agency enters yesterday's numbers each morning, so a month's
      // last day arrives on the 1st of the next (and imports can fill in older days).
      const months = [prevMonth(m), m];
      const budgets = await this.prisma.marketingBudget.findMany({
        where: {
          amount: { gte: 0 },
          OR: [{ month: { in: months.map((x) => dbDate(firstOf(x))) } }, { month: null }],
          AND: [{ OR: [{ alert80At: null }, { alert100At: null }] }],
        },
      });
      if (budgets.length === 0) return 0;
      const [spentPrev, spentCur, spentAll] = await Promise.all([
        this.spendByScope(firstOf(months[0]), lastOf(months[0])),
        this.spendByScope(firstOf(m), lastOf(m)),
        this.spendByScope(),
      ]);
      const names = await this.scopeNames(budgets);

      let sent = 0;
      let recipients: string[] | null = null;
      for (const b of budgets) {
        const key = keyOf(b.scope, b.scopeId);
        const bm = b.month ? b.month.toISOString().slice(0, 7) : null;
        const amount = Number(b.amount);
        const spent = (bm == null ? spentAll : bm === m ? spentCur : spentPrev).get(key) ?? 0;
        const p = pacing(amount, spent, 0, 1);
        const level = p.status === 'used' ? 100 : p.used >= 0.8 ? 80 : 0;
        if (level === 0) continue;
        const due100 = level === 100 && !b.alert100At;
        const due80 = !b.alert80At;
        if (!due100 && !(level === 80 && due80)) continue;

        // Claim the stamp first; only the run that claims it sends (two saves at once).
        const now = new Date();
        const claim = await this.prisma.marketingBudget.updateMany({
          where: { id: b.id, ...(due100 ? { alert100At: null } : { alert80At: null }) },
          data: due100 ? { alert100At: now, alert80At: b.alert80At ?? now } : { alert80At: now },
        });
        if (claim.count === 0) continue;

        const name = names.get(key) ?? 'A budget';
        const what = bm ? `its ${monthName(bm)} budget` : 'its lifetime cap';
        const daysLeft = bm === m ? daysIn(m) - daysGoneIn(m, today) : null;
        recipients ??= await this.alertRecipients();
        await this.notifications.send({
          userIds: recipients,
          type: NotificationType.CAMPAIGN_BUDGET_ALERT,
          title: amount > 0
            ? `${name} has used ${Math.floor(p.used * 100)}% of ${what}`
            : `${name} has spent ${money(spent)} against ${what} of $0`,
          body: `${money(spent)} of ${money(amount)} spent${daysLeft != null ? ` with ${daysLeft} ${daysLeft === 1 ? 'day' : 'days'} left in ${monthName(m)}` : ''}. The tracker can't stop Meta or Google spending: lower the budget there if needed.`,
          link: `/campaigns/budgets?month=${bm ?? m}`,
        });
        sent++;
      }
      return sent;
    } catch (err) {
      this.logger.error(`Budget alert check failed: ${err}`);
      return 0;
    }
  }

  /** The agency (anyone who can enter spend) and the founders and executives. */
  private async alertRecipients(): Promise<string[]> {
    const users = await this.prisma.user.findMany({
      where: { isActive: true },
      select: { id: true, role: true, roles: true, accessGrants: true },
    });
    return users
      .filter((u) => {
        const roles = [u.role, ...(u.roles ?? [])];
        return roles.some((r) => r === 'FOUNDER' || r === 'EXECUTIVE')
          || effectivePermissions(roles, u.accessGrants).includes('campaign:spend');
      })
      .map((u) => u.id);
  }

  private async scopeNames(budgets: { scope: BudgetScope; scopeId: string }[]): Promise<Map<string, string>> {
    const ids = (s: BudgetScope) => budgets.filter((b) => b.scope === s).map((b) => b.scopeId);
    const [p, b, u, c] = await Promise.all([
      this.prisma.project.findMany({ where: { id: { in: ids('PROJECT') } }, select: { id: true, name: true } }),
      this.prisma.building.findMany({ where: { id: { in: ids('BUILDING') } }, select: { id: true, name: true, project: { select: { name: true } } } }),
      this.prisma.unit.findMany({ where: { id: { in: ids('UNIT') } }, select: { id: true, unitNumber: true, building: { select: { name: true } } } }),
      this.prisma.campaign.findMany({ where: { id: { in: ids('CAMPAIGN') } }, select: { id: true, name: true } }),
    ]);
    const names = new Map<string, string>([['portfolio', 'All projects']]);
    for (const x of p) names.set(`project:${x.id}`, x.name);
    for (const x of b) names.set(`building:${x.id}`, `${x.project.name} · ${x.name}`);
    for (const x of u) names.set(`unit:${x.id}`, `${x.building.name} · Unit ${x.unitNumber}`);
    for (const x of c) names.set(`campaign:${x.id}`, x.name);
    return names;
  }

  /** This month's budget status for campaigns (the campaign list and panel). */
  async campaignStatus(campaignIds: string[]): Promise<Map<string, { monthly: Pacing | null; lifetime: { amount: number; spent: number; used: number } | null }>> {
    const out = new Map<string, { monthly: Pacing | null; lifetime: { amount: number; spent: number; used: number } | null }>();
    if (campaignIds.length === 0) return out;
    const today = centralToday();
    const m = today.slice(0, 7);
    const budgets = await this.prisma.marketingBudget.findMany({
      where: { scope: 'CAMPAIGN', scopeId: { in: campaignIds }, OR: [{ month: dbDate(firstOf(m)) }, { month: null }] },
    });
    if (budgets.length === 0) return out;
    const withBudget = [...new Set(budgets.map((b) => b.scopeId))];
    const [month, all] = await Promise.all([
      this.campaignSpend(withBudget, firstOf(m), lastOf(m)),
      this.campaignSpend(withBudget),
    ]);
    for (const id of withBudget) {
      const mb = budgets.find((b) => b.scopeId === id && b.month);
      const lb = budgets.find((b) => b.scopeId === id && !b.month);
      out.set(id, {
        monthly: mb ? pacing(Number(mb.amount), month.get(id) ?? 0, daysGoneIn(m, today), daysIn(m)) : null,
        lifetime: lb ? { amount: Number(lb.amount), spent: all.get(id) ?? 0, used: Number(lb.amount) > 0 ? (all.get(id) ?? 0) / Number(lb.amount) : 0 } : null,
      });
    }
    return out;
  }

  private async campaignSpend(ids: string[], from?: string, to?: string): Promise<Map<string, number>> {
    const items = await this.alloc.spendItems(ids, from, to);
    const out = new Map<string, number>();
    for (const i of items) out.set(i.campaignId, (out.get(i.campaignId) ?? 0) + i.amount);
    return out;
  }

  /** Lifetime cap of one campaign (the campaign form). */
  async setCampaignCap(campaignId: string, amount: number | null, userId: string, tx: Prisma.TransactionClient = this.prisma) {
    const existing = await tx.marketingBudget.findFirst({ where: { scope: 'CAMPAIGN', scopeId: campaignId, month: null } });
    if (amount == null) {
      if (existing) await tx.marketingBudget.delete({ where: { id: existing.id } });
      return;
    }
    if (!existing) await tx.marketingBudget.create({ data: { scope: 'CAMPAIGN', scopeId: campaignId, month: null, amount, updatedBy: userId } });
    else if (Number(existing.amount) !== amount) {
      await tx.marketingBudget.update({ where: { id: existing.id }, data: { amount, updatedBy: userId, alert80At: null, alert100At: null } });
    }
  }

  async campaignCaps(ids: string[]): Promise<Map<string, number>> {
    if (ids.length === 0) return new Map();
    const rows = await this.prisma.marketingBudget.findMany({ where: { scope: 'CAMPAIGN', scopeId: { in: ids }, month: null }, select: { scopeId: true, amount: true } });
    return new Map(rows.map((r) => [r.scopeId, Number(r.amount)]));
  }
}

