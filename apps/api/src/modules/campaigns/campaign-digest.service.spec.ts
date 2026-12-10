import { CampaignDigestService, change, mondayOf, render } from './campaign-digest.service';
import * as central from './central-time';

/** Ads phase 2 (PRD R14): the Monday digest's numbers, rankings, warnings and recipients. */

const row = (key: string, label: string, spend: number, leads: number, extra: Partial<Record<string, number>> = {}) => ({
  key, label, sublabel: null, spend, entries: 1, impressions: 0, clicks: 0, platformLeads: 0, leads, assisted: 0, junk: 0,
  reviewed: 0, good: 0, won: 0, visits: extra.visits ?? 0, deals: extra.deals ?? 0, sales: 0, leases: 0, revenue: 0,
  cpl: leads > 0 ? spend / leads : null, cpgl: null, qualityRate: null, cpw: null,
}) as any;

describe('Monday ads digest', () => {
  let prisma: any;
  let notifications: { send: jest.Mock };
  let funnel: { funnel: jest.Mock };
  let budgets: { campaignStatus: jest.Mock };
  let days: { missingFor: jest.Mock };
  let service: CampaignDigestService;

  beforeEach(() => {
    jest.spyOn(central, 'centralToday').mockReturnValue('2026-12-14');
    prisma = {
      campaign: { findMany: jest.fn().mockResolvedValue([{ id: 'c1', name: 'Meta <Retail>' }, { id: 'c2', name: 'Google Search' }]) },
      user: {
        findMany: jest.fn().mockResolvedValue([
          { id: 'founder', role: 'FOUNDER', roles: [], accessGrants: [] },
          { id: 'founder-off', role: 'FOUNDER', roles: [], accessGrants: [] },
          { id: 'marketing', role: 'MARKETING', roles: [], accessGrants: [] },
          { id: 'marketing-on', role: 'MARKETING', roles: [], accessGrants: [] },
          { id: 'construction', role: 'CONSTRUCTION', roles: [], accessGrants: [] },
        ]),
      },
      notificationPreference: {
        findMany: jest.fn().mockResolvedValue([{ userId: 'founder-off', enabled: false }, { userId: 'marketing-on', enabled: true }]),
      },
    };
    notifications = { send: jest.fn() };
    funnel = {
      funnel: jest.fn().mockResolvedValue({
        totals: row('total', 'Total', 1200, 8, { visits: 3, deals: 1 }),
        previous: row('total', 'Total', 1000, 10, { visits: 2, deals: 0 }),
        rows: [
          row('c1', 'Meta <Retail>', 600, 6),
          row('c2', 'Google Search', 400, 2),
          row('c3', 'Signage', 150, 0),
          row('c4', 'Print', 50, 0),
          row('c5', 'Idle', 0, 0),
        ],
      }),
    };
    budgets = {
      campaignStatus: jest.fn().mockResolvedValue(new Map([
        ['c1', { monthly: { amount: 1000, spent: 700, used: 0.7, pace: 1.6, status: 'over', dailyNeeded: 15, daysGone: 13, daysInMonth: 31 }, lifetime: null }],
        ['c2', { monthly: null, lifetime: { amount: 5000, spent: 4200, used: 0.84 } }],
      ])),
    };
    days = { missingFor: jest.fn(async (d: string) => (d === '2026-12-10' || d === '2026-12-11' ? [{ id: 'c2', name: 'Google Search' }] : [])) };
    service = new CampaignDigestService(prisma, notifications as any, funnel as any, budgets as any, days as any);
  });
  afterEach(() => jest.restoreAllMocks());

  it('finds the Monday of a week and words a change', () => {
    expect(mondayOf('2026-12-14')).toBe('2026-12-14');
    expect(mondayOf('2026-12-20')).toBe('2026-12-14');
    expect(mondayOf('2026-12-15')).toBe('2026-12-14');
    expect(change(1200, 1000)).toBe('+20%');
    expect(change(8, 10)).toBe('−20%');
    expect(change(5, 0)).toBe('new');
    expect(change(0, 0)).toBe('');
  });

  it('compares last week with the week before and ranks campaigns', async () => {
    const d = (await service.build('2026-12-14'))!;
    expect(funnel.funnel).toHaveBeenCalledWith({ from: '2026-12-07', to: '2026-12-13', groupBy: 'campaign', compare: true });
    expect(d.lastWeek).toMatchObject({ from: '2026-12-07', to: '2026-12-13', spend: 1200, leads: 8, visits: 3, deals: 1, cpl: 150 });
    expect(d.weekBefore).toMatchObject({ from: '2026-11-30', to: '2026-12-06', spend: 1000, leads: 10 });
    expect(d.best.map((c) => c.id)).toEqual(['c1', 'c2']);
    // Spend with no leads first, most spend first; campaigns that spent nothing are left out.
    expect(d.worst.map((c) => c.id)).toEqual(['c3', 'c4']);
    expect(d.pacing.map((p) => p.id)).toEqual(['c1', 'c2']);
    expect(d.pacing[1].text).toBe('has used 84% of its lifetime cap');
    expect(d.missing).toEqual([{ id: 'c2', name: 'Google Search', days: 2 }]);
  });

  it('says nothing when no campaign ran, nothing is ahead of budget and no day is missing', async () => {
    funnel.funnel.mockResolvedValue({ totals: row('t', 'T', 0, 0), previous: row('t', 'T', 0, 0), rows: [] });
    budgets.campaignStatus.mockResolvedValue(new Map());
    days.missingFor.mockResolvedValue([]);
    expect(await service.build('2026-12-14')).toBeNull();
    expect(await service.sendWeekly()).toBe(0);
    expect(notifications.send).not.toHaveBeenCalled();
  });

  it('goes to founders unless they turned it off, and to marketing who turned it on', async () => {
    expect(await service.recipients()).toEqual(['founder', 'marketing-on']);
    expect(await service.sendWeekly()).toBe(2);
    expect(notifications.send).toHaveBeenCalledWith(expect.objectContaining({
      userIds: ['founder', 'marketing-on'],
      type: 'CAMPAIGN_WEEKLY_DIGEST',
      title: 'Ads last week: $1,200 spent, 8 leads',
      dedupeKey: 'campaign-digest:2026-12-14',
    }));
  });

  it('escapes campaign names in the email', async () => {
    const { html, body } = render((await service.build('2026-12-14'))!);
    expect(html).toContain('Meta &lt;Retail&gt;');
    expect(html).not.toContain('<Retail>');
    expect(html).toContain('+20%');
    expect(body).toContain('Dec 7 – Dec 13: $1,200 spent (up 20% from the week before), 8 leads at $150 each, 3 site visits, 1 deal.');
  });
});
