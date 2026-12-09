import {
  Body, Controller, Delete, Get, Param, Patch, Post, Put, Query, UseGuards, UseInterceptors, HttpCode, HttpStatus,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { BrokersService } from './brokers.service';
import { BrokerDealsService } from './broker-deals.service';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { PermissionsGuard } from '../../common/guards/permissions.guard';
import { ProjectAccessGuard } from '../../common/access/project-access.guard';
import { AuditInterceptor } from '../../common/interceptors/audit.interceptor';
import { RequirePermissions, CurrentUser } from '../../common/decorators/index';
import type { ScopedUser } from '../../common/access/project-access.service';
import {
  CreateBrokerDto, UpdateBrokerDto, AddCommissionInstallmentDto, MarkInstallmentPaidDto,
  SetBrokerRateDto, TagBrokerDealsDto, SetDealCommissionDto,
} from './dto/create-broker.dto';

/**
 * Brokers themselves are portfolio-wide records with no project of their own, but almost
 * everything hanging off one is project-scoped: the sales and leases they are attributed to,
 * and the commission installments on those.
 *
 * ProjectAccessGuard was missing here, and BrokersService did no membership filtering of its
 * own — so a SALES or MARKETING user (both project-scoped roles that hold broker:view and
 * broker:edit) assigned to one project could read buyer names, sale prices and tenant rents
 * from the entire portfolio via `:id/sales` and `:id/leases`, and could mark another
 * project's commission paid. The guard resolves `saleId` and `leaseId` from the path, and
 * `installmentId` via the `commissionInstallment` resolver; the two broker-wide reads that
 * carry no such id (`report` and the `:id/...` drilldowns) are filtered inside the service.
 */
@ApiTags('Brokers')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, PermissionsGuard, ProjectAccessGuard)
@UseInterceptors(AuditInterceptor)
@Controller('brokers')
export class BrokersController {
  constructor(private service: BrokersService, private deals: BrokerDealsService) {}

  @Get('report')
  @RequirePermissions('broker:view')
  @ApiOperation({ summary: 'Broker performance report (leads, closed sales, value, commission, conversion)' })
  report(
    @CurrentUser('sub') userId: string,
    @CurrentUser('role') role: string,
    @CurrentUser('roles') roles: string[],
  ) {
    return this.service.report({ userId, role, roles });
  }

  @Get()
  @RequirePermissions('broker:view')
  findAll(@Query('includeInactive') includeInactive?: string) {
    return this.service.findAll(includeInactive === 'true');
  }

  @Get(':id')
  @RequirePermissions('broker:view')
  findOne(
    @Param('id') id: string,
    @CurrentUser('sub') userId: string,
    @CurrentUser('role') role: string,
    @CurrentUser('roles') roles: string[],
  ) {
    return this.service.findById(id, { userId, role, roles });
  }

  @Post()
  @RequirePermissions('broker:edit')
  create(@Body() body: CreateBrokerDto) {
    return this.service.create(body);
  }

  @Patch(':id')
  @RequirePermissions('broker:edit')
  update(
    @Param('id') id: string,
    @Body() body: UpdateBrokerDto,
  ) {
    return this.service.update(id, body);
  }

  @Delete(':id')
  @RequirePermissions('broker:edit')
  remove(@Param('id') id: string) {
    return this.service.remove(id);
  }

  @Get(':id/sales')
  @RequirePermissions('broker:view')
  @ApiOperation({ summary: 'List sales attributed to a broker (up to 100, with unit context)' })
  getSalesByBroker(
    @Param('id') id: string,
    @CurrentUser('sub') userId: string,
    @CurrentUser('role') role: string,
    @CurrentUser('roles') roles: string[],
  ) {
    return this.service.getSalesByBroker(id, { userId, role, roles });
  }

  @Get(':id/leases')
  @RequirePermissions('broker:view')
  @ApiOperation({ summary: 'Leases attributed to a broker (leasing commission drilldown)' })
  leasesByBroker(
    @Param('id') id: string,
    @CurrentUser('sub') userId: string,
    @CurrentUser('role') role: string,
    @CurrentUser('roles') roles: string[],
  ) {
    return this.service.getLeasesByBroker(id, { userId, role, roles });
  }

  // ─────── Broker deals (December plan, phase 6) ───────

  @Get(':id/deals')
  @RequirePermissions('broker:view')
  @ApiOperation({ summary: "A broker's sales and leases with commission paid and owed, rates per property, and leads" })
  brokerDeals(@Param('id') id: string, @CurrentUser() user: ScopedUser) {
    return this.deals.deals(id, { userId: user.sub, role: user.role, roles: user.roles });
  }

  // ":projectId" is resolved by ProjectAccessGuard, so a scoped role sets rates only on its own projects.
  @Put(':id/rates/:projectId')
  @RequirePermissions('broker:edit')
  @ApiOperation({ summary: "Set the broker's commission rate at one project" })
  setRate(@Param('id') id: string, @Param('projectId') projectId: string, @Body() body: SetBrokerRateDto) {
    return this.deals.setRate(id, projectId, body);
  }

  @Delete(':id/rates/:projectId')
  @RequirePermissions('broker:edit')
  @ApiOperation({ summary: "Remove the broker's rate at one project; the default rate applies again" })
  removeRate(@Param('id') id: string, @Param('projectId') projectId: string) {
    return this.deals.removeRate(id, projectId);
  }

  // body.projectId and body.buildingId are resolved by the guard; the service checks every
  // unit sits in that project.
  @Post(':id/tag')
  @RequirePermissions('broker:edit')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Credit the broker with the sale or lease on chosen units, or a whole building' })
  tag(
    @Param('id') id: string,
    @Body() body: TagBrokerDealsDto,
    @CurrentUser('sub') userId: string,
    @CurrentUser('permissions') permissions: string[],
  ) {
    return this.deals.tag(id, body, { userId, permissions: permissions ?? [] });
  }

  @Patch(':id/sales/:saleId/commission')
  @RequirePermissions('broker:edit')
  @ApiOperation({ summary: "Set the commission % on one of the broker's sales" })
  setSaleCommission(
    @Param('id') id: string, @Param('saleId') saleId: string, @Body() body: SetDealCommissionDto,
    @CurrentUser('sub') userId: string, @CurrentUser('permissions') permissions: string[],
  ) {
    return this.deals.setDealCommission(id, 'SALE', saleId, body, { userId, permissions: permissions ?? [] });
  }

  @Patch(':id/leases/:leaseId/commission')
  @RequirePermissions('broker:edit')
  @ApiOperation({ summary: "Set the commission % on one of the broker's leases" })
  setLeaseCommission(
    @Param('id') id: string, @Param('leaseId') leaseId: string, @Body() body: SetDealCommissionDto,
    @CurrentUser('sub') userId: string, @CurrentUser('permissions') permissions: string[],
  ) {
    return this.deals.setDealCommission(id, 'LEASE', leaseId, body, { userId, permissions: permissions ?? [] });
  }

  @Patch('leases/:leaseId/mark-commission-paid')
  @RequirePermissions('broker:edit')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Mark a leasing commission as paid' })
  markLeaseCommissionPaid(@Param('leaseId') leaseId: string) {
    return this.service.markLeaseCommissionPaid(leaseId);
  }

  @Patch('sales/:saleId/mark-commission-paid')
  @RequirePermissions('broker:edit')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Settle a sale\'s broker commission in full (pays off every outstanding installment)' })
  markCommissionPaid(@Param('saleId') saleId: string) {
    return this.service.markCommissionPaid(saleId);
  }

  // ─────── Commission installments (R7) ───────

  @Get('sales/:saleId/commission-installments')
  @RequirePermissions('broker:view')
  @ApiOperation({ summary: "List a sale's broker commission installments" })
  listSaleCommissionInstallments(@Param('saleId') saleId: string) {
    return this.service.getCommissionInstallments({ saleId });
  }

  @Post('sales/:saleId/commission-installments')
  @RequirePermissions('broker:edit')
  @ApiOperation({ summary: "Record a new commission installment on a sale (e.g. a 2nd payment)" })
  addSaleCommissionInstallment(
    @Param('saleId') saleId: string,
    @Body() body: AddCommissionInstallmentDto,
  ) {
    return this.service.addCommissionInstallment(
      { saleId },
      { amount: body.amount, paidAt: body.paidAt ? new Date(body.paidAt) : null, notes: body.notes },
    );
  }

  @Get('leases/:leaseId/commission-installments')
  @RequirePermissions('broker:view')
  @ApiOperation({ summary: "List a lease's broker commission installments" })
  listLeaseCommissionInstallments(@Param('leaseId') leaseId: string) {
    return this.service.getCommissionInstallments({ leaseId });
  }

  @Post('leases/:leaseId/commission-installments')
  @RequirePermissions('broker:edit')
  @ApiOperation({ summary: "Record a new commission installment on a lease (e.g. a 2nd payment)" })
  addLeaseCommissionInstallment(
    @Param('leaseId') leaseId: string,
    @Body() body: AddCommissionInstallmentDto,
  ) {
    return this.service.addCommissionInstallment(
      { leaseId },
      { amount: body.amount, paidAt: body.paidAt ? new Date(body.paidAt) : null, notes: body.notes },
    );
  }

  // ":installmentId", not ":id" — a bare ":id" on this controller is a Broker, and
  // ProjectAccessGuard cannot tell the two apart from the param name alone. Naming it
  // distinctly is what lets the guard resolve the installment to its sale/lease project.
  @Patch('commission-installments/:installmentId/mark-paid')
  @RequirePermissions('broker:edit')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Mark a single commission installment as paid' })
  markCommissionInstallmentPaid(
    @Param('installmentId') installmentId: string,
    @Body() body: MarkInstallmentPaidDto,
  ) {
    return this.service.markCommissionInstallmentPaid(
      installmentId,
      body?.paidAt ? new Date(body.paidAt) : undefined,
    );
  }

  @Delete('commission-installments/:installmentId')
  @RequirePermissions('broker:edit')
  @ApiOperation({ summary: 'Remove a commission installment (e.g. entered by mistake)' })
  removeCommissionInstallment(@Param('installmentId') installmentId: string) {
    return this.service.removeCommissionInstallment(installmentId);
  }
}
