import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { NotificationType } from '@prisma/client';
import { effectivePermissions } from '@prime-tracker/shared';
import { PrismaService } from '../../prisma/prisma.service';
import { NotificationsService, optedIn } from '../notifications/notifications.service';
import { CampaignBudgetsService } from './campaign-budgets.service';
import { CampaignDaysService } from './campaign-days.service';
import { CampaignFunnelService, FunnelRow } from './campaign-funnel.service';
import { addDays, centralToday, daysBetween } from './central-time';

/**
 * The Monday ads digest (Ads phase 2, PRD R14): last week against the week before — spend,
 * leads, cost per lead, site visits and deals — the three best and three worst campaigns,
 * campaigns running ahead of budget, and days the agency hasn't entered. 08:00 US Central
 * every Monday, to founders and executives by default; anyone else who can see campaigns
 * (marketing) can turn it on in their notification settings.
 */

export interface WeekNumbers {
  spend: number;
  leads: number;
  cpl: number | null;
  visits: number;
  deals: number;
}

export interface DigestCampaign {
  id: string;
  name: string;
  spend: number;
  leads: number;
  cpl: number | null;
}

export interface Digest {
  /** The Monday the digest is for; last week is the seven days before it. */
  monday: string;
  lastWeek: { from: string; to: string } & WeekNumbers;
  weekBefore: { from: string; to: string } & WeekNumbers;
  best: DigestCampaign[];
  worst: DigestCampaign[];
  pacing: { id: string; name: string; text: string }[];
  missing: { id: string; name: string; days: number }[];
}

const week = (r: FunnelRow | undefined): WeekNumbers => ({
  spend: r?.spend ?? 0,
  leads: r?.leads ?? 0,
  cpl: r?.cpl ?? null,
  visits: r?.visits ?? 0,
  deals: r?.deals ?? 0,
});

/** The Monday on or before a day. */
export function mondayOf(day: string): string {
  const dow = new Date(`${day}T12:00:00Z`).getUTCDay();
  return addDays(day, -((dow + 6) % 7));
}

const usd = (n: number) => new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 0 }).format(n);
const usdOrDash = (n: number | null) => (n == null ? '—' : usd(n));
const shortDay = (d: string) => new Date(`${d}T12:00:00Z`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));

/** "+12%", "−30%", "new" or "" when there is nothing to compare. */
export function change(now: number, before: number): string {
  if (before === 0) return now === 0 ? '' : 'new';
  const p = Math.round(((now - before) / before) * 100);
  return p === 0 ? 'same' : `${p > 0 ? '+' : '−'}${Math.abs(p)}%`;
}

/** "up 20% from the week before", "none the week before", … */
export function versus(now: number, before: number): string {
  if (before === 0) return now === 0 ? 'none the week before either' : 'none the week before';
  const p = Math.round(((now - before) / before) * 100);
  return p === 0 ? 'same as the week before' : `${p > 0 ? 'up' : 'down'} ${Math.abs(p)}% from the week before`;
}

@Injectable()
export class CampaignDigestService {
  private readonly logger = new Logger(CampaignDigestService.name);

  constructor(
    private prisma: PrismaService,
    private notifications: NotificationsService,
    private funnel: CampaignFunnelService,
    private budgets: CampaignBudgetsService,
    private days: CampaignDaysService,
  ) {}

  /** Monday 08:00 Central. Returns how many people it went to. */
  @Cron('0 8 * * 1', { timeZone: 'America/Chicago' })
  async sendWeekly(): Promise<number> {
    try {
      const digest = await this.build(mondayOf(centralToday()));
      if (!digest) return 0;
      const userIds = await this.recipients();
      if (userIds.length === 0) return 0;
      const { title, body, html } = render(digest);
      await this.notifications.send({
        userIds,
        type: NotificationType.CAMPAIGN_WEEKLY_DIGEST,
        title,
        body,
        emailBodyHtml: html,
        link: '/campaigns',
        dedupeKey: `campaign-digest:${digest.monday}`,
      });
      return userIds.length;
    } catch (err) {
      this.logger.error(`Monday ads digest failed: ${err}`);
      return 0;
    }
  }

  /** The digest for the week before `monday`, or null when there is nothing to say. */
  async build(monday: string): Promise<Digest | null> {
    const from = addDays(monday, -7);
    const to = addDays(monday, -1);
    const result = await this.funnel.funnel({ from, to, groupBy: 'campaign', compare: true });
    const lastWeek = week(result.totals);
    const weekBefore = week(result.previous);

    const ran = result.rows.filter((r) => (r.spend ?? 0) > 0);
    const asCampaign = (r: FunnelRow): DigestCampaign => ({ id: r.key, name: r.label, spend: r.spend ?? 0, leads: r.leads, cpl: r.cpl });
    // Best: lowest cost per lead among campaigns that brought leads.
    const best = ran.filter((r) => r.leads > 0).sort((a, b) => (a.cpl ?? 0) - (b.cpl ?? 0) || b.leads - a.leads).slice(0, 3).map(asCampaign);
    const bestIds = new Set(best.map((c) => c.id));
    // Worst: spend with no leads first (most spend first), then the highest cost per lead.
    const worst = ran
      .filter((r) => !bestIds.has(r.key))
      .sort((a, b) => (a.leads === 0 ? 0 : 1) - (b.leads === 0 ? 0 : 1)
        || (a.leads === 0 ? (b.spend ?? 0) - (a.spend ?? 0) : (b.cpl ?? 0) - (a.cpl ?? 0)))
      .slice(0, 3)
      .map(asCampaign);

    const live = await this.prisma.campaign.findMany({
      where: { deletedAt: null, status: { in: ['ACTIVE', 'PAUSED'] } },
      select: { id: true, name: true },
      orderBy: { name: 'asc' },
    });
    const status = await this.budgets.campaignStatus(live.map((c) => c.id));
    const pacing: Digest['pacing'] = [];
    for (const c of live) {
      const s = status.get(c.id);
      if (!s) continue;
      if (s.monthly && (s.monthly.status === 'over' || s.monthly.status === 'used')) {
        pacing.push({
          id: c.id, name: c.name,
          text: s.monthly.status === 'used'
            ? `has used ${Math.round(s.monthly.used * 100)}% of this month's budget`
            : `is spending ahead of budget (${Math.round((s.monthly.pace ?? 0) * 100)}% of the pace) — ${usd(s.monthly.spent)} of ${usd(s.monthly.amount)}`,
        });
      } else if (s.lifetime && s.lifetime.used >= 0.8) {
        pacing.push({ id: c.id, name: c.name, text: `has used ${Math.round(s.lifetime.used * 100)}% of its lifetime cap` });
      }
    }

    const missingByCampaign = new Map<string, { id: string; name: string; days: number }>();
    for (const day of daysBetween(from, to)) {
      for (const c of await this.days.missingFor(day)) {
        const m = missingByCampaign.get(c.id) ?? { ...c, days: 0 };
        m.days++;
        missingByCampaign.set(c.id, m);
      }
    }
    const missing = [...missingByCampaign.values()].sort((a, b) => b.days - a.days || a.name.localeCompare(b.name));

    const quiet = lastWeek.spend === 0 && weekBefore.spend === 0 && lastWeek.leads === 0 && weekBefore.leads === 0;
    if (quiet && pacing.length === 0 && missing.length === 0) return null;

    return {
      monday,
      lastWeek: { from, to, ...lastWeek },
      weekBefore: { from: addDays(monday, -14), to: addDays(monday, -8), ...weekBefore },
      best, worst, pacing, missing,
    };
  }

  /** Founders and executives unless they turned it off; anyone else with campaign:view who turned it on. */
  async recipients(): Promise<string[]> {
    const type = NotificationType.CAMPAIGN_WEEKLY_DIGEST;
    const users = await this.prisma.user.findMany({
      where: { isActive: true },
      select: { id: true, role: true, roles: true, accessGrants: true },
    });
    const prefs = await this.prisma.notificationPreference.findMany({
      where: { type, userId: { in: users.map((u) => u.id) } },
      select: { userId: true, enabled: true },
    });
    const pref = new Map(prefs.map((p) => [p.userId, p.enabled]));
    return users
      .filter((u) => {
        const roles = [u.role, ...(u.roles ?? [])];
        return effectivePermissions(roles, u.accessGrants).includes('campaign:view') && optedIn(type, pref.get(u.id), roles);
      })
      .map((u) => u.id);
  }
}

/** The in-app title and text, and the email's HTML. */
export function render(d: Digest): { title: string; body: string; html: string } {
  const lw = d.lastWeek;
  const wb = d.weekBefore;
  const range = `${shortDay(lw.from)} – ${shortDay(lw.to)}`;
  const title = `Ads last week: ${usd(lw.spend)} spent, ${lw.leads} ${lw.leads === 1 ? 'lead' : 'leads'}`;

  const lines = [
    `${range}: ${usd(lw.spend)} spent (${versus(lw.spend, wb.spend)}), ${lw.leads} ${lw.leads === 1 ? 'lead' : 'leads'}${lw.cpl != null ? ` at ${usd(lw.cpl)} each` : ''}, ${lw.visits} site ${lw.visits === 1 ? 'visit' : 'visits'}, ${lw.deals} ${lw.deals === 1 ? 'deal' : 'deals'}.`,
  ];
  if (d.best.length) lines.push(`Best: ${d.best.map((c) => `${c.name} (${usdOrDash(c.cpl)} a lead)`).join(', ')}.`);
  if (d.worst.length) lines.push(`Worst: ${d.worst.map((c) => `${c.name} (${c.leads === 0 ? `${usd(c.spend)}, no leads` : `${usdOrDash(c.cpl)} a lead`})`).join(', ')}.`);
  if (d.pacing.length) lines.push(`Budget: ${d.pacing.map((p) => `${p.name} ${p.text}`).join('; ')}.`);
  if (d.missing.length) lines.push(`Missing days: ${d.missing.map((m) => `${m.name} (${m.days})`).join(', ')}.`);
  const body = lines.join(' ');

  const th = 'text-align:left;padding:6px 8px;border-bottom:1px solid #e5e7eb;color:#6b7280;font-size:12px;font-weight:600';
  const td = 'padding:6px 8px;border-bottom:1px solid #f3f4f6;font-size:14px;color:#111827';
  const num = `${td};text-align:right;font-variant-numeric:tabular-nums`;
  const metric = (label: string, now: string, before: string, delta: string) =>
    `<tr><td style="${td}">${label}</td><td style="${num};font-weight:600">${now}</td><td style="${num};color:#6b7280">${before}</td><td style="${num};color:#6b7280">${delta}</td></tr>`;
  const section = (heading: string, inner: string) =>
    `<h3 style="font-size:14px;color:#111827;margin:20px 0 6px">${heading}</h3>${inner}`;
  const list = (items: string[]) =>
    `<ul style="margin:0;padding-left:18px;color:#374151;font-size:14px;line-height:1.6">${items.map((i) => `<li>${i}</li>`).join('')}</ul>`;

  let html = `<p style="color:#6b7280;font-size:14px;margin:0 0 12px">${range}, compared with ${shortDay(wb.from)} – ${shortDay(wb.to)}. Days are US Central time.</p>`;
  html += `<table role="presentation" style="border-collapse:collapse;width:100%">`
    + `<tr><th style="${th}"></th><th style="${th};text-align:right">Last week</th><th style="${th};text-align:right">Week before</th><th style="${th};text-align:right">Change</th></tr>`
    + metric('Spend', usd(lw.spend), usd(wb.spend), change(lw.spend, wb.spend))
    + metric('Leads', String(lw.leads), String(wb.leads), change(lw.leads, wb.leads))
    + metric('Cost per lead', usdOrDash(lw.cpl), usdOrDash(wb.cpl), lw.cpl != null && wb.cpl != null ? change(lw.cpl, wb.cpl) : '')
    + metric('Site visits', String(lw.visits), String(wb.visits), change(lw.visits, wb.visits))
    + metric('Deals', String(lw.deals), String(wb.deals), change(lw.deals, wb.deals))
    + `</table>`;
  if (d.best.length) html += section('Best campaigns', list(d.best.map((c) => `<strong>${esc(c.name)}</strong>: ${c.leads} ${c.leads === 1 ? 'lead' : 'leads'} at ${usdOrDash(c.cpl)} each`)));
  if (d.worst.length) html += section('Needs a look', list(d.worst.map((c) => `<strong>${esc(c.name)}</strong>: ${c.leads === 0 ? `${usd(c.spend)} spent, no leads` : `${c.leads} ${c.leads === 1 ? 'lead' : 'leads'} at ${usdOrDash(c.cpl)} each`}`)));
  if (d.pacing.length) html += section('Ahead of budget', list(d.pacing.map((p) => `<strong>${esc(p.name)}</strong> ${esc(p.text)}`)) + `<p style="color:#6b7280;font-size:12px;margin:6px 0 0">The tracker can't stop Meta or Google spending: lower the budget there if needed.</p>`);
  if (d.missing.length) html += section('Days not entered', list(d.missing.map((m) => `<strong>${esc(m.name)}</strong>: ${m.days} ${m.days === 1 ? 'day' : 'days'} missing`)));
  return { title, body, html };
}
