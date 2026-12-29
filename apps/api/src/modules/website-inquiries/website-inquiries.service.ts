import { BadRequestException, ConflictException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { LeadActivityType, LeadSource, Prisma, WebsiteInquiry } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { ProjectAccessService } from '../../common/access/project-access.service';
import { LeadsService } from '../leads/leads.service';
import { IntakeInquiryDto } from './website-inquiry.dto';
import { assignToOwner, claimWebsiteLead } from './website-lead-owners';

const FORM_LABELS: Record<string, string> = {
  contact: 'Contact', interiors: 'Interiors', franchise: 'Franchise', collab: 'Collaboration',
  invest: 'Investment', brochure: 'Brochure request',
};

/** A claim left behind by a crash stops counting after this long. */
const CLAIM_MS = 60_000;

/** A lead in one of these is finished with, so a new enquiry starts a new lead. */
const CLOSED_STATUSES = ['CONVERTED', 'LOST', 'DEAD'];

export interface Viewer { userId: string; role: string; roles?: string[] }

/** "desiredProperty" → "Desired property". */
const label = (key: string) => {
  const words = key.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/[_-]+/g, ' ').toLowerCase();
  return words.charAt(0).toUpperCase() + words.slice(1);
};

/** The enquiry as a salesperson reads it on the lead. */
export function describeInquiry(q: Pick<WebsiteInquiry, 'form' | 'propertyName' | 'unitLabel' | 'buildingLabel' | 'details' | 'message'>): string {
  const lines = [`Website form: ${FORM_LABELS[q.form] ?? q.form}`];
  if (q.propertyName) lines.push(`Property: ${q.propertyName}`);
  const unit = unitText(q);
  if (unit) lines.push(unit);
  if (q.details && typeof q.details === 'object' && !Array.isArray(q.details)) {
    for (const [key, value] of Object.entries(q.details)) {
      if (value !== null && value !== undefined && value !== '') lines.push(`${label(key)}: ${String(value)}`);
    }
  }
  if (q.message?.trim()) lines.push('', q.message.trim());
  return lines.join('\n');
}

const unitText = (q: Pick<WebsiteInquiry, 'unitLabel' | 'buildingLabel'>) =>
  q.unitLabel ? [`Unit ${q.unitLabel}`, q.buildingLabel].filter(Boolean).join(' · ') : null;

/**
 * Turns forms sent on the public website into leads.
 *
 * The website pushes each form, and pushes it again until this answers 2xx, so `intake` is
 * safe to repeat: the website's id is unique, and one request at a time may claim a row.
 */
@Injectable()
export class WebsiteInquiriesService {
  private readonly logger = new Logger(WebsiteInquiriesService.name);

  constructor(
    private prisma: PrismaService,
    private leads: LeadsService,
    private access: ProjectAccessService,
  ) {}

  async intake(dto: IntakeInquiryDto): Promise<{ id: string; status: 'lead' | 'waiting' | 'done' }> {
    const { externalId, submittedAt, details, ...rest } = dto;
    const inquiry = await this.prisma.websiteInquiry.upsert({
      where: { externalId },
      create: { ...rest, externalId, submittedAt: new Date(submittedAt), details: details as Prisma.InputJsonValue },
      update: {},
    });
    if (inquiry.leadId || inquiry.dismissedAt) return { id: inquiry.id, status: 'done' };

    const project = await this.projectFor(inquiry.propertySlug);
    if (!project) return { id: inquiry.id, status: 'waiting' };

    // Nobody is signed in here. Attributed like a Calendly booking, to the oldest active user.
    const user = await this.prisma.user.findFirst({
      where: { isActive: true }, orderBy: { createdAt: 'asc' }, select: { id: true },
    });
    if (!user) throw new BadRequestException('No active user to attribute the enquiry to');
    await this.toLead(inquiry, project.id, user.id);
    return { id: inquiry.id, status: 'lead' };
  }

  /** The enquiries still waiting for someone to pick a project, newest first. */
  waiting() {
    return this.prisma.websiteInquiry.findMany({
      where: { leadId: null, dismissedAt: null },
      orderBy: { submittedAt: 'desc' },
      take: 100,
      select: {
        id: true, form: true, name: true, email: true, phone: true, message: true, details: true,
        propertySlug: true, propertyName: true, unitLabel: true, buildingLabel: true, submittedAt: true,
      },
    });
  }

  async assign(id: string, projectId: string, viewer: Viewer, remember = false) {
    const inquiry = await this.open(id);
    const project = await this.prisma.project.findFirst({ where: { id: projectId, deletedAt: null }, select: { id: true } });
    const allowed = !this.access.isScoped(viewer.role, viewer.roles) || (await this.access.isMember(viewer.userId, projectId));
    if (!project || !allowed) throw new NotFoundException('Project not found');

    const leadId = await this.toLead(inquiry, projectId, viewer.userId);
    // Sorting it onto a project is opening it.
    await claimWebsiteLead(this.prisma, inquiry.externalId, viewer.userId);
    if (remember && inquiry.propertySlug) await this.remember(inquiry.propertySlug, projectId);
    return { id, leadId };
  }

  /**
   * Someone opened a website lead on the Leads page. The first to do it answers it, unless a
   * colleague already opened the same enquiry on the Website page.
   */
  async openLead(leadId: string, viewer: Viewer) {
    const lead = await this.prisma.lead.findUnique({
      where: { id: leadId },
      select: { projectId: true, assignedTo: true, websiteInquiries: { orderBy: { submittedAt: 'asc' }, take: 1, select: { externalId: true } } },
    });
    const allowed = lead && (!this.access.isScoped(viewer.role, viewer.roles) || (await this.access.isMember(viewer.userId, lead.projectId)));
    if (!allowed) throw new NotFoundException('Lead not found');
    const enquiry = lead.websiteInquiries[0];
    if (!enquiry || lead.assignedTo) return { claimed: false };
    const { owner } = await claimWebsiteLead(this.prisma, enquiry.externalId, viewer.userId);
    return { claimed: owner?.id === viewer.userId, owner };
  }

  async dismiss(id: string, userId: string) {
    await this.open(id);
    const { count } = await this.prisma.websiteInquiry.updateMany({
      where: this.free(id),
      data: { dismissedAt: new Date(), dismissedById: userId },
    });
    if (!count) throw new ConflictException('Someone else has just dealt with this enquiry');
    return { id };
  }

  /** Not dealt with, and nobody is making it a lead right now. */
  private free(id: string): Prisma.WebsiteInquiryWhereInput {
    return {
      id, leadId: null, dismissedAt: null,
      OR: [{ claimedAt: null }, { claimedAt: { lt: new Date(Date.now() - CLAIM_MS) } }],
    };
  }

  private async open(id: string) {
    const inquiry = await this.prisma.websiteInquiry.findUnique({ where: { id } });
    if (!inquiry) throw new NotFoundException('Enquiry not found');
    if (inquiry.leadId || inquiry.dismissedAt) throw new ConflictException('Someone else has already dealt with this enquiry');
    return inquiry;
  }

  private async projectFor(slug: string | null) {
    if (!slug) return null;
    return this.prisma.project.findFirst({
      where: { deletedAt: null, OR: [{ websiteLeadSlugs: { has: slug } }, { websiteSlug: slug }] },
      orderBy: { createdAt: 'asc' },
      select: { id: true },
    });
  }

  /** One page feeds one project, so choosing a new one takes the page off the old. */
  private async remember(slug: string, projectId: string) {
    const holders = await this.prisma.project.findMany({
      where: { OR: [{ id: projectId }, { websiteLeadSlugs: { has: slug } }] },
      select: { id: true, websiteLeadSlugs: true },
    });
    await this.prisma.$transaction(
      holders.map((p) => {
        const others = p.websiteLeadSlugs.filter((s) => s !== slug);
        return this.prisma.project.update({
          where: { id: p.id },
          data: { websiteLeadSlugs: p.id === projectId ? [...others, slug] : others },
        });
      }),
    );
  }

  /**
   * Makes the lead, or adds the enquiry to the open lead the same person already has on
   * this project: a second form is news about that lead, not a second person.
   */
  private async toLead(inquiry: WebsiteInquiry, projectId: string, userId: string): Promise<string> {
    const { count } = await this.prisma.websiteInquiry.updateMany({
      where: this.free(inquiry.id),
      data: { claimedAt: new Date() },
    });
    if (!count) throw new ConflictException('This enquiry is already being added');

    try {
      const notes = describeInquiry(inquiry);
      const existing = await this.prisma.lead.findFirst({
        where: {
          projectId, status: { notIn: CLOSED_STATUSES },
          email: { equals: inquiry.email.trim(), mode: 'insensitive' },
        },
        orderBy: { createdAt: 'desc' },
        select: { id: true },
      });
      let leadId = existing?.id;
      if (leadId) {
        await this.leads.addActivity(leadId, userId, LeadActivityType.NOTE, `Sent another website enquiry.\n${notes}`, inquiry.submittedAt.toISOString());
      } else {
        const lead = await this.leads.create({
          projectId,
          name: inquiry.name,
          email: inquiry.email.trim(),
          phone: inquiry.phone ?? undefined,
          source: LeadSource.WEBSITE,
          unitId: await this.unitFor(projectId, inquiry.unitLabel),
          unitInterest: unitText(inquiry) ?? undefined,
          notes,
          createdBy: userId,
          createdAt: inquiry.submittedAt,
        });
        leadId = lead.id;
      }
      await this.prisma.websiteInquiry.update({ where: { id: inquiry.id }, data: { leadId, claimedAt: null } });
      // An editor may have opened it on the Website page while it waited for a project.
      await assignToOwner(this.prisma, leadId as string, inquiry.externalId);
      this.logger.log(`Website enquiry ${inquiry.externalId} → ${existing ? 'existing' : 'new'} lead ${leadId}`);
      return leadId as string;
    } catch (err) {
      await this.prisma.websiteInquiry.update({ where: { id: inquiry.id }, data: { claimedAt: null } }).catch(() => undefined);
      throw err;
    }
  }

  /** The tracker's unit, only when exactly one carries that number: a wrong unit is worse than none. */
  private async unitFor(projectId: string, unitLabel: string | null): Promise<string | undefined> {
    if (!unitLabel?.trim()) return undefined;
    const units = await this.prisma.unit.findMany({
      where: {
        unitNumber: { equals: unitLabel.trim(), mode: 'insensitive' }, deletedAt: null, mergedIntoId: null,
        building: { projectId, deletedAt: null },
      },
      select: { id: true },
      take: 2,
    });
    return units.length === 1 ? units[0].id : undefined;
  }
}
