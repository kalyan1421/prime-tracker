import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { CampaignSplitMethod, Prisma } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { AuditService } from '../../common/utils/audit.service';
import { splitProblems, SplitInput } from './campaign-allocation';
import { dayOfDb, dbDate, isDay } from './central-time';

export interface SplitSaveInput extends SplitInput {
  effectiveFrom: string;
}

const METHODS: CampaignSplitMethod[] = ['EVEN', 'PERCENT', 'FIXED'];

/**
 * How a campaign's spend is shared across projects, buildings and units, controlled by the
 * agency (PRD R9). Each save is a version starting on a date: days before it keep the
 * version they had. Saving the same start date again replaces that version.
 */
@Injectable()
export class CampaignSplitsService {
  constructor(private prisma: PrismaService, private audit: AuditService) {}

  /** GET /campaigns/:id/splits — newest first, with place names. */
  async list(campaignId: string) {
    const campaign = await this.prisma.campaign.findFirst({
      where: { id: campaignId, deletedAt: null },
      select: {
        id: true, startDate: true,
        projects: { where: { project: { deletedAt: null } }, select: { projectId: true, project: { select: { name: true } } } },
      },
    });
    if (!campaign) throw new NotFoundException('Campaign not found');
    const [splits, firstDay] = await Promise.all([
      this.prisma.campaignSplit.findMany({
        where: { campaignId },
        orderBy: { effectiveFrom: 'desc' },
        select: {
          id: true, effectiveFrom: true, method: true, createdBy: true, createdAt: true,
          targets: {
            select: {
              id: true, projectId: true, buildingId: true, unitId: true, pct: true, fixedMonthly: true,
              project: { select: { name: true } },
              building: { select: { name: true, project: { select: { name: true } } } },
              unit: { select: { unitNumber: true, building: { select: { name: true, project: { select: { name: true } } } } } },
            },
          },
        },
      }),
      this.prisma.campaignDay.findFirst({ where: { campaignId }, orderBy: { date: 'asc' }, select: { date: true } }),
    ]);
    const users = await this.prisma.user.findMany({
      where: { id: { in: [...new Set(splits.map((s) => s.createdBy))] } },
      select: { id: true, name: true },
    });
    const userName = new Map(users.map((u) => [u.id, u.name]));
    return {
      campaignId,
      /** Where the first split should start so it covers every day entered so far. */
      suggestedStart: firstDay ? dayOfDb(firstDay.date) : campaign.startDate ? dayOfDb(campaign.startDate) : null,
      linkedProjects: campaign.projects.map((p) => ({ id: p.projectId, name: p.project.name })),
      versions: splits.map((s) => ({
        id: s.id,
        effectiveFrom: dayOfDb(s.effectiveFrom),
        method: s.method,
        createdBy: userName.get(s.createdBy) ?? null,
        createdAt: s.createdAt.toISOString(),
        targets: s.targets.map((t) => ({
          id: t.id,
          kind: t.unitId ? 'unit' : t.buildingId ? 'building' : 'project',
          placeId: t.unitId ?? t.buildingId ?? t.projectId,
          label: t.unit
            ? `${t.unit.building.project.name} · ${t.unit.building.name} · Unit ${t.unit.unitNumber}`
            : t.building
              ? `${t.building.project.name} · ${t.building.name}`
              : t.project?.name ?? 'Project',
          pct: t.pct == null ? null : Number(t.pct),
          fixedMonthly: t.fixedMonthly == null ? null : Number(t.fixedMonthly),
        })),
      })),
    };
  }

  /** PUT /campaigns/:id/splits — save the version starting on effectiveFrom. */
  async save(campaignId: string, input: SplitSaveInput, userId: string) {
    const campaign = await this.prisma.campaign.findFirst({ where: { id: campaignId, deletedAt: null }, select: { id: true } });
    if (!campaign) throw new NotFoundException('Campaign not found');
    if (!isDay(input.effectiveFrom)) throw new BadRequestException('Pick the day the split starts (YYYY-MM-DD)');
    if (!METHODS.includes(input.method)) throw new BadRequestException('method must be EVEN, PERCENT or FIXED');
    if (!Array.isArray(input.targets) || input.targets.length > 200) throw new BadRequestException('Up to 200 places in a split');

    const problems = splitProblems(input);
    if (problems.length) throw new BadRequestException(problems.join('; '));

    // Places must exist and not be archived; remember each project for the campaign's links.
    const ids = (k: 'projectId' | 'buildingId' | 'unitId') => [...new Set(input.targets.map((t) => t[k]).filter((x): x is string => !!x))];
    const [projects, buildings, units] = await Promise.all([
      this.prisma.project.findMany({ where: { id: { in: ids('projectId') }, deletedAt: null }, select: { id: true } }),
      this.prisma.building.findMany({ where: { id: { in: ids('buildingId') }, deletedAt: null }, select: { id: true, projectId: true } }),
      this.prisma.unit.findMany({ where: { id: { in: ids('unitId') }, deletedAt: null }, select: { id: true, building: { select: { projectId: true } } } }),
    ]);
    if (projects.length !== ids('projectId').length || buildings.length !== ids('buildingId').length || units.length !== ids('unitId').length) {
      throw new BadRequestException('A project, building or unit in the split was not found');
    }
    const projectIds = new Set([...projects.map((p) => p.id), ...buildings.map((b) => b.projectId), ...units.map((u) => u.building.projectId)]);

    const targets = input.targets.map((t) => ({
      projectId: t.projectId || null,
      buildingId: t.buildingId || null,
      unitId: t.unitId || null,
      pct: input.method === 'PERCENT' ? t.pct ?? null : null,
      fixedMonthly: input.method === 'FIXED' ? t.fixedMonthly ?? null : null,
    }));

    return this.prisma.$transaction(async (tx) => {
      const keptFrom = await this.keepEarlierSharing(tx, campaignId, input.effectiveFrom, userId);
      const existing = await tx.campaignSplit.findUnique({
        where: { campaignId_effectiveFrom: { campaignId, effectiveFrom: dbDate(input.effectiveFrom) } },
        include: { targets: true },
      });
      let splitId: string;
      if (existing) {
        await tx.campaignTarget.deleteMany({ where: { splitId: existing.id } });
        await tx.campaignSplit.update({ where: { id: existing.id }, data: { method: input.method, createdBy: userId } });
        splitId = existing.id;
      } else {
        const created = await tx.campaignSplit.create({
          data: { campaignId, effectiveFrom: dbDate(input.effectiveFrom), method: input.method, createdBy: userId },
        });
        splitId = created.id;
      }
      if (targets.length) await tx.campaignTarget.createMany({ data: targets.map((t) => ({ ...t, splitId })) });

      // A campaign shows under every project its spend reaches.
      const linked = await tx.campaignProject.findMany({ where: { campaignId }, select: { projectId: true } });
      const missing = [...projectIds].filter((p) => !linked.some((l) => l.projectId === p));
      if (missing.length) await tx.campaignProject.createMany({ data: missing.map((projectId) => ({ campaignId, projectId })), skipDuplicates: true });

      await this.audit.log({
        userId,
        action: existing ? 'UPDATE' : 'CREATE',
        entity: 'CampaignSplit',
        entityId: splitId,
        oldValues: existing ? {
          method: existing.method,
          targets: existing.targets.map((t) => ({ projectId: t.projectId, buildingId: t.buildingId, unitId: t.unitId, pct: t.pct == null ? null : Number(t.pct), fixedMonthly: t.fixedMonthly == null ? null : Number(t.fixedMonthly) })),
        } : undefined,
        newValues: { method: input.method, targets },
        metadata: { campaignId, effectiveFrom: input.effectiveFrom, ...(keptFrom ? { earlierSharingKeptFrom: keptFrom } : {}) },
      }, tx);
      return { id: splitId, effectiveFrom: input.effectiveFrom, replaced: !!existing, earlierSharingKeptFrom: keptFrom };
    });
  }

  /**
   * Before a campaign's FIRST split, its spend is shared evenly across its linked projects.
   * Saving the split links the split's projects too, which would quietly re-share every
   * earlier day (R9: a split must not rewrite earlier days). So the sharing those days had
   * is first written down as its own version, from the first day with spend. Returns that
   * day, or null when nothing came before the new split.
   */
  private async keepEarlierSharing(
    tx: Prisma.TransactionClient, campaignId: string, effectiveFrom: string, userId: string,
  ): Promise<string | null> {
    if ((await tx.campaignSplit.count({ where: { campaignId } })) > 0) return null;
    const [firstDay, firstSpend, links] = await Promise.all([
      tx.campaignDay.findFirst({ where: { campaignId }, orderBy: { date: 'asc' }, select: { date: true } }),
      tx.campaignSpend.findFirst({ where: { campaignId }, orderBy: { spentOn: 'asc' }, select: { spentOn: true } }),
      tx.campaignProject.findMany({ where: { campaignId, project: { deletedAt: null } }, select: { projectId: true } }),
    ]);
    const first = [firstDay?.date, firstSpend?.spentOn].filter((d): d is Date => !!d).map(dayOfDb).sort()[0];
    if (!first || first >= effectiveFrom) return null;
    await tx.campaignSplit.create({
      data: {
        campaignId, effectiveFrom: dbDate(first), method: 'EVEN', createdBy: userId,
        // No links: the spend stayed unassigned, which a version with no places keeps.
        targets: { create: links.map((l) => ({ projectId: l.projectId })) },
      },
    });
    return first;
  }

  /** DELETE /campaigns/:id/splits/:date — the version before it applies again from that day. */
  async remove(campaignId: string, effectiveFrom: string, userId: string) {
    if (!isDay(effectiveFrom)) throw new BadRequestException('Use YYYY-MM-DD');
    const split = await this.prisma.campaignSplit.findUnique({
      where: { campaignId_effectiveFrom: { campaignId, effectiveFrom: dbDate(effectiveFrom) } },
      include: { targets: true },
    });
    if (!split) throw new NotFoundException('No split starts on that day');
    await this.prisma.$transaction(async (tx) => {
      await tx.campaignSplit.delete({ where: { id: split.id } });
      await this.audit.log({
        userId, action: 'DELETE', entity: 'CampaignSplit', entityId: split.id,
        oldValues: { method: split.method, targets: split.targets.length },
        metadata: { campaignId, effectiveFrom },
      }, tx);
    });
    return { deleted: true };
  }

  /** GET /campaigns/places — projects, their buildings and units, for the split and pin pickers. */
  async places() {
    const projects = await this.prisma.project.findMany({
      where: { deletedAt: null },
      orderBy: { name: 'asc' },
      select: {
        id: true, name: true,
        buildings: {
          where: { deletedAt: null },
          orderBy: { name: 'asc' },
          select: { id: true, name: true, units: { where: { deletedAt: null }, select: { id: true, unitNumber: true } } },
        },
      },
    });
    return projects.map((p) => ({
      id: p.id,
      name: p.name,
      buildings: p.buildings.map((b) => ({
        id: b.id,
        name: b.name,
        units: [...b.units].sort((x, y) => x.unitNumber.localeCompare(y.unitNumber, 'en', { numeric: true })).map((u) => ({ id: u.id, label: `Unit ${u.unitNumber}` })),
      })),
    }));
  }
}
