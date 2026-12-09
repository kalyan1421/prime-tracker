import {
  IsArray, IsBoolean, IsString, IsNotEmpty, IsOptional,
  IsNumber, IsPositive, IsDateString, MaxLength, IsEnum, Min, Max,
} from 'class-validator';
import { ArrayMaxSize, ValidateNested } from 'class-validator';
import { Type } from 'class-transformer';
import { LostReason, SaleBuyerType } from '@prisma/client';

export class CreateSaleInstallmentDto {
  @IsString() @IsNotEmpty() @MaxLength(100)
  label!: string;

  @IsNumber({ allowNaN: false, allowInfinity: false, maxDecimalPlaces: 2 }) @IsPositive()
  amount!: number;

  @IsOptional() @IsDateString()
  dueDate?: string;

  /** Already collected: stored as fully paid (paidAmount = amount) rather than scheduled. */
  @IsOptional() @IsBoolean()
  received?: boolean;
}

export class CreateSaleDto {
  /**
   * The payment schedule entered with the sale: label, amount and an optional due date per
   * installment. Not a column — the controller writes them as SalePayment rows after the
   * sale exists, and refuses up front if they do not add up to the price.
   */
  @IsOptional() @IsArray() @ArrayMaxSize(60) @ValidateNested({ each: true }) @Type(() => CreateSaleInstallmentDto)
  payments?: CreateSaleInstallmentDto[];

  /**
   * Close without the closing paperwork on file (client decision 2026-10-27: the Closed
   * paperwork is advisory, not a blocker). Honoured ONLY when the target stage is CLOSED —
   * LOI Signed and Under Contract still require their own documents. The request body is
   * recorded by the audit interceptor, so the override is on the record. Not a column on
   * Sale; the controller strips it before Prisma sees it.
   */
  @IsOptional() @IsBoolean()
  closeWithoutPaperwork?: boolean;

  @IsString() @IsNotEmpty()
  projectId!: string;

  // Sprint 1: exactly one of (unitId, buildingId) is required. Service-layer
  // enforcement; here both are individually optional so either can be omitted.
  @IsOptional() @IsString()
  unitId?: string;

  @IsOptional() @IsString()
  buildingId?: string;

  @IsOptional() @IsString() @MaxLength(200)
  buyer?: string;

  /**
   * The selling entity. Free text, like the column it mirrors on the historical-sales
   * sheet: Prime Tracker has no structured owning-entity/LLC model, and inventing one to
   * hold a name somebody types once per deal would be the wrong end to start from.
   *
   * On the model and accepted by backfillSale since R4; it was simply never on this DTO,
   * so a manually entered sale silently dropped it.
   */
  @IsOptional() @IsString() @MaxLength(200)
  seller?: string;

  /**
   * Who the buyer is relative to the sitting tenant. Decides what closing this sale does
   * to that tenancy: SITTING_TENANT ends it, THIRD_PARTY hands it over intact.
   *
   * Optional here, defaulting to SITTING_TENANT at the column, so existing API clients
   * keep working. The close dialog is required to make it an explicit choice with no
   * pre-selection (spec R2) — that is a UI obligation the backend deliberately does not
   * enforce, because a hard requirement would break every caller that predates the field.
   */
  @IsOptional() @IsEnum(SaleBuyerType)
  buyerType?: SaleBuyerType;

  @IsOptional() @IsNumber() @IsPositive()
  salePrice?: number;

  @IsOptional() @IsNumber() @IsPositive()
  depositAmt?: number;

  @IsOptional() @IsString()
  status?: string;

  @IsOptional() @IsDateString()
  loiDate?: string;

  @IsOptional() @IsDateString()
  contractDate?: string;

  @IsOptional() @IsDateString()
  closingDate?: string;

  @IsOptional() @IsDateString()
  expectedCloseDate?: string;

  @IsOptional() @IsEnum(LostReason)
  lostReason?: LostReason;

  @IsOptional() @IsString() @MaxLength(2000)
  lostReasonNote?: string;

  @IsOptional() @IsString() @MaxLength(2000)
  notes?: string;

  /**
   * Links this sale to its siblings when several units are sold TOGETHER as one negotiated
   * deal. Mirrors Lease.combinedDealRef — the units stay separate, independently priced
   * and independently closable Sale rows, linked only by this label.
   */
  @IsOptional() @IsString() @MaxLength(200)
  combinedDealRef?: string;

  // Broker attribution (internal-only). Commission amount is computed server-side on close.
  @IsOptional() @IsString()
  brokerId?: string;

  /**
   * The one campaign this sale is credited to (December plan, phase 2). Campaign ROI
   * reads it. Filled from the lead's main campaign when a lead converts.
   */
  @IsOptional() @IsString()
  campaignId?: string;

  @IsOptional() @IsNumber() @Min(0) @Max(100)
  brokerCommissionPct?: number;
}
