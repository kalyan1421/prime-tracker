import {
  Controller, Get, Post, Put, Delete, Param, Body, Query, UseGuards, UseInterceptors,
} from '@nestjs/common';
import { ApiTags, ApiBearerAuth, ApiOperation } from '@nestjs/swagger';
import { CampaignsService } from './campaigns.service';
import { CampaignDaysService } from './campaign-days.service';
import { CampaignFunnelService } from './campaign-funnel.service';
import { CreateCampaignDto, UpdateCampaignDto, RecordSpendDto } from './dto/campaign.dto';
import { SaveCampaignDaysDto } from './dto/campaign-day.dto';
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
  ) {}

  // ---- List + read ----

  @Get()
  @RequirePermissions('campaign:view')
  @ApiOperation({ summary: 'List campaigns (filter by project / status / channel)' })
  findAll(
    @Query('projectId') projectId?: string,
    @Query('status') status?: CampaignStatus,
    @Query('channel') channel?: CampaignChannel,
  ) {
    return this.service.findAll({ projectId, status, channel });
  }

  @Get('performance')
  @RequirePermissions('campaign:view')
  @ApiOperation({ summary: 'Campaign performance: leads + revenue + spend + CPL + CPA + ROI' })
  performance(
    @Query('projectId') projectId?: string,
    @Query('from') from?: string,
    @Query('to') to?: string,
  ) {
    return this.service.performance({ projectId, from, to });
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
  saveDays(@Body() body: SaveCampaignDaysDto, @CurrentUser('sub') userId: string) {
    return this.days.save(body.rows, userId);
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
  ) {
    return this.funnelService.funnel({ from, to, groupBy, campaignId, projectId, buildingId, compare: compare === 'true' });
  }

  @Get(':id')
  @RequirePermissions('campaign:view')
  @ApiOperation({ summary: 'Get a single campaign with spend ledger' })
  findOne(@Param('id') id: string) {
    return this.service.findById(id);
  }

  @Get(':id/daily')
  @RequirePermissions('campaign:view')
  @ApiOperation({ summary: "A campaign's last N days (default 30, max 90), oldest first" })
  daily(@Param('id') id: string, @Query('days') days?: string) {
    const n = days ? parseInt(days, 10) : 30;
    return this.days.campaignDaily(id, Number.isFinite(n) ? n : 30);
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
  create(@Body() body: CreateCampaignDto, @CurrentUser('sub') userId: string) {
    return this.service.create({ ...body, createdBy: userId });
  }

  @Put(':id')
  @RequirePermissions('campaign:edit')
  @ApiOperation({ summary: 'Update a campaign' })
  update(@Param('id') id: string, @Body() body: UpdateCampaignDto) {
    return this.service.update(id, body);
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
