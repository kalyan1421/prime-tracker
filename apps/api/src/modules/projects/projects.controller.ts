import {
  Controller, Get, Post, Put, Delete, Param, Body, Query,
  UseGuards, UseInterceptors, HttpCode, HttpStatus,
  ForbiddenException,
} from '@nestjs/common';
import { ApiTags, ApiBearerAuth, ApiOperation } from '@nestjs/swagger';
import { ProjectsService } from './projects.service';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { ProjectAccessGuard } from '../../common/access/project-access.guard';
import { PermissionsGuard } from '../../common/guards/permissions.guard';
import { AuditInterceptor } from '../../common/interceptors/audit.interceptor';
import { RequirePermissions, CurrentUser } from '../../common/decorators/index';
import { CreateProjectDto } from './dto/create-project.dto';
import { UpdateProjectDto } from './dto/update-project.dto';
import { ListProjectsDto } from './dto/list-projects.dto';
import { AddMemberDto } from './dto/add-member.dto';
import { AddMembersBulkDto } from './dto/add-members-bulk.dto';
import { SetApprovedBudgetDto } from './dto/approved-budget.dto';
import { SetAlreadyBuiltDto } from './dto/already-built.dto';
import { clampLimit } from '../../common/pagination/pagination.dto';

/** Loan totals need loan access of their own: budget:view alone (a Project Manager) is not enough. */
const canViewLoans = (permissions?: string[]) =>
  !!permissions?.some((p) => p === 'loan:view' || p === 'financial:view');

/**
 * Saves answer with the whole Project row. The approved budget in it follows budget:view,
 * as on every read, whatever permission let the caller make the save.
 */
async function redactSaved<T extends { approvedBudget?: unknown }>(saved: Promise<T>, permissions?: string[]) {
  const project = await saved;
  return permissions?.includes('budget:view') ? project : { ...project, approvedBudget: null };
}

/**
 * The approved budget is Finance's (budget:edit, see PUT :id/approved-budget), but the create
 * and update bodies can carry it too. Any value counts, null included: clearing it is a change.
 */
function assertMayWriteBudget(body: { approvedBudget?: unknown }, permissions?: string[]) {
  if (body.approvedBudget !== undefined && !permissions?.includes('budget:edit')) {
    throw new ForbiddenException('Missing permissions: budget:edit (needed to change approvedBudget)');
  }
}

@ApiTags('Projects')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, PermissionsGuard, ProjectAccessGuard)
@UseInterceptors(AuditInterceptor)
@Controller('projects')
export class ProjectsController {
  constructor(private projectsService: ProjectsService) {}

  @Get('dashboard')
  @RequirePermissions('project:view')
  @ApiOperation({ summary: 'Executive dashboard summary' })
  getDashboard(
    @CurrentUser('sub') userId: string,
    @CurrentUser('role') role: string,
    @CurrentUser('roles') roles: string[],
    @CurrentUser('permissions') permissions: string[],
  ) {
    return this.projectsService.getDashboardSummary({
      userId,
      role,
      // Scoping reads `roles`; without it a multi-role user was judged on the primary alone.
      roles,
      canViewFinancials: permissions?.includes('budget:view') ?? false,
      canViewLoans: canViewLoans(permissions),
    });
  }

  @Get()
  @RequirePermissions('project:view')
  @ApiOperation({ summary: 'List projects (paginated when page/pageSize provided)' })
  findAll(
    @Query() query: ListProjectsDto,
    @CurrentUser('sub') userId: string,
    @CurrentUser('role') role: string,
    @CurrentUser('roles') roles: string[],
    @CurrentUser('permissions') permissions: string[],
  ) {
    const canViewArchived = role === 'SUPER_ADMIN' || role === 'FOUNDER';
    return this.projectsService.findAll(
      { ...query, archived: canViewArchived ? query.archived : undefined },
      {
        userId,
        role,
        roles,
        canViewFinancials: permissions?.includes('budget:view') ?? false,
        canViewSales: permissions?.includes('sales:view') ?? false,
        canViewLeads: permissions?.includes('lead:view') ?? false,
      },
    );
  }

  @Get('options')
  @RequirePermissions('project:view')
  @ApiOperation({ summary: 'Unscoped {id, name} list for cross-project attribution (e.g. lead capture)' })
  getOptions() {
    return this.projectsService.options();
  }

  @Get('slug/:slug')
  @RequirePermissions('project:view')
  @ApiOperation({ summary: 'Get project by slug' })
  findBySlug(
    @Param('slug') slug: string,
    @CurrentUser('sub') userId: string,
    @CurrentUser('role') role: string,
    @CurrentUser('roles') roles: string[],
    @CurrentUser('permissions') permissions: string[],
  ) {
    return this.projectsService.findBySlug(slug, {
      userId,
      role,
      roles,
      canViewFinancials: permissions?.includes('budget:view') ?? false,
      canViewSales: permissions?.includes('sales:view') ?? false,
    });
  }

  @Get(':id/activity')
  @RequirePermissions('project:view')
  @ApiOperation({ summary: 'Project activity log — merged feed, each category filtered to what the caller\'s own permissions allow' })
  getActivity(
    @Param('id') id: string,
    @Query('page') page?: string,
    @Query('limit') limit?: string,
    @CurrentUser('permissions') permissions?: string[],
  ) {
    // The service merges at most 150 rows per source, so a page larger than this can only
    // ever cost memory — capped like every other list.
    return this.projectsService.getActivity(id, Number(page) || 1, clampLimit(limit, 60, 150), permissions ?? []);
  }

  @Get(':id')
  @RequirePermissions('project:view')
  @ApiOperation({ summary: 'Get project by ID with all relations' })
  findById(
    @Param('id') id: string,
    @CurrentUser('sub') userId: string,
    @CurrentUser('role') role: string,
    @CurrentUser('roles') roles: string[],
    @CurrentUser('permissions') permissions: string[],
  ) {
    return this.projectsService.findById(id, {
      userId,
      role,
      roles,
      canViewFinancials: permissions?.includes('budget:view') ?? false,
      canViewSales: permissions?.includes('sales:view') ?? false,
    });
  }

  @Post()
  @RequirePermissions('project:create')
  @ApiOperation({ summary: 'Create project' })
  create(
    @Body() body: CreateProjectDto,
    @CurrentUser('sub') userId: string,
    @CurrentUser('permissions') permissions?: string[],
  ) {
    assertMayWriteBudget(body, permissions);
    return redactSaved(this.projectsService.create(body, userId), permissions);
  }

  @Put(':id')
  @RequirePermissions('project:edit')
  @ApiOperation({ summary: 'Update project' })
  update(
    @Param('id') id: string,
    @Body() body: UpdateProjectDto,
    @CurrentUser('permissions') permissions?: string[],
  ) {
    // The website slug decides which public listing this project's units are
    // published to, so setting or clearing it is an admin's call, not every
    // project editor's (PrimeDevelopers-web security audit M3).
    if (body.websiteSlug !== undefined && !permissions?.includes('settings:manage')) {
      throw new ForbiddenException('Missing permissions: settings:manage (needed to change websiteSlug)');
    }
    assertMayWriteBudget(body, permissions);
    return redactSaved(this.projectsService.update(id, body), permissions);
  }

  // Approved Budget (control total) is owned by Finance — gate on budget:edit, not project:edit.
  @Put(':id/approved-budget')
  @RequirePermissions('budget:edit')
  @ApiOperation({ summary: 'Set or clear the project approved budget (control total)' })
  setApprovedBudget(
    @Param('id') id: string,
    @Body() body: SetApprovedBudgetDto,
    @CurrentUser('permissions') permissions?: string[],
  ) {
    return redactSaved(this.projectsService.setApprovedBudget(id, body.approvedBudget ?? null), permissions);
  }

  // Whether the project is already built (its spend is an expense, not budget) is an
  // accounting call, so it sits with the approved budget under budget:edit.
  @Put(':id/already-built')
  @RequirePermissions('budget:edit')
  @ApiOperation({ summary: 'Mark a project as already built, or not: a built project reports its spend as Expenses' })
  setAlreadyBuilt(
    @Param('id') id: string,
    @Body() body: SetAlreadyBuiltDto,
    @CurrentUser('permissions') permissions?: string[],
  ) {
    return redactSaved(this.projectsService.setAlreadyBuilt(id, body.alreadyBuilt), permissions);
  }

  @Delete(':id')
  @RequirePermissions('project:delete')
  @ApiOperation({ summary: 'Archive project — reversible, hides it everywhere but keeps every row (see /:id/restore)' })
  archive(@Param('id') id: string, @CurrentUser('permissions') permissions?: string[]) {
    return redactSaved(this.projectsService.archive(id), permissions);
  }

  @Post(':id/restore')
  @RequirePermissions('project:delete')
  @ApiOperation({ summary: 'Un-archive a project' })
  restore(@Param('id') id: string, @CurrentUser('permissions') permissions?: string[]) {
    return redactSaved(this.projectsService.restore(id), permissions);
  }

  @Delete(':id/hard')
  @RequirePermissions('project:hardDelete')
  @ApiOperation({ summary: 'Permanently delete a project and everything under it — irreversible' })
  hardDelete(@Param('id') id: string) {
    return this.projectsService.hardDelete(id);
  }

  // ---- Team Members ----

  @Get(':id/members')
  @RequirePermissions('project:view')
  @ApiOperation({ summary: 'Get project team members' })
  getMembers(@Param('id') id: string) {
    return this.projectsService.getMembers(id);
  }

  @Post(':id/members')
  @RequirePermissions('project:edit')
  @ApiOperation({ summary: 'Add a team member to a project' })
  addMember(@Param('id') id: string, @Body() body: AddMemberDto) {
    return this.projectsService.addMember(id, body.userId, body.role, body.roles);
  }

  @Post(':id/members/bulk')
  @RequirePermissions('project:edit')
  @ApiOperation({ summary: 'Add several team members to a project in one request' })
  addMembers(@Param('id') id: string, @Body() body: AddMembersBulkDto) {
    return this.projectsService.addMembers(id, body.members);
  }

  @Delete(':id/members/:userId')
  @RequirePermissions('project:edit')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Remove a team member from a project' })
  removeMember(@Param('id') id: string, @Param('userId') userId: string) {
    return this.projectsService.removeMember(id, userId);
  }
}
