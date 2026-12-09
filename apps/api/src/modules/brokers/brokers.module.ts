import { Module } from '@nestjs/common';
import { BrokersService } from './brokers.service';
import { BrokersController } from './brokers.controller';
import { BrokerDealsService } from './broker-deals.service';
import { SalesModule } from '../sales/sales.module';
import { LeasesModule } from '../leases/leases.module';
import { AuditService } from '../../common/utils/audit.service';
import { CommissionInstallmentService } from '../../common/utils/commission-installment.service';

/**
 * Brokers — internal-only referral tracking + commission reporting. Commission is
 * stamped on the Sale at close (SalesService); this module owns broker CRUD + the report.
 */
@Module({
  // Tagging a broker onto a deal goes through the deal's own service, so commission is
  // worked out and audited as if it had been changed on the deal.
  imports: [SalesModule, LeasesModule],
  controllers: [BrokersController],
  providers: [BrokersService, BrokerDealsService, AuditService, CommissionInstallmentService],
  exports: [BrokersService, CommissionInstallmentService],
})
export class BrokersModule {}
