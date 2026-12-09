import {
  ArrayMaxSize, ArrayMinSize, IsArray, IsInt, IsNotEmpty, IsNumber, IsOptional, IsString, Matches, MaxLength,
  Min, ValidateIf, ValidateNested,
} from 'class-validator';
import { Type } from 'class-transformer';

/** One campaign's numbers for one day. Leaving a count out keeps what is stored; null clears it. */
export class CampaignDayRowDto {
  @IsString() @IsNotEmpty()
  campaignId!: string;

  @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: 'date must be YYYY-MM-DD' })
  date!: string;

  @IsNumber({ maxDecimalPlaces: 2 }) @Min(0)
  spend!: number;

  @IsOptional() @ValidateIf((o) => o.impressions !== null) @IsInt() @Min(0)
  impressions?: number | null;

  @IsOptional() @ValidateIf((o) => o.reach !== null) @IsInt() @Min(0)
  reach?: number | null;

  @IsOptional() @ValidateIf((o) => o.clicks !== null) @IsInt() @Min(0)
  clicks?: number | null;

  @IsOptional() @ValidateIf((o) => o.platformLeads !== null) @IsInt() @Min(0)
  platformLeads?: number | null;

  @IsOptional() @ValidateIf((o) => o.note !== null) @IsString() @MaxLength(500)
  note?: string | null;
}

export class SaveCampaignDaysDto {
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(400)
  @ValidateNested({ each: true })
  @Type(() => CampaignDayRowDto)
  rows!: CampaignDayRowDto[];
}
