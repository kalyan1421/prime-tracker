import {
  BadRequestException, Controller, Get, Post, Put, Delete, Param, Body, Query, HttpCode, UploadedFile, UseGuards, UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { memoryStorage } from 'multer';
import { ApiTags, ApiBearerAuth, ApiOperation } from '@nestjs/swagger';
import { CampaignsService } from './campaigns.service';
import { CampaignDaysService } from './campaign-days.service';
import { CampaignFunnelService } from './campaign-funnel.service';
import { CampaignBudgetsService } from './campaign-budgets.service';
import { CampaignSplitsService } from './campaign-splits.service';
import { CampaignFeesService } from './campaign-fees.service';
import { CampaignImportService, ImportOptions } from './campaign-import.service';
import { CreateCampaignDto, UpdateCampaignDto, RecordSpendDto } from './dto/campaign.dto';
import { SaveBudgetsDto, SaveCampaignDaysDto, SaveCampaignMonthDto, SaveSplitDto } from './dto/campaign-day.dto';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { PermissionsGuard } from '../../common/guards/permissions.guard';
import { AuditInterceptor } from '../../common/interceptors/audit.interceptor';
import { RequirePermissions, CurrentUser } from '../../common/decorators/index';
import { CampaignChannel, CampaignStatus } from '@prisma/client';

@ApiTags('Campaigns')
@ApiBearerAuth()
// No ProjectAccessGuard: campaigns are portfolio-level (see CampaignsService). Everyone with
// campaign:view sees every campaign and anyone with campaign:edit manages any of them, so a
// project-membership check here only hid campaigns — it never protected project data. The
// one route that returns project data, GET :id/leads, scopes the leads itself.
@UseGuards(JwtAuthGuard, PermissionsGuard)
@UseInterceptors(AuditInterceptor)
@Controller('campaigns')
export class CampaignsController {
  constructor(
    private service: CampaignsService,
    private days: CampaignDaysService,
    private funnelService: CampaignFunnelService,
    private budgets: CampaignBudgetsService,
    private splits: CampaignSplitsService,
    private fees: CampaignFeesService,
    private imports: CampaignImportService,
  ) {}

  // ---- List + read ----

  @Get()
  @RequirePermissions('campaign:view')
  @ApiOperation({ summary: 'List campaigns (filter by project / status / channel)' })
  async findAll(
    @Query('projectId') projectId?: string,
    @Query('status') status?: CampaignStatus,
    @Query('channel') channel?: CampaignChannel,
  ) {
    const list = await this.service.findAll({ projectId, status, channel });
    // The lifetime cap lives in marketing_budgets (phase 2); the edit form reads it here.
    const caps = await this.budgets.campaignCaps(list.map((c) => c.id));
    return list.map((c) => ({ ...c, lifetimeCap: caps.get(c.id) ?? null }));
  }

  @Get('performance')
  @RequirePermissions('campaign:view')
  @ApiOperation({ summary: 'Campaign performance: leads + revenue + spend + CPL + CPA + ROI' })
  async performance(
    @Query('projectId') projectId?: string,
    @Query('from') from?: string,
    @Query('to') to?: string,
  ) {
    const rows = await this.service.performance({ projectId, from, to });
    // This month's budget pacing and the lifetime cap beside each campaign (R8).
    const status = await this.budgets.campaignStatus(rows.map((r) => r.campaignId));
    return rows.map((r) => ({ ...r, budget: status.get(r.campaignId) ?? { monthly: null, lifetime: null } }));
  }

  @Get('spend-trend')
  @RequirePermissions('campaign:view')
  @ApiOperation({ summary: 'Monthly spend trend grouped by channel (default last 6 months)' })
  spendTrend(
    @Query('projectId') projectId?: string,
    @Query('monthsBack') monthsBack?: string,
  ) {
    return this.service.spendTrend({
      projectId,
      monthsBack: monthsBack ? parseInt(monthsBack, 10) : undefined,
    });
  }

  @Get('spend-by-campaign')
  @RequirePermissions('campaign:view')
  @ApiOperation({ summary: 'Total spend per campaign (all campaigns, including $0 spend)' })
  spendByCampaign(
    @Query('projectId') projectId?: string,
    @Query('from') from?: string,
    @Query('to') to?: string,
  ) {
    return this.service.spendByCampaign({ projectId, from, to });
  }

  // ---- Daily numbers and the funnel (phase 1, 9 Dec 2026) ----
  // Static paths, so they sit above the ':id' routes.

  @Get('days')
  @RequirePermissions('campaign:view')
  @ApiOperation({ summary: 'Daily numbers per campaign for a range of US Central days (max 31)' })
  daysSheet(@Query('from') from: string, @Query('to') to: string) {
    return this.days.sheet(from, to);
  }

  @Put('days')
  @RequirePermissions('campaign:spend')
  @ApiOperation({ summary: 'Save daily numbers: one record per campaign per day, updated in place' })
  async saveDays(@Body() body: SaveCampaignDaysDto, @CurrentUser('sub') userId: string) {
    const result = await this.days.save(body.rows, userId);
    // Budget alerts follow the new spend; a failure there never fails the save.
    void this.budgets.checkAlerts();
    return result;
  }

  // ---- CSV import (phase 2, PRD R12) ----

  @Post('import/preview')
  @HttpCode(200)
  @RequirePermissions('campaign:spend')
  @UseInterceptors(FileInterceptor('file', { storage: memoryStorage(), limits: { fileSize: 3 * 1024 * 1024 } }))
  @ApiOperation({ summary: 'Dry run: read a Meta, Google Ads or template CSV and show what importing it would change' })
  importPreview(@UploadedFile() file: Express.Multer.File, @Body('options') options?: string) {
    return this.imports.plan(fileText(file), importOptions(options));
  }

  @Post('import')
  @RequirePermissions('campaign:spend')
  @UseInterceptors(FileInterceptor('file', { storage: memoryStorage(), limits: { fileSize: 3 * 1024 * 1024 } }))
  @ApiOperation({ summary: 'Import a CSV of daily numbers; days already saved are updated only where the file differs' })
  async importCommit(@UploadedFile() file: Express.Multer.File, @CurrentUser('sub') userId: string, @Body('options') options?: string) {
    const result = await this.imports.commit(file?.originalname ?? 'import.csv', fileText(file), importOptions(options), userId);
    if (result.batchId) void this.budgets.checkAlerts();
    return result;
  }

  @Get('import/batches')
  @RequirePermissions('campaign:view')
  @ApiOperation({ summary: 'Recent CSV imports, newest first' })
  importBatches() {
    return this.imports.batches();
  }

  @Post('import/batches/:batchId/undo')
  @RequirePermissions('campaign:spend')
  @ApiOperation({ summary: 'Undo one import; days edited since are left alone' })
  undoImport(@Param('batchId') batchId: string, @CurrentUser('sub') userId: string) {
    return this.imports.undo(batchId, userId);
  }

  // ---- Budgets, splits and places (phase 2, PRD R8, R9) ----

  @Get('budgets')
  @RequirePermissions('campaign:view')
  @ApiOperation({ summary: 'Monthly budgets and lifetime caps for every place and campaign, with spend and pacing' })
  budgetSheet(@Query('month') month?: string) {
    return this.budgets.sheet(month);
  }

  @Put('budgets')
  @RequirePermissions('campaign:spend')
  @ApiOperation({ summary: 'Set or remove monthly budgets and lifetime caps' })
  saveBudgets(@Body() body: SaveBudgetsDto, @CurrentUser('sub') userId: string) {
    return this.budgets.save(body.month, body.rows, userId);
  }

  @Get('places')
  @RequirePermissions('campaign:view')
  @ApiOperation({ summary: 'Projects with their buildings and units, for split and pin pickers' })
  places() {
    return this.splits.places();
  }

  @Get('funnel')
  @RequirePermissions('campaign:view')
  @ApiOperation({ summary: 'Spend, leads, won, site visits and deals for a range, totalled or grouped' })
  funnel(
    @Query('from') from?: string,
    @Query('to') to?: string,
    @Query('groupBy') groupBy?: string,
    @Query('campaignId') campaignId?: string,
    @Query('projectId') projectId?: string,
    @Query('buildingId') buildingId?: string,
    @Query('compare') compare?: string,
    @CurrentUser('sub') userId?: string,
    @CurrentUser('role') role?: string,
    @CurrentUser('roles') roles?: string[],
  ) {
    const viewer = userId && role ? { userId, role, roles } : undefined;
    return this.funnelService.funnel({ from, to, groupBy, campaignId, projectId, buildingId, compare: compare === 'true', viewer });
  }

  @Get(':id')
  @RequirePermissions('campaign:view')
  @ApiOperation({ summary: 'Get a single campaign with spend ledger' })
  async findOne(@Param('id') id: string) {
    const campaign = await this.service.findById(id);
    const caps = await this.budgets.campaignCaps([id]);
    return { ...campaign, lifetimeCap: caps.get(id) ?? null };
  }

  @Get(':id/daily')
  @RequirePermissions('campaign:view')
  @ApiOperation({ summary: "A campaign's last N days (default 30, max 90), oldest first" })
  daily(@Param('id') id: string, @Query('days') days?: string) {
    const n = days ? parseInt(days, 10) : 30;
    return this.days.campaignDaily(id, Number.isFinite(n) ? n : 30);
  }

  @Get(':id/splits')
  @RequirePermissions('campaign:view')
  @ApiOperation({ summary: "How a campaign's spend is shared, one version per start date (newest first)" })
  listSplits(@Param('id') id: string) {
    return this.splits.list(id);
  }

  @Put(':id/splits')
  @RequirePermissions('campaign:spend')
  @ApiOperation({ summary: 'Save the split starting on a day (replaces a split starting that same day)' })
  async saveSplit(@Param('id') id: string, @Body() body: SaveSplitDto, @CurrentUser('sub') userId: string) {
    const result = await this.splits.save(id, body, userId);
    void this.budgets.checkAlerts();
    return result;
  }

  @Delete(':id/splits/:date')
  @RequirePermissions('campaign:spend')
  @ApiOperation({ summary: 'Remove the split starting on a day; the one before applies again' })
  removeSplit(@Param('id') id: string, @Param('date') date: string, @CurrentUser('sub') userId: string) {
    return this.splits.remove(id, date, userId);
  }

  @Get(':id/months')
  @RequirePermissions('campaign:view')
  @ApiOperation({ summary: 'Monthly fee, listing views, inquiries and tracker leads for the last 12 months' })
  months(@Param('id') id: string) {
    return this.fees.months(id);
  }

  @Put(':id/months/:month')
  @RequirePermissions('campaign:spend')
  @ApiOperation({ summary: 'Save listing views and inquiries for one month' })
  saveMonth(@Param('id') id: string, @Param('month') month: string, @Body() body: SaveCampaignMonthDto, @CurrentUser('sub') userId: string) {
    return this.fees.saveMonth(id, month, body, userId);
  }

  @Get(':id/leads')
  @RequirePermissions('campaign:view')
  @ApiOperation({ summary: 'Leads this campaign brought in, with the deal each became (scoped to the viewer\'s projects)' })
  leads(
    @Param('id') id: string,
    @CurrentUser('sub') userId: string,
    @CurrentUser('role') role: string,
    @CurrentUser('roles') roles?: string[],
  ) {
    return this.service.leads(id, { userId, role, roles });
  }

  // ---- Mutate ----

  @Post()
  @RequirePermissions('campaign:create')
  @ApiOperation({ summary: 'Create a new campaign' })
  async create(@Body() body: CreateCampaignDto, @CurrentUser('sub') userId: string) {
    const { lifetimeCap, plannedBudget, ...rest } = body;
    const campaign = await this.service.create({ ...rest, createdBy: userId });
    const cap = lifetimeCap !== undefined ? lifetimeCap : plannedBudget;
    if (cap != null) await this.budgets.setCampaignCap(campaign.id, cap, userId);
    const fees = rest.monthlyFee ? await this.fees.syncMonthlyFees(campaign.id, userId) : { added: 0, removed: 0 };
    return { ...campaign, lifetimeCap: cap ?? null, fees };
  }

  @Put(':id')
  @RequirePermissions('campaign:edit')
  @ApiOperation({ summary: 'Update a campaign' })
  async update(@Param('id') id: string, @Body() body: UpdateCampaignDto, @CurrentUser('sub') userId: string) {
    const { lifetimeCap, plannedBudget, ...rest } = body;
    const campaign = await this.service.update(id, rest);
    const cap = lifetimeCap !== undefined ? lifetimeCap : plannedBudget;
    if (cap !== undefined) await this.budgets.setCampaignCap(id, cap, userId);
    // The fee window depends on all of these ("Fee starts" falls back to the start date).
    const feeChanged = [rest.monthlyFee, rest.monthlyFeeFrom, rest.status, rest.startDate, rest.endDate].some((v) => v !== undefined);
    const fees = feeChanged ? await this.fees.syncMonthlyFees(id, userId) : { added: 0, removed: 0 };
    const caps = await this.budgets.campaignCaps([id]);
    return { ...campaign, lifetimeCap: caps.get(id) ?? null, fees };
  }

  @Delete(':id')
  @RequirePermissions('campaign:delete')
  @ApiOperation({ summary: 'Soft-delete a campaign (preserves attribution history)' })
  delete(@Param('id') id: string) {
    return this.service.delete(id);
  }

  // ---- Spend ledger ----

  @Get(':id/spend')
  @RequirePermissions('campaign:view')
  @ApiOperation({ summary: 'List spend entries for a campaign' })
  listSpend(@Param('id') id: string) {
    return this.service.listSpend(id);
  }

  @Delete(':id/days/:date')
  @RequirePermissions('campaign:spend')
  @ApiOperation({ summary: "Remove one day's numbers for a campaign" })
  removeDay(@Param('id') id: string, @Param('date') date: string, @CurrentUser('sub') userId: string) {
    return this.days.remove(id, date, userId);
  }

  @Post(':id/spend')
  @RequirePermissions('campaign:spend')
  @ApiOperation({ summary: 'Record a spend entry (manual or import)' })
  recordSpend(
    @Param('id') id: string,
    @Body() body: RecordSpendDto,
    @CurrentUser('sub') userId: string,
  ) {
    return this.service.recordSpend(id, { ...body, recordedBy: userId });
  }
}

function fileText(file: Express.Multer.File | undefined): string {
  if (!file) throw new BadRequestException('Choose a CSV file');
  const name = (file.originalname ?? '').toLowerCase();
  if (!/\.(csv|tsv|txt)$/.test(name)) throw new BadRequestException('Upload a .csv file (export it from Meta or Google Ads as CSV, not Excel)');
  const text = file.buffer.toString('utf8');
  // Excel's "Unicode text" export is UTF-16; read it rather than showing garbage.
  if (text.includes('\u0000')) return file.buffer.toString('utf16le');
  return text;
}

function importOptions(raw?: string): ImportOptions {
  if (!raw) return {};
  try {
    const o = JSON.parse(raw);
    if (!o || typeof o !== 'object') return {};
    const preset = ['meta', 'google', 'template', 'custom'].includes(o.preset) ? o.preset : null;
    const strMap = (v: unknown) => (v && typeof v === 'object' && !Array.isArray(v)
      ? Object.fromEntries(Object.entries(v as Record<string, unknown>).filter(([, x]) => x === null || typeof x === 'string'))
      : null);
    return { preset, mapping: strMap(o.mapping) as ImportOptions['mapping'], campaignMatches: strMap(o.campaignMatches) as ImportOptions['campaignMatches'] };
  } catch {
    throw new BadRequestException('Import options are not valid JSON');
  }
}
