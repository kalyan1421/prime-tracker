import { Module } from '@nestjs/common';
import { UnitsService } from './units.service';
import { UnitsController } from './units.controller';
import { StaleUnitsCron } from './stale-units.cron';
import { AuditService } from '../../common/utils/audit.service';
import { UnitStatusEventService } from '../../common/utils/unit-status-event.service';
import { UnitHistoryService } from './unit-history.service';
import { UnitTimelineService } from './unit-timeline.service';
import { StorageService } from '../../common/storage/storage.service';
import { CustomOptionsModule } from '../custom-options/custom-options.module';
import { NotificationsModule } from '../notifications/notifications.module';

@Module({
  imports: [CustomOptionsModule, NotificationsModule],
  controllers: [UnitsController],
  providers: [
    UnitsService, StaleUnitsCron, AuditService, UnitStatusEventService, UnitHistoryService,
    UnitTimelineService, StorageService,
  ],
  exports: [UnitsService, UnitStatusEventService, UnitHistoryService],
})
export class UnitsModule {}
