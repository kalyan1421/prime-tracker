import {
  Controller, Get, Post, Put, Patch, Delete, Param, Body, Query,
  UseGuards, UseInterceptors, ParseBoolPipe, DefaultValuePipe,
} from '@nestjs/common';
import { ApiTags, ApiBearerAuth, ApiOperation, ApiQuery } from '@nestjs/swagger';
import { UnitsService } from './units.service';
import { UnitHistoryService } from './unit-history.service';
import { UnitTimelineService } from './unit-timeline.service';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { ProjectAccessGuard } from '../../common/access/project-access.guard';
import { PermissionsGuard } from '../../common/guards/permissions.guard';
import { AuditInterceptor } from '../../common/interceptors/audit.interceptor';
import { RequirePermissions, CurrentUser } from '../../common/decorators/index';
import { CreateUnitDto } from './dto/create-unit.dto';
import { UpdateUnitDto } from './dto/update-unit.dto';
import { UpdateUnitStatusDto } from './dto/update-unit-status.dto';
import { UpdateSiteTrackerDto, SetUnitAssigneesDto, SetSiteGroupDto } from './dto/site-tracker.dto';
import { UserRole } from '@prisma/client';
import { CombineUnitsDto } from './dto/combine-units.dto';

@ApiTags('Units')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, PermissionsGuard, ProjectAccessGuard)
@UseInterceptors(AuditInterceptor)
@Controller('units')
export class UnitsController {
  constructor(
    private service: UnitsService,
    private history: UnitHistoryService,
    private timeline: UnitTimelineService,
  ) {}

  // Tenant names and rent, so lease:view — unit:view reaches Construction and Viewer.
  @Get('lease-income')
  @RequirePermissions('lease:view')
  @ApiOperation({ summary: 'Get monthly lease income for a project' })
  getLeaseIncome(@Query('projectId') projectId: string) {
    return this.service.getMonthlyLeaseIncome(projectId);
  }

  @Get('inventory')
  @RequirePermissions('unit:view')
  @ApiOperation({ summary: 'Cross-project unit inventory with optional filters' })
  findInventory(
    @Query('status') status?: string,
    @Query('unitType') unitType?: string,
    @Query('projectId') projectId?: string,
    @Query('search') search?: string,
    @CurrentUser('sub') userId?: string,
    @CurrentUser('role') role?: string,
    @CurrentUser('roles') roles?: string[],
    @CurrentUser('permissions') permissions?: string[],
  ) {
    return this.service.findInventory({
      status: status as any,
      unitType,
      projectId,
      search,
      viewer: userId && role ? { userId, role, roles } : undefined,
      viewerPermissions: permissions ?? [],
    });
  }

  @Get()
  @RequirePermissions('unit:view')
  @ApiOperation({ summary: 'List units by project or building' })
  findByProject(
    @Query('projectId') projectId: string,
    @Query('buildingId') buildingId?: string,
    @CurrentUser('permissions') permissions?: string[],
  ) {
    if (buildingId) return this.service.findByBuilding(buildingId, permissions ?? []);
    return this.service.findByProject(projectId, permissions ?? []);
  }

  @Get(':id')
  @RequirePermissions('unit:view')
  @ApiOperation({ summary: 'Get unit by ID with leases and sales' })
  findById(@Param('id') id: string, @CurrentUser('permissions') permissions?: string[]) {
    return this.service.findById(id, permissions ?? []);
  }

  // Registered after `@Get(':id')` is fine — Nest matches the more specific literal
  // segment first regardless of declaration order for non-conflicting suffixes.
  @Get(':id/history')
  @RequirePermissions('unit:view')
  @ApiOperation({
    summary: "The unit's occupancy history — tenancies, sales, and vacancy windows",
    description:
      'Vacancy is computed from the unit_status_events log rather than inferred from ' +
      'gaps between leases, so the vacancy before the first lease and the one ' +
      'currently open both appear.',
  })
  getHistory(@Param('id') id: string, @CurrentUser('permissions') permissions?: string[]) {
    return this.history.getHistory(id, permissions ?? []);
  }

  @Get(':id/timeline')
  @RequirePermissions('unit:view')
  @ApiOperation({
    summary: 'One thread for the unit: leads, visits, deal stages, payments, site updates, notes, Updates posts, files',
    description: 'Each source is included only when the viewer holds the permission its own endpoint requires.',
  })
  getTimeline(
    @Param('id') id: string,
    @CurrentUser('sub') userId: string,
    @CurrentUser('role') role: string,
    @CurrentUser('permissions') permissions?: string[],
  ) {
    return this.timeline.getTimeline(id, { userId, role, permissions: permissions ?? [] });
  }

  @Post()
  @RequirePermissions('unit:edit')
  @ApiOperation({ summary: 'Create unit' })
  create(@Body() body: CreateUnitDto) {
    return this.service.create(body);
  }

  @Post('combine')
  @RequirePermissions('unit:edit')
  @ApiOperation({ summary: 'Combine 2+ adjacent units into one legal unit (sources archived, history kept)' })
  combine(
    @Body() body: CombineUnitsDto,
    @CurrentUser('role') userRole: UserRole,
  ) {
    return this.service.combine(body, userRole);
  }

  // Gated on the narrower `unit:editBuild`, not `unit:edit`. CONSTRUCTION owns the
  // physical facts of a unit (number, type, size, notes) and was previously unable to
  // correct any of them, while `unit:edit` also carries asking price and asking rent.
  // Every role holding `unit:edit` also holds `unit:editBuild`, so this only widens who
  // reaches the route; update() then rejects the commercial fields for callers without
  // `unit:edit`, which is where the actual restriction lives.
  @Put(':id')
  @RequirePermissions('unit:editBuild')
  @ApiOperation({ summary: 'Update unit (Sales: status/notes only; without unit:edit: build fields only)' })
  update(
    @Param('id') id: string,
    @Body() body: UpdateUnitDto,
    @CurrentUser('role') userRole: UserRole,
    @CurrentUser('permissions') permissions: string[],
    @CurrentUser('sub') userId?: string,
  ) {
    return this.service.update(id, body, userRole, userId, permissions ?? []);
  }

  @Patch(':id/status')
  @RequirePermissions('unit:edit')
  @ApiOperation({ summary: 'Update unit status only (state-machine enforced)' })
  updateStatus(
    @Param('id') id: string,
    @Body() body: UpdateUnitStatusDto,
    @CurrentUser('role') userRole: UserRole,
    @CurrentUser('sub') userId?: string,
  ) {
    return this.service.updateStatus(id, body.status, userRole, userId);
  }

  // Site Tracker (Phase 1). `siteTracker:edit`, NOT `unit:edit` — CONSTRUCTION holds the
  // former and not the latter, which is the right way round for a blocker flag.
  // ProjectAccessGuard covers these automatically: UnitsController's `:id` resolves to the
  // unit's project (project-access.service.ts CONTROLLER_ID_ENTITY).
  @Patch(':id/site-tracker')
  @RequirePermissions('siteTracker:edit')
  @ApiOperation({ summary: 'Set blocker / site priority / work type on a unit' })
  updateSiteTracker(
    @Param('id') id: string,
    @Body() body: UpdateSiteTrackerDto,
    @CurrentUser('sub') userId?: string,
  ) {
    return this.service.updateSiteTracker(id, body, userId);
  }

  @Put(':id/assignees')
  @RequirePermissions('siteTracker:edit')
  @ApiOperation({ summary: 'Replace the unit\'s site owners (multi-assign; [] clears)' })
  setAssignees(
    @Param('id') id: string,
    @Body() body: SetUnitAssigneesDto,
    @CurrentUser('sub') userId?: string,
  ) {
    return this.service.setAssignees(id, body.userIds, userId);
  }

  @Put(':id/site-group')
  @RequirePermissions('siteTracker:edit')
  @ApiOperation({
    summary: 'Set the other units this unit\'s tracker row covers (one job across several units)',
    description: 'Full replacement; [] makes it a single-unit row. Same building only. The lead keeps every '
      + 'tracker field; members are drawn inside its row.',
  })
  setSiteGroup(@Param('id') id: string, @Body() body: SetSiteGroupDto) {
    return this.service.setSiteGroup(id, body.unitIds);
  }

  @Post(':id/watch')
  @RequirePermissions('siteTracker:view')
  @ApiOperation({ summary: 'Get this unit\'s site notifications without being an owner' })
  watch(@Param('id') id: string, @CurrentUser('sub') userId: string) {
    return this.service.watch(id, userId);
  }

  @Delete(':id/watch')
  @RequirePermissions('siteTracker:view')
  @ApiOperation({ summary: 'Stop watching a unit' })
  unwatch(@Param('id') id: string, @CurrentUser('sub') userId: string) {
    return this.service.unwatch(id, userId);
  }

  // The client's "lock" (2026-10-16): taking a unit off the board deletes its checklist,
  // and that is Founder / Super Admin only. siteTracker:manage is held by nobody else.
  @Delete(':id/site-tracker')
  @RequirePermissions('siteTracker:manage')
  @ApiOperation({
    summary: 'Take a unit off the site tracker',
    description:
      'Clears the checklist, blocker, priority, work type and owners — every signal that puts '
      + 'a unit on the board. The unit itself is untouched and stays in inventory. Site updates '
      + 'are kept.',
  })
  untrackFromSiteTracker(@Param('id') id: string) {
    return this.service.untrackFromSiteTracker(id);
  }

  @Delete(':id')
  @RequirePermissions('unit:edit')
  @ApiOperation({ summary: 'Archive (soft-delete) a unit — blocked if leases/sales exist unless force=true' })
  @ApiQuery({ name: 'force', required: false, type: Boolean })
  delete(
    @Param('id') id: string,
    @CurrentUser('role') userRole: UserRole,
    @Query('force', new DefaultValuePipe(false), ParseBoolPipe) force: boolean,
  ) {
    return this.service.delete(id, userRole, force);
  }
}
