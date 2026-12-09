import {
  Controller, Get, Post, Put, Patch, Delete, Param, Body, Query, UseGuards, UseInterceptors,
  UploadedFile, BadRequestException, StreamableFile, Header,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { memoryStorage } from 'multer';
import { ApiTags, ApiBearerAuth, ApiOperation, ApiConsumes } from '@nestjs/swagger';
import { SalesService } from './sales.service';
import { SalesForecastService } from './sales-forecast.service';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { ProjectAccessGuard } from '../../common/access/project-access.guard';
import { PermissionsGuard } from '../../common/guards/permissions.guard';
import { AuditInterceptor } from '../../common/interceptors/audit.interceptor';
import { RequirePermissions, CurrentUser } from '../../common/decorators/index';
import { CreateSaleDto } from './dto/create-sale.dto';
import { CreateDealSaleDto } from './dto/create-deal-sale.dto';
import { UpdateSaleDto } from './dto/update-sale.dto';
import { BackfillSaleDto } from './dto/backfill-sale.dto';
import { SettleSaleCancellationDto } from './dto/sale-cancellation.dto';
import { TransferSaleUnitDto } from './dto/transfer-sale-unit.dto';
import { AddSalePaymentDto, ApplyPaymentTemplateDto, LogSalePaymentDto, SeedEqualPaymentsDto, UpdateSalePaymentDto } from './dto/sale-payment.dto';
import { UpdateDealEventDto } from '../../common/dto/deal-event.dto';
import { DealEventService } from '../../common/utils/deal-event.service';
import { SaleImportCommitDto } from './dto/sale-import-commit.dto';
import { UserRole } from '@prisma/client';
import { SalePaymentsService } from './sale-payments.service';
import { SaleUnitTransferService } from './sale-unit-transfer.service';
import { SaleImportService, normalizeSaleOverrides } from './sale-import.service';
import { RequestHistoricalDeletionDto } from '../../common/dto/historical-deletion.dto';
import { ProjectAccessService, ScopedUser } from '../../common/access/project-access.service';

@ApiTags('Sales')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, PermissionsGuard, ProjectAccessGuard)
@UseInterceptors(AuditInterceptor)
@Controller('sales')
export class SalesController {
  constructor(
    private service: SalesService,
    private forecast: SalesForecastService,
    private salePayments: SalePaymentsService,
    private unitTransfers: SaleUnitTransferService,
    private importService: SaleImportService,
    private access: ProjectAccessService,
    private dealEvents: DealEventService,
  ) {}

  /** GET /api/sales/forecast?projectId=:id — probability-weighted pipeline forecast */
  @Get('forecast')
  @RequirePermissions('sales:view')
  @ApiOperation({ summary: 'Probability-weighted pipeline forecast for a project' })
  // projectId is optional on these list/aggregate routes, and ProjectAccessGuard passes a
  // request that names no project — so without projectIdFilter an omitted projectId was a
  // portfolio-wide answer for every role, scoped or not.
  async getForecast(@Query('projectId') projectId: string, @CurrentUser() user: ScopedUser) {
    return this.forecast.forProject(await this.access.projectIdFilter(user, projectId));
  }

  @Get()
  @RequirePermissions('sales:view')
  @ApiOperation({ summary: 'List sales by project' })
  async findByProject(@Query('projectId') projectId: string, @CurrentUser() user: ScopedUser) {
    return this.service.findByProject(await this.access.projectIdFilter(user, projectId));
  }

  @Get('pipeline')
  @RequirePermissions('sales:view')
  @ApiOperation({ summary: 'Sales pipeline grouped by status with velocity metrics' })
  async getPipeline(@Query('projectId') projectId: string, @CurrentUser() user: ScopedUser) {
    return this.service.getPipeline(await this.access.projectIdFilter(user, projectId));
  }

  /** GET /api/sales/receivables?weeks=4 — upcoming + overdue installments (cashflow inflows). */
  @Get('receivables')
  @RequirePermissions('financial:view')
  @ApiOperation({ summary: 'Upcoming + overdue sale-payment receivables (Finance widget / cashflow inflows)' })
  async receivables(@CurrentUser() user: ScopedUser, @Query('weeks') weeks?: string) {
    return this.salePayments.receivables(weeks ? Number(weeks) : 4, await this.access.projectIdFilter(user));
  }

  // Above ":id" — Nest matches in declaration order and would read "deal" as a sale id.
  @Get('deal')
  @RequirePermissions('sales:view')
  @ApiOperation({ summary: 'The sales of one multi-unit deal, with its total price and how many have closed' })
  async findDeal(@Query('projectId') projectId: string, @Query('ref') ref: string, @CurrentUser() user: ScopedUser) {
    return this.service.findDeal(await this.access.projectIdFilter(user, projectId), ref);
  }

  @Post('deal')
  @RequirePermissions('sales:edit')
  @ApiOperation({
    summary: 'Sell several units together as one deal',
    description:
      'Writes one sale per unit, linked by a shared reference, with the price either given '
      + 'per unit or apportioned from a deal total. Creation only — each sale is then CLOSED '
      + 'individually, because the document and discount checks are per unit.',
  })
  createDealSales(@Body() body: CreateDealSaleDto, @CurrentUser('sub') userId: string) {
    return this.service.createDealSales(body as any, userId);
  }

  @Get(':id')
  @RequirePermissions('sales:view')
  @ApiOperation({ summary: 'Get sale by ID' })
  findById(@Param('id') id: string) { return this.service.findById(id); }

  @Post()
  @RequirePermissions('sales:edit')
  @ApiOperation({ summary: 'Create sale (validates unit belongs to project)' })
  // The user id is threaded through so a sale created already-CLOSED stamps its
  // occupancy event with who did it, exactly as closing one through update() does.
  async create(@Body() body: CreateSaleDto, @CurrentUser('sub') userId: string) {
    const { closeWithoutPaperwork, payments, ...saleFields } = body;
    if (payments?.length) {
      // Checked before the write so a schedule over the price leaves no sale behind.
      this.salePayments.assertScheduleFitsPrice(payments, saleFields.salePrice);
    }
    const sale = await this.service.create(saleFields as any, userId, { skipClosedPaperwork: closeWithoutPaperwork });
    if (payments?.length) await this.salePayments.seedCustomInstallments(sale.id, payments, userId);
    return sale;
  }

  /**
   * POST /api/sales/backfill — a sale that already closed, entered by hand (R4). The
   * sale-side counterpart of POST /leases/backfill (H2) — same permission, same "this
   * already happened" framing, no discount/document gates because those govern a deal
   * that is about to happen, not one being typed in from records.
   */
  @Post('backfill')
  @RequirePermissions('unit:history:backfill')
  @ApiOperation({ summary: 'Enter a sale that has already closed (historical backfill)' })
  backfillSale(@Body() body: BackfillSaleDto, @CurrentUser('sub') userId: string) {
    return this.service.backfillSale(body, userId);
  }

  // ─────── Bulk sale history import (R5) ───────
  // Same template/preview/commit shape as the rent-history importer (R1/R2) — see
  // docs/client-discovery/HISTORICAL_DATA_SHEET_IMPORT_SPEC.md.

  @Get('backfill/template')
  @RequirePermissions('unit:history:backfill')
  @Header('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
  @Header('Content-Disposition', 'attachment; filename="sale-history-import-template.xlsx"')
  @ApiOperation({ summary: 'Download the sale-history import template (Sales / Commission Installments)' })
  async downloadImportTemplate(): Promise<StreamableFile> {
    const buffer = await this.importService.buildTemplate();
    return new StreamableFile(buffer);
  }

  @Post('backfill/import/preview')
  @RequirePermissions('unit:history:backfill')
  @ApiConsumes('multipart/form-data')
  @ApiOperation({ summary: 'Parse and validate an uploaded sale-history file — no writes' })
  @UseInterceptors(FileInterceptor('file', { storage: memoryStorage(), limits: { fileSize: 10 * 1024 * 1024 } }))
  async previewImport(
    @UploadedFile() file: Express.Multer.File,
    @Body('projectId') projectId: string,
    // Per-row corrections typed into the review UI (R11). Multipart bodies are strings, so
    // this arrives as JSON text; it is re-validated field by field before being applied.
    @Body('overrides') overridesJson?: string,
  ) {
    if (!file) throw new BadRequestException('No file was received');
    if (!projectId) throw new BadRequestException('projectId is required');
    let parsed: unknown = null;
    if (overridesJson) {
      try {
        parsed = JSON.parse(overridesJson);
      } catch {
        throw new BadRequestException('overrides must be valid JSON');
      }
    }
    return this.importService.previewImport(file.buffer, projectId, normalizeSaleOverrides(parsed));
  }

  @Post('backfill/import/commit')
  @RequirePermissions('unit:history:backfill')
  @ApiOperation({ summary: 'Commit previously-previewed sale-history rows — one backfillSale() per row' })
  commitImport(@Body() body: SaleImportCommitDto, @CurrentUser('sub') userId: string) {
    return this.importService.commitImport(body.rows as Parameters<SaleImportService['commitImport']>[0], userId);
  }

  @Put(':id')
  @RequirePermissions('sales:edit')
  @ApiOperation({
    summary:
      'Update sale (atomically updates unit status on CLOSED; on CANCELLED also records ' +
      'the refund/penalty ledger and voids the unpaid schedule)',
  })
  update(
    @Param('id') id: string,
    @Body() body: UpdateSaleDto,
    @CurrentUser('sub') userId?: string,
  ) {
    // The cancellation fields are split out here rather than passed through: none of them
    // is a column on Sale, so leaving them in the body would hand Prisma unknown fields.
    // They are on the DTO because ValidationPipe runs forbidNonWhitelisted — an undeclared
    // field 400s the entire cancellation, which is why the modal stopped sending them.
    const {
      cancellationDisposition,
      refundAmount,
      penaltyAmount,
      refundPaidAt,
      refundReference,
      cancellationNote,
      closeWithoutPaperwork,
      ...saleFields
    } = body;
    return this.service.update(id, saleFields as any, userId, {
      disposition: cancellationDisposition,
      refundAmount,
      penaltyAmount,
      refundPaidAt,
      refundReference,
      note: cancellationNote,
    }, { skipClosedPaperwork: closeWithoutPaperwork });
  }

  /** GET /api/sales/:id/cancellation — what became of the money on a cancelled sale. */
  @Get(':id/cancellation')
  @RequirePermissions('sales:view')
  @ApiOperation({ summary: 'Refund/penalty ledger for a cancelled sale (null if none)' })
  getCancellation(@Param('id') id: string) {
    return this.service.getCancellation(id);
  }

  /**
   * POST /api/sales/:id/cancellation/settle — Finance decides a DECIDE_LATER after the
   * fact, or stamps the reference once the refund has actually cleared. Gated on
   * payment:log (Finance / Accounting / AR-AP), not sales:edit: this is the money
   * decision the cancel dialog deliberately lets Sales defer.
   */
  @Post(':id/cancellation/settle')
  @RequirePermissions('payment:log')
  @ApiOperation({ summary: 'Settle a DECIDE_LATER cancellation, or record the refund payment' })
  settleCancellation(@Param('id') id: string, @Body() body: SettleSaleCancellationDto) {
    return this.service.settleCancellation(id, body);
  }

  @Delete(':id')
  @RequirePermissions('sales:edit')
  @ApiOperation({
    summary: 'Delete sale',
    description:
      'Live CLOSED sales require Founder/SuperAdmin role. A historical (backfilled) sale '
      + 'additionally needs approval — a `unit:history:delete` holder IS the approver, so '
      + 'they delete directly and it is recorded as self-approved; everyone else goes '
      + 'through POST /sales/:id/request-deletion.',
  })
  delete(
    @Param('id') id: string,
    @CurrentUser('sub') userId: string,
    @CurrentUser('role') userRole: UserRole,
    @CurrentUser('permissions') permissions: string[] = [],
  ) {
    return this.service.delete(id, userId, userRole, (permissions ?? []).includes('unit:history:delete'));
  }

  @Post(':id/request-deletion')
  @RequirePermissions('unit:history:backfill')
  @ApiOperation({
    summary: 'Ask a Founder to approve deleting a backfilled sale',
    description:
      'Only for historical records. A backfilled sale carries a deal (price, deposit, '
      + 'commission) somebody typed in from records the system never witnessed — deleting '
      + 'it destroys data nothing can regenerate, so it takes a second person. A live sale '
      + 'needs no request.',
  })
  requestHistoricalDeletion(
    @Param('id') id: string,
    @Body() body: RequestHistoricalDeletionDto,
    @CurrentUser('sub') userId: string,
  ) {
    return this.service.requestHistoricalDeletion(id, body.reason, userId);
  }

  // ─────── Unit swap mid-contract (S3) ───────

  /**
   * POST /api/sales/:id/transfer-unit — the buyer switched units after signing.
   *
   * The whole deal carries: buyer, documents and broker untouched, the installment
   * schedule rebased onto the new price, the discount approval carried only if the
   * concession did not grow. Gated on sales:edit, the same permission that moves a
   * sale's stage — this is a sales-desk act, not a Finance one, and the money decisions
   * it surfaces (flagged installments) are handed to Finance rather than made here.
   */
  @Post(':id/transfer-unit')
  @RequirePermissions('sales:edit')
  @ApiOperation({
    summary:
      'Transfer a live sale to a different unit (carries payments, broker and — ' +
      'conditionally — the discount approval; releases the old unit)',
  })
  transferUnit(
    @Param('id') id: string,
    @Body() body: TransferSaleUnitDto,
    @CurrentUser('sub') userId?: string,
  ) {
    return this.unitTransfers.transferUnit(id, body, userId);
  }

  /** GET /api/sales/:id/unit-transfers — every unit this sale has moved between. */
  @Get(':id/unit-transfers')
  @RequirePermissions('sales:view')
  @ApiOperation({ summary: 'Unit-transfer history for a sale, oldest first' })
  listUnitTransfers(@Param('id') id: string) {
    return this.unitTransfers.findBySale(id);
  }

  @Post(':id/approve-discount')
  @RequirePermissions('sales:approve-discount')
  @ApiOperation({ summary: 'Founder/Co-Founder sign-off on an over-threshold discount' })
  approveDiscount(@Param('id') id: string, @CurrentUser('sub') userId: string) {
    return this.service.approveDiscount(id, userId);
  }

  // ─────── Sale Payment Schedule (installments) ───────

  @Get(':saleId/payments')
  @RequirePermissions('sales:view')
  @ApiOperation({ summary: 'Installment schedule for a sale' })
  listPayments(@Param('saleId') saleId: string) {
    return this.salePayments.listForSale(saleId);
  }

  @Post(':saleId/payments')
  @RequirePermissions('sales:edit')
  @ApiOperation({ summary: 'Add an installment (fixed-date or milestone-triggered)' })
  addPayment(
    @Param('saleId') saleId: string,
    @Body() body: AddSalePaymentDto,
  ) {
    return this.salePayments.addPayment(saleId, body);
  }

  @Post(':saleId/payments/from-template')
  @RequirePermissions('sales:edit')
  @ApiOperation({ summary: 'Seed a schedule from a standard template (e.g. 10-40-50)' })
  applyTemplate(
    @Param('saleId') saleId: string,
    @Body() body: ApplyPaymentTemplateDto,
  ) {
    return this.salePayments.applyTemplate(saleId, body.template);
  }

  @Post(':saleId/payments/equal')
  @RequirePermissions('sales:edit')
  @ApiOperation({ summary: 'Split the sale price into N equal, undated installments' })
  seedEqual(@Param('saleId') saleId: string, @Body() body: SeedEqualPaymentsDto) {
    return this.salePayments.seedEqualInstallments(saleId, body.count);
  }

  @Delete(':saleId/payments')
  @RequirePermissions('sales:edit')
  @ApiOperation({ summary: 'Clear the whole installment schedule (refused if any money is logged)' })
  clearPayments(@Param('saleId') saleId: string) {
    return this.salePayments.clearSchedule(saleId);
  }

  // ':paymentId', not ':id' — this controller maps a bare ':id' to a SALE, so an
  // installment id resolved to nothing and ProjectAccessGuard checked no project.
  @Patch('payments/:paymentId')
  @RequirePermissions('sales:edit')
  @ApiOperation({ summary: 'Edit an installment' })
  updatePayment(
    @Param('paymentId') id: string,
    @Body() body: UpdateSalePaymentDto,
  ) {
    return this.salePayments.updatePayment(id, body);
  }

  @Post('payments/:paymentId/log')
  @RequirePermissions('payment:log')
  @ApiOperation({ summary: 'Log a (partial) payment against an installment' })
  logPayment(
    @Param('paymentId') id: string,
    @Body() body: LogSalePaymentDto,
    @CurrentUser('sub') userId?: string,
  ) {
    return this.salePayments.logPayment(id, body, userId);
  }

  // Three segments, so it can't collide with DELETE payments/:paymentId.
  @Delete('payments/receipts/:receiptId')
  @RequirePermissions('payment:log')
  @ApiOperation({ summary: 'Take back a payment logged by mistake; the installment is recalculated' })
  removeReceipt(@Param('receiptId') receiptId: string) {
    return this.salePayments.removeReceipt(receiptId);
  }

  // ─────── Stage history (December plan, phase 3) ───────

  @Get(':id/events')
  @RequirePermissions('sales:view')
  @ApiOperation({ summary: 'Dated stage history of a sale: LOI signed, under contract, closed, cancelled' })
  listEvents(@Param('id') id: string) {
    return this.dealEvents.listForSale(id);
  }

  @Patch('events/:eventId')
  @RequirePermissions('sales:edit')
  @ApiOperation({ summary: "Correct a stage's date or note; the sale's matching date follows" })
  updateEvent(@Param('eventId') eventId: string, @Body() body: UpdateDealEventDto) {
    return this.dealEvents.updateEvent(eventId, body, 'sale');
  }

  @Delete('payments/:paymentId')
  @RequirePermissions('sales:edit')
  @ApiOperation({ summary: 'Remove an installment' })
  removePayment(@Param('paymentId') id: string) {
    return this.salePayments.removePayment(id);
  }
}
