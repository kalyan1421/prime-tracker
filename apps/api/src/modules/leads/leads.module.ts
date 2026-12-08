import { Module } from '@nestjs/common';
import { LeadsService } from './leads.service';
import { LeadsController } from './leads.controller';
import { AuditService } from '../../common/utils/audit.service';
// Needed for @mention notifications on the lead discussion thread.
import { NotificationsModule } from '../notifications/notifications.module';
// Convert lead to lease goes through LeasesService.create so every lease rule applies.
import { LeasesModule } from '../leases/leases.module';

@Module({
  imports: [NotificationsModule, LeasesModule],
  controllers: [LeadsController],
  providers: [LeadsService, AuditService],
  exports: [LeadsService],
})
export class LeadsModule {}
