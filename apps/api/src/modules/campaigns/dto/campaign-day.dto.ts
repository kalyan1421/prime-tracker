import {
  ArrayMaxSize, ArrayMinSize, IsArray, IsEnum, IsIn, IsInt, IsNotEmpty, IsNumber, IsOptional, IsString, Matches, Max, MaxLength,
  Min, ValidateIf, ValidateNested,
} from 'class-validator';
import { BudgetScope, CampaignSplitMethod } from '@prisma/client';
import { Type } from 'class-transformer';

/**
 * One campaign's numbers for one day. Leaving spend or a count out keeps what is stored
 * (a new day needs spend); null clears a count.
 */
export class CampaignDayRowDto {
  @IsString() @IsNotEmpty()
  campaignId!: string;

  @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: 'date must be YYYY-MM-DD' })
  date!: string;

  @IsOptional() @IsNumber({ maxDecimalPlaces: 2 }) @Min(0) @Max(10_000_000)
  spend?: number;

  @IsOptional() @ValidateIf((o) => o.impressions !== null) @IsInt() @Min(0) @Max(2_000_000_000)
  impressions?: number | null;

  @IsOptional() @ValidateIf((o) => o.reach !== null) @IsInt() @Min(0) @Max(2_000_000_000)
  reach?: number | null;

  @IsOptional() @ValidateIf((o) => o.clicks !== null) @IsInt() @Min(0) @Max(2_000_000_000)
  clicks?: number | null;

  @IsOptional() @ValidateIf((o) => o.platformLeads !== null) @IsInt() @Min(0) @Max(2_000_000_000)
  platformLeads?: number | null;

  @IsOptional() @ValidateIf((o) => o.note !== null) @IsString() @MaxLength(500)
  note?: string | null;

  /** Put this day on one place instead of the split (R9). undefined keeps, null clears. */
  @IsOptional() @ValidateIf((o) => o.pin !== null) @ValidateNested() @Type(() => DayPinDto)
  pin?: DayPinDto | null;
}

export class DayPinDto {
  @IsIn(['project', 'building', 'unit'])
  kind!: 'project' | 'building' | 'unit';

  @IsString() @IsNotEmpty()
  id!: string;
}

export class SaveCampaignDaysDto {
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(400)
  @ValidateNested({ each: true })
  @Type(() => CampaignDayRowDto)
  rows!: CampaignDayRowDto[];
}

// ---- Phase 2: budgets, splits, monthly stats ----

export class BudgetRowDto {
  @IsEnum(BudgetScope)
  scope!: BudgetScope;

  @IsString() @IsNotEmpty()
  scopeId!: string;

  /** This month's budget; null removes it, leaving it out keeps it. */
  @IsOptional() @ValidateIf((o) => o.monthly !== null) @IsNumber({ maxDecimalPlaces: 2 }) @Min(0) @Max(100_000_000)
  monthly?: number | null;

  /** Lifetime cap; null removes it. */
  @IsOptional() @ValidateIf((o) => o.lifetime !== null) @IsNumber({ maxDecimalPlaces: 2 }) @Min(0) @Max(100_000_000)
  lifetime?: number | null;
}

export class SaveBudgetsDto {
  @Matches(/^\d{4}-(0[1-9]|1[0-2])$/, { message: 'month must be YYYY-MM' })
  month!: string;

  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(2000)
  @ValidateNested({ each: true })
  @Type(() => BudgetRowDto)
  rows!: BudgetRowDto[];
}

export class SplitTargetDto {
  @IsOptional() @IsString()
  projectId?: string | null;

  @IsOptional() @IsString()
  buildingId?: string | null;

  @IsOptional() @IsString()
  unitId?: string | null;

  @IsOptional() @ValidateIf((o) => o.pct !== null) @IsNumber({ maxDecimalPlaces: 2 }) @Min(0) @Max(100)
  pct?: number | null;

  @IsOptional() @ValidateIf((o) => o.fixedMonthly !== null) @IsNumber({ maxDecimalPlaces: 2 }) @Min(0)
  fixedMonthly?: number | null;
}

export class SaveSplitDto {
  @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: 'effectiveFrom must be YYYY-MM-DD' })
  effectiveFrom!: string;

  @IsEnum(CampaignSplitMethod)
  method!: CampaignSplitMethod;

  @IsArray() @ArrayMaxSize(200)
  @ValidateNested({ each: true })
  @Type(() => SplitTargetDto)
  targets!: SplitTargetDto[];
}

export class SaveCampaignMonthDto {
  @IsOptional() @ValidateIf((o) => o.views !== null) @IsInt() @Min(0)
  views?: number | null;

  @IsOptional() @ValidateIf((o) => o.inquiries !== null) @IsInt() @Min(0)
  inquiries?: number | null;

  @IsOptional() @ValidateIf((o) => o.note !== null) @IsString() @MaxLength(500)
  note?: string | null;
}
