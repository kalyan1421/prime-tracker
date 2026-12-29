import { Body, Controller, Get, HttpCode, Param, Post, UseGuards, UseInterceptors } from '@nestjs/common';
import { ApiBearerAuth, ApiExcludeEndpoint, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { PermissionsGuard } from '../../common/guards/permissions.guard';
import { AuditInterceptor } from '../../common/interceptors/audit.interceptor';
import { CurrentUser, RequirePermissions } from '../../common/decorators/index';
import { AssignInquiryDto, IntakeInquiryDto } from './website-inquiry.dto';
import { WebsiteInquiriesService } from './website-inquiries.service';
import { WebsiteSignatureGuard } from './website-signature.guard';

@ApiTags('Website enquiries')
@Controller('website-inquiries')
export class WebsiteInquiriesController {
  constructor(private service: WebsiteInquiriesService) {}

  /** Server to server: the signature is the login (WebsiteSignatureGuard), as with Calendly. */
  @Post('intake')
  @HttpCode(200)
  @ApiExcludeEndpoint()
  @UseGuards(WebsiteSignatureGuard)
  @Throttle({ medium: { limit: 120, ttl: 60_000 } })
  intake(@Body() body: IntakeInquiryDto) {
    return this.service.intake(body);
  }

  @Get()
  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard, PermissionsGuard)
  @RequirePermissions('lead:create')
  @ApiOperation({ summary: 'Website enquiries waiting for a project' })
  waiting() {
    return this.service.waiting();
  }

  // No ProjectAccessGuard: an enquiry has no project yet for it to resolve, so the service
  // checks the chosen one against the viewer's membership.
  @Post(':id/assign')
  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard, PermissionsGuard)
  @UseInterceptors(AuditInterceptor)
  @RequirePermissions('lead:create')
  @ApiOperation({ summary: 'Add a website enquiry to a project as a lead' })
  assign(
    @Param('id') id: string,
    @Body() body: AssignInquiryDto,
    @CurrentUser('sub') userId: string,
    @CurrentUser('role') role: string,
    @CurrentUser('roles') roles?: string[],
  ) {
    return this.service.assign(id, body.projectId, { userId, role, roles }, body.remember);
  }

  @Post('leads/:leadId/open')
  @HttpCode(200)
  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard, PermissionsGuard)
  @UseInterceptors(AuditInterceptor)
  @RequirePermissions('lead:edit')
  @ApiOperation({ summary: 'Opened a lead that came from the website: the first to do so answers it' })
  openLead(
    @Param('leadId') leadId: string,
    @CurrentUser('sub') userId: string,
    @CurrentUser('role') role: string,
    @CurrentUser('roles') roles?: string[],
  ) {
    return this.service.openLead(leadId, { userId, role, roles });
  }

  @Post(':id/dismiss')
  @HttpCode(200)
  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard, PermissionsGuard)
  @UseInterceptors(AuditInterceptor)
  @RequirePermissions('lead:create')
  @ApiOperation({ summary: 'Take a website enquiry off the waiting list without making a lead' })
  dismiss(@Param('id') id: string, @CurrentUser('sub') userId: string) {
    return this.service.dismiss(id, userId);
  }
}
