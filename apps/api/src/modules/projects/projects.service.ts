import { Injectable, NotFoundException, ConflictException, BadRequestException } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { Prisma, ProjectType } from '@prisma/client';
import {
  isProjectScopedRole,
  isMultiRoleProjectScoped,
  isProjectMemberRole,
  PROJECT_MEMBER_ROLES,
} from '@prime-tracker/shared';
import { ProjectAccessService } from '../../common/access/project-access.service';
import { EncryptionService } from '../../common/encryption/encryption.service';
import { invoiceVisibility } from '../documents/documents.service';
import { projectBudgetFigures } from '../budgets/project-budget';

/**
 * Lead statuses that are NOT "open". Mirrors LeadsService's own definition
 * (`status: { notIn: [...] }` in its dashboard query) — a lead is open until it has
 * either converted or died. Kept as one constant so the project card's figure and the
 * Leads module's figure cannot drift apart.
 */
const OPEN_LEAD_EXCLUDED = ['CONVERTED', 'LOST', 'DEAD'];

export interface ListProjectsParams {
  status?: string;
  phase?: string;
  projectType?: ProjectType;
  search?: string;
  sortBy?: 'name' | 'phase' | 'budget' | 'createdAt' | 'updatedAt';
  sortOrder?: 'asc' | 'desc';
  page?: number;
  pageSize?: number;
  /** When true (SUPER_ADMIN / FOUNDER only), include soft-deleted projects in results. */
  archived?: boolean;
}

/**
 * Identifies the user making a read request, so the service can scope project
 * visibility. Field roles (PM/Construction/Sales/Marketing) only see projects they
 * are a ProjectMember of; everyone else sees the full portfolio. Omit `viewer` for
 * internal calls (update/delete already gate on project:edit/delete permissions).
 */
export interface ProjectViewer {
  userId: string;
  /** Primary role only — kept for display/logging. Scoping must use `roles`. */
  role: string;
  /**
   * Every role the user holds. Authoritative for scoping: ANY project-scoped role
   * restricts them to their memberships. Without this a multi-role user whose PRIMARY
   * role happened to be global saw the entire portfolio despite being a member of one
   * project.
   */
  roles?: string[];
  /** Whether the viewer may see budget/spend aggregates (budget:view). */
  canViewFinancials?: boolean;
  /** Whether the viewer may see the sold-units count (sales:view). */
  canViewSales?: boolean;
  /** Whether the viewer may see the open-lead count (lead:view). */
  canViewLeads?: boolean;
  /** Whether the viewer may see loan totals (loan:view or financial:view). */
  canViewLoans?: boolean;
}

/** ANY project-scoped role restricts the viewer; falls back to the primary role. */
function viewerIsScoped(viewer: ProjectViewer): boolean {
  return viewer.roles?.length
    ? isMultiRoleProjectScoped(viewer.roles)
    : isProjectScopedRole(viewer.role);
}

@Injectable()
export class ProjectsService {
  constructor(
    private prisma: PrismaService,
    private access: ProjectAccessService,
    private encryption: EncryptionService,
  ) {}

  // Unscoped {id, name} list for cross-project attribution (e.g. lead capture by a
  // project-scoped SALES/MARKETING user) — deliberately ignores project-member scoping,
  // since capturing a lead for a project you don't belong to is legitimate; only
  // dashboards and project lists stay scoped.
  async options() {
    return this.prisma.project.findMany({
      where: { deletedAt: null },
      select: { id: true, name: true },
      orderBy: { name: 'asc' },
    });
  }

  async findAll(params?: ListProjectsParams, viewer?: ProjectViewer) {
    const where: Prisma.ProjectWhereInput = {};
    // Exclude soft-deleted projects unless the caller explicitly requests archived view.
    if (!params?.archived) where.deletedAt = null;
    if (params?.status) where.status = params.status;
    if (params?.phase) where.phase = params.phase;
    if (params?.projectType) where.projectType = params.projectType;
    if (params?.search) {
      where.OR = [
        { name: { contains: params.search, mode: 'insensitive' } },
        { location: { contains: params.search, mode: 'insensitive' } },
        { slug: { contains: params.search, mode: 'insensitive' } },
      ];
    }

    // Project-visibility scoping: field roles only see projects they're assigned to.
    if (viewer && viewerIsScoped(viewer)) {
      where.members = { some: { userId: viewer.userId } };
    }

    const sortOrder = params?.sortOrder ?? 'desc';
    let orderBy: Prisma.ProjectOrderByWithRelationInput;
    switch (params?.sortBy) {
      case 'name':      orderBy = { name: sortOrder }; break;
      case 'phase':     orderBy = { phase: sortOrder }; break;
      case 'createdAt': orderBy = { createdAt: sortOrder }; break;
      case 'updatedAt': orderBy = { updatedAt: sortOrder }; break;
      // 'budget' is a computed aggregate — cannot sort in SQL; fall back to updatedAt
      // and sort in application layer after fetch if needed
      case 'budget':
      default:          orderBy = { updatedAt: 'desc' };
    }

    // Pagination — opt-in: only kicks in when page/pageSize are provided.
    // Otherwise return bare array (backwards compatible with existing callers).
    const paginated = params?.page !== undefined || params?.pageSize !== undefined;
    const page = Math.max(1, params?.page ?? 1);
    const pageSize = Math.min(100, Math.max(1, params?.pageSize ?? 20));
    const skip = paginated ? (page - 1) * pageSize : undefined;
    const take = paginated ? pageSize : undefined;

    const [rawProjects, total] = await Promise.all([
      this.prisma.project.findMany({
        where,
        include: {
          // `leads` is counted with the SAME predicate LeadsService uses for its "open"
          // figure, so the project card and the Leads module can never disagree about
          // what an open lead is.
          _count: {
            select: {
              buildings: { where: { deletedAt: null } },
              milestones: true,
              budgetLines: { where: { deletedAt: null } },
              leads: { where: { status: { notIn: OPEN_LEAD_EXCLUDED } } },
            },
          },
          buildings: { where: { deletedAt: null }, include: { _count: { select: { units: { where: { deletedAt: null } } } } } },
          budgetLines: { where: { deletedAt: null }, select: { baselineAmt: true, revisedAmt: true } },
          // `interiorProjectId` rides along so the rows can be partitioned in JS below.
          // InteriorService.addInvoice mirrors every sub-contractor invoice into an Actual
          // tagged with it, and the TI budget is isolated — no BudgetLine stands behind it.
          // Summing them into `actualsTotal` drove the project card's budget-health bar
          // past 100% on any project with a fit-out. Partitioning here rather than adding
          // a query-side filter keeps this to one round trip and still yields the TI figure
          // the card needs; a `where` would have required a second include or a second query.
          actuals: { select: { amount: true, interiorProjectId: true } },
        },
        orderBy,
        skip,
        take,
      }),
      paginated ? this.prisma.project.count({ where }) : Promise.resolve(0),
    ]);

    // Sold units, in ONE grouped query rather than loading unit rows.
    //
    // Prisma allows only a single filtered `_count` per relation, so the sold figure
    // cannot ride along beside the existing total-units count. Selecting the units
    // themselves would pull a row per unit per project — fine for two projects, not for
    // a real portfolio. Grouping by building and folding the result back through the
    // buildings already included keeps it to one extra round trip whatever the size.
    const buildingIds = rawProjects.flatMap((p) => p.buildings.map((b) => b.id)).filter(Boolean);
    const soldRows = buildingIds.length
      ? await this.prisma.unit.groupBy({
          by: ['buildingId'],
          where: { buildingId: { in: buildingIds }, deletedAt: null, status: 'SOLD' },
          _count: { _all: true },
        })
      : [];
    const soldByBuilding = new Map(soldRows.map((r) => [r.buildingId, r._count._all]));

    // Omitting `viewer` means an internal call (already gated elsewhere) — full
    // visibility, matching `viewerIsScoped`'s own treatment of "no viewer" above.
    // An actual viewer redacts per-field the same way findById does for its own
    // financial/sales/lead sections, rather than trusting the frontend alone.
    const showFinancials = !viewer || !!viewer.canViewFinancials;
    const showSales = !viewer || !!viewer.canViewSales;
    const showLeads = !viewer || !!viewer.canViewLeads;

    const projects = rawProjects.map((p) => {
      const unitCount = p.buildings.reduce((sum, b) => sum + b._count.units, 0);
      const soldCount = p.buildings.reduce((sum, b) => sum + (soldByBuilding.get(b.id) ?? 0), 0);
      const budgetTotal = p.budgetLines.reduce(
        (sum, b) => sum + Number(b.revisedAmt ?? b.baselineAmt ?? 0), 0,
      );
      const actualsTotal = p.actuals
        .filter((a) => a.interiorProjectId === null)
        .reduce((sum, a) => sum + Number(a.amount ?? 0), 0);
      const interiorActualsTotal = p.actuals
        .filter((a) => a.interiorProjectId !== null)
        .reduce((sum, a) => sum + Number(a.amount ?? 0), 0);
      const { buildings, budgetLines, actuals, ...rest } = p;
      return {
        ...rest,
        // A column on Project, so it arrives with `rest` and has to be redacted by name.
        approvedBudget: showFinancials ? rest.approvedBudget : null,
        unitCount,
        soldCount: showSales ? soldCount : null,
        openLeadCount: showLeads ? p._count.leads : null,
        budgetTotal: showFinancials ? budgetTotal : null,
        actualsTotal: showFinancials ? actualsTotal : null,
        /** Isolated fit-out spend — never part of actualsTotal, which pairs with budgetTotal. */
        interiorActualsTotal: showFinancials ? interiorActualsTotal : null,
      };
    });

    if (paginated) {
      return {
        data: projects,
        total,
        page,
        pageSize,
        totalPages: Math.ceil(total / pageSize),
      };
    }
    return projects;
  }

  async findById(id: string, viewer?: ProjectViewer) {
    // Scoped roles can only open projects they're assigned to. Checked before the
    // fetch so a non-member can't tell an existing project from a missing one.
    if (viewer && viewerIsScoped(viewer)) {
      await this.assertViewerCanAccess(id, viewer);
    }
    const project = await this.prisma.project.findUnique({
      where: { id },
      include: {
        // Soft-deleted buildings/units/sales (archived, merged-away, etc.) must not
        // leak into the project overview's counts and totals.
        buildings: {
          where: { deletedAt: null },
          include: { units: { where: { deletedAt: null } } },
        },
        milestones: { orderBy: { sortOrder: 'asc' } },
        budgetLines: { where: { deletedAt: null }, orderBy: { category: 'asc' } },
        commitments: true,
        actuals: { orderBy: { txnDate: 'desc' } },
        sales: { where: { deletedAt: null }, include: { unit: true } },
        kpiSnapshots: { orderBy: { snapshotDate: 'desc' }, take: 1 },
      },
    });
    // An archived project 200'd here in full — name, milestones, financials, everything —
    // regardless of who linked to it. That's the bug behind "I archived it and can still
    // open it": findAll/dashboard/site-tracker/etc. all correctly filter deletedAt, but the
    // single-record read never did. Archived projects are managed from the "Show Archived"
    // list (restore / hard-delete), not from this endpoint.
    if (!project || project.deletedAt) throw new NotFoundException('Project not found');
    // Loans are deliberately NOT included here (see /api/loans instead, correctly
    // gated on loan:view) — omitted rather than redacted since nothing on this
    // endpoint needs to show even an aggregate of them.
    //
    // approvedBudget/budgetLines/commitments/actuals/kpiSnapshots (budget:view) and
    // sales (sales:view) DO need redaction, not omission — the Overview tab everyone can
    // open still needs the rest of `project`, so the whole endpoint can't be gated,
    // and the frontend already relies on these keys existing (as `null`/`[]`) rather
    // than being absent. Omitting `viewer` means an internal call — full visibility,
    // same convention as findAll above.
    const showFinancials = !viewer || !!viewer.canViewFinancials;
    const showSales = !viewer || !!viewer.canViewSales;
    return {
      ...project,
      approvedBudget: showFinancials ? project.approvedBudget : null,
      budgetLines: showFinancials ? project.budgetLines : [],
      commitments: showFinancials ? project.commitments : [],
      actuals: showFinancials ? project.actuals : [],
      kpiSnapshots: showFinancials ? project.kpiSnapshots : [],
      sales: showSales ? project.sales : [],
    };
  }

  async findBySlug(slug: string, viewer?: ProjectViewer) {
    const project = await this.prisma.project.findUnique({ where: { slug } });
    if (!project) throw new NotFoundException('Project not found');
    return this.findById(project.id, viewer);
  }

  /** Throws NotFound if a scoped viewer isn't a member of the project. */
  private async assertViewerCanAccess(projectId: string, viewer: ProjectViewer) {
    const membership = await this.prisma.projectMember.findUnique({
      where: { projectId_userId: { projectId, userId: viewer.userId } },
      select: { id: true },
    });
    if (!membership) throw new NotFoundException('Project not found');
  }

  async create(input: {
    name: string;
    slug: string;
    location: string;
    address?: string;
    acreage?: number;
    approvedBudget?: number;
    status?: string;
    phase?: string;
    projectType?: ProjectType;
    description?: string;
    startDate?: string;
    targetEnd?: string;
  }, creatorId?: string) {
    // Friendly slug uniqueness check (Prisma's P2002 is opaque)
    const existing = await this.prisma.project.findUnique({ where: { slug: input.slug } });
    if (existing) {
      throw new ConflictException(`Slug '${input.slug}' is already taken`);
    }

    const data = {
      name: input.name,
      slug: input.slug,
      location: input.location,
      address: input.address,
      acreage: input.acreage,
      approvedBudget: input.approvedBudget,
      status: input.status,
      phase: input.phase,
      projectType: input.projectType,
      description: input.description,
      startDate: input.startDate ? new Date(input.startDate) : undefined,
      targetEnd: input.targetEnd ? new Date(input.targetEnd) : undefined,
    };

    // Create the project and auto-enrol the creator as a member atomically — otherwise a
    // scoped role (e.g. PM) could lose sight of the project it just created if enrolment failed.
    if (!creatorId) {
      return this.prisma.project.create({ data });
    }
    return this.prisma.$transaction(async (tx) => {
      const project = await tx.project.create({ data });
      await tx.projectMember.upsert({
        where: { projectId_userId: { projectId: project.id, userId: creatorId } },
        create: { projectId: project.id, userId: creatorId, role: 'OWNER' },
        update: {},
      });
      return project;
    });
  }

  async update(id: string, input: {
    name?: string;
    slug?: string;
    location?: string;
    address?: string;
    acreage?: number;
    approvedBudget?: number;
    status?: string;
    phase?: string;
    projectType?: ProjectType;
    description?: string;
    startDate?: string;
    targetEnd?: string;
    websiteSlug?: string | null;
  }) {
    await this.findById(id);

    // If slug is being changed, ensure it's not taken by a different project
    if (input.slug) {
      const conflict = await this.prisma.project.findUnique({ where: { slug: input.slug } });
      if (conflict && conflict.id !== id) {
        throw new ConflictException(`Slug '${input.slug}' is already taken`);
      }
    }
    // Two projects pushing to one website property would each overwrite the other's units.
    if (input.websiteSlug) {
      const conflict = await this.prisma.project.findUnique({ where: { websiteSlug: input.websiteSlug } });
      if (conflict && conflict.id !== id) {
        throw new ConflictException(`Website slug '${input.websiteSlug}' is already published by ${conflict.name}`);
      }
    }

    return this.prisma.project.update({
      where: { id },
      data: {
        name: input.name,
        slug: input.slug,
        location: input.location,
        address: input.address,
        acreage: input.acreage,
        approvedBudget: input.approvedBudget,
        status: input.status,
        phase: input.phase,
        projectType: input.projectType,
        description: input.description,
        startDate: input.startDate ? new Date(input.startDate) : undefined,
        targetEnd: input.targetEnd ? new Date(input.targetEnd) : undefined,
        websiteSlug: input.websiteSlug,
      },
    });
  }

  /**
   * Set/clear the top-down Approved Budget (control total). Separate from update()
   * so it can be gated by budget:edit (Finance/Accounting/Founder/Admin) rather than
   * project:edit — Finance owns the budget but does not edit project metadata.
   */
  async setApprovedBudget(id: string, approvedBudget: number | null) {
    await this.findById(id);
    if (approvedBudget != null && (isNaN(approvedBudget) || approvedBudget < 0)) {
      throw new ConflictException('Approved budget must be a non-negative number');
    }
    return this.prisma.project.update({
      where: { id },
      data: { approvedBudget: approvedBudget ?? null },
    });
  }

  /**
   * Mark a project as already built, or not. A built project has no budget: its spend is
   * reported as Expenses and it drops out of budget-used figures (see projectBudgetFigures).
   * The approved budget and budget lines are kept, so unmarking restores the old figures.
   */
  async setAlreadyBuilt(id: string, alreadyBuilt: boolean) {
    await this.findById(id);
    return this.prisma.project.update({ where: { id }, data: { alreadyBuilt } });
  }

  /**
   * Archive — reversible. Hides the project from every list, dashboard, and single-record
   * read (findById now 404s on `deletedAt`), but keeps every row: buildings, units,
   * financials, sales, leases, everything. Restorable via `restore()`.
   */
  async archive(id: string) {
    await this.findById(id);
    return this.prisma.project.update({
      where: { id },
      data: { deletedAt: new Date() },
    });
  }

  /** Reverses archive(). The project and everything under it were never touched. */
  async restore(id: string) {
    const project = await this.prisma.project.findUnique({ where: { id }, select: { id: true, deletedAt: true } });
    if (!project) throw new NotFoundException('Project not found');
    if (!project.deletedAt) throw new ConflictException('This project is not archived');
    return this.prisma.project.update({ where: { id }, data: { deletedAt: null } });
  }

  /**
   * Hard delete — irreversible. Permanently removes the project row, which cascades at the
   * database level through every table that hangs off it: buildings, units, sales, leases,
   * loans, draws, budgets, documents, milestones, tasks, leads, comments, investor capital
   * calls and distributions tied to this project — everything. There is no undo, and no
   * trace survives beyond the audit-log entry recording that it happened (audit_events
   * carries no FK to Project, by design, so it cannot itself be cascaded away).
   *
   * Callers should confirm intent above this layer (name-match confirmation etc.) — this
   * method does exactly what it's told, on any project regardless of archive state.
   */
  async hardDelete(id: string) {
    const project = await this.prisma.project.findUnique({ where: { id }, select: { id: true, name: true } });
    if (!project) throw new NotFoundException('Project not found');
    await this.prisma.project.delete({ where: { id } });
    return { deleted: true, name: project.name };
  }

  // ---- Team Members ----

  async getMembers(projectId: string) {
    return this.prisma.projectMember.findMany({
      where: { projectId },
      include: {
        user: { select: { id: true, name: true, email: true, avatarUrl: true, role: true } },
      },
      orderBy: { addedAt: 'asc' },
    });
  }

  /**
   * Upsert a membership. `roles` takes precedence when both are supplied, and `role` is
   * kept equal to roles[0] — the same primary-mirrors-first-entry rule UsersService uses,
   * so anything still reading the scalar keeps working.
   *
   * Every title is checked against PROJECT_MEMBER_ROLES here as well as in AddMemberDto.
   * The duplication is deliberate: the DTO only guards the HTTP route, and a bad value
   * landing in `roles[]` is silently wrong rather than visibly broken — it persists, then
   * renders as an unrecognised chip nobody can select again.
   */
  async addMember(projectId: string, userId: string, role?: string, roles?: string[]) {
    await this.findById(projectId);
    const list = roles?.length ? Array.from(new Set(roles)) : [role ?? 'TEAM_MEMBER'];
    for (const r of list) {
      if (!isProjectMemberRole(r)) {
        throw new BadRequestException(
          `Invalid project member role '${r}'. Allowed roles: ${PROJECT_MEMBER_ROLES.join(', ')}`,
        );
      }
    }
    const primary = list[0];
    return this.prisma.projectMember.upsert({
      where: { projectId_userId: { projectId, userId } },
      create: { projectId, userId, role: primary, roles: list },
      update: { role: primary, roles: list },
      include: {
        user: { select: { id: true, name: true, email: true, avatarUrl: true, role: true } },
      },
    });
  }

  /**
   * Add several members in one round trip.
   *
   * Exists because the per-person POST loop the UI used ran straight into the global
   * 10-requests-per-second throttle: adding 19 people landed 10 and 429'd the rest, leaving
   * a half-populated team and a bare "9 could not be added" toast. One request cannot be
   * rate-limited into a partial result.
   *
   * Validated up front and written in a transaction, so the whole batch lands or none of it
   * does — a half-added team is worse than a rejected one, because nobody can tell which
   * half is missing without re-reading the roster.
   */
  async addMembers(
    projectId: string,
    members: { userId: string; role?: string; roles?: string[] }[],
  ) {
    await this.findById(projectId);

    // De-duplicated first: the same userId twice in one payload would make two upserts race
    // on the same unique key inside the transaction. Last entry wins, matching the
    // last-write-wins behaviour of the single-member route.
    const byUser = new Map<string, string[]>();
    for (const m of members) {
      const list = m.roles?.length ? Array.from(new Set(m.roles)) : [m.role ?? 'TEAM_MEMBER'];
      for (const r of list) {
        if (!isProjectMemberRole(r)) {
          throw new BadRequestException(
            `Invalid project member role '${r}' for user ${m.userId}. ` +
            `Allowed roles: ${PROJECT_MEMBER_ROLES.join(', ')}`,
          );
        }
      }
      byUser.set(m.userId, list);
    }

    return this.prisma.$transaction(
      Array.from(byUser.entries()).map(([userId, list]) =>
        this.prisma.projectMember.upsert({
          where: { projectId_userId: { projectId, userId } },
          create: { projectId, userId, role: list[0], roles: list },
          update: { role: list[0], roles: list },
          include: {
            user: { select: { id: true, name: true, email: true, avatarUrl: true, role: true } },
          },
        }),
      ),
    );
  }

  async removeMember(projectId: string, userId: string) {
    return this.prisma.projectMember.delete({
      where: { projectId_userId: { projectId, userId } },
    });
  }

  // ---- Dashboard Aggregation ----

  async getDashboardSummary(viewer?: ProjectViewer) {
    // Scoped viewers only aggregate their member projects.
    const scopeWhere: Prisma.ProjectWhereInput =
      viewer && viewerIsScoped(viewer)
        ? { id: { in: await this.access.accessibleProjectIds(viewer.userId) } }
        : {};

    const projects = await this.prisma.project.findMany({
      where: { status: 'ACTIVE', deletedAt: null, ...scopeWhere },
      include: {
        budgetLines: true,
        // Partitioned in JS below, not filtered here. InteriorService.addInvoice mirrors
        // every sub-contractor invoice into an Actual tagged with interiorProjectId, and
        // the TI budget is deliberately isolated — it has no BudgetLine. Counting those
        // into totalActuals inflated spend and made every project with a fit-out read as
        // over budget against a budget that never contained TI (and fired a spurious
        // BUDGET_OVERRUN alert). This is the general portfolio landing view, so TI comes
        // back as its own `totalInteriorActuals` line rather than vanishing.
        actuals: true,
        commitments: true,
        buildings: { include: { units: true } },
        // Only monthlyPayment is consumed here (totalMonthlyMortgage) and it is not an
        // encrypted field, so no decrypt is needed — but narrow the select so the
        // ciphertext blob isn't shipped out, and exclude soft-deleted loans, which
        // this include was silently counting.
        loans: { where: { deletedAt: null }, select: { monthlyPayment: true } },
        milestones: {
          where: {
            status: { in: ['OVERDUE', 'IN_PROGRESS'] },
          },
          orderBy: { dueDate: 'asc' },
          take: 10,
        },
      },
    });

    // Phase-distribution and unit-inventory counts span every non-deleted project
    // (not just ACTIVE ones) — a paused/on-hold project's unsold units are still
    // real, sellable inventory and shouldn't silently vanish from availability stats.
    const allProjects = await this.prisma.project.findMany({
      where: { deletedAt: null, ...scopeWhere },
      select: {
        phase: true,
        buildings: { select: { units: { select: { status: true } } } },
      },
    });

    let totalBudget = 0;
    let totalActuals = 0;
    let totalExpenses = 0;
    let totalInteriorActuals = 0;
    let totalCommitted = 0;
    let totalMonthlyLeaseIncome = 0;
    let totalMonthlyMortgage = 0;
    const unitsByStatus: Record<string, number> = {};
    const projectsByPhase: Record<string, number> = {};
    const alerts: Array<{
      id: string;
      type: string;
      severity: string;
      message: string;
      projectId?: string;
      createdAt: string;
    }> = [];

    for (const p of allProjects) {
      projectsByPhase[p.phase] = (projectsByPhase[p.phase] || 0) + 1;
      for (const building of p.buildings) {
        for (const unit of building.units) {
          unitsByStatus[unit.status] = (unitsByStatus[unit.status] || 0) + 1;
        }
      }
    }

    for (const p of projects) {
      const linesSum = p.budgetLines.reduce(
        (sum, b) => sum + Number(b.revisedAmt ?? b.baselineAmt),
        0,
      );
      // Approved budget first; a built project's spend is an expense (projectBudgetFigures).
      const { budget: budgetSum, budgetActuals: actualSum, expenses } = projectBudgetFigures(
        p,
        linesSum,
        p.actuals
          .filter((a) => a.interiorProjectId === null)
          .reduce((sum, a) => sum + Number(a.amount), 0),
      );
      const interiorSum = p.actuals
        .filter((a) => a.interiorProjectId !== null)
        .reduce((sum, a) => sum + Number(a.amount), 0);
      const commitSum = p.commitments.reduce(
        (sum, c) => sum + Number(c.contractAmt),
        0,
      );

      totalBudget += budgetSum;
      totalActuals += actualSum;
      totalExpenses += expenses;
      totalInteriorActuals += interiorSum;
      totalCommitted += commitSum;

      // Monthly mortgage payments
      for (const loan of p.loans) {
        totalMonthlyMortgage += Number(loan.monthlyPayment || 0);
      }

      // Budget overrun alert — construction spend vs the construction budget on both
      // sides. TI has no BudgetLine, so an alert fired by fit-out invoices would point
      // at an overrun the budget cannot express.
      if (actualSum > budgetSum * 0.9 && budgetSum > 0) {
        alerts.push({
          id: `alert-budget-${p.id}`,
          type: 'BUDGET_OVERRUN',
          severity: actualSum > budgetSum ? 'CRITICAL' : 'HIGH',
          message: `${p.name}: Actuals at ${((actualSum / budgetSum) * 100).toFixed(0)}% of budget`,
          projectId: p.id,
          createdAt: new Date().toISOString(),
        });
      }

      // Overdue milestones
      for (const m of p.milestones) {
        if (m.status === 'OVERDUE') {
          alerts.push({
            id: `alert-milestone-${m.id}`,
            type: 'MILESTONE_OVERDUE',
            severity: 'MEDIUM',
            message: `${p.name}: "${m.title}" is overdue`,
            projectId: p.id,
            createdAt: new Date().toISOString(),
          });
        }
      }
    }

    // Active lease income — use DB aggregate instead of loading all lease rows.
    const leaseAgg = await this.prisma.lease.aggregate({
      where: { status: 'ACTIVE', deletedAt: null },
      _sum: { monthlyRent: true },
    });
    totalMonthlyLeaseIncome = Number(leaseAgg._sum.monthlyRent ?? 0);

    // Recent comments (unit + project, merged and sorted by type)
    const [rawUnitComments, rawProjectComments] = await Promise.all([
      this.prisma.unitComment.findMany({
        take: 30,
        include: {
          user: { select: { id: true, name: true, avatarUrl: true } },
          unit: {
            select: {
              id: true,
              unitNumber: true,
              building: {
                select: {
                  name: true,
                  project: { select: { id: true, name: true } },
                },
              },
            },
          },
        },
        orderBy: { createdAt: 'desc' },
      }),
      this.prisma.projectComment.findMany({
        take: 30,
        include: {
          user: { select: { id: true, name: true, avatarUrl: true } },
          project: { select: { id: true, name: true } },
        },
        orderBy: { createdAt: 'desc' },
      }),
    ]);
    const TYPE_ORDER: Record<string, number> = { MARKETING: 0, SALES: 1, FINANCIAL: 2 };
    const recentComments = [
      ...rawUnitComments.map((c) => ({ ...c, source: 'unit' as const })),
      ...rawProjectComments.map((c) => ({ ...c, source: 'project' as const })),
    ]
      .sort((a, b) => {
        const tA = TYPE_ORDER[a.commentType] ?? 99;
        const tB = TYPE_ORDER[b.commentType] ?? 99;
        if (tA !== tB) return tA - tB;
        return new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime();
      })
      .slice(0, 30);

    const recentMilestones = projects
      .flatMap((p) =>
        p.milestones.map((m) => ({
          id: m.id,
          title: m.title,
          projectName: p.name,
          dueDate: m.dueDate.toISOString(),
          status: m.status,
          phase: m.phase,
        })),
      )
      .sort((a, b) => new Date(a.dueDate).getTime() - new Date(b.dueDate).getTime())
      .slice(0, 10);

    // Hide budget/spend/debt aggregates from viewers without budget:view.
    const showFinancials = !viewer || viewer.canViewFinancials !== false;
    const financials = showFinancials
      ? {
          totalBudget,
          totalActuals,
          /** Spend on projects marked already built — expenses, never part of totalActuals/budgetVariance. */
          totalExpenses,
          /** Isolated fit-out spend — a separate line, never part of totalActuals/budgetVariance. */
          totalInteriorActuals,
          totalCommitted,
          budgetVariance: totalBudget - totalActuals,
          totalMonthlyLeaseIncome,
        }
      : {};
    // Loan totals need loan access on top. The net goes with the mortgage: beside the lease
    // income above, it gives the mortgage away.
    const debt = showFinancials && (!viewer || viewer.canViewLoans !== false)
      ? { totalMonthlyMortgage, netMonthlyIncome: totalMonthlyLeaseIncome - totalMonthlyMortgage }
      : {};

    return {
      totalProjects: allProjects.length,
      activeProjects: projects.length,
      ...financials,
      ...debt,
      unitsByStatus,
      projectsByPhase,
      recentMilestones,
      alerts: showFinancials ? alerts : alerts.filter((a) => a.type !== 'BUDGET_OVERRUN'),
      recentComments,
    };
  }

  // ─────── Project Activity Log ───────

  async getActivity(projectId: string, page = 1, limit = 60, viewerPermissions: string[] = []) {
    // Verify project exists first
    const project = await this.prisma.project.findFirst({ where: { id: projectId }, select: { id: true } });
    if (!project) throw new NotFoundException('Project not found');

    const TAKE = 150; // fetch more than needed per source, sort/paginate after merge

    const [
      documents,
      milestones,
      leads,
      sales,
      leases,
      tasks,
      projectComments,
      buildings,
      units,
      budgetLines,
      members,
    ] = await Promise.all([
      // Documents attached to the project
      // Invoice files only for viewers who can see the bills they belong to.
      this.prisma.document.findMany({
        where: { projectId, deletedAt: null, ...invoiceVisibility(viewerPermissions) },
        select: { id: true, fileName: true, category: true, createdAt: true, uploadedBy: { select: { id: true, name: true } } },
        orderBy: { createdAt: 'desc' },
        take: TAKE,
      }),

      // Milestones
      this.prisma.milestone.findMany({
        where: { projectId },
        select: { id: true, title: true, status: true, createdAt: true, updatedAt: true, completedAt: true },
        orderBy: { createdAt: 'desc' },
        take: TAKE,
      }),

      // Leads (via unit→building or building directly)
      this.prisma.lead.findMany({
        where: {
          OR: [
            { unit: { building: { projectId } } },
            { building: { projectId } },
          ],
        },
        select: { id: true, name: true, status: true, createdAt: true, updatedAt: true, source: true },
        orderBy: { createdAt: 'desc' },
        take: TAKE,
      }),

      // Sales
      this.prisma.sale.findMany({
        where: {
          deletedAt: null,
          OR: [
            { unit: { building: { projectId } } },
            { building: { projectId } },
          ],
        },
        select: { id: true, buyer: true, status: true, createdAt: true, updatedAt: true, closingDate: true },
        orderBy: { createdAt: 'desc' },
        take: TAKE,
      }),

      // Leases
      this.prisma.lease.findMany({
        where: {
          deletedAt: null,
          OR: [
            { unit: { building: { projectId } } },
            { building: { projectId } },
          ],
        },
        select: { id: true, tenantName: true, status: true, createdAt: true, leaseStart: true },
        orderBy: { createdAt: 'desc' },
        take: TAKE,
      }),

      // Tasks
      this.prisma.task.findMany({
        where: { projectId },
        select: { id: true, title: true, status: true, priority: true, createdAt: true, updatedAt: true, assignedUser: { select: { id: true, name: true } } },
        orderBy: { createdAt: 'desc' },
        take: TAKE,
      }),

      // Project-level comments
      this.prisma.projectComment.findMany({
        where: { projectId },
        select: { id: true, content: true, commentType: true, createdAt: true, user: { select: { id: true, name: true } } },
        orderBy: { createdAt: 'desc' },
        take: TAKE,
      }),

      // Buildings
      this.prisma.building.findMany({
        where: { projectId, deletedAt: null },
        select: { id: true, name: true, buildingType: true, createdAt: true },
        orderBy: { createdAt: 'desc' },
        take: TAKE,
      }),

      // Units (via building)
      this.prisma.unit.findMany({
        where: { building: { projectId }, deletedAt: null },
        select: { id: true, unitNumber: true, unitType: true, status: true, createdAt: true, building: { select: { name: true } } },
        orderBy: { createdAt: 'desc' },
        take: TAKE,
      }),

      // Budget lines
      this.prisma.budgetLine.findMany({
        where: { projectId },
        select: { id: true, description: true, category: true, baselineAmt: true, createdAt: true },
        orderBy: { createdAt: 'desc' },
        take: TAKE,
      }),

      // Project members added
      this.prisma.projectMember.findMany({
        where: { projectId },
        select: { id: true, role: true, addedAt: true, user: { select: { id: true, name: true, email: true } } },
        orderBy: { addedAt: 'desc' },
        take: TAKE,
      }),
    ]);

    type Event = {
      id: string;
      type: string;
      action: string;
      label: string;
      entityId: string;
      entityName: string;
      actorName: string | null;
      timestamp: Date;
      meta?: Record<string, unknown>;
    };

    const events: Event[] = [];

    for (const d of documents) {
      events.push({
        id: `doc-${d.id}`,
        type: 'document',
        action: 'UPLOADED',
        label: `Document uploaded: ${d.fileName}`,
        entityId: d.id,
        entityName: d.fileName,
        actorName: d.uploadedBy?.name ?? null,
        timestamp: d.createdAt,
        meta: { category: d.category },
      });
    }

    for (const m of milestones) {
      events.push({
        id: `ms-created-${m.id}`,
        type: 'milestone',
        action: 'CREATED',
        label: `Milestone added: ${m.title}`,
        entityId: m.id,
        entityName: m.title,
        actorName: null,
        timestamp: m.createdAt,
      });
      if (m.status === 'COMPLETED' && m.completedAt) {
        events.push({
          id: `ms-done-${m.id}`,
          type: 'milestone',
          action: 'COMPLETED',
          label: `Milestone completed: ${m.title}`,
          entityId: m.id,
          entityName: m.title,
          actorName: null,
          timestamp: m.completedAt,
        });
      }
    }

    for (const l of leads) {
      const leadName = l.name ?? 'Unknown lead';
      events.push({
        id: `lead-created-${l.id}`,
        type: 'lead',
        action: 'ADDED',
        label: `Lead added: ${leadName}`,
        entityId: l.id,
        entityName: leadName,
        actorName: null,
        timestamp: l.createdAt,
        meta: { source: l.source },
      });
      if (l.status === 'CONVERTED') {
        events.push({
          id: `lead-conv-${l.id}`,
          type: 'lead',
          action: 'CONVERTED',
          label: `Lead converted to sale: ${leadName}`,
          entityId: l.id,
          entityName: leadName,
          actorName: null,
          timestamp: l.updatedAt,
        });
      }
      if (l.status === 'LOST' || l.status === 'DEAD') {
        events.push({
          id: `lead-lost-${l.id}`,
          type: 'lead',
          action: 'LOST',
          label: `Lead lost: ${leadName}`,
          entityId: l.id,
          entityName: leadName,
          actorName: null,
          timestamp: l.updatedAt,
        });
      }
    }

    for (const s of sales) {
      const buyerName = s.buyer ?? 'Unknown buyer';
      events.push({
        id: `sale-created-${s.id}`,
        type: 'sale',
        action: 'CREATED',
        label: `Sale opened: ${buyerName}`,
        entityId: s.id,
        entityName: buyerName,
        actorName: null,
        timestamp: s.createdAt,
        meta: { status: s.status },
      });
      if (s.status === 'CLOSED' && s.closingDate) {
        events.push({
          id: `sale-closed-${s.id}`,
          type: 'sale',
          action: 'CLOSED',
          label: `Sale closed: ${buyerName}`,
          entityId: s.id,
          entityName: buyerName,
          actorName: null,
          timestamp: s.closingDate,
        });
      }
    }

    for (const le of leases) {
      const tenantLabel = le.tenantName ?? 'Unknown tenant';
      events.push({
        id: `lease-${le.id}`,
        type: 'lease',
        action: 'CREATED',
        label: `Lease created: ${tenantLabel}`,
        entityId: le.id,
        entityName: tenantLabel,
        actorName: null,
        timestamp: le.createdAt,
        meta: { status: le.status },
      });
    }

    for (const t of tasks) {
      events.push({
        id: `task-created-${t.id}`,
        type: 'task',
        action: 'CREATED',
        label: `Task created: ${t.title}`,
        entityId: t.id,
        entityName: t.title,
        actorName: t.assignedUser?.name ?? null,
        timestamp: t.createdAt,
        meta: { priority: t.priority },
      });
      if (t.status === 'DONE') {
        events.push({
          id: `task-done-${t.id}`,
          type: 'task',
          action: 'COMPLETED',
          label: `Task completed: ${t.title}`,
          entityId: t.id,
          entityName: t.title,
          actorName: t.assignedUser?.name ?? null,
          timestamp: t.updatedAt,
        });
      }
    }

    for (const c of projectComments) {
      events.push({
        id: `comment-${c.id}`,
        type: 'comment',
        action: 'ADDED',
        label: `Comment added`,
        entityId: c.id,
        entityName: c.content.slice(0, 80),
        actorName: c.user?.name ?? null,
        timestamp: c.createdAt,
        meta: { commentType: c.commentType },
      });
    }

    for (const b of buildings) {
      events.push({
        id: `bldg-${b.id}`,
        type: 'building',
        action: 'CREATED',
        label: `Building added: ${b.name}`,
        entityId: b.id,
        entityName: b.name,
        actorName: null,
        timestamp: b.createdAt,
        meta: { buildingType: b.buildingType },
      });
    }

    for (const u of units) {
      events.push({
        id: `unit-${u.id}`,
        type: 'unit',
        action: 'CREATED',
        label: `Unit added: ${u.unitNumber} (${u.building.name})`,
        entityId: u.id,
        entityName: u.unitNumber,
        actorName: null,
        timestamp: u.createdAt,
        meta: { unitType: u.unitType, status: u.status },
      });
    }

    for (const bl of budgetLines) {
      events.push({
        id: `budget-${bl.id}`,
        type: 'budget',
        action: 'ADDED',
        label: `Budget line added: ${bl.description} (${bl.category})`,
        entityId: bl.id,
        entityName: bl.description,
        actorName: null,
        timestamp: bl.createdAt,
        meta: { category: bl.category, amount: bl.baselineAmt },
      });
    }

    for (const pm of members) {
      const memberName = pm.user.name ?? pm.user.email;
      events.push({
        id: `member-${pm.id}`,
        type: 'member',
        action: 'JOINED',
        label: `Team member added: ${memberName}`,
        entityId: pm.id,
        entityName: memberName,
        actorName: null,
        timestamp: pm.addedAt,
        meta: { role: pm.role },
      });
    }

    // This endpoint is gated only on project:view — a permission nearly every role
    // holds — but merges in document names, budget-line dollar amounts, lease/sale
    // buyer and tenant names, etc., each of which has its OWN view permission
    // elsewhere in the app. Drop any event whose category the viewer couldn't see
    // through its real endpoint (GET /documents, /budgets, /leases…) before it ever
    // reaches sort/paginate. Categories with no entry here (task, comment, member)
    // are unchanged — already covered by project:view, or a separate, softer
    // question about comment-type visibility that this fix doesn't attempt to settle.
    const TYPE_PERMISSION: Record<string, string> = {
      document: 'document:view',
      milestone: 'milestone:view',
      lead: 'lead:view',
      sale: 'sales:view',
      lease: 'lease:view',
      building: 'building:view',
      unit: 'unit:view',
      budget: 'budget:view',
    };
    const visibleEvents = events.filter((e) => {
      const needed = TYPE_PERMISSION[e.type];
      return !needed || viewerPermissions.includes(needed);
    });

    // Sort descending by timestamp
    visibleEvents.sort((a, b) => b.timestamp.getTime() - a.timestamp.getTime());

    const total = visibleEvents.length;
    const skip = (page - 1) * limit;
    return {
      events: visibleEvents.slice(skip, skip + limit),
      total,
      page,
      limit,
    };
  }
}
