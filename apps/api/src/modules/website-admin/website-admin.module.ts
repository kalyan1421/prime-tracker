import { Module } from '@nestjs/common';
import { AuditService } from '../../common/utils/audit.service';
import { NotificationsModule } from '../notifications/notifications.module';
import { WebsiteAccessGuard } from './website-access.guard';
import { WebsiteAdminController, WebsiteStatusController } from './website-admin.controller';
import { WebsiteAdminService } from './website-admin.service';
import { WebsiteClient } from './website-client';
import { WebsiteLeadsService } from './website-leads.service';

/**
 * Edits the public website (PrimeDevelopers-web) from the tracker. Off until
 * WEBSITE_EDITOR_ENABLED is "true"; uses WEBSITE_SYNC_URL and WEBSITE_SYNC_SECRET.
 */
@Module({
  imports: [NotificationsModule],
  controllers: [WebsiteStatusController, WebsiteAdminController],
  providers: [WebsiteClient, WebsiteAccessGuard, WebsiteAdminService, WebsiteLeadsService, AuditService],
})
export class WebsiteAdminModule {}
