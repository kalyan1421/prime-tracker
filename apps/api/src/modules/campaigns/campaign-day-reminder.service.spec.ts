import { CampaignDayReminderService } from './campaign-day-reminder.service';
import { addDays, centralToday } from './central-time';

describe('CampaignDayReminderService', () => {
  const prisma: any = { user: { findMany: jest.fn() } };
  const notifications = { send: jest.fn() };
  const days = { missingFor: jest.fn() };
  const service = new CampaignDayReminderService(prisma, notifications as any, days as any);
  const yesterday = addDays(centralToday(), -1);

  beforeEach(() => jest.clearAllMocks());

  it('sends nothing when every running campaign is in', async () => {
    days.missingFor.mockResolvedValue([]);
    await expect(service.remindMissingDays()).resolves.toBe(0);
    expect(prisma.user.findMany).not.toHaveBeenCalled();
    expect(notifications.send).not.toHaveBeenCalled();
  });

  it('reminds only people who can enter spend, once per day, linking to that day', async () => {
    days.missingFor.mockResolvedValue([{ id: 'c1', name: 'RRC 902 A' }, { id: 'c2', name: 'Brand Google' }]);
    prisma.user.findMany.mockResolvedValue([
      { id: 'agency', role: 'MARKETING', roles: [], accessGrants: [] },
      { id: 'founder', role: 'FOUNDER', roles: [], accessGrants: [] },
      { id: 'sales', role: 'SALES', roles: [], accessGrants: [] },
      { id: 'viewer', role: 'VIEWER', roles: [], accessGrants: [] },
    ]);

    await expect(service.remindMissingDays()).resolves.toBe(2);

    expect(prisma.user.findMany.mock.calls[0][0].where).toEqual({ isActive: true });
    const sent = notifications.send.mock.calls[0][0];
    expect(sent.userIds).toEqual(expect.arrayContaining(['agency', 'founder']));
    expect(sent.userIds).not.toContain('sales');
    expect(sent.userIds).not.toContain('viewer');
    expect(sent.type).toBe('CAMPAIGN_DAY_MISSING');
    expect(sent.body).toBe('Missing: RRC 902 A, Brand Google.');
    expect(sent.link).toBe(`/campaigns/daily?date=${yesterday}`);
    expect(sent.dedupeKey).toBe(`campaign-days:${yesterday}`);
  });

  it('shortens a long list of campaigns', async () => {
    days.missingFor.mockResolvedValue(Array.from({ length: 9 }, (_, i) => ({ id: `c${i}`, name: `C${i}` })));
    prisma.user.findMany.mockResolvedValue([{ id: 'agency', role: 'MARKETING', roles: [], accessGrants: [] }]);
    await service.remindMissingDays();
    expect(notifications.send.mock.calls[0][0].body).toBe('Missing: C0, C1, C2, C3, C4, C5 and 3 more.');
  });

  it('never throws out of the cron', async () => {
    days.missingFor.mockRejectedValue(new Error('db down'));
    await expect(service.remindMissingDays()).resolves.toBe(0);
  });
});
