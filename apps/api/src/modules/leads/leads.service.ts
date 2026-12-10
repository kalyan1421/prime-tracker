import {
  Injectable, Logger, NotFoundException, BadRequestException, ForbiddenException,
} from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
// The SAME parser the Task/Unit/Project comments and the Update Board use. Writing a
// second one is how two surfaces end up disagreeing about what "@Sarah Chen" means.
import { resolveMentions } from '../comments/mentions';
import { NotificationsService } from '../notifications/notifications.service';
import { ProjectAccessService } from '../../common/access/project-access.service';
import { LeasesService } from '../leases/leases.service';
import { DealEventService } from '../../common/utils/deal-event.service';
import { normalizeSource, otherName, sourceOfChannel } from '../../common/channels/channels';
import { CampaignChannel, LeadSource, LeadActivityType, LeadQuality, LeadTagKind, Prisma } from '@prisma/client';

/** A lead's full set of tags: every campaign and source, with the main one of each. */
export type LeadTagSet = {
  campaignIds: string[];
  primaryCampaignId?: string | null;
  sources: LeadSource[];
  primarySource?: LeadSource;
};

/**
 * Tags as every lead read returns them: main first, then in the order they were added.
 * The campaign is selected with its deletedAt so the panel can mark one that has since
 * been archived instead of silently dropping it.
 */
const TAGS_INCLUDE = {
  orderBy: [{ isPrimary: 'desc' as const }, { createdAt: 'asc' as const }],
  include: { campaign: { select: { id: true, name: true, channel: true, channelOther: true, deletedAt: true } } },
};

type TagRow = {
  id?: string;
  kind: LeadTagKind;
  campaignId: string | null;
  source: LeadSource | null;
  isPrimary: boolean;
  campaign?: { id: string; name: string; channel: string; deletedAt?: Date | null } | null;
};

@Injectable()
export class LeadsService {
  private readonly logger = new Logger(LeadsService.name);

  constructor(
    private prisma: PrismaService,
    private access: ProjectAccessService,
    private notifications: NotificationsService,
    private leases: LeasesService,
    private dealEvents: DealEventService,
  ) {}

  // ─────── Campaign and source tags (December plan, phase 2) ───────
  //
  // A lead can carry several campaigns and several sources. One of each is the MAIN one,
  // and the main one is mirrored into Lead.campaignId / Lead.source, which every existing
  // report and filter reads. So the invariant is: Lead.campaignId is the main CAMPAIGN tag
  // (or null when there are none), and Lead.source is the main SOURCE tag.
  //
  // Leads written by paths that predate tags (or that don't write them, like an import)
  // have the columns but no rows. Reads therefore merge the columns in (withTagView), and
  // the first write through here creates the missing rows.

  /**
   * Make the tag list agree with the lead's main campaign and source: present, first, and
   * the only ones marked main. Pure, so a lead that has no tag rows yet still reads right.
   */
  private withTagView<T extends {
    campaignId?: string | null;
    source?: LeadSource;
    campaign?: { id: string; name: string; channel: string } | null;
    tags?: TagRow[];
  }>(lead: T): T & { tags: TagRow[] } {
    const rows = (lead.tags ?? []).map((t) => ({
      ...t,
      isPrimary: t.kind === LeadTagKind.CAMPAIGN
        ? t.campaignId === (lead.campaignId ?? null)
        : t.source === lead.source,
    }));
    const out: TagRow[] = [];
    if (lead.source !== undefined && !rows.some((t) => t.source === lead.source)) {
      out.push({ kind: LeadTagKind.SOURCE, campaignId: null, source: lead.source, isPrimary: true });
    }
    if (lead.campaignId && !rows.some((t) => t.campaignId === lead.campaignId)) {
      out.push({
        kind: LeadTagKind.CAMPAIGN, campaignId: lead.campaignId, source: null, isPrimary: true,
        campaign: lead.campaign ?? null,
      });
    }
    // Main first within each kind; otherwise keep the stored order.
    const sorted = [...out, ...rows].sort((a, b) => Number(b.isPrimary) - Number(a.isPrimary));
    return { ...lead, tags: sorted };
  }

  /** The lead's tags as a set, with the lead's own columns taken as the main ones. */
  private async readTagSet(
    db: Prisma.TransactionClient | PrismaService, leadId: string,
  ): Promise<Required<LeadTagSet>> {
    const lead = await db.lead.findUnique({
      where: { id: leadId },
      select: { campaignId: true, source: true, tags: { orderBy: TAGS_INCLUDE.orderBy } },
    });
    if (!lead) throw new NotFoundException('Lead not found');
    const campaignIds = lead.tags.filter((t) => t.campaignId).map((t) => t.campaignId!);
    if (lead.campaignId && !campaignIds.includes(lead.campaignId)) campaignIds.unshift(lead.campaignId);
    const sources = lead.tags.filter((t) => t.source).map((t) => t.source!);
    if (!sources.includes(lead.source)) sources.unshift(lead.source);
    return { campaignIds, primaryCampaignId: lead.campaignId, sources, primarySource: lead.source };
  }

  /**
   * Replace a lead's tags with `next`, and mirror the main ones onto the lead. Only
   * campaigns the lead didn't already carry are checked as live: a campaign archived after
   * it was tagged must not make every later edit of the lead fail.
   */
  private async writeTagSet(
    tx: Prisma.TransactionClient, leadId: string, next: LeadTagSet, userId?: string,
  ) {
    const campaignIds = [...new Set(next.campaignIds)];
    const sources = [...new Set(next.sources.map(normalizeSource))];
    const primaryCampaignId = campaignIds.length === 0 ? null : (next.primaryCampaignId ?? campaignIds[0]);
    if (primaryCampaignId && !campaignIds.includes(primaryCampaignId)) {
      throw new BadRequestException("The main campaign must be one of the lead's campaigns");
    }
    // One list for channels and sources (client, 10 Dec 2026): a lead with a main campaign
    // came from that campaign's channel, so that is its main source. Nobody picks it twice.
    let primarySource = normalizeSource(next.primarySource) ?? sources[0];
    let sourceOther: string | null | undefined;
    if (primaryCampaignId) {
      const main = await tx.campaign.findUnique({
        where: { id: primaryCampaignId }, select: { channel: true, channelOther: true },
      });
      if (main) {
        primarySource = sourceOfChannel(main.channel);
        sourceOther = main.channel === 'OTHER' ? main.channelOther : null;
        if (!sources.includes(primarySource)) sources.unshift(primarySource);
      }
    }
    if (sources.length === 0) throw new BadRequestException('A lead needs at least one source');
    if (!sources.includes(primarySource)) {
      throw new BadRequestException("The main source must be one of the lead's sources");
    }
    if (sourceOther === undefined && primarySource !== 'OTHER') sourceOther = null;

    const lead = await tx.lead.findUnique({
      where: { id: leadId },
      select: { campaignId: true, tags: { select: { id: true, kind: true, campaignId: true, source: true } } },
    });
    if (!lead) throw new NotFoundException('Lead not found');

    const known = new Set(lead.tags.filter((t) => t.campaignId).map((t) => t.campaignId!));
    if (lead.campaignId) known.add(lead.campaignId);
    const fresh = campaignIds.filter((id) => !known.has(id));
    if (fresh.length) {
      const live = await tx.campaign.count({ where: { id: { in: fresh }, deletedAt: null } });
      if (live !== fresh.length) throw new BadRequestException('Campaign not found or has been deleted');
    }

    const keepC = new Set(campaignIds);
    const keepS = new Set<LeadSource>(sources);
    const stale = lead.tags.filter((t) =>
      t.kind === LeadTagKind.CAMPAIGN ? !keepC.has(t.campaignId!) : !keepS.has(t.source!));
    if (stale.length) await tx.leadTag.deleteMany({ where: { id: { in: stale.map((t) => t.id) } } });

    const haveC = new Set(lead.tags.filter((t) => t.campaignId).map((t) => t.campaignId!));
    const haveS = new Set(lead.tags.filter((t) => t.source).map((t) => t.source!));
    const createdBy = userId ?? null;
    const rows: Prisma.LeadTagCreateManyInput[] = [
      ...campaignIds.filter((id) => !haveC.has(id)).map((campaignId) => ({
        leadId, kind: LeadTagKind.CAMPAIGN, campaignId, isPrimary: false, createdBy,
      })),
      ...sources.filter((s) => !haveS.has(s)).map((source) => ({
        leadId, kind: LeadTagKind.SOURCE, source, isPrimary: false, createdBy,
      })),
    ];
    if (rows.length) await tx.leadTag.createMany({ data: rows });

    await tx.leadTag.updateMany({ where: { leadId }, data: { isPrimary: false } });
    await tx.leadTag.updateMany({
      where: {
        leadId,
        OR: [{ source: primarySource }, ...(primaryCampaignId ? [{ campaignId: primaryCampaignId }] : [])],
      },
      data: { isPrimary: true },
    });
    await tx.lead.update({
      where: { id: leadId },
      data: { campaignId: primaryCampaignId, source: primarySource, ...(sourceOther !== undefined ? { sourceOther } : {}) },
    });
  }

  /** PUT /leads/:id/tags — replace the whole set. */
  /**
   * PUT /leads/:id/quality — sales' verdict on a lead (Ads phase 2, PRD R10): good fit, not a
   * fit, spam or duplicate, with an optional reason. null clears it. Spam and duplicates
   * leave the campaign's lead count and cost per lead.
   */
  async setQuality(leadId: string, input: { quality: LeadQuality | null; reason?: string | null }, userId: string) {
    const lead = await this.prisma.lead.findUnique({ where: { id: leadId }, select: { id: true, quality: true, qualityReason: true } });
    if (!lead) throw new NotFoundException('Lead not found');
    const reason = input.quality ? (input.reason?.trim() || null) : null;
    if (reason && reason.length > 300) throw new BadRequestException('Keep the reason under 300 characters');
    const updated = await this.prisma.lead.update({
      where: { id: leadId },
      data: {
        quality: input.quality,
        qualityReason: reason,
        qualityBy: input.quality ? userId : null,
        qualityAt: input.quality ? new Date() : null,
      },
      select: { id: true, quality: true, qualityReason: true, qualityAt: true },
    });
    return { ...updated, qualityAt: updated.qualityAt?.toISOString() ?? null, previous: lead.quality };
  }

  async setTags(leadId: string, next: LeadTagSet, userId?: string) {
    await this.findById(leadId);
    await this.prisma.$transaction((tx) => this.writeTagSet(tx, leadId, next, userId));
    return this.findById(leadId);
  }

  /**
   * POST /leads/bulk-tags — add tags to many leads. Adds only: nothing is removed and a
   * lead's main tags stay main. A lead with no campaign yet takes the first one given as
   * its main, so a freshly tagged batch shows up under that campaign straight away.
   *
   * There's no :id for ProjectAccessGuard to resolve, so the viewer's project scope is
   * applied here: every lead must be inside it, or nothing is written.
   */
  async bulkTag(
    input: { leadIds: string[]; campaignIds?: string[]; sources?: LeadSource[] },
    viewer?: { userId: string; role: string; roles?: string[] },
  ) {
    const campaignIds = [...new Set(input.campaignIds ?? [])];
    const sources = [...new Set((input.sources ?? []).map(normalizeSource))];
    if (campaignIds.length === 0 && sources.length === 0) {
      throw new BadRequestException('Pick at least one campaign or source to add');
    }
    const leadIds = [...new Set(input.leadIds)];
    const scopeIds = await this.access.listProjectScope(viewer);
    const leads = await this.prisma.lead.findMany({
      where: {
        id: { in: leadIds },
        project: { deletedAt: null },
        ...(scopeIds ? { projectId: { in: scopeIds } } : {}),
      },
      select: { id: true, campaignId: true, source: true },
    });
    if (leads.length !== leadIds.length) {
      throw new NotFoundException('Some of these leads were not found, or are on projects you are not on');
    }
    let first: { channel: CampaignChannel; channelOther: string | null } | null = null;
    if (campaignIds.length) {
      const live = await this.prisma.campaign.findMany({
        where: { id: { in: campaignIds }, deletedAt: null }, select: { id: true, channel: true, channelOther: true },
      });
      if (live.length !== campaignIds.length) throw new BadRequestException('Campaign not found or has been deleted');
      first = live.find((c) => c.id === campaignIds[0]) ?? null;
    }
    // A lead with no campaign yet takes the first one as its main, and so that campaign's
    // channel as its main source (shared list, 10 Dec 2026).
    const firstSource = first ? sourceOfChannel(first.channel) : null;

    const createdBy = viewer?.userId ?? null;
    const seen = new Set<string>();
    const rows: Prisma.LeadTagCreateManyInput[] = [];
    const push = (r: Prisma.LeadTagCreateManyInput) => {
      const key = `${r.leadId}|${r.campaignId ?? ''}|${r.source ?? ''}`;
      if (seen.has(key)) return;
      seen.add(key);
      rows.push(r);
    };
    for (const l of leads) {
      // The lead's current main tags first, so a lead that predates tags gets its rows
      // (marked main) before anything is added next to them.
      push({ leadId: l.id, kind: LeadTagKind.SOURCE, source: l.source, isPrimary: true, createdBy });
      if (l.campaignId) push({ leadId: l.id, kind: LeadTagKind.CAMPAIGN, campaignId: l.campaignId, isPrimary: true, createdBy });
      campaignIds.forEach((campaignId, i) => push({
        leadId: l.id, kind: LeadTagKind.CAMPAIGN, campaignId,
        isPrimary: !l.campaignId && i === 0, createdBy,
      }));
      if (firstSource && !l.campaignId) push({ leadId: l.id, kind: LeadTagKind.SOURCE, source: firstSource, isPrimary: true, createdBy });
      for (const source of sources) push({ leadId: l.id, kind: LeadTagKind.SOURCE, source, isPrimary: false, createdBy });
    }

    const noCampaign = leads.filter((l) => !l.campaignId).map((l) => l.id);
    await this.prisma.$transaction(async (tx) => {
      await tx.leadTag.createMany({ data: rows, skipDuplicates: true });
      if (campaignIds.length && noCampaign.length) {
        await tx.lead.updateMany({
          where: { id: { in: noCampaign }, campaignId: null },
          data: {
            campaignId: campaignIds[0],
            ...(first ? { source: sourceOfChannel(first.channel), sourceOther: first.channel === 'OTHER' ? first.channelOther : null } : {}),
          },
        });
        // The old main source stays as one of the lead's sources, no longer the main one.
        if (firstSource) {
          await tx.leadTag.updateMany({
            where: { leadId: { in: noCampaign }, kind: LeadTagKind.SOURCE, source: { not: firstSource } },
            data: { isPrimary: false },
          });
        }
      }
    });
    return { updated: leads.length };
  }

  /** A broker named on a lead must exist and not be archived. */
  private async assertBroker(brokerId?: string | null) {
    if (!brokerId) return;
    const broker = await this.prisma.broker.findFirst({ where: { id: brokerId, deletedAt: null }, select: { id: true } });
    if (!broker) throw new BadRequestException('Broker not found or has been archived');
  }

  /**
   * followUpDate arrives as a string from the API and must reach Prisma as a Date (or an
   * explicit null to CLEAR it). `undefined` means "not supplied — leave it alone", which is
   * a different thing from null and must not be collapsed into one.
   *
   * Empty string is treated as a clear: the web forms hold state as Record<string,string>,
   * so a cleared date input is '' rather than null, and 400-ing on that would make the
   * field impossible to unset from the UI.
   */
  private normalizeFollowUpDate(value: string | null | undefined): Date | null | undefined {
    if (value === undefined) return undefined;
    if (value === null || value === '') return null;
    const d = new Date(value);
    if (Number.isNaN(d.getTime())) {
      throw new BadRequestException(`Invalid follow-up date "${value}"`);
    }
    return d;
  }

  async findAll(params: {
    projectId?: string;
    status?: string;
    assignedTo?: string;
    unassigned?: boolean;
    unitId?: string;
    buildingId?: string;
    campaignId?: string;
    brokerId?: string;
    /** LeadSource. Validated against the enum before use — see the note in the body. */
    source?: string;
    /** CustomOption "lead_via" value. Free text by design, so no enum guard applies. */
    via?: string;
    /** Inclusive upper bound on followUpDate — the "follow-ups due by" queue. */
    followUpBefore?: string;
    search?: string;
    viewer?: { userId: string; role: string; roles?: string[] };
  } = {}) {
    const {
      projectId, status, assignedTo, unassigned, unitId, buildingId, campaignId, brokerId,
      source, via, followUpBefore, search, viewer,
    } = params;

    // Archiving a project soft-deletes the PROJECT ROW ONLY, so a Lead under it stays
    // deletedAt: null forever — without this, an archived project's leads kept showing in
    // the cross-project /api/leads list (same gap already fixed on Site Tracker, the
    // exceptions feed, and the construction rollup).
    const where: Prisma.LeadWhereInput = { project: { deletedAt: null } };
    if (projectId) where.projectId = projectId;
    else {
      // Scoped field roles (Sales/Marketing/PM) only see leads in their member projects.
      const scopeIds = await this.access.listProjectScope(viewer, projectId);
      if (scopeIds) where.projectId = { in: scopeIds };
    }
    if (status) where.status = status;
    if (unassigned) where.assignedTo = null;
    else if (assignedTo) where.assignedTo = assignedTo;
    if (unitId) where.unitId = unitId;
    if (buildingId) where.buildingId = buildingId;
    // Campaign and source match a lead's MAIN value or any of its tags. The column half
    // keeps leads that have no tag rows yet (see withTagView) in the result.
    const and: Prisma.LeadWhereInput[] = [];
    if (campaignId) and.push({ OR: [{ campaignId }, { tags: { some: { campaignId } } }] });
    if (brokerId) where.brokerId = brokerId;
    // `source` was accepted by the web hook's param type and then silently DROPPED here,
    // so filtering by source returned every lead instead of none of the wrong ones. A
    // filter that quietly widens its result set is worse than a missing one, because the
    // UI looks like it worked. Guarded against the enum rather than passed straight to
    // Prisma: an unknown string would throw a 500 on a user-supplied query param.
    if (source) {
      if (!(source in LeadSource)) {
        throw new BadRequestException(`Unknown lead source "${source}"`);
      }
      and.push({ OR: [{ source: source as LeadSource }, { tags: { some: { source: source as LeadSource } } }] });
    }
    if (and.length) where.AND = and;
    if (via) where.via = via;
    if (followUpBefore) {
      const bound = new Date(followUpBefore);
      if (Number.isNaN(bound.getTime())) {
        throw new BadRequestException(`Invalid followUpBefore date "${followUpBefore}"`);
      }
      // Inclusive: "due by the 30th" must include the 30th. followUpDate is a DATE column
      // so it reads back at local midnight; lte the same midnight is the whole day.
      where.followUpDate = { not: null, lte: bound };
    }
    if (search) {
      where.OR = [
        { name: { contains: search, mode: 'insensitive' } },
        { email: { contains: search, mode: 'insensitive' } },
        { phone: { contains: search, mode: 'insensitive' } },
      ];
    }

    const leads = await this.prisma.lead.findMany({
      where,
      include: {
        project: { select: { id: true, name: true } },
        unit: { select: { id: true, unitNumber: true, buildingId: true } },
        building: { select: { id: true, name: true } },
        campaign: { select: { id: true, name: true, channel: true, channelOther: true } },
        tags: TAGS_INCLUDE,
        broker: { select: { id: true, name: true } },
        assignedUser: { select: { id: true, name: true, avatarUrl: true } },
        createdByUser: { select: { id: true, name: true } },
        _count: { select: { activities: true } },
        // When the caller scopes to a specific unit or building, include the activity
        // feed so the panel can render a merged timeline without N+1 fetches.
        // Skipped for unscoped lists to keep payload lean.
        ...((unitId || buildingId) ? { activities: { orderBy: { createdAt: 'desc' as const }, take: 20, include: { createdByUser: { select: { id: true, name: true, avatarUrl: true } } } } } : {}),
      },
      orderBy: { updatedAt: 'desc' },
    });

    return this.withCallSummary(leads.map((l) => this.withTagView(l)));
  }

  /**
   * Attach "called N times" and "last call + its note" to a list of leads.
   *
   * TWO queries for the whole page, not one per lead. The count comes from a groupBy and
   * the latest call from a `distinct` read (DISTINCT ON in Postgres) — both served by the
   * (leadId, type, occurredAt) index. Fetching every call row and reducing in JS would
   * have meant pulling thousands of rows to show one line each.
   */
  private async withCallSummary<T extends { id: string }>(leads: T[]) {
    if (leads.length === 0) return leads as Array<T & { callCount: number; lastCall: any }>;
    const ids = leads.map((l) => l.id);

    const [counts, latest] = await Promise.all([
      this.prisma.leadActivity.groupBy({
        by: ['leadId'],
        where: { leadId: { in: ids }, type: LeadActivityType.CALL },
        _count: { _all: true },
      }),
      this.prisma.leadActivity.findMany({
        where: { leadId: { in: ids }, type: LeadActivityType.CALL },
        // leadId first so Postgres can use DISTINCT ON; occurredAt desc makes the row it
        // keeps per lead the most recent call.
        orderBy: [{ leadId: 'asc' }, { occurredAt: 'desc' }],
        distinct: ['leadId'],
        select: { leadId: true, occurredAt: true, note: true },
      }),
    ]);

    const countBy = new Map(counts.map((c) => [c.leadId, c._count._all]));
    const lastBy = new Map(latest.map((a) => [a.leadId, a]));

    return leads.map((l) => ({
      ...l,
      callCount: countBy.get(l.id) ?? 0,
      lastCall: lastBy.get(l.id)
        ? { occurredAt: lastBy.get(l.id)!.occurredAt, note: lastBy.get(l.id)!.note }
        : null,
    }));
  }

  async findById(id: string) {
    const lead = await this.prisma.lead.findUnique({
      where: { id },
      include: {
        project: { select: { id: true, name: true } },
        unit: { select: { id: true, unitNumber: true, buildingId: true } },
        building: { select: { id: true, name: true } },
        campaign: { select: { id: true, name: true, channel: true, channelOther: true } },
        tags: TAGS_INCLUDE,
        broker: { select: { id: true, name: true } },
        // What this lead turned into, for the "Won via" side of the thread.
        leases: { select: { id: true, tenantName: true, status: true, unitId: true, buildingId: true } },
        convertedToSale: { select: { id: true, status: true, unitId: true, buildingId: true } },
        assignedUser: { select: { id: true, name: true, avatarUrl: true } },
        createdByUser: { select: { id: true, name: true } },
        activities: {
          include: { createdByUser: { select: { id: true, name: true, avatarUrl: true } } },
          orderBy: { createdAt: 'desc' },
        },
        unitInterests: {
          include: { unit: { select: { id: true, unitNumber: true, buildingId: true, status: true } } },
          orderBy: { createdAt: 'asc' },
        },
      },
    });
    if (!lead) throw new NotFoundException('Lead not found');
    return this.withTagView(lead);
  }

  // ─────── Multi-unit interest / per-unit waitlist ───────

  /** Record that a lead is interested in a unit (idempotent on lead+unit). */
  /**
   * Keep the lead's primary unit visible in "Units of interest".
   *
   * Lead.unitId (the single primary link) and LeadUnitInterest (the many-to-many
   * waitlist) are different things, and nothing joined them — so a lead showing
   * "Unit 102" on its card still read "Not on any unit waitlist yet" in its detail
   * panel. Whatever the modelling intent, a unit the lead is explicitly attached to
   * IS a unit they are interested in, so the primary link is mirrored into the list.
   *
   * Idempotent (unique on leadId+unitId) and never removes rows: de-selecting the
   * primary unit leaves the interest behind, which is right — interest outlives the
   * current link, and removing it is an explicit action in the panel.
   */
  private async mirrorPrimaryUnitAsInterest(leadId: string, unitId?: string | null) {
    if (!unitId) return;
    try {
      await this.prisma.leadUnitInterest.upsert({
        where: { leadId_unitId: { leadId, unitId } },
        create: { leadId, unitId },
        update: {},
      });
    } catch {
      // Never fail the lead write over the mirror — the link itself is what matters.
    }
  }

  async addInterest(leadId: string, unitId: string, note?: string) {
    if (!unitId) throw new BadRequestException('unitId is required');
    const [lead, unit] = await Promise.all([
      this.prisma.lead.findUnique({ where: { id: leadId }, select: { id: true } }),
      this.prisma.unit.findUnique({ where: { id: unitId }, select: { id: true } }),
    ]);
    if (!lead) throw new NotFoundException('Lead not found');
    if (!unit) throw new NotFoundException('Unit not found');
    return this.prisma.leadUnitInterest.upsert({
      where: { leadId_unitId: { leadId, unitId } },
      create: { leadId, unitId, note },
      update: { note },
      include: { unit: { select: { id: true, unitNumber: true, status: true } } },
    });
  }

  /** Remove a lead↔unit interest by the join-row id. */
  async removeInterest(interestId: string) {
    const existing = await this.prisma.leadUnitInterest.findUnique({ where: { id: interestId } });
    if (!existing) throw new NotFoundException('Interest not found');
    return this.prisma.leadUnitInterest.delete({ where: { id: interestId } });
  }

  /** Waitlist / demand for a unit: every lead that has expressed interest, oldest first. */
  async unitWaitlist(unitId: string) {
    if (!unitId) throw new BadRequestException('unitId is required');
    const interests = await this.prisma.leadUnitInterest.findMany({
      // Exclude interests whose unit has been archived/merged away.
      where: { unitId, unit: { deletedAt: null } },
      orderBy: { createdAt: 'asc' },
      include: {
        lead: {
          select: {
            id: true, name: true, email: true, phone: true, status: true, budget: true,
            assignedUser: { select: { id: true, name: true } },
          },
        },
      },
    });
    return interests.map((i, idx) => ({
      interestId: i.id,
      position: idx + 1,
      note: i.note,
      addedAt: i.createdAt,
      lead: i.lead,
    }));
  }

  async create(data: {
    projectId: string;
    name?: string;
    email?: string;
    phone?: string;
    /** Optional when a campaign is given: the lead then came from the campaign's channel. */
    source?: LeadSource;
    /** The source's name when it is OTHER. */
    sourceOther?: string | null;
    status?: string;
    unitId?: string;
    buildingId?: string;
    unitInterest?: string;
    budget?: number;
    notes?: string;
    assignedTo?: string;
    createdBy: string;
    // Sprint 2 — campaign attribution
    campaignId?: string;
    utmSource?: string;
    utmMedium?: string;
    utmCampaign?: string;
    utmContent?: string;
    // Declared rather than left to ride the ...rest spread. An undeclared field reaching
    // Prisma is the accident this file's DTO comment documents; it compiles, works, and
    // breaks silently the moment anything tightens. See normalizeFollowUpDate below.
    followUpDate?: string | null;
    via?: string | null;
    brokerId?: string;
  }) {
    const { budget, unitId, buildingId, campaignId, followUpDate, source: sentSource, sourceOther: sentOther, ...rest } = data;
    await this.assertBroker(data.brokerId);
    if (unitId && buildingId) {
      throw new BadRequestException('A lead can attach to either a unit or a building, not both');
    }
    // If campaignId not provided but utmCampaign is, try to resolve to an active
    // campaign matching by name (case-insensitive). Falls back to raw passthrough
    // if no match — utm* fields remain populated for later reconstruction.
    let resolvedCampaignId = campaignId;
    if (!resolvedCampaignId && data.utmCampaign) {
      const match = await this.prisma.campaign.findFirst({
        where: { name: { equals: data.utmCampaign, mode: 'insensitive' }, deletedAt: null },
        select: { id: true },
      });
      if (match) resolvedCampaignId = match.id;
    }
    // Where it came from: the campaign's channel when there is a campaign (one list for
    // both, 10 Dec 2026), else the source picked. A source sent alongside a campaign is
    // kept as a second source tag rather than dropped.
    let source = normalizeSource(sentSource);
    let sourceOther: string | null;
    let extraSource: LeadSource | null = null;
    if (resolvedCampaignId) {
      const campaign = await this.prisma.campaign.findFirst({
        where: { id: resolvedCampaignId, deletedAt: null },
        select: { id: true, channel: true, channelOther: true },
      });
      if (!campaign) throw new BadRequestException('Campaign not found or has been deleted');
      const fromCampaign = sourceOfChannel(campaign.channel);
      if (source && source !== fromCampaign) extraSource = source;
      source = fromCampaign;
      sourceOther = campaign.channel === 'OTHER' ? campaign.channelOther : null;
    } else {
      if (!source) throw new BadRequestException('Pick where the lead came from: a campaign or a source');
      sourceOther = otherName('source', source, undefined, sentOther) ?? null;
    }
    if (unitId) {
      const unit = await this.prisma.unit.findFirst({
        where: { id: unitId, building: { projectId: data.projectId } },
        select: { id: true },
      });
      if (!unit) throw new BadRequestException('Unit does not belong to the specified project');
    }
    if (buildingId) {
      const building = await this.prisma.building.findFirst({
        where: { id: buildingId, projectId: data.projectId },
        select: { id: true },
      });
      if (!building) throw new BadRequestException('Building does not belong to the specified project');
    }
    const created = await this.prisma.lead.create({
      data: {
        ...rest,
        source,
        sourceOther,
        unitId: unitId ?? null,
        buildingId: buildingId ?? null,
        campaignId: resolvedCampaignId ?? null,
        budget: budget !== undefined ? budget : undefined,
        followUpDate: this.normalizeFollowUpDate(followUpDate) ?? null,
        status: data.status ?? 'NEW',
        // The main source and campaign as tag rows from the start, so nothing has to
        // backfill them later.
        tags: {
          create: [
            { kind: LeadTagKind.SOURCE, source, isPrimary: true, createdBy: data.createdBy },
            ...(extraSource ? [{ kind: LeadTagKind.SOURCE, source: extraSource, isPrimary: false, createdBy: data.createdBy }] : []),
            ...(resolvedCampaignId
              ? [{ kind: LeadTagKind.CAMPAIGN, campaignId: resolvedCampaignId, isPrimary: true, createdBy: data.createdBy }]
              : []),
          ],
        },
      },
      include: {
        project: { select: { id: true, name: true } },
        unit: { select: { id: true, unitNumber: true, buildingId: true } },
        building: { select: { id: true, name: true } },
        campaign: { select: { id: true, name: true, channel: true, channelOther: true } },
        tags: TAGS_INCLUDE,
        broker: { select: { id: true, name: true } },
        assignedUser: { select: { id: true, name: true } },
        createdByUser: { select: { id: true, name: true } },
      },
    });
    await this.mirrorPrimaryUnitAsInterest(created.id, created.unitId);
    return this.withTagView(created);
  }

  async update(id: string, data: {
    name?: string;
    email?: string;
    phone?: string;
    source?: LeadSource;
    sourceOther?: string | null;
    status?: string;
    unitId?: string | null;
    buildingId?: string | null;
    unitInterest?: string;
    budget?: number;
    notes?: string;
    assignedTo?: string | null;
    // Was reaching Prisma only because the body was never whitelisted. Declared now,
    // so re-attributing a lead survives the DTO added alongside this.
    campaignId?: string | null;
    followUpDate?: string | null;
    via?: string | null;
    brokerId?: string | null;
  }, userId?: string) {
    const existing = await this.findById(id);
    const { budget, unitId, buildingId, followUpDate, campaignId, source: sentSource, sourceOther: sentOther, ...rest } = data;
    const source = normalizeSource(sentSource);
    if (data.brokerId && data.brokerId !== existing.brokerId) await this.assertBroker(data.brokerId);

    // The form's single Campaign and Source fields edit the MAIN tag. Changing one swaps
    // the main tag for the new value and leaves the lead's other tags alone; clearing the
    // campaign promotes the next campaign tag, if there is one. Sent unchanged (the form
    // always posts both), they touch nothing.
    const campaignChanged = campaignId !== undefined && (campaignId || null) !== (existing.campaignId ?? null);
    const sourceChanged = source !== undefined && source !== existing.source;

    // A lead attaches to a unit XOR a building, so SETTING one implicitly clears the
    // other — moving a lead from a building to a unit is a switch, not an error.
    //
    // Previously the caller had to send the opposite side as null itself. The project
    // Leads tab has no Building field and so never could, which made "pick a unit" on a
    // building-linked lead fail with "A lead can attach to either a unit or a building,
    // not both" — an error about a combination the user never asked for. Resolving it
    // here fixes every caller rather than one form.
    const clearsBuilding = unitId !== undefined && unitId !== null;
    const clearsUnit = buildingId !== undefined && buildingId !== null;
    const nextUnitId = clearsUnit ? null : unitId;
    const nextBuildingId = clearsBuilding ? null : buildingId;

    const effectiveUnitId = nextUnitId === undefined ? existing.unitId : nextUnitId;
    const effectiveBuildingId = nextBuildingId === undefined ? existing.buildingId : nextBuildingId;
    if (effectiveUnitId && effectiveBuildingId) {
      throw new BadRequestException('A lead can attach to either a unit or a building, not both');
    }
    if (unitId) {
      const unit = await this.prisma.unit.findFirst({
        where: { id: unitId, building: { projectId: existing.projectId } },
        select: { id: true },
      });
      if (!unit) throw new BadRequestException('Unit does not belong to this lead\'s project');
    }
    if (buildingId) {
      const building = await this.prisma.building.findFirst({
        where: { id: buildingId, projectId: existing.projectId },
        select: { id: true },
      });
      if (!building) throw new BadRequestException('Building does not belong to this lead\'s project');
    }
    const updated = await this.prisma.$transaction(async (tx) => {
      let mainCampaign: string | null = existing.campaignId ?? null;
      if (campaignChanged || sourceChanged) {
        const set = await this.readTagSet(tx, id);
        if (campaignChanged) {
          const others = set.campaignIds.filter((c) => c !== existing.campaignId && c !== campaignId);
          set.campaignIds = campaignId ? [campaignId, ...others] : others;
          set.primaryCampaignId = campaignId || others[0] || null;
        }
        if (sourceChanged) {
          const others = set.sources.filter((s) => s !== existing.source && s !== source);
          set.sources = [source!, ...others];
          set.primarySource = source!;
        }
        await this.writeTagSet(tx, id, set, userId);
        mainCampaign = set.primaryCampaignId ?? (set.campaignIds[0] || null);
      }
      // The typed name for Other, when the source was picked rather than taken from a
      // main campaign (writeTagSet copied the campaign's then).
      const named = mainCampaign ? undefined : otherName('source', source, existing.source, sentOther);
      return tx.lead.update({
        where: { id },
        data: {
          ...rest,
          ...(named !== undefined ? { sourceOther: named } : {}),
          ...(nextUnitId !== undefined ? { unitId: nextUnitId } : {}),
          ...(nextBuildingId !== undefined ? { buildingId: nextBuildingId } : {}),
          budget: budget !== undefined ? budget : undefined,
          // Spread conditionally: an absent key must leave the stored date untouched, while
          // an explicit null clears it. Assigning `undefined` unconditionally would be fine
          // for Prisma but hides the distinction from anyone reading this.
          ...(followUpDate !== undefined
            ? { followUpDate: this.normalizeFollowUpDate(followUpDate) }
            : {}),
        },
        include: {
          project: { select: { id: true, name: true } },
          unit: { select: { id: true, unitNumber: true, buildingId: true } },
          building: { select: { id: true, name: true } },
          campaign: { select: { id: true, name: true, channel: true, channelOther: true } },
          tags: TAGS_INCLUDE,
          broker: { select: { id: true, name: true } },
          assignedUser: { select: { id: true, name: true } },
          createdByUser: { select: { id: true, name: true } },
        },
      });
    });
    await this.mirrorPrimaryUnitAsInterest(id, updated.unitId);
    return this.withTagView(updated);
  }

  async delete(id: string) {
    await this.findById(id);
    return this.prisma.lead.delete({ where: { id } });
  }

  // ---- Dashboard (Sprint 3) ----

  /**
   * Aggregated dashboard payload — pipeline funnel, source breakdown, stale leads,
   * recent activity, and overall conversion rate. One query path per concern so we
   * don't repeat scans; everything filterable by projectId when scoped.
   */
  async dashboard(params: { projectId?: string; viewer?: { userId: string; role: string; roles?: string[] } } = {}) {
    const { projectId, viewer } = params;
    const where: Prisma.LeadWhereInput = projectId ? { projectId } : {};
    if (!projectId) {
      const scopeIds = await this.access.listProjectScope(viewer, projectId);
      if (scopeIds) where.projectId = { in: scopeIds };
    }

    // Pipeline funnel — count grouped by status.
    const byStatusRows = await this.prisma.lead.groupBy({
      by: ['status'],
      where,
      _count: { _all: true },
    });
    const byStatus: Record<string, number> = {};
    for (const row of byStatusRows) byStatus[row.status] = row._count._all;

    // Source breakdown — count grouped by source.
    const bySourceRows = await this.prisma.lead.groupBy({
      by: ['source'],
      where,
      _count: { _all: true },
    });
    const bySource = bySourceRows.map((r) => ({ source: r.source, count: r._count._all }))
      .sort((a, b) => b.count - a.count);

    // Conversion rate — CONVERTED count / total non-LOST/DEAD.
    const totalActive = Object.entries(byStatus)
      .filter(([s]) => !['LOST', 'DEAD'].includes(s))
      .reduce((sum, [, n]) => sum + n, 0);
    const converted = byStatus['CONVERTED'] ?? 0;
    const conversionRate = totalActive > 0 ? converted / totalActive : null;

    // Stale leads — no activity (lead.updatedAt is bumped on activity log) in 14+ days
    // and not in a terminal status. Surfaces what's rotting.
    const staleCutoff = new Date(Date.now() - 14 * 86_400_000);
    const staleWhere: Prisma.LeadWhereInput = {
      ...where,
      updatedAt: { lt: staleCutoff },
      status: { notIn: ['CONVERTED', 'LOST', 'DEAD'] },
    };
    // The list below is capped at 10 for display; the KPI tile needs the true total,
    // not the length of the capped list (which silently ceilinged at 10).
    const [staleLeadsCount, staleLeads] = await Promise.all([
      this.prisma.lead.count({ where: staleWhere }),
      this.prisma.lead.findMany({
        where: staleWhere,
        select: {
          id: true,
          name: true,
          status: true,
          source: true,
          updatedAt: true,
          project: { select: { id: true, name: true } },
          assignedUser: { select: { id: true, name: true } },
        },
        orderBy: { updatedAt: 'asc' },
        take: 10,
      }),
    ]);

    // Recent activity — across all leads in scope, last 15 events. Scoped the same way
    // `where` above is: an unscoped projectId param previously fell through to `{}`,
    // leaking activity from projects outside a restricted viewer's access.
    const recentActivity = await this.prisma.leadActivity.findMany({
      where: { lead: where },
      select: {
        id: true,
        type: true,
        note: true,
        createdAt: true,
        lead: { select: { id: true, name: true, status: true, projectId: true } },
        createdByUser: { select: { id: true, name: true } },
      },
      orderBy: { createdAt: 'desc' },
      take: 15,
    });

    // Attribution health — how many leads have a unit/building/campaign link.
    // Surfaces the gap when leads aren't connected (the original complaint).
    const totalLeads = Object.values(byStatus).reduce((s, n) => s + n, 0);
    const [withUnit, withBuilding, withCampaign] = await Promise.all([
      this.prisma.lead.count({ where: { ...where, unitId: { not: null } } }),
      this.prisma.lead.count({ where: { ...where, buildingId: { not: null } } }),
      this.prisma.lead.count({ where: { ...where, campaignId: { not: null } } }),
    ]);

    return {
      totalLeads,
      byStatus,
      bySource,
      conversionRate,
      attribution: {
        withUnit, withBuilding, withCampaign,
        unattached: totalLeads - withUnit - withBuilding,
      },
      staleLeads,
      staleLeadsCount,
      recentActivity,
    };
  }

  // ---- Activities ----

  async getActivities(leadId: string) {
    await this.findById(leadId);
    return this.prisma.leadActivity.findMany({
      where: { leadId },
      include: { createdByUser: { select: { id: true, name: true, avatarUrl: true } } },
      // Ordered by WHEN IT HAPPENED, not when it was typed. A call back-dated to last
      // Tuesday belongs at last Tuesday in the timeline, otherwise catching up on a week's
      // notes rewrites the apparent order of the whole conversation.
      orderBy: [{ occurredAt: 'desc' }, { createdAt: 'desc' }],
    });
  }

  async addActivity(
    leadId: string, userId: string, type: LeadActivityType, note: string, occurredAt?: string,
  ) {
    await this.findById(leadId);

    const when = occurredAt ? this.parseOccurredAt(occurredAt) : undefined;

    const activity = await this.prisma.leadActivity.create({
      data: { leadId, createdBy: userId, type, note, ...(when ? { occurredAt: when } : {}) },
      include: { createdByUser: { select: { id: true, name: true, avatarUrl: true } } },
    });
    await this.prisma.lead.update({ where: { id: leadId }, data: { updatedAt: new Date() } });
    return activity;
  }

  /**
   * Author-only, the same rule as the discussion thread: the timeline is a record of who
   * did what, so one rep cannot rewrite another's logged call.
   *
   * Deliberately does NOT bump lead.updatedAt the way addActivity does. Fixing a typo in
   * last month's note is not contact with the lead, and bumping it would hide a genuinely
   * stale lead from the stale-lead triage.
   */
  async updateActivity(
    leadId: string,
    activityId: string,
    userId: string,
    data: { type?: LeadActivityType; note?: string; occurredAt?: string },
  ) {
    const existing = await this.prisma.leadActivity.findUnique({ where: { id: activityId } });
    // Checked against the lead in the URL as well: access scoping is resolved from that
    // lead, so an activity belonging to a different lead must not be editable through it.
    if (!existing || existing.leadId !== leadId) {
      throw new NotFoundException('Activity not found');
    }
    if (existing.createdBy !== userId) {
      throw new ForbiddenException('You can only edit activities you logged');
    }

    const update: Prisma.LeadActivityUpdateInput = {};
    if (data.type !== undefined) update.type = data.type;
    if (data.note !== undefined) {
      const note = data.note.trim();
      if (!note) throw new BadRequestException('An activity note cannot be empty');
      update.note = note;
    }
    if (data.occurredAt !== undefined) update.occurredAt = this.parseOccurredAt(data.occurredAt);

    return this.prisma.leadActivity.update({
      where: { id: activityId },
      data: update,
      include: { createdByUser: { select: { id: true, name: true, avatarUrl: true } } },
    });
  }

  private parseOccurredAt(occurredAt: string): Date {
    const when = new Date(occurredAt);
    if (Number.isNaN(when.getTime())) {
      throw new BadRequestException(`Invalid date "${occurredAt}"`);
    }
    // A call cannot have happened tomorrow. Allowing it would put entries in the future
    // of the timeline and quietly corrupt "last contacted", which drives the stale-lead
    // triage. Tomorrow's PLANNED contact is what followUpDate is for.
    if (when.getTime() > Date.now() + 60_000) {
      throw new BadRequestException('An activity cannot be logged in the future');
    }
    return when;
  }

  /**
   * Call history for one lead: how many, the last one with its note, and a per-date
   * roll-up for the calendar.
   *
   * No new table — LeadActivity already records type/note/author/when, and a second
   * store for calls would immediately disagree with the timeline.
   */
  async getCalls(leadId: string) {
    await this.findById(leadId);
    const activities = await this.prisma.leadActivity.findMany({
      where: { leadId },
      include: { createdByUser: { select: { id: true, name: true } } },
      orderBy: [{ occurredAt: 'desc' }],
    });

    const calls = activities.filter((a) => a.type === LeadActivityType.CALL);
    const last = calls[0] ?? null;

    // Keyed by the calendar day the activity happened, so the calendar can dot a date
    // without re-deriving it per cell. `items` carries the type and note so hovering a
    // date can say WHAT happened rather than just that something did.
    const byDate: Record<string, {
      calls: number;
      total: number;
      items: Array<{ type: string; note: string; by: string | null }>;
    }> = {};
    for (const a of activities) {
      const key = a.occurredAt.toISOString().slice(0, 10);
      byDate[key] ??= { calls: 0, total: 0, items: [] };
      byDate[key].total += 1;
      if (a.type === LeadActivityType.CALL) byDate[key].calls += 1;
      // Capped per day: this feeds a tooltip, not a history page.
      if (byDate[key].items.length < 6) {
        byDate[key].items.push({
          type: a.type,
          note: a.note,
          by: a.createdByUser?.name ?? null,
        });
      }
    }

    return {
      callCount: calls.length,
      lastCall: last && {
        id: last.id,
        occurredAt: last.occurredAt,
        note: last.note,
        by: last.createdByUser?.name ?? null,
      },
      // The handful behind the summary line, so hovering "Called 3 times" can show WHICH
      // three without opening the timeline. Capped — this is a hover, not a history page.
      recent: calls.slice(0, 5).map((c) => ({
        id: c.id,
        occurredAt: c.occurredAt,
        note: c.note,
        by: c.createdByUser?.name ?? null,
      })),
      byDate,
    };
  }

  // ---- Discussion thread ----
  //
  // Conversation ABOUT a lead, kept apart from the activity log which records what was
  // DONE to it. Merging the two was tried on this project and reversed.

  async getComments(leadId: string) {
    await this.findById(leadId);
    return this.prisma.leadComment.findMany({
      where: { leadId },
      include: { author: { select: { id: true, name: true, avatarUrl: true } } },
      orderBy: { createdAt: 'asc' },
    });
  }

  async addComment(leadId: string, authorId: string, content: string) {
    const lead = await this.findById(leadId);
    const body = content?.trim();
    if (!body) throw new BadRequestException('A comment cannot be empty');

    const comment = await this.prisma.leadComment.create({
      data: { leadId, authorId, content: body },
      include: { author: { select: { id: true, name: true, avatarUrl: true } } },
    });

    // Mentions must never be able to fail the write — the comment is the user's work,
    // the notification is a side effect. Same rule CommentsService follows.
    try {
      const users = await this.prisma.user.findMany({
        where: { isActive: true },
        select: { id: true, name: true, email: true },
      });
      const mentioned = resolveMentions(body, users);
      if (mentioned.length > 0) {
        await this.notifications.notifyLeadCommentMention({
          mentionedUserIds: mentioned,
          authorId,
          authorName: users.find((u) => u.id === authorId)?.name || 'Someone',
          leadName: lead.name || 'an unnamed lead',
          content: body,
          link: `/leads?lead=${leadId}`,
        });
      }
    } catch (err) {
      this.logger.warn(`Lead comment mention notification failed: ${err}`);
    }

    return comment;
  }

  /**
   * Editing and deleting are author-only. A discussion thread where anyone can rewrite
   * anyone else's words is not a record of who said what.
   */
  async updateComment(commentId: string, userId: string, content: string) {
    const existing = await this.prisma.leadComment.findUnique({ where: { id: commentId } });
    if (!existing) throw new NotFoundException('Comment not found');
    if (existing.authorId !== userId) {
      throw new ForbiddenException('You can only edit your own comments');
    }
    const body = content?.trim();
    if (!body) throw new BadRequestException('A comment cannot be empty');

    return this.prisma.leadComment.update({
      where: { id: commentId },
      // editedAt is what lets the UI mark a changed message instead of presenting it as
      // the original.
      data: { content: body, editedAt: new Date() },
      include: { author: { select: { id: true, name: true, avatarUrl: true } } },
    });
  }

  async deleteComment(commentId: string, userId: string) {
    const existing = await this.prisma.leadComment.findUnique({ where: { id: commentId } });
    if (!existing) throw new NotFoundException('Comment not found');
    if (existing.authorId !== userId) {
      throw new ForbiddenException('You can only delete your own comments');
    }
    await this.prisma.leadComment.delete({ where: { id: commentId } });
    return { id: commentId };
  }

  // ---- Convert to Sale ----

  async convertToSale(leadId: string, userId: string, saleData: {
    unitId: string;
    buyer: string;
    salePrice: number;
    contractDate?: string;
    closingDate?: string;
  }) {
    const lead = await this.findById(leadId);

    if (lead.status === 'CONVERTED') {
      throw new BadRequestException('Lead is already converted');
    }

    // Validate the unit exists and belongs to this lead's project — mirrors the
    // checks in SalesService.create, which this path previously bypassed.
    const unit = await this.prisma.unit.findUnique({
      where: { id: saleData.unitId },
      include: { building: { select: { projectId: true } } },
    });
    if (!unit) throw new NotFoundException('Unit not found');
    if (unit.building.projectId !== lead.projectId) {
      throw new BadRequestException("Unit does not belong to this lead's project");
    }

    // Reserve the unit + create the sale atomically so two leads cannot convert
    // onto the same unit. The guarded updateMany flips only a not-yet-committed
    // unit; a racing second convert finds 0 rows and aborts.
    const sale = await this.prisma.$transaction(async (tx) => {
      const reserved = await tx.unit.updateMany({
        where: { id: saleData.unitId, status: { notIn: ['UNDER_CONTRACT', 'SOLD'] } },
        data: { status: 'UNDER_CONTRACT' },
      });
      if (reserved.count === 0) {
        throw new BadRequestException('Unit is already under contract or sold');
      }

      const created = await tx.sale.create({
        data: {
          projectId: lead.projectId,
          unitId: saleData.unitId,
          buyer: saleData.buyer,
          salePrice: saleData.salePrice,
          contractDate: saleData.contractDate ? new Date(saleData.contractDate) : undefined,
          closingDate: saleData.closingDate ? new Date(saleData.closingDate) : undefined,
          status: 'UNDER_CONTRACT',
          lastActivityAt: new Date(),
          // The deal is credited to the lead's main campaign, and its broker carries over.
          // Both stay editable on the sale.
          campaignId: lead.campaignId ?? null,
          brokerId: lead.brokerId ?? null,
        },
      });

      // Mark lead as converted and link to sale
      await tx.lead.update({
        where: { id: leadId },
        data: { status: 'CONVERTED', convertedToSaleId: created.id },
      });

      // Log the activity
      await tx.leadActivity.create({
        data: {
          leadId,
          createdBy: userId,
          type: 'STATUS_CHANGE',
          note: `Converted to sale (Sale ID: ${created.id})`,
        },
      });

      return created;
    });
    // The sale starts life under contract: that is its first dated step (phase 3).
    await this.dealEvents.recordSaleChange(sale.id, null, sale, userId);

    return { lead: await this.findById(leadId), sale };
  }

  // ---- Convert to Lease ----

  /**
   * A lead could only become a sale, so a tenant a campaign or broker brought in was never
   * credited to it. The lease is created through LeasesService.create, so every lease rule
   * (unit or building, overlap, term from the dates, commission on ACTIVE) applies as if it
   * had been entered on the Leases tab; it records the lead, the lead's main campaign and
   * its broker.
   */
  async convertToLease(leadId: string, userId: string, data: {
    unitId?: string;
    buildingId?: string;
    tenantName: string;
    monthlyRent: number;
    leaseStart: string;
    leaseEnd: string;
    status?: 'DRAFT' | 'ACTIVE';
  }) {
    const lead = await this.findById(leadId);
    if (lead.status === 'CONVERTED') throw new BadRequestException('Lead is already converted');
    if (!!data.unitId === !!data.buildingId) {
      throw new BadRequestException('Pick either a unit or a building for the lease');
    }
    if (data.unitId) {
      const unit = await this.prisma.unit.findFirst({
        where: { id: data.unitId, deletedAt: null, building: { projectId: lead.projectId } },
        select: { id: true },
      });
      if (!unit) throw new BadRequestException("Unit does not belong to this lead's project");
    } else {
      const building = await this.prisma.building.findFirst({
        where: { id: data.buildingId, deletedAt: null, projectId: lead.projectId },
        select: { id: true },
      });
      if (!building) throw new BadRequestException("Building does not belong to this lead's project");
    }

    const lease = await this.leases.create({
      unitId: data.unitId ?? null,
      buildingId: data.buildingId ?? null,
      tenantName: data.tenantName,
      tenantContact: lead.name ?? null,
      tenantEmail: lead.email ?? null,
      tenantPhone: lead.phone ?? null,
      monthlyRent: data.monthlyRent,
      leaseStart: data.leaseStart,
      leaseEnd: data.leaseEnd,
      status: data.status ?? 'DRAFT',
      leadId,
      campaignId: lead.campaignId ?? null,
      brokerId: lead.brokerId ?? null,
    } as unknown as Prisma.LeaseUncheckedCreateInput, userId);

    await this.prisma.$transaction([
      this.prisma.lead.update({ where: { id: leadId }, data: { status: 'CONVERTED' } }),
      this.prisma.leadActivity.create({
        data: {
          leadId,
          createdBy: userId,
          type: 'STATUS_CHANGE',
          note: `Converted to a ${data.status === 'ACTIVE' ? 'signed' : 'draft'} lease for ${data.tenantName} (Lease ID: ${lease.id})`,
        },
      }),
    ]);

    return { lead: await this.findById(leadId), lease };
  }
}
