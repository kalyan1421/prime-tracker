import { BadRequestException, ConflictException, ForbiddenException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { NotificationType } from '@prisma/client';
import { effectivePermissions } from '@prime-tracker/shared';
import { PrismaService } from '../../prisma/prisma.service';
import { NotificationsService } from '../notifications/notifications.service';
import { claimWebsiteLead, handOverWebsiteLead, websiteLeadOwners } from '../website-inquiries/website-lead-owners';
import { WebsiteActor } from './website-admin-signature';
import { WebsiteClient } from './website-client';

/**
 * The enquiries sent through the website's forms. They live in the website's database, where
 * the old panel kept them; who answers each one lives here.
 */
@Injectable()
export class WebsiteLeadsService {
  private readonly logger = new Logger(WebsiteLeadsService.name);

  constructor(
    private prisma: PrismaService,
    private website: WebsiteClient,
    private notifications: NotificationsService,
  ) {}

  async list(actor: WebsiteActor, query: string) {
    const leads = await this.website.send<Array<{ id: string }>>({ method: 'GET', path: `/admin/leads${query}`, actor });
    const owners = await websiteLeadOwners(this.prisma, leads.map((l) => l.id));
    return leads.map((lead) => ({ ...lead, ...owners.get(lead.id) }));
  }

  summary(actor: WebsiteActor) {
    return this.website.send({ method: 'GET', path: '/admin/leads/summary', actor });
  }

  /** The first person to open an enquiry answers it. Says who that is, whoever asks. */
  open(id: string, actor: WebsiteActor) {
    return claimWebsiteLead(this.prisma, id, actor.id);
  }

  /** People an enquiry can be handed to: anyone who can see it, on the Website page or on Leads. */
  async people() {
    const users = await this.prisma.user.findMany({
      where: { isActive: true },
      orderBy: { name: 'asc' },
      select: { id: true, name: true, role: true, roles: true, accessGrants: true },
    });
    return users
      .filter((u) => {
        const can = effectivePermissions(u.roles?.length ? u.roles : [u.role], u.accessGrants);
        return can.includes('website:leads') || can.includes('lead:edit');
      })
      .map((u) => ({
        id: u.id, name: u.name,
        // Someone in sales only sees an enquiry once it is on the Leads page.
        website: effectivePermissions(u.roles?.length ? u.roles : [u.role], u.accessGrants).includes('website:leads'),
      }));
  }

  async handOver(id: string, userId: string, actor: WebsiteActor) {
    await this.assertMayChange(id, actor, { claim: true });
    const person = (await this.people()).find((p) => p.id === userId);
    if (!person) throw new BadRequestException('That person cannot see website enquiries.');
    const before = (await websiteLeadOwners(this.prisma, [id])).get(id);
    if (!person.website && !before?.trackerLead) {
      throw new BadRequestException(`${person.name} works from Leads, and this enquiry is not there yet. Add it to a project first.`);
    }
    await handOverWebsiteLead(this.prisma, id, userId);
    if (userId !== actor.id) {
      await this.notifications
        .send({
          userIds: [userId], type: NotificationType.LEAD_ASSIGNED, title: 'A website enquiry is yours now',
          body: `${actor.name} handed you a website enquiry.`,
          link: person.website ? `/website/leads#lead-${id}` : `/leads?lead=${before!.trackerLead!.id}`,
        })
        .catch((err: Error) => this.logger.warn(`Hand-over notice for ${id} not sent: ${err.message}`));
    }
    return (await websiteLeadOwners(this.prisma, [id])).get(id);
  }

  /** The enquiry as it now is, with who answers it. */
  async update(id: string, changes: { status?: string; spam?: boolean }, actor: WebsiteActor) {
    // Setting a status is answering it. Moving one out of the filtered list is only sorting.
    await this.assertMayChange(id, actor, { claim: changes.status !== undefined });
    const lead = await this.website.send<object>({ method: 'PATCH', path: `/admin/leads/${id}`, actor, body: JSON.stringify(changes) });
    return { ...lead, ...(await websiteLeadOwners(this.prisma, [id])).get(id) };
  }

  /**
   * Deletes both copies, as the person asking expects. Refused once the enquiry has become a
   * deal or has work recorded on it in Leads, because that would go with it.
   */
  async remove(id: string, actor: WebsiteActor) {
    await this.assertMayChange(id, actor);
    const inquiry = await this.prisma.websiteInquiry.findUnique({
      where: { externalId: id },
      select: {
        id: true, submittedAt: true,
        lead: {
          select: {
            id: true, source: true, status: true, createdAt: true, convertedToSaleId: true,
            _count: { select: { leases: true, siteVisits: true, documents: true, comments: true, activities: true, websiteInquiries: true } },
          },
        },
      },
    });
    const lead = inquiry?.lead;
    if (lead && (lead.convertedToSaleId || lead._count.leases || lead.status === 'CONVERTED')) {
      throw new ConflictException('This enquiry became a sale or a lease, so it cannot be deleted.');
    }
    // A repeat enquiry was added to a lead that was already there: that lead is not ours to delete.
    const ownLead = lead && lead._count.websiteInquiries === 1 && lead.source === 'WEBSITE' && +lead.createdAt === +inquiry.submittedAt;
    if (ownLead && (lead._count.siteVisits || lead._count.documents || lead._count.comments || lead._count.activities)) {
      throw new ConflictException('There are visits, documents or notes on this enquiry in Leads. Delete it there first if it really should go.');
    }
    // Somebody may have opened it since the check above.
    await this.assertMayChange(id, actor, { claim: true });

    try {
      await this.website.send({ method: 'DELETE', path: `/admin/leads/${id}`, actor });
    } catch (err) {
      // Already gone from the website: finish removing our copy.
      if (!(err instanceof Object && 'getStatus' in err && (err as { getStatus(): number }).getStatus() === 404)) throw err;
      if (!inquiry) throw new NotFoundException('This enquiry has already been deleted.');
    }
    await this.prisma.$transaction([
      this.prisma.websiteLeadOwner.deleteMany({ where: { websiteLeadId: id } }),
      this.prisma.websiteInquiry.deleteMany({ where: { externalId: id } }),
      ...(ownLead ? [this.prisma.lead.deleteMany({ where: { id: lead.id } })] : []),
    ]);
  }

  /**
   * An enquiry is changed by the person answering it, or by someone who runs the website.
   * `claim` makes whoever is asking that person when nobody is yet, so that two people
   * changing it in the same second cannot both be let through.
   */
  private async assertMayChange(id: string, actor: WebsiteActor, { claim = false } = {}) {
    if (actor.manage) return;
    const { owner } = claim ? await claimWebsiteLead(this.prisma, id, actor.id) : (await websiteLeadOwners(this.prisma, [id])).get(id)!;
    if (owner && owner.id !== actor.id) {
      throw new ForbiddenException(`${owner.name} is answering this enquiry. Ask them to hand it over.`);
    }
  }
}
