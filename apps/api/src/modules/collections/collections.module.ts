import { Module } from '@nestjs/common';
import { LeasesModule } from '../leases/leases.module';
import { CollectionsController } from './collections.controller';
import { CollectionsService } from './collections.service';

/** Deals & Collections (December plan, phase 5). Read-only over sales and leases. */
@Module({
  imports: [LeasesModule],
  controllers: [CollectionsController],
  providers: [CollectionsService],
})
export class CollectionsModule {}
