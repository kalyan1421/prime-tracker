import { IsDateString, IsIn, IsOptional, IsString, MaxLength } from 'class-validator';
import { LEASE_EVENT_KINDS } from '../utils/deal-event.service';

/** Correct the date or note of a sale or lease stage (December plan, phase 3). */
export class UpdateDealEventDto {
  @IsOptional() @IsDateString()
  occurredAt?: string;

  @IsOptional() @IsString() @MaxLength(500)
  note?: string | null;
}

/** A step entered by hand on a lease: its LOI, or a signing date the system missed. */
export class CreateLeaseEventDto {
  @IsIn(LEASE_EVENT_KINDS as unknown as string[])
  kind!: (typeof LEASE_EVENT_KINDS)[number];

  @IsDateString()
  occurredAt!: string;

  @IsOptional() @IsString() @MaxLength(500)
  note?: string;
}
