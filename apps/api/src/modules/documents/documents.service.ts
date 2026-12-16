import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { StorageService } from '../../common/storage/storage.service';
import { DocCategory } from '@prisma/client';
import { UpdateDocumentDto } from './dto/update-document.dto';
import type { ProjectIdFilter } from '../../common/access/project-access.service';

/**
 * D2 — the categories that genuinely LAPSE. An expiry on these is expected but never
 * REQUIRED: back-filled and historical documents legitimately have no known date, and
 * refusing them at upload would mean they are not filed at all. So this list drives an
 * advisory `expiryExpected` flag on reads, not a validation rule on writes.
 *
 * Everything else (photos, drawings, brochures) is silent unless somebody deliberately
 * sets a date — an expiry field nagging on every site photo is noise, and noise is what
 * makes people stop reading the flag that matters.
 */
export const EXPIRY_TRACKED_CATEGORIES: readonly DocCategory[] = [
  DocCategory.PERMIT,
  DocCategory.NOC,
  DocCategory.POSSESSION_CERTIFICATE,
];

/** Days out at which a document starts reading as EXPIRING_SOON. Matches the widest cron horizon. */
export const EXPIRY_SOON_DAYS = 60;

export type DocumentExpiryStatus = 'VALID' | 'EXPIRING_SOON' | 'EXPIRED';

/**
 * Who may see an INVOICE document: exactly who may see the bill it is attached to.
 *
 * An invoice file shows the same money the bill row does (amount, supplier, line prices), and
 * the bill is `interior:finance`. `document:view` is far wider — Construction, Sales,
 * Marketing and Legal all hold it — so without this an invoice PDF would hand those roles
 * the figures the Bills tab hides from them.
 */
export const INVOICE_VIEW_PERMISSION = 'interior:finance';

/**
 * `undefined` means an internal caller and full trust — the same convention ProjectsService
 * and InteriorService use for `viewerPermissions`. Every controller path passes the caller's
 * real permissions.
 */
export const canSeeInvoices = (viewerPermissions?: string[]) =>
  !viewerPermissions || viewerPermissions.includes(INVOICE_VIEW_PERMISSION);

/** Spread into a document `where` to drop invoices for a viewer who cannot see bills. */
/**
 * Categories that show purchasing money and so follow the bill's gate: a supplier's invoice,
 * and a file on the purchase order itself (quote, signed PO — client, 16 Dec 2026).
 */
export const FINANCE_ONLY_CATEGORIES: DocCategory[] = [DocCategory.INVOICE, DocCategory.PURCHASE_ORDER];
export const isFinanceOnlyCategory = (category: string | null | undefined) =>
  !!category && (FINANCE_ONLY_CATEGORIES as string[]).includes(category);

export const invoiceVisibility = (viewerPermissions?: string[]) =>
  canSeeInvoices(viewerPermissions) ? {} : { category: { notIn: FINANCE_ONLY_CATEGORIES } };

@Injectable()
export class DocumentsService {
  constructor(
    private prisma: PrismaService,
    private storage: StorageService,
  ) {}

  /**
   * Derived, read-only expiry fields. The UI needs three separate things and none of them
   * are worth recomputing (or re-deciding the thresholds for) in the browser:
   *
   *   expiryExpected   — this category ought to carry a date. Advisory: true even when
   *                      `expiresAt` is null, which is exactly the case worth surfacing.
   *   expiryStatus     — null when no date is set, otherwise VALID / EXPIRING_SOON / EXPIRED.
   *   daysUntilExpiry  — negative once past. Null when no date is set.
   */
  private decorate<T extends { category: DocCategory; expiresAt?: Date | null }>(doc: T, now = new Date()) {
    const expiresAt = doc.expiresAt ?? null;
    const expiryExpected = EXPIRY_TRACKED_CATEGORIES.includes(doc.category);

    if (!expiresAt) {
      return { ...doc, expiryExpected, expiryStatus: null, daysUntilExpiry: null };
    }

    const daysUntilExpiry = Math.ceil((expiresAt.getTime() - now.getTime()) / 86_400_000);
    const expiryStatus: DocumentExpiryStatus =
      daysUntilExpiry < 0 ? 'EXPIRED' : daysUntilExpiry <= EXPIRY_SOON_DAYS ? 'EXPIRING_SOON' : 'VALID';

    return { ...doc, expiryExpected, expiryStatus, daysUntilExpiry };
  }

  /**
   * Parse an incoming ISO date. The DTO already guarantees a valid `IsDateString`, so this
   * only has to catch the hand-built caller (a test, an internal service) that skipped it —
   * a silent `Invalid Date` would be persisted as NULL and the reminder would never fire.
   */
  private parseExpiry(value: string | Date | null | undefined): Date | null {
    if (value === null || value === undefined || value === '') return null;
    const date = value instanceof Date ? value : new Date(value);
    if (Number.isNaN(date.getTime())) throw new BadRequestException('expiresAt must be a valid date');
    return date;
  }

  /**
   * S3 bucket is private — replace the stored raw S3 URL with a 1-hour signed URL
   * so the browser can load documents without credentials.  For external URLs
   * (no storagePath), the original fileUrl is kept as-is.
   */
  private async withSignedUrls<
    T extends { storagePath?: string | null; fileUrl: string; category: DocCategory; expiresAt?: Date | null },
  >(docs: T[]) {
    const now = new Date();
    return Promise.all(
      docs.map(async (doc) => {
        let signed = doc;
        if (doc.storagePath) {
          try {
            // The document's own name rides along so a non-inline type (Word, Excel, CAD…)
            // downloads as "Lease – Unit 4.docx" rather than as the bucket key.
            const signedUrl = await this.storage.signedUrl(doc.storagePath, 3600, {
              downloadName: (doc as { fileName?: string }).fileName,
            });
            signed = { ...doc, fileUrl: signedUrl };
          } catch {
            // leave fileUrl as-is if signing fails (e.g. object deleted from S3)
          }
        }
        // One `now` for the whole page so two documents with the same expiry can never
        // disagree about how many days are left.
        return this.decorate(signed, now);
      }),
    );
  }

  /**
   * The one live-row predicate every read in this service spreads. `delete()` is a SOFT
   * delete (see there for why), so "not deleted" is a condition on EVERY path — list,
   * rename, replace, download — not just the ones that happened to remember it. It is a
   * named constant rather than a repeated literal precisely because the module previously
   * had it on one of four list methods and nobody could see that from the code.
   */
  private static readonly LIVE = { deletedAt: null } as const;

  /**
   * Resolve a single document by id, live rows only. Replaces `findUnique({ where: { id } })`
   * on every by-id path: a soft-deleted document must 404 rather than be renamed, re-filed,
   * or — the one that actually leaks — handed back as a signed download URL.
   */
  private async findLive(id: string, viewerPermissions?: string[]) {
    const doc = await this.prisma.document.findFirst({ where: { id, ...DocumentsService.LIVE } });
    // An invoice the caller may not see reads as missing, not forbidden: a 403 would confirm
    // the id is a real invoice.
    if (!doc || (isFinanceOnlyCategory(doc.category) && !canSeeInvoices(viewerPermissions))) {
      throw new NotFoundException('Document not found');
    }
    return doc;
  }

  async findByProject(projectId: ProjectIdFilter, viewerPermissions?: string[]) {
    const docs = await this.prisma.document.findMany({
      where: { projectId, ...DocumentsService.LIVE, ...invoiceVisibility(viewerPermissions) },
      include: { uploadedBy: { select: { id: true, name: true, avatarUrl: true } } },
      orderBy: { createdAt: 'desc' },
    });
    return this.withSignedUrls(docs);
  }

  async findByUnit(unitId: string, viewerPermissions?: string[]) {
    const docs = await this.prisma.document.findMany({
      where: { unitId, ...DocumentsService.LIVE, ...invoiceVisibility(viewerPermissions) },
      include: { uploadedBy: { select: { id: true, name: true, avatarUrl: true } } },
      orderBy: { createdAt: 'desc' },
    });
    return this.withSignedUrls(docs);
  }

  /** Sprint B: docs attached directly to a Building (whole-building leases, building-level
   *  contracts). Doc Vault Phase 1 already added documents.buildingId. */
  async findByBuilding(buildingId: string, viewerPermissions?: string[]) {
    const docs = await this.prisma.document.findMany({
      where: { buildingId, ...DocumentsService.LIVE, ...invoiceVisibility(viewerPermissions) },
      include: { uploadedBy: { select: { id: true, name: true, avatarUrl: true } } },
      orderBy: { createdAt: 'desc' },
    });
    return this.withSignedUrls(docs);
  }

  /**
   * Documents attached to one sale — the set the stage gate actually reads.
   *
   * Scoped to `saleId` alone, deliberately, even though every such document also carries
   * the unit. The gate asks "what is on THIS sale", and a unit with two sales against it
   * over the years must not let the first deal's Deed satisfy the second's.
   */
  async findBySale(saleId: string, viewerPermissions?: string[]) {
    const docs = await this.prisma.document.findMany({
      where: { saleId, ...DocumentsService.LIVE, ...invoiceVisibility(viewerPermissions) },
      include: { uploadedBy: { select: { id: true, name: true, avatarUrl: true } } },
      orderBy: { createdAt: 'desc' },
    });
    return this.withSignedUrls(docs);
  }

  /**
   * Documents attached to one lead. Scoped to `leadId` alone, like findBySale — the
   * question is "what came in on THIS enquiry", and a unit with six leads against it must
   * not show all six sets of paperwork under each one.
   */
  async findByLead(leadId: string, viewerPermissions?: string[]) {
    const docs = await this.prisma.document.findMany({
      where: { leadId, ...DocumentsService.LIVE, ...invoiceVisibility(viewerPermissions) },
      include: { uploadedBy: { select: { id: true, name: true, avatarUrl: true } } },
      orderBy: { createdAt: 'desc' },
    });
    return this.withSignedUrls(docs);
  }

  async findByInteriorProject(interiorProjectId: string, viewerPermissions?: string[]) {
    const docs = await this.prisma.document.findMany({
      where: { interiorProjectId, ...DocumentsService.LIVE, ...invoiceVisibility(viewerPermissions) },
      include: { uploadedBy: { select: { id: true, name: true, avatarUrl: true } } },
      orderBy: { createdAt: 'desc' },
    });
    return this.withSignedUrls(docs);
  }

  async create(
    file: Express.Multer.File,
    metadata: {
      projectId?: string;
      unitId?: string;
      buildingId?: string;
      saleId?: string;
      leadId?: string;
      interiorProjectId?: string;
      /** The fit-out bill this file is the invoice for. See the invoice block below. */
      interiorInvoiceId?: string;
      /** The fit-out purchase order this file is about (quote, signed PO). Same gate. */
      interiorPurchaseOrderId?: string;
      category?: string;
      displayName?: string;
      /** D2 — ISO 8601 validity end. Omitted / empty means "no expiry", which is silent. */
      expiresAt?: string | Date | null;
    },
    userId: string,
    /** The uploader's permissions. Omitted = internal caller, full trust (see canSeeInvoices). */
    uploaderPermissions?: string[],
  ) {
    // Parsed before the S3 upload so a malformed date fails the request rather than
    // orphaning an object in the bucket with no Document row pointing at it.
    const expiresAt = this.parseExpiry(metadata.expiresAt);

    let category = (metadata.category as DocCategory | undefined) || DocCategory.GENERAL;
    let interiorProjectId = metadata.interiorProjectId;

    /**
     * An INVOICE is a fit-out bill's supplier invoice (client, 2026-11-11: "invoices can be
     * uploaded to the linked purchase order"). The bill already belongs to its PO, so the
     * file hangs off the bill and the PO shows it through the bill.
     *
     * - The fit-out comes from the bill, never from the caller.
     * - The category is forced to INVOICE, and INVOICE is never filed without a bill. That
     *   keeps "is an invoice" and "is attached to a bill" the same thing, which is what lets
     *   every read hide invoices by category alone.
     * - It is filed to the fit-out and the project, deliberately NOT to the unit or building
     *   — a unit's file is its deed, its certificates, its drawings, not every sub's bill.
     * - Uploading needs `interior:finance`, the same gate as adding the bill.
     *
     * All of this runs before the storage upload, so a refused invoice leaves nothing behind.
     */
    const isInvoice = !!metadata.interiorInvoiceId;
    const isPoFile = !!metadata.interiorPurchaseOrderId;
    if (isInvoice && isPoFile) {
      throw new BadRequestException('Attach a file to a bill or to a purchase order, not both');
    }
    if (isInvoice) {
      if (!canSeeInvoices(uploaderPermissions)) {
        throw new ForbiddenException('Only people who can see bills can attach an invoice');
      }
      if (metadata.unitId || metadata.buildingId || metadata.saleId || metadata.leadId) {
        throw new BadRequestException('An invoice is attached to a bill only — do not send a unit, building, sale or lead');
      }
      const bill = await this.prisma.interiorInvoice.findUnique({
        where: { id: metadata.interiorInvoiceId },
        select: { interiorProjectId: true },
      });
      if (!bill) throw new NotFoundException('Bill not found');
      if (interiorProjectId && interiorProjectId !== bill.interiorProjectId) {
        throw new BadRequestException('That bill belongs to a different fit-out');
      }
      interiorProjectId = bill.interiorProjectId;
      category = DocCategory.INVOICE;
    } else if (isPoFile) {
      /**
       * A file on the purchase order itself — the supplier's quote, the signed PO (client,
       * 16 Dec 2026: "I want to attach a document" to the PO). Same rules as an invoice: the
       * fit-out comes from the PO, the category is forced, and it needs interior:finance
       * because a quote carries the prices. Invoices still go on the PO's bills.
       */
      if (!canSeeInvoices(uploaderPermissions)) {
        throw new ForbiddenException('Only people who can see purchase orders can attach a file to one');
      }
      if (metadata.unitId || metadata.buildingId || metadata.saleId || metadata.leadId) {
        throw new BadRequestException('A purchase-order file is attached to the PO only — do not send a unit, building, sale or lead');
      }
      const po = await this.prisma.interiorPurchaseOrder.findUnique({
        where: { id: metadata.interiorPurchaseOrderId },
        select: { interiorProjectId: true },
      });
      if (!po) throw new NotFoundException('Purchase order not found');
      if (interiorProjectId && interiorProjectId !== po.interiorProjectId) {
        throw new BadRequestException('That purchase order belongs to a different fit-out');
      }
      interiorProjectId = po.interiorProjectId;
      category = DocCategory.PURCHASE_ORDER;
    } else if (category === DocCategory.INVOICE) {
      throw new BadRequestException(
        'An invoice is attached to a bill — add it from the bill on the Purchase orders or Bills tab',
      );
    } else if (category === DocCategory.PURCHASE_ORDER) {
      throw new BadRequestException('A purchase-order file is attached to a PO — add it from the Purchase orders tab');
    }

    /**
     * A document filed against a sale is also filed against that sale's unit and project.
     *
     * The links are independent columns, not an exactly-one-of, and this is the case that
     * needs both. A Deed is evidence about the deal (the stage gate reads `saleId`) and
     * evidence about the unit (whoever opens A-103 next year wants to see it, and will not
     * know which sale it arrived on). Filing it once, in one of the two places, guarantees
     * the other audience never finds it.
     *
     * Derived here rather than trusted from the caller: a client that sent a mismatched
     * unitId would file a Deed against the wrong unit, and the sale already knows the
     * right answer.
     */
    let { projectId, unitId, buildingId } = metadata;

    /**
     * A document filed against an INTERIOR project is also filed against that fit-out's
     * unit and project, for the same reason a sale's is (below).
     *
     * The handover certificate for Unit 101 is evidence about Unit 101. Filed only against
     * the fit-out, it was reachable from exactly one screen — the fit-out's own Documents
     * tab — and invisible on the unit and the project, which is where anyone looking for it
     * a year later would go. Client asked for it on both (2026-09-01).
     *
     * Derived here rather than trusted from the caller: the interior project already knows
     * its anchor, and a caller-supplied unitId could file the certificate against the wrong
     * unit.
     */
    if (interiorProjectId) {
      const ip = await this.prisma.interiorProject.findUnique({
        where: { id: interiorProjectId },
        select: {
          unitId: true,
          buildingId: true,
          building: { select: { projectId: true } },
          unit: { select: { building: { select: { projectId: true } } } },
        },
      });
      if (!ip) throw new NotFoundException('Interior project not found');
      // An invoice or PO file stays off the unit and building — see the blocks above.
      if (!isInvoice && !isPoFile) {
        unitId = ip.unitId ?? unitId;
        // A fit-out anchored to the BUILDING has no unit to inherit, so without this its
        // paperwork carried no anchor below the project and the building's own Documents
        // card could not show it. Only taken from a building-level fit-out: a unit's
        // certificate belongs to the unit, and copying it up would bury the building's card
        // under every unit's file.
        buildingId = ip.buildingId ?? buildingId;
      }
      projectId = ip.building?.projectId ?? ip.unit?.building?.projectId ?? projectId;
    }

    /**
     * A document filed against a LEAD is also filed against that lead's project.
     *
     * It is deliberately NOT copied onto the lead's unit, which is the one place this
     * differs from the sale rule directly below. A sale is a commitment about one unit; a
     * lead is an enquiry, a unit can carry many of them, and most never convert. Pushing
     * every prospect's brochure and ID proof onto the unit would bury the unit's actual
     * file — the deed, the possession certificate — under paperwork for deals that never
     * happened. The unit starts collecting documents when the lead converts and the SALE
     * begins filing them.
     */
    if (metadata.leadId) {
      const lead = await this.prisma.lead.findUnique({
        where: { id: metadata.leadId },
        select: { projectId: true },
      });
      if (!lead) throw new NotFoundException('Lead not found');
      projectId = lead.projectId ?? projectId;
    }

    /**
     * A document filed against a UNIT is also filed against that unit's project.
     *
     * Without this a unit upload landed with `projectId: null` — visible on the unit and
     * nowhere else, so the project's Documents tab, which is where anyone searching the
     * whole project looks, could not see it. Every other anchor here already resolves its
     * project; the unit was the one that did not.
     */
    if (unitId && !projectId) {
      const unit = await this.prisma.unit.findUnique({
        where: { id: unitId },
        select: { deletedAt: true, building: { select: { projectId: true } } },
      });
      if (!unit || unit.deletedAt) throw new NotFoundException('Unit not found');
      projectId = unit.building?.projectId ?? projectId;
    }

    /**
     * A document filed against a BUILDING is also filed against that building's project,
     * so it is reachable from the project's Documents tab as well — the same one-file,
     * two-audiences rule the sale and interior anchors follow above.
     *
     * Deliberately NOT pushed down to the building's units: "attached to this building" is
     * what the card says, and copying a whole-building lease onto forty units would make
     * every unit's file unreadable.
     */
    if (buildingId && !projectId) {
      const building = await this.prisma.building.findUnique({
        where: { id: buildingId },
        select: { projectId: true, deletedAt: true },
      });
      if (!building || building.deletedAt) throw new NotFoundException('Building not found');
      projectId = building.projectId;
    }

    if (metadata.saleId) {
      const sale = await this.prisma.sale.findUnique({
        where: { id: metadata.saleId },
        select: { id: true, projectId: true, unitId: true, buildingId: true, deletedAt: true },
      });
      if (!sale || sale.deletedAt) throw new NotFoundException('Sale not found');
      unitId = sale.unitId ?? unitId;
      // Sale is Unit/Building polymorphic. A building-level deal's Deed is evidence about
      // the building for exactly the reason a unit-level one is evidence about the unit.
      buildingId = sale.buildingId ?? buildingId;
      projectId = sale.projectId ?? projectId;
    }

    // Custom display name (optional). Preserve the original file extension so
    // View/Download keep the right type even when the user renames it.
    const customName = metadata.displayName?.trim();
    const dot = file.originalname.lastIndexOf('.');
    const ext = dot > 0 ? file.originalname.slice(dot) : '';
    const fileName = customName
      ? (ext && !customName.toLowerCase().endsWith(ext.toLowerCase()) ? customName + ext : customName)
      : file.originalname;
    let projectName: string | undefined;
    if (projectId) {
      const project = await this.prisma.project.findUnique({
        where: { id: projectId },
        select: { name: true },
      });
      projectName = project?.name;
    }

    // Throws 415 for a type off the allowlist (upload-policy.ts) before anything is written.
    const { storagePath, publicUrl, contentType } = await this.storage.upload(
      file.buffer,
      file.mimetype,
      file.originalname,
      {
        projectId,
        projectName,
        category,
      },
    );

    const created = await this.prisma.document.create({
      data: {
        projectId: projectId || null,
        unitId: unitId || null,
        buildingId: buildingId || null,
        saleId: metadata.saleId || null,
        leadId: metadata.leadId || null,
        interiorProjectId: interiorProjectId || null,
        interiorInvoiceId: metadata.interiorInvoiceId || null,
        interiorPurchaseOrderId: metadata.interiorPurchaseOrderId || null,
        fileName,
        fileUrl: publicUrl,
        fileSize: file.size,
        // The type derived from the extension, not the browser's claim — see upload-policy.ts.
        mimeType: contentType,
        category,
        uploadedById: userId,
        storagePath,
        expiresAt,
      },
      include: { uploadedBy: { select: { id: true, name: true, avatarUrl: true } } },
    });
    return this.decorate(created);
  }

  /**
   * Rename and/or set-or-clear the expiry. Previously `rename`, taking a bare string.
   *
   * `expiresAt` is tri-state and read on KEY PRESENCE, not falsiness: absent leaves the
   * stored date alone, `null` clears it, a string sets it. Conflating "not sent" with
   * "clear it" would silently wipe a permit's expiry every time somebody renamed a file.
   */
  async update(id: string, dto: UpdateDocumentDto, viewerPermissions?: string[]) {
    await this.findLive(id, viewerPermissions);

    const data: { fileName?: string; expiresAt?: Date | null } = {};

    if (dto.fileName !== undefined) {
      const trimmed = dto.fileName.trim();
      if (!trimmed) throw new BadRequestException('fileName is required');
      data.fileName = trimmed;
    }
    if ('expiresAt' in dto) {
      data.expiresAt = this.parseExpiry(dto.expiresAt);
    }

    const updated = await this.prisma.document.update({
      where: { id },
      data,
      include: { uploadedBy: { select: { id: true, name: true, avatarUrl: true } } },
    });
    return this.decorate(updated);
  }

  /**
   * Replace the bytes behind a document, ARCHIVING the outgoing file rather than destroying
   * it.
   *
   * This used to `storage.delete(doc.storagePath)` on the old object while nothing in the
   * API had ever written a `DocumentVersion` row — so the "archive of prior versions" the
   * schema promises (and its own comment claims this method maintains) was permanently
   * empty, and clicking Replace silently and irreversibly destroyed the previous file.
   *
   * The model is kept and implemented rather than dropped, for the same reason the delete
   * went soft: the superseded file is frequently the one that matters. The countersigned
   * copy replaces the draft, the revised drawing replaces the one the sub actually built
   * from, the corrected invoice replaces the one that was paid. A vault that can only ever
   * show you the newest scan of a document cannot answer "what did we have on file in
   * March", which is precisely the question a dispute asks. Dropping the model would also
   * have meant a destructive migration to delete a table whose absence is the bug.
   *
   * Retaining the object is what makes this correct rather than merely wasteful — and the
   * bytes it retains are covered by the same retention policy as everything else, see
   * DocumentRetentionService (a purged version reads as `available: false`, never as a
   * link).
   */
  async replaceFile(
    id: string,
    file: Express.Multer.File,
    newFileName?: string,
    viewerPermissions?: string[],
  ) {
    const doc = await this.findLive(id, viewerPermissions);

    // Upload new file; keep original project folder structure from storagePath if possible
    const projectId = doc.projectId ?? undefined;
    const { storagePath, publicUrl, contentType } = await this.storage.upload(
      file.buffer,
      file.mimetype,
      file.originalname,
      { projectId },
    );

    const fileName = newFileName?.trim() || doc.fileName;

    try {
      // Archive row and version bump in one transaction: a Document claiming to be at v3
      // with no v2 archived is a worse state than either half of the change failing.
      const updated = await this.prisma.$transaction(async (tx) => {
        // `uploadedAt` on the archived version means "when these bytes went live", which is
        // NOT doc.updatedAt — a rename touches that. The previous archive's `archivedAt` is
        // the exact moment the outgoing version took over; for v1 it is the document's own
        // creation.
        const previous = await tx.documentVersion.findFirst({
          where: { documentId: id },
          orderBy: { versionNumber: 'desc' },
          select: { archivedAt: true },
        });

        await tx.documentVersion.create({
          data: {
            documentId: id,
            versionNumber: doc.versionNumber,
            fileName: doc.fileName,
            fileUrl: doc.fileUrl,
            storagePath: doc.storagePath,
            fileSize: doc.fileSize,
            mimeType: doc.mimeType,
            externalUrl: doc.externalUrl,
            // Who filed THAT version, which is not necessarily who is replacing it now.
            uploadedById: doc.uploadedById,
            uploadedAt: previous?.archivedAt ?? doc.createdAt,
          },
        });

        // `expiresAt` is deliberately untouched: replacing the FILE of a permit (a better
        // scan, a countersigned copy) does not change when that permit lapses. A renewal is
        // a new expiry, set explicitly through update().
        return tx.document.update({
          where: { id },
          data: {
            fileName,
            fileUrl: publicUrl,
            storagePath,
            fileSize: file.size,
            mimeType: contentType,
            versionNumber: doc.versionNumber + 1,
          },
          include: { uploadedBy: { select: { id: true, name: true, avatarUrl: true } } },
        });
      });
      return this.decorate(updated);
    } catch (err: any) {
      // Two replaces racing both read the same versionNumber; the unique
      // (documentId, versionNumber) index rejects the loser. Surface that as a retryable
      // conflict rather than an opaque 500 — the transaction means nothing was written.
      if (err?.code === 'P2002') {
        throw new ConflictException('This document was replaced by someone else — reload and try again');
      }
      throw err;
    }
  }

  /**
   * The archive, newest first. Without a read path the version rows would be an internal
   * detail, and "we kept it" is only true if somebody can get it back.
   *
   * `available` is the load-bearing field: a version whose object the retention purge has
   * removed keeps its row (file name, size, who filed it, when it was superseded) but
   * reports no URL at all. Handing back the stored `fileUrl` there would be a link into a
   * private bucket with nothing behind it — a 403 dressed as a download.
   */
  async listVersions(id: string, viewerPermissions?: string[]) {
    await this.findLive(id, viewerPermissions);

    const versions = await this.prisma.documentVersion.findMany({
      where: { documentId: id },
      orderBy: { versionNumber: 'desc' },
      include: { uploadedBy: { select: { id: true, name: true, avatarUrl: true } } },
    });

    return Promise.all(
      versions.map(async (version) => {
        let fileUrl: string | null = null;
        if (version.storagePath) {
          try {
            fileUrl = await this.storage.signedUrl(version.storagePath, 3600, { downloadName: version.fileName });
          } catch {
            // Signing failed (object gone from the bucket by some other route) — report it
            // as unavailable rather than as a URL that will not resolve.
          }
        }
        return { ...version, fileUrl, available: fileUrl !== null };
      }),
    );
  }

  /**
   * SOFT delete — set `deletedAt`, keep the row and keep the bytes.
   *
   * This was a `prisma.document.delete()`, which is what the rest of the app moved away
   * from in a5a08b4 (Building / Unit / Lease / Sale) for exactly the reason that applies
   * here. Documents are evidence, not content: `DocCategory` includes LOI, DEED,
   * BOOKING_AGREEMENT, CONTRACT, NOC and POSSESSION_CERTIFICATE, and the sale-stage gates
   * COUNT those rows. A hard delete therefore un-gated a transition that was previously
   * satisfied, with nothing left to say a document had ever been filed. The row is also
   * pointed at by LeaseTenantAssignment.documentId (`onDelete: SetNull`) — the signed
   * agreement behind a tenancy transfer would have quietly become null — and it cascades
   * DocumentVersion away.
   *
   * A deleted row is invisible to every read here (see LIVE), to the sale-stage gate and
   * to the expiry cron, both of which already filter `deletedAt: null`: a deleted LOI does
   * not satisfy a gate, and a deleted permit raises no renewal alert. Nothing in the API
   * hands the file back either — `getDownloadUrl` 404s on it.
   *
   * THE STORED OBJECT IS DELIBERATELY LEFT IN THE BUCKET AT DELETE TIME. The row still
   * points at it, and a DEED whose row survives while its bytes are gone is worse than no
   * row at all: it reads as proof and isn't.
   *
   * The retention window that decision deferred now exists: DocumentRetentionService purges
   * the objects behind purge-eligible categories 90 days later, leaving the row as a
   * tombstone with `storagePath: null`. The twelve evidentiary categories are never purged
   * at all. Read that file for the split and the reasoning — the point here is only that
   * this method never removes bytes itself, so a delete stays reversible for the whole
   * grace period.
   *
   * One cost survives and has no fix at this layer: a signed URL issued before the delete
   * stays valid for the remainder of its 1-hour TTL. Minting a NEW one is blocked
   * (`getDownloadUrl` 404s), which is the part that is actually enforceable without
   * per-object key rotation.
   */
  async delete(id: string, viewerPermissions?: string[]) {
    await this.findLive(id, viewerPermissions);

    return this.prisma.document.update({
      where: { id },
      data: { deletedAt: new Date() },
    });
  }

  async getDownloadUrl(id: string, viewerPermissions?: string[]): Promise<{ url: string; fileName: string }> {
    // Live-only: the bytes outlive the delete, so this is the one read that would still
    // hand out a deleted DEED if it resolved by bare id.
    const doc = await this.findLive(id, viewerPermissions);

    const storagePath = (doc as any).storagePath as string | null;
    if (storagePath) {
      const url = await this.storage.signedUrl(storagePath, 3600, { downloadName: doc.fileName });
      return { url, fileName: doc.fileName };
    }
    return { url: doc.fileUrl, fileName: doc.fileName };
  }
}
