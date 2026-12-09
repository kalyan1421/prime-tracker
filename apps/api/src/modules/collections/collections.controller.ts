import { BadRequestException, Controller, ForbiddenException, Get, Query, UseGuards, UseInterceptors } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { PermissionsGuard } from '../../common/guards/permissions.guard';
import { ProjectAccessGuard } from '../../common/access/project-access.guard';
import { AuditInterceptor } from '../../common/interceptors/audit.interceptor';
import { CurrentUser, RequireAnyPermission } from '../../common/decorators/index';
import { ProjectAccessService, ScopedUser } from '../../common/access/project-access.service';
import { CollectionsService, DealKind } from './collections.service';

const KINDS: DealKind[] = ['SALE', 'LEASE'];

/**
 * Sale rows are what the sales pipeline and Finance already see; rent rows are what the
 * lease screens and Finance already see. Accounting reads rent but not the sales
 * pipeline, and keeps reading sale installments through financial:view, as it did on the
 * old Receivables widget.
 */
function reach(perms: string[] | undefined) {
  const has = (p: string) => (perms ?? []).includes(p);
  return {
    canSeeSales: has('sales:view') || has('financial:view'),
    canSeeLeases: has('lease:view') || has('financial:view'),
  };
}

function parseKind(kind?: string): DealKind | undefined {
  if (kind === undefined || kind === '') return undefined;
  if (!KINDS.includes(kind as DealKind)) throw new BadRequestException('kind must be SALE or LEASE');
  return kind as DealKind;
}

@ApiTags('Collections')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, PermissionsGuard, ProjectAccessGuard)
@UseInterceptors(AuditInterceptor)
@Controller('collections')
export class CollectionsController {
  constructor(private service: CollectionsService, private access: ProjectAccessService) {}

  /** GET /api/collections?from=2026-09&to=2027-02&projectId&buildingId&kind=SALE|LEASE */
  @Get()
  @RequireAnyPermission('sales:view', 'lease:view', 'financial:view')
  @ApiOperation({ summary: 'Deals & Collections: every sale and lease by month, with what was paid and when' })
  async feed(
    @CurrentUser() user: ScopedUser,
    @CurrentUser('permissions') perms: string[],
    @Query('from') from?: string,
    @Query('to') to?: string,
    @Query('projectId') projectId?: string,
    @Query('buildingId') buildingId?: string,
    @Query('kind') kind?: string,
  ) {
    return this.service.feed({
      from: from || undefined,
      to: to || undefined,
      projectId: await this.access.projectIdFilter(user, projectId || undefined),
      buildingId: buildingId || undefined,
      kind: parseKind(kind),
      ...reach(perms),
    });
  }

  /** GET /api/collections/deal?kind=SALE&ids=a,b — one row in full, for the side panel. */
  @Get('deal')
  @RequireAnyPermission('sales:view', 'lease:view', 'financial:view')
  @ApiOperation({ summary: 'One deal in full: terms and every installment or rent month, past and future' })
  async deal(
    @CurrentUser() user: ScopedUser,
    @CurrentUser('permissions') perms: string[],
    @Query('kind') kind?: string,
    @Query('ids') ids?: string,
  ) {
    const k = parseKind(kind);
    if (!k) throw new BadRequestException('kind must be SALE or LEASE');
    const r = reach(perms);
    if ((k === 'SALE' && !r.canSeeSales) || (k === 'LEASE' && !r.canSeeLeases)) {
      throw new ForbiddenException(k === 'SALE' ? 'You cannot view sales' : 'You cannot view leases');
    }
    const list = (ids ?? '').split(',').map((s) => s.trim()).filter(Boolean).slice(0, 50);
    return this.service.deal(k, list, await this.access.projectIdFilter(user));
  }
}
