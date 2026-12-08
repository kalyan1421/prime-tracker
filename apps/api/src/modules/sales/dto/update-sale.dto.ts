import {
  IsBoolean, IsString, IsOptional,
  IsNumber, IsPositive, IsDateString, MaxLength, IsEnum, Min, Max,
} from 'class-validator';
import { LostReason, SaleBuyerType } from '@prisma/client';
import { SaleCancellationFieldsDto } from './sale-cancellation.dto';

// Note: projectId/unitId/buildingId are deliberately absent — a sale's project and
// asset link are fixed at creation. update() has no re-link logic, so accepting them
// would silently ignore the change rather than move the sale.
//
// Extends the cancellation fields rather than listing them here: they are one coherent
// group that also has to be strippable from the body before it reaches Prisma (none of
// them is a column on Sale), and the controller does that by name from one place.
export class UpdateSaleDto extends SaleCancellationFieldsDto {
  /**
   * Close without the closing paperwork on file (client decision 2026-10-27: the Closed
   * paperwork is advisory, not a blocker). Honoured ONLY when the target stage is CLOSED —
   * LOI Signed and Under Contract still require their own documents. The request body is
   * recorded by the audit interceptor, so the override is on the record. Not a column on
   * Sale; the controller strips it before Prisma sees it.
   */
  @IsOptional() @IsBoolean()
  closeWithoutPaperwork?: boolean;

  @IsOptional() @IsString() @MaxLength(200)
  buyer?: string;

  /** Free text, mirroring the historical-sales sheet — see CreateSaleDto.seller. */
  @IsOptional() @IsString() @MaxLength(200)
  seller?: string;

  /**
   * Who the buyer is relative to the sitting tenant (S4/T1). Sent with the CLOSE, since
   * that is the request whose behaviour it changes: SITTING_TENANT ends the tenancy as
   * TENANT_BOUGHT, THIRD_PARTY leaves the rent schedule and invoices untouched and hands
   * the tenancy to the buyer.
   *
   * A value sent on this request beats the stored one — the answer to "who bought it" is
   * given at completion, not before it.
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

  // Captured when status -> CANCELLED; update() defaults it to OTHER if omitted.
  @IsOptional() @IsEnum(LostReason)
  lostReason?: LostReason;

  @IsOptional() @IsString() @MaxLength(2000)
  lostReasonNote?: string;

  @IsOptional() @IsString() @MaxLength(2000)
  notes?: string;

  /** See CreateSaleDto — editable so a grouping can be corrected or attached afterwards. */
  @IsOptional() @IsString() @MaxLength(200)
  combinedDealRef?: string;

  // Broker attribution (internal-only). Commission amount is computed server-side on close.
  @IsOptional() @IsString()
  brokerId?: string;

  /**
   * The one campaign this sale is credited to (December plan, phase 2). Campaign ROI
   * reads it. Filled from the lead's main campaign when a lead converts. Null clears it.
   */
  @IsOptional() @IsString()
  campaignId?: string | null;

  @IsOptional() @IsNumber() @Min(0) @Max(100)
  brokerCommissionPct?: number;
}
