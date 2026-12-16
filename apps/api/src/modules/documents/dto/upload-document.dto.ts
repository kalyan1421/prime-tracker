import { IsString, IsOptional, IsEnum, IsDateString } from 'class-validator';
import { Transform } from 'class-transformer';
import { DocCategory } from '@prisma/client';

/**
 * Multipart bodies arrive as strings, and a browser `FormData` that has never had the
 * field touched still sends `expiresAt=''`. `@IsOptional()` only skips null/undefined, so
 * an empty string would fail `@IsDateString()` and 400 the whole upload. Normalise it to
 * undefined first.
 */
export const EmptyStringToUndefined = () =>
  Transform(({ value }) => (typeof value === 'string' && value.trim() === '' ? undefined : value));

export class UploadDocumentDto {
  @IsOptional() @IsString()
  projectId?: string;

  @IsOptional() @IsString()
  unitId?: string;

  /**
   * Attach this document to a BUILDING — whole-building leases, building-level contracts,
   * anything about the structure rather than one unit inside it.
   *
   * `Document.buildingId` and `DocumentsService.findByBuilding` have both existed since
   * Doc Vault Phase 1, and BuildingDetailPage has been sending this field in its FormData
   * the whole time. It was never on this DTO, so `forbidNonWhitelisted` rejected every one
   * of those uploads with "property buildingId should not exist" — the building's
   * Documents card offered an Upload button that could not succeed, and the panel below it
   * could only ever have shown rows put there by a seed script.
   */
  @IsOptional() @IsString()
  buildingId?: string;

  /**
   * Attach this document to a SALE.
   *
   * Without it the stage gate could not be satisfied by any route. The gate reads
   * `document.saleId` (SalesService.assertStageDocumentsAttached), this DTO never carried
   * the field, and the service never wrote it — so "upload the Deed, NOC and Possession
   * Certificate to the sale" named a place the app had no way to put anything. Sales could
   * see exactly why a deal would not close and could do nothing about it.
   *
   * A sale-linked document is ALSO linked to the sale's unit, in the service — see
   * DocumentsService.create. The paperwork for a deal is paperwork about the unit, and
   * filing it in one place and not the other is how a Deed becomes findable only by
   * whoever remembers which sale it came in on.
   */
  @IsOptional() @IsString()
  saleId?: string;

  /**
   * Attach this document to a LEAD — the brochure that was sent, the LOI draft that came
   * back, the ID proof collected at a site visit.
   *
   * `Document.leadId` has existed since the column was added and was reachable from
   * nowhere: not this DTO, not `create()`, not the list endpoint, not the UI. A lead's
   * paperwork had to be filed against the project with nothing tying it to the enquiry it
   * belonged to.
   *
   * Unlike a sale, a lead document is NOT copied onto the lead's unit — see
   * DocumentsService.create for why.
   */
  @IsOptional() @IsString()
  leadId?: string;

  @IsOptional() @IsString()
  interiorProjectId?: string;

  /**
   * Attach this file to a fit-out BILL as its invoice (client, 2026-11-11: invoices are
   * uploaded to the purchase order the bill belongs to). The fit-out and project are derived
   * from the bill, the category is forced to INVOICE, and the uploader needs
   * `interior:finance` — the same gate as the bill itself. See DocumentsService.create.
   */
  @IsOptional() @IsString()
  interiorInvoiceId?: string;

  /**
   * Attach this file to a fit-out PURCHASE ORDER itself — the supplier's quote, the signed
   * PO (client, 16 Dec 2026). Category forced to PURCHASE_ORDER; needs `interior:finance`.
   * Invoices go on the PO's bills via interiorInvoiceId. See DocumentsService.create.
   */
  @IsOptional() @IsString()
  interiorPurchaseOrderId?: string;

  @IsOptional() @IsEnum(DocCategory)
  category?: DocCategory;

  /** Optional custom display name. Falls back to the uploaded file's name. */
  @IsOptional() @IsString()
  displayName?: string;

  /**
   * D2 — validity end date (ISO 8601). Optional for EVERY category, including the three
   * that genuinely lapse (PERMIT / NOC / POSSESSION_CERTIFICATE): back-filled and
   * historical documents legitimately have no known expiry, and refusing them would mean
   * the document simply never gets filed. Those categories are instead flagged on read
   * via `expiryExpected` so the UI can nag without blocking.
   */
  @IsOptional() @EmptyStringToUndefined() @IsDateString()
  expiresAt?: string;
}
