import {
  ArrayMaxSize, ArrayMinSize, ArrayUnique, IsArray, IsDateString, IsEmail, IsEnum, IsIn, IsNotEmpty,
  IsNumber, IsOptional, IsPositive, IsString, MaxLength, Min, ValidateIf,
} from 'class-validator';
import { LeadActivityType, LeadQuality, LeadSource } from '@prisma/client';

/**
 * Lead bodies. These routes previously used inline `@Body() body: { … }` types.
 * TypeScript types do not exist at runtime and the global ValidationPipe only
 * whitelists against a DTO CLASS, so nothing was validated and any field in the
 * request reached Prisma.
 *
 * That is how campaign attribution came to work on update at all: `campaignId` was
 * absent from the update type, but slipped through the un-whitelisted body into the
 * service's `...rest` spread. It worked by accident, and would have broken silently
 * the moment anyone added validation here. It is declared explicitly now.
 */
export class CreateLeadDto {
  @IsString() @IsNotEmpty()
  projectId!: string;

  @IsOptional() @IsString() @MaxLength(200)
  name?: string;

  @IsOptional() @IsEmail() @MaxLength(255)
  email?: string;

  @IsOptional() @IsString() @MaxLength(40)
  phone?: string;

  /** Optional when campaignId is given: the lead then came from the campaign's channel. */
  @IsOptional() @IsEnum(LeadSource)
  source?: LeadSource;

  /** The source's name when source is OTHER ("Radio"). */
  @IsOptional() @IsString() @MaxLength(60)
  sourceOther?: string | null;

  @IsOptional() @IsString()
  status?: string;

  // Polymorphic: exactly one of unit/building. The XOR is enforced in the service.
  @IsOptional() @IsString()
  unitId?: string;

  @IsOptional() @IsString()
  buildingId?: string;

  @IsOptional() @IsString() @MaxLength(200)
  unitInterest?: string;

  @IsOptional() @IsNumber({ maxDecimalPlaces: 2 }) @Min(0)
  budget?: number;

  @IsOptional() @IsString() @MaxLength(2000)
  notes?: string;

  @IsOptional() @IsString()
  assignedTo?: string;

  // Campaign attribution. campaignId is the explicit tag; the utm* fields are raw
  // passthrough from the landing page and are kept even when no Campaign matches,
  // so attribution can be reconstructed if one is created later.
  @IsOptional() @IsString()
  campaignId?: string;

  @IsOptional() @IsString() @MaxLength(200)
  utmSource?: string;

  @IsOptional() @IsString() @MaxLength(200)
  utmMedium?: string;

  @IsOptional() @IsString() @MaxLength(200)
  utmCampaign?: string;

  @IsOptional() @IsString() @MaxLength(200)
  utmContent?: string;

  // Board-parity fields (2026-09-21). NOTE: main.ts runs the ValidationPipe with
  // `forbidNonWhitelisted: true`, so a field the form posts but the DTO omits is a 400,
  // not a silent strip — these must exist on BOTH Create and Update or the form breaks.
  @IsOptional() @IsDateString()
  followUpDate?: string;

  // CustomOption "lead_via" value. Free text on purpose (the catalogue is admin-editable),
  // so it is length-capped rather than enum-checked.
  @IsOptional() @IsString() @MaxLength(60)
  via?: string;

  /**
   * The broker who brought the lead. The column and the Leads filter existed, but neither
   * DTO listed it, and forbidNonWhitelisted turned any attempt to save it into a 400 — so
   * "Leads brought" on the Brokers page could only ever read 0 (December plan, phase 2).
   */
  @IsOptional() @IsString()
  brokerId?: string;
}

export class UpdateLeadDto {
  @IsOptional() @IsString() @MaxLength(200)
  name?: string;

  @IsOptional() @IsEmail() @MaxLength(255)
  email?: string;

  @IsOptional() @IsString() @MaxLength(40)
  phone?: string;

  @IsOptional() @IsEnum(LeadSource)
  source?: LeadSource;

  @IsOptional() @IsString() @MaxLength(60)
  sourceOther?: string | null;

  @IsOptional() @IsString()
  status?: string;

  // Nullable so a link can be CLEARED, not only switched.
  @IsOptional() @IsString()
  unitId?: string | null;

  @IsOptional() @IsString()
  buildingId?: string | null;

  @IsOptional() @IsString() @MaxLength(200)
  unitInterest?: string;

  @IsOptional() @IsNumber({ maxDecimalPlaces: 2 }) @Min(0)
  budget?: number;

  @IsOptional() @IsString() @MaxLength(2000)
  notes?: string;

  @IsOptional() @IsString()
  assignedTo?: string | null;

  /** Re-attribute an existing lead, or send null to detach it from its campaign. */
  @IsOptional() @IsString()
  campaignId?: string | null;

  // Nullable on update so a follow-up date or engagement signal can be CLEARED, not only
  // changed — same reason unitId/buildingId/assignedTo are nullable above.
  @IsOptional() @IsDateString()
  followUpDate?: string | null;

  @IsOptional() @IsString() @MaxLength(60)
  via?: string | null;

  /** See CreateLeadDto.brokerId. Null clears it. */
  @IsOptional() @IsString()
  brokerId?: string | null;
}

/**
 * The full set of campaigns and sources a lead is tagged with (PUT /leads/:id/tags).
 * Replaces what is there. The main one of each kind is mirrored into Lead.campaignId and
 * Lead.source; when a main isn't named, the first in the list is taken.
 */
export class SetLeadTagsDto {
  @IsArray() @ArrayMaxSize(20) @ArrayUnique() @IsString({ each: true })
  campaignIds!: string[];

  /** Must be one of campaignIds. Null or omitted with an empty list: no main campaign. */
  @IsOptional() @ValidateIf((_o, v) => v !== null) @IsString()
  primaryCampaignId?: string | null;

  /** At least one: Lead.source can't be empty. */
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(20) @ArrayUnique() @IsEnum(LeadSource, { each: true })
  sources!: LeadSource[];

  @IsOptional() @IsEnum(LeadSource)
  primarySource?: LeadSource;
}

/**
 * Add tags to many leads at once (POST /leads/bulk-tags). Adds only: nothing a lead is
 * already tagged with is removed, and its main tags stay main unless it had none.
 */
export class BulkTagLeadsDto {
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(500) @ArrayUnique() @IsString({ each: true })
  leadIds!: string[];

  @IsOptional() @IsArray() @ArrayMaxSize(20) @ArrayUnique() @IsString({ each: true })
  campaignIds?: string[];

  @IsOptional() @IsArray() @ArrayMaxSize(20) @ArrayUnique() @IsEnum(LeadSource, { each: true })
  sources?: LeadSource[];
}


/**
 * Activity bodies. This route previously used an inline `@Body() body: { … }` type, which
 * TypeScript erases at runtime — the ValidationPipe only whitelists against a DTO CLASS,
 * so nothing here was validated at all and `occurredAt` would have reached Prisma purely
 * by accident. Declared properly instead.
 */
export class AddLeadActivityDto {
  @IsEnum(LeadActivityType)
  type!: LeadActivityType;

  @IsString() @IsNotEmpty() @MaxLength(2000)
  note!: string;

  /**
   * When it HAPPENED. Omit for "just now" — the common case of logging a call as you make
   * it. Supplied when back-dating from the per-lead calendar.
   */
  @IsOptional() @IsDateString()
  occurredAt?: string;
}

/** Correcting a logged activity. Every field optional — send only what changed. */
export class UpdateLeadActivityDto {
  @IsOptional() @IsEnum(LeadActivityType)
  type?: LeadActivityType;

  @IsOptional() @IsString() @IsNotEmpty() @MaxLength(2000)
  note?: string;

  @IsOptional() @IsDateString()
  occurredAt?: string;
}


/** Lead discussion thread. Plain text — @mentions are resolved from the body server-side. */
export class LeadCommentDto {
  @IsString() @IsNotEmpty() @MaxLength(4000)
  content!: string;
}

/** Body for POST /leads/:id/interests — was an inline type the ValidationPipe skipped. */
export class AddLeadInterestDto {
  @IsString() @IsNotEmpty() @MaxLength(64)
  unitId!: string;

  @IsOptional() @IsString() @MaxLength(2000)
  note?: string;
}

/**
 * Body for POST /leads/:id/convert — creates a sale and reserves its unit. Was an inline
 * type the ValidationPipe skipped, so `salePrice` arrived as whatever the form held,
 * including NaN from `parseFloat('')`, and went straight into the new sale.
 */
export class ConvertLeadDto {
  @IsString() @IsNotEmpty() @MaxLength(64)
  unitId!: string;

  @IsString() @IsNotEmpty() @MaxLength(200)
  buyer!: string;

  @IsNumber({ allowNaN: false, allowInfinity: false, maxDecimalPlaces: 2 }) @Min(0)
  salePrice!: number;

  @IsOptional() @IsDateString()
  contractDate?: string;

  @IsOptional() @IsDateString()
  closingDate?: string;
}

/**
 * Body for POST /leads/:id/convert-lease (December plan, phase 2). A lead could only ever
 * become a sale, so a lease never credited the campaign or broker that brought the tenant.
 * Exactly one of unitId / buildingId, like every lease. The lease is created through
 * LeasesService.create, so its own checks (overlap, term, commission) all apply.
 */
export class ConvertLeadToLeaseDto {
  @IsOptional() @IsString() @MaxLength(64)
  unitId?: string;

  @IsOptional() @IsString() @MaxLength(64)
  buildingId?: string;

  @IsString() @IsNotEmpty() @MaxLength(200)
  tenantName!: string;

  @IsNumber({ allowNaN: false, allowInfinity: false, maxDecimalPlaces: 2 }) @IsPositive()
  monthlyRent!: number;

  @IsDateString()
  leaseStart!: string;

  @IsDateString()
  leaseEnd!: string;

  /** DRAFT (agreed, not signed) by default; ACTIVE when it's signed and running. */
  @IsOptional() @IsIn(['DRAFT', 'ACTIVE'])
  status?: 'DRAFT' | 'ACTIVE';
}

/** PUT /leads/:id/quality (Ads phase 2, R10). quality null clears the verdict. */
export class SetLeadQualityDto {
  @ValidateIf((o) => o.quality !== null) @IsEnum(LeadQuality)
  quality!: LeadQuality | null;

  @IsOptional() @ValidateIf((o) => o.reason !== null) @IsString() @MaxLength(300)
  reason?: string | null;
}
