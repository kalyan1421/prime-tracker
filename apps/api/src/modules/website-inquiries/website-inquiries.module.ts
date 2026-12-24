import { Module } from '@nestjs/common';
import { LeadsModule } from '../leads/leads.module';
import { AuditService } from '../../common/utils/audit.service';
import { WebsiteInquiriesController } from './website-inquiries.controller';
import { WebsiteInquiriesService } from './website-inquiries.service';

/** Forms sent on the public website, as leads. Shares WEBSITE_SYNC_SECRET with WebsiteSyncModule. */
@Module({
  imports: [LeadsModule],
  controllers: [WebsiteInquiriesController],
  providers: [WebsiteInquiriesService, AuditService],
})
export class WebsiteInquiriesModule {}
