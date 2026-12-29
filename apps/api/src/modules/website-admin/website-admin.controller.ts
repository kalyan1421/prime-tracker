import {
  ArgumentMetadata, BadGatewayException, BadRequestException, Body, Controller, Delete, Get, HttpCode, Injectable, NotFoundException, Param, ParseUUIDPipe, Patch,
  Post, Put, Query, Req, Res, UploadedFile, UseGuards, UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiBearerAuth, ApiConsumes, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import type { Request, Response } from 'express';
import { memoryStorage } from 'multer';
import { Readable } from 'stream';
import type { ReadableStream } from 'stream/web';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { PermissionsGuard } from '../../common/guards/permissions.guard';
import { AuditInterceptor } from '../../common/interceptors/audit.interceptor';
import { CurrentUser, RequirePermissions } from '../../common/decorators/index';
import { WEBSITE_CODE_MS, WebsiteAccessGuard, WebsiteUser, codeIsFresh } from './website-access.guard';
import { WebsiteAdminService } from './website-admin.service';
import { HandOverDto, UPLOAD_KINDS, UpdateWebsiteLeadDto, WebsiteUploadDto } from './website-admin.dto';
import { UploadFile, WebsiteClient } from './website-client';
import { WebsiteLeadsService } from './website-leads.service';
import { modelUrl } from './website-routes';

/** The website's own limit. */
const FILE = { storage: memoryStorage(), limits: { fileSize: 10 * 1024 * 1024, files: 1 } };
const MODEL_TIMEOUT_MS = 60_000;

/**
 * An enquiry's id, always in lower case. The website's database takes either, but our own
 * records of who answers it match by text, so an upper-case one would look unowned.
 */
@Injectable()
export class LeadIdPipe extends ParseUUIDPipe {
  async transform(value: string, metadata: ArgumentMetadata) {
    return (await super.transform(value, metadata)).toLowerCase();
  }
}

type RawRequest = Request & { rawBody?: Buffer };
const from = (req: Request) => ({ ip: req.ip, userAgent: req.header('user-agent') });

/** Whether this person can edit the website right now, and what stands in the way if not. */
@ApiTags('Public website')
@ApiBearerAuth()
@Controller('website')
@UseGuards(JwtAuthGuard, PermissionsGuard)
export class WebsiteStatusController {
  constructor(private website: WebsiteClient) {}

  @Get('status')
  @RequirePermissions('website:view')
  @ApiOperation({ summary: 'Is website editing on, and has this person given their code today' })
  status(@CurrentUser() user: WebsiteUser) {
    return {
      enabled: !!this.website.target(),
      siteUrl: this.website.publicUrl(),
      codeNeeded: !codeIsFresh(user),
      codeSetUp: !!user.mfaEnabled,
      codeUntil: codeIsFresh(user) ? new Date(user.mfaVerifiedAt! + WEBSITE_CODE_MS).toISOString() : null,
    };
  }
}

/**
 * Editing the public website. The website checks and stores everything; this says who is
 * asking, and lets through only what a website editor may do. Its own audit rows are written
 * by WebsiteAdminService, which records what changed and not a megabyte of page content.
 */
@ApiTags('Public website')
@ApiBearerAuth()
@Controller('website')
@UseGuards(JwtAuthGuard, PermissionsGuard, WebsiteAccessGuard)
// Opening the editor reads several lists at once, more than the app-wide ten a second, and
// everyone in the office shares one address.
@Throttle({ short: { limit: 30, ttl: 1000 }, medium: { limit: 300, ttl: 60_000 }, long: { limit: 3000, ttl: 900_000 } })
export class WebsiteAdminController {
  constructor(
    private admin: WebsiteAdminService,
    private leads: WebsiteLeadsService,
    private website: WebsiteClient,
  ) {}

  @Get('projects')
  @RequirePermissions('website:view')
  @ApiOperation({ summary: 'Project names, for choosing which one feeds a website page' })
  projects(@CurrentUser() user: WebsiteUser) {
    return this.admin.projects(user);
  }

  @Get('model')
  @RequirePermissions('website:view')
  @ApiOperation({ summary: 'A 3D file from the website, for the tagging screens' })
  async model(@Query('src') src: string, @Res() res: Response) {
    const url = modelUrl(src, [this.website.publicUrl(), this.website.target()!.api]);
    if (!url) throw new BadRequestException('That is not one of the website\'s 3D files.');
    const file = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(MODEL_TIMEOUT_MS) }).catch(() => null);
    if (file?.status === 404) throw new NotFoundException('That 3D file is no longer on the website.');
    // A missing file on the live site is answered with its home page, as a 200.
    if (!file?.ok || !file.body || /text\/html/.test(file.headers.get('content-type') ?? '')) {
      throw new BadGatewayException('The 3D file could not be loaded from the website.');
    }
    res.setHeader('Content-Type', 'model/gltf-binary');
    const length = file.headers.get('content-length');
    if (length && !file.headers.get('content-encoding')) res.setHeader('Content-Length', length);
    // Every upload gets a new name, so a copy never goes stale.
    res.setHeader('Cache-Control', 'private, max-age=604800, immutable');
    const stream = Readable.fromWeb(file.body as ReadableStream);
    stream.on('error', () => res.destroy());
    res.on('close', () => stream.destroy());
    stream.pipe(res);
  }

  @Post('uploads/:kind')
  @RequirePermissions('website:edit')
  @ApiConsumes('multipart/form-data')
  @ApiOperation({ summary: 'Upload a photo, 3D file or PDF to the website' })
  @UseInterceptors(FileInterceptor('file', FILE))
  upload(
    @Param('kind') kind: string, @UploadedFile() file: UploadFile | undefined, @Body() body: WebsiteUploadDto,
    @CurrentUser() user: WebsiteUser, @Req() req: Request,
  ) {
    if (!(UPLOAD_KINDS as readonly string[]).includes(kind)) throw new NotFoundException('There is no such upload.');
    if (!file) throw new BadRequestException('No file was received.');
    return this.admin.upload(user, kind, body.folder, file, from(req));
  }

  // ---- Enquiries ----

  @Get('admin/leads')
  @RequirePermissions('website:leads')
  @ApiOperation({ summary: 'Enquiries, newest first, with who is answering each' })
  async listLeads(@CurrentUser() user: WebsiteUser, @Req() req: Request) {
    const query = req.originalUrl.includes('?') ? req.originalUrl.slice(req.originalUrl.indexOf('?')) : '';
    return this.leads.list(await this.admin.actor(user), query);
  }

  @Get('admin/leads/summary')
  @RequirePermissions('website:leads')
  @ApiOperation({ summary: 'Enquiry counts by status' })
  async leadSummary(@CurrentUser() user: WebsiteUser) {
    return this.leads.summary(await this.admin.actor(user));
  }

  @Get('leads/people')
  @RequirePermissions('website:leads')
  @ApiOperation({ summary: 'Who an enquiry can be handed to' })
  leadPeople() {
    return this.leads.people();
  }

  @Post('leads/:id/open')
  @HttpCode(200)
  @UseInterceptors(AuditInterceptor)
  @RequirePermissions('website:leads')
  @ApiOperation({ summary: 'Open an enquiry. The first person to do so answers it' })
  async openLead(@Param('id', LeadIdPipe) id: string, @CurrentUser() user: WebsiteUser) {
    return this.leads.open(id, await this.admin.actor(user));
  }

  @Post('leads/:id/hand-over')
  @HttpCode(200)
  @UseInterceptors(AuditInterceptor)
  @RequirePermissions('website:leads')
  @ApiOperation({ summary: 'Hand an enquiry to someone else' })
  async handOver(@Param('id', LeadIdPipe) id: string, @Body() body: HandOverDto, @CurrentUser() user: WebsiteUser) {
    return this.leads.handOver(id, body.userId, await this.admin.actor(user));
  }

  @Patch('admin/leads/:id')
  @UseInterceptors(AuditInterceptor)
  @RequirePermissions('website:leads')
  @ApiOperation({ summary: 'Set an enquiry\'s status, or move a filtered one to the inbox' })
  async updateLead(@Param('id', LeadIdPipe) id: string, @Body() body: UpdateWebsiteLeadDto, @CurrentUser() user: WebsiteUser) {
    return this.leads.update(id, body, await this.admin.actor(user));
  }

  @Delete('admin/leads/:id')
  @HttpCode(204)
  @UseInterceptors(AuditInterceptor)
  @RequirePermissions('website:leads')
  @ApiOperation({ summary: 'Delete an enquiry, here and on the website' })
  async removeLead(@Param('id', LeadIdPipe) id: string, @CurrentUser() user: WebsiteUser) {
    await this.leads.remove(id, await this.admin.actor(user));
  }

  // ---- Everything else: website-routes.ts lists what these let through ----

  @Get('*')
  @RequirePermissions('website:view')
  @ApiOperation({ summary: 'Read from the website\'s admin' })
  read(@CurrentUser() user: WebsiteUser, @Req() req: RawRequest) {
    return this.pass(user, req);
  }

  @Post('*')
  @RequirePermissions('website:edit')
  @ApiOperation({ summary: 'Add to the website' })
  add(@CurrentUser() user: WebsiteUser, @Req() req: RawRequest) {
    return this.pass(user, req);
  }

  @Put('*')
  @RequirePermissions('website:edit')
  @ApiOperation({ summary: 'Save website page text, or a tracker link' })
  save(@CurrentUser() user: WebsiteUser, @Req() req: RawRequest) {
    return this.pass(user, req);
  }

  @Patch('*')
  @RequirePermissions('website:edit')
  @ApiOperation({ summary: 'Change something on the website' })
  change(@CurrentUser() user: WebsiteUser, @Req() req: RawRequest) {
    return this.pass(user, req);
  }

  @Delete('*')
  @RequirePermissions('website:edit')
  @ApiOperation({ summary: 'Delete something from the website' })
  remove(@CurrentUser() user: WebsiteUser, @Req() req: RawRequest) {
    return this.pass(user, req);
  }

  private pass(user: WebsiteUser, req: RawRequest) {
    const path = req.originalUrl.replace(/^\/api\/website/, '');
    return this.admin.forward(user, req.method, path, req.rawBody?.length ? req.rawBody : undefined, from(req));
  }
}
