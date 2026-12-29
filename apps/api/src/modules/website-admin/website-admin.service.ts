import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { AuditService } from '../../common/utils/audit.service';
import { WebsiteUser } from './website-access.guard';
import { WebsiteActor } from './website-admin-signature';
import { UploadFile, WebsiteClient } from './website-client';
import { matchRoute } from './website-routes';

/** Passes an edit on to the website, as the person who made it. */
@Injectable()
export class WebsiteAdminService {
  private readonly logger = new Logger(WebsiteAdminService.name);

  constructor(
    private prisma: PrismaService,
    private website: WebsiteClient,
    private audit: AuditService,
  ) {}

  /** The name is read here because a sign-in does not carry one. */
  async actor(user: WebsiteUser): Promise<WebsiteActor> {
    const row = await this.prisma.user.findUnique({ where: { id: user.sub }, select: { name: true } });
    return { id: user.sub, name: row?.name?.trim() || user.email, email: user.email, manage: user.permissions.includes('website:manage') };
  }

  /** `path` is what follows /api/website, with its query. */
  async forward(user: WebsiteUser, method: string, path: string, body: Buffer | undefined, from: { ip?: string; userAgent?: string }) {
    const [pathname] = path.split('?');
    const match = matchRoute(method, pathname);
    if (!match) throw new NotFoundException('There is no such website page.');

    const actor = await this.actor(user);
    const answer = await this.website.send<any>({ method, path, actor, body });
    if (!match.audit) return answer;

    // Not AuditInterceptor: that stores the whole body, and a property is up to a megabyte with
    // unit prices in it. The website keeps every version itself; the audit says who and what.
    const previousSlug = typeof answer?.previousSlug === 'string' ? answer.previousSlug : undefined;
    void this.audit.log({
      userId: user.sub, action: match.audit.action, entity: 'Website', entityId: match.id ?? answer?.id,
      newValues: { what: match.audit.what, name: answer?.name ?? answer?.title ?? match.id, fields: fieldsOf(body), ...(previousSlug && { previousSlug }) },
      ipAddress: from.ip, userAgent: from.userAgent,
    });
    if (previousSlug && typeof answer.slug === 'string') await this.followNewAddress(previousSlug, answer.slug);
    return answer;
  }

  async upload(user: WebsiteUser, kind: string, folder: string, file: UploadFile, from: { ip?: string; userAgent?: string }) {
    const answer = await this.website.send<{ url: string }>({
      method: 'POST', path: `/uploads/${kind}`, actor: await this.actor(user), upload: { folder, file },
    });
    void this.audit.log({
      userId: user.sub, action: 'CREATE', entity: 'Website',
      newValues: { what: `${kind} file`, name: file.originalname, folder }, ipAddress: from.ip, userAgent: from.userAgent,
    });
    return answer;
  }

  /** Just enough of the projects to say which one feeds a website page. */
  /** Every project for someone who runs the website; for an editor, the ones already on it. */
  projects(user: WebsiteUser) {
    const all = user.permissions.includes('website:manage');
    return this.prisma.project.findMany({
      where: { deletedAt: null, ...(!all && { OR: [{ websiteSlug: { not: null } }, { websiteLeadSlugs: { isEmpty: false } }] }) },
      orderBy: { name: 'asc' },
      select: { id: true, name: true, websiteSlug: true },
    });
  }

  /** A page that moved to a new address keeps its unit updates and its enquiries. */
  private async followNewAddress(from: string, to: string) {
    try {
      await this.prisma.project.updateMany({ where: { websiteSlug: from }, data: { websiteSlug: to } });
      const holders = await this.prisma.project.findMany({ where: { websiteLeadSlugs: { has: from } }, select: { id: true, websiteLeadSlugs: true } });
      for (const p of holders) {
        await this.prisma.project.update({
          where: { id: p.id },
          data: { websiteLeadSlugs: [...new Set(p.websiteLeadSlugs.map((s) => (s === from ? to : s)))] },
        });
      }
    } catch (err) {
      // The page itself is saved; its enquiries wait on Leads until someone picks a project.
      this.logger.error(`Projects still use the old website address "${from}" (now "${to}"): ${(err as Error).message}`);
    }
  }
}

function fieldsOf(body: Buffer | undefined): string[] | undefined {
  if (!body?.length) return undefined;
  try {
    const parsed = JSON.parse(body.toString('utf8'));
    return parsed && typeof parsed === 'object' ? Object.keys(parsed).filter((k) => k !== 'expectedUpdatedAt') : undefined;
  } catch {
    return undefined;
  }
}
