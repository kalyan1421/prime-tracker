import { Module } from '@nestjs/common';
import { CampaignsController } from './campaigns.controller';
import { CampaignsService } from './campaigns.service';
import { CampaignDaysService } from './campaign-days.service';
import { CampaignFunnelService } from './campaign-funnel.service';
import { CampaignDayReminderService } from './campaign-day-reminder.service';
import { PrismaModule } from '../../prisma/prisma.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { AuditService } from '../../common/utils/audit.service';

@Module({
  // NotificationsModule for the 10:00 Central missing-numbers reminder. Safe direction:
  // notifications does not import campaigns.
  imports: [PrismaModule, NotificationsModule],
  controllers: [CampaignsController],
  providers: [CampaignsService, CampaignDaysService, CampaignFunnelService, CampaignDayReminderService, AuditService],
  exports: [CampaignsService],
})
export class CampaignsModule {}
