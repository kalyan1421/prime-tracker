import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { NotificationType } from '@prisma/client';
import { effectivePermissions } from '@prime-tracker/shared';
import { PrismaService } from '../../prisma/prisma.service';
import { NotificationsService } from '../notifications/notifications.service';
import { CampaignDaysService } from './campaign-days.service';
import { addDays, centralToday, fmtDayShort } from './central-time';

/**
 * 10:00 Central: if yesterday's numbers are missing for any running campaign, one in-app
 * notice to everyone who can enter them (PRD R6). Nothing when every campaign is in. The
 * dedupe key carries the day, so a second run the same morning raises nothing new.
 */
@Injectable()
export class CampaignDayReminderService {
  private readonly logger = new Logger(CampaignDayReminderService.name);

  constructor(
    private prisma: PrismaService,
    private notifications: NotificationsService,
    private days: CampaignDaysService,
  ) {}

  @Cron('0 10 * * *', { timeZone: 'America/Chicago' })
  async remindMissingDays(): Promise<number> {
    try {
      const day = addDays(centralToday(), -1);
      const missing = await this.days.missingFor(day);
      if (missing.length === 0) return 0;

      const users = await this.prisma.user.findMany({
        where: { isActive: true },
        select: { id: true, role: true, roles: true, accessGrants: true },
      });
      const userIds = users
        .filter((u) => effectivePermissions([u.role, ...(u.roles ?? [])], u.accessGrants).includes('campaign:spend'))
        .map((u) => u.id);
      if (userIds.length === 0) return 0;

      const names = missing.map((c) => c.name);
      const shown = names.length > 6 ? `${names.slice(0, 6).join(', ')} and ${names.length - 6} more` : names.join(', ');
      await this.notifications.send({
        userIds,
        type: NotificationType.CAMPAIGN_DAY_MISSING,
        title: `No ad numbers for ${fmtDayShort(day)}`,
        body: `Missing: ${shown}.`,
        link: `/campaigns/daily?date=${day}`,
        dedupeKey: `campaign-days:${day}`,
      });
      this.logger.log(`Daily ad numbers missing for ${missing.length} campaign(s) on ${day}; reminded ${userIds.length} people`);
      return missing.length;
    } catch (err) {
      this.logger.error(`Daily ad-numbers reminder failed: ${err}`);
      return 0;
    }
  }
}
