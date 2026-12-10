import { Module } from '@nestjs/common';
import { CampaignsController } from './campaigns.controller';
import { CampaignsService } from './campaigns.service';
import { CampaignDaysService } from './campaign-days.service';
import { CampaignFunnelService } from './campaign-funnel.service';
import { CampaignDayReminderService } from './campaign-day-reminder.service';
import { CampaignAllocationService } from './campaign-allocation.service';
import { CampaignBudgetsService } from './campaign-budgets.service';
import { CampaignSplitsService } from './campaign-splits.service';
import { CampaignFeesService } from './campaign-fees.service';
import { CampaignImportService } from './campaign-import.service';
import { CampaignDigestService } from './campaign-digest.service';
import { PrismaModule } from '../../prisma/prisma.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { AuditService } from '../../common/utils/audit.service';

@Module({
  // NotificationsModule for the 10:00 Central missing-numbers reminder. Safe direction:
  // notifications does not import campaigns.
  imports: [PrismaModule, NotificationsModule],
  controllers: [CampaignsController],
  providers: [
    CampaignsService, CampaignDaysService, CampaignFunnelService, CampaignDayReminderService, AuditService,
    CampaignAllocationService, CampaignBudgetsService, CampaignSplitsService, CampaignFeesService,
    CampaignImportService,
    CampaignDigestService,
  ],
  exports: [CampaignsService],
})
export class CampaignsModule {}
