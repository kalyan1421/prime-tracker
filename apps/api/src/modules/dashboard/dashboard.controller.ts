import { Controller, Get, UseGuards, UseInterceptors, ForbiddenException } from '@nestjs/common';
import { ApiTags, ApiBearerAuth } from '@nestjs/swagger';
import { DashboardService } from './dashboard.service';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { ProjectAccessGuard } from '../../common/access/project-access.guard';
import { PermissionsGuard } from '../../common/guards/permissions.guard';
import { AuditInterceptor } from '../../common/interceptors/audit.interceptor';
import { RequirePermissions } from '../../common/decorators/index';
import { CurrentUser } from '../../common/decorators/index';

@ApiTags('Dashboard')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, PermissionsGuard, ProjectAccessGuard)
@UseInterceptors(AuditInterceptor)
@Controller('dashboard')
export class DashboardController {
  constructor(private service: DashboardService) {}

  @Get('founder')
  @RequirePermissions('unit:view')
  getFounder(@CurrentUser('role') role: string) {
    if (!['SUPER_ADMIN', 'FOUNDER', 'EXECUTIVE'].includes(role)) throw new ForbiddenException();
    return this.service.getFounderDashboard();
  }

  @Get('construction')
  @RequirePermissions('unit:view')
  getConstruction(
    @CurrentUser('role') role: string,
    @CurrentUser('sub') userId: string,
    @CurrentUser('roles') roles?: string[],
    @CurrentUser('permissions') permissions?: string[],
  ) {
    if (!['SUPER_ADMIN', 'FOUNDER', 'EXECUTIVE', 'PROJECT_MANAGER', 'CONSTRUCTION'].includes(role)) throw new ForbiddenException();
    return this.service.getConstructionDashboard(role, userId, roles, permissions ?? []);
  }

  @Get('sales')
  @RequirePermissions('unit:view')
  getSales(
    @CurrentUser('role') role: string,
    @CurrentUser('sub') userId: string,
    @CurrentUser('roles') roles?: string[],
  ) {
    if (!['SUPER_ADMIN', 'FOUNDER', 'EXECUTIVE', 'SALES', 'MARKETING'].includes(role)) throw new ForbiddenException();
    return this.service.getSalesDashboard(role, userId, roles);
  }

  @Get('finance')
  @RequirePermissions('financial:view')
  getFinance(@CurrentUser('role') role: string) {
    if (!['SUPER_ADMIN', 'FOUNDER', 'EXECUTIVE', 'FINANCE', 'ACCOUNTING', 'AR_AP'].includes(role)) throw new ForbiddenException();
    return this.service.getFinanceDashboard();
  }
}
