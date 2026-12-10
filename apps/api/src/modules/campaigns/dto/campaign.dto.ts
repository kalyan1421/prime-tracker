import {
  IsString, IsNotEmpty, IsOptional, IsEnum, IsNumber, IsPositive,
  IsDateString, IsArray, ArrayUnique, MaxLength, Min, Max, ValidateIf,
} from 'class-validator';
import { CampaignCadence, CampaignChannel, CampaignStatus, CampaignSpendSource } from '@prisma/client';

export class CreateCampaignDto {
  // Cross-project campaigns leave this unset/empty; project-specific ones list the
  // projects it spans (one project = single-project campaign, several = multi-project).
  @IsOptional() @IsArray() @ArrayUnique() @IsString({ each: true })
  projectIds?: string[];

  @IsString() @IsNotEmpty() @MaxLength(200)
  name!: string;

  @IsEnum(CampaignChannel)
  channel!: CampaignChannel;

  /** The channel's name when channel is OTHER ("Radio"). */
  @IsOptional() @IsString() @MaxLength(60)
  channelOther?: string | null;

  @IsOptional() @IsString() @MaxLength(200)
  externalId?: string;

  /** Old name of lifetimeCap, still accepted. */
  @IsOptional() @IsNumber({ maxDecimalPlaces: 2 }) @Min(0)
  plannedBudget?: number;

  @IsOptional() @IsEnum(CampaignStatus)
  status?: CampaignStatus;

  @IsOptional() @IsDateString()
  startDate?: string;

  @IsOptional() @IsDateString()
  endDate?: string;

  @IsOptional() @IsString() @MaxLength(2000)
  notes?: string;

  /** Lifetime cap for the campaign's whole run (R8); null removes it. Stored as a MarketingBudget row. */
  @IsOptional() @ValidateIf((o) => o.lifetimeCap !== null) @IsNumber({ maxDecimalPlaces: 2 }) @Min(0) @Max(100_000_000)
  lifetimeCap?: number | null;

  /** DAILY (ads) or MONTHLY (listing subscriptions, events, broker fees). */
  @IsOptional() @IsEnum(CampaignCadence)
  cadence?: CampaignCadence;

  /** Added to spend on the 1st of each month until the campaign ends (R13); null stops it. */
  @IsOptional() @ValidateIf((o) => o.monthlyFee !== null) @IsNumber({ maxDecimalPlaces: 2 }) @Min(0) @Max(10_000_000)
  monthlyFee?: number | null;

  /** First month the fee is owed (YYYY-MM-DD, any day of it). Defaults to the start date. */
  @IsOptional() @ValidateIf((o) => o.monthlyFeeFrom !== null) @IsDateString()
  monthlyFeeFrom?: string | null;
}

export class UpdateCampaignDto {
  // Re-links the campaign to a different set of projects. Omit the field to leave the
  // existing links untouched; send [] to make the campaign portfolio-wide again.
  // (Distinguishing "not sent" from "cleared" is why the service checks for undefined
  // rather than falsiness.)
  @IsOptional() @IsArray() @ArrayUnique() @IsString({ each: true })
  projectIds?: string[];

  @IsOptional() @IsString() @MaxLength(200)
  name?: string;

  @IsOptional() @IsEnum(CampaignChannel)
  channel?: CampaignChannel;

  @IsOptional() @IsString() @MaxLength(60)
  channelOther?: string | null;

  @IsOptional() @IsString() @MaxLength(200)
  externalId?: string;

  /** Old name of lifetimeCap, still accepted. */
  @IsOptional() @IsNumber({ maxDecimalPlaces: 2 }) @Min(0)
  plannedBudget?: number;

  @IsOptional() @IsEnum(CampaignStatus)
  status?: CampaignStatus;

  @IsOptional() @IsDateString()
  startDate?: string;

  @IsOptional() @IsDateString()
  endDate?: string;

  @IsOptional() @IsString() @MaxLength(2000)
  notes?: string;

  /** Lifetime cap for the campaign's whole run (R8); null removes it. Stored as a MarketingBudget row. */
  @IsOptional() @ValidateIf((o) => o.lifetimeCap !== null) @IsNumber({ maxDecimalPlaces: 2 }) @Min(0) @Max(100_000_000)
  lifetimeCap?: number | null;

  /** DAILY (ads) or MONTHLY (listing subscriptions, events, broker fees). */
  @IsOptional() @IsEnum(CampaignCadence)
  cadence?: CampaignCadence;

  /** Added to spend on the 1st of each month until the campaign ends (R13); null stops it. */
  @IsOptional() @ValidateIf((o) => o.monthlyFee !== null) @IsNumber({ maxDecimalPlaces: 2 }) @Min(0) @Max(10_000_000)
  monthlyFee?: number | null;

  /** First month the fee is owed (YYYY-MM-DD, any day of it). Defaults to the start date. */
  @IsOptional() @ValidateIf((o) => o.monthlyFeeFrom !== null) @IsDateString()
  monthlyFeeFrom?: string | null;
}

export class RecordSpendDto {
  @IsNumber({ maxDecimalPlaces: 2 }) @IsPositive()
  amount!: number;

  @IsOptional() @IsString() @MaxLength(3)
  currency?: string;

  @IsDateString()
  spentOn!: string;

  @IsOptional() @IsEnum(CampaignSpendSource)
  source?: CampaignSpendSource;

  // Vendor-side identifier — Meta invoice ID, Google line item, agency report row.
  // Combined with (campaignId, source) for the unique dedup constraint.
  @IsOptional() @IsString() @MaxLength(200)
  externalRef?: string;
}
