import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { useEffect } from 'react';
import api from '../lib/api';
import { useAuthStore } from '../store/authStore';

/**
 * Permission gate for read queries.
 *
 * Every read hook below that hits a `@RequirePermissions`-guarded route folds this
 * into its `enabled`. The reason is a bug class this file kept reproducing: a page or
 * widget is gated on one permission, but the hooks it calls need a different one, so a
 * role that legitimately reaches the screen fires a request the server refuses. The
 * user sees a red toast on a screen they are allowed to open, and nothing indicates
 * which of the eight parallel queries failed.
 *
 * Gating per call site does not hold — a hook picks up a new caller and the gate is
 * missed. The permission belongs to the endpoint, so it lives with the hook that calls
 * it. A role without the permission now gets `undefined` (the same shape as "still
 * loading"), never a 403, and the surrounding component decides what to render.
 *
 * This is deliberately NOT a security control. The server guard is. This only stops
 * the client asking questions it already knows the answer to.
 */
function useCan(...permissions: string[]) {
  const hasAnyPermission = useAuthStore((s) => s.hasAnyPermission);
  return hasAnyPermission(...permissions);
}

// ---- Dashboard ----
export function useDashboard() {
  return useQuery({
    queryKey: ['dashboard'],
    queryFn: () => api.get('/projects/dashboard').then((r) => r.data),
  });
}

// ---- Projects ----
export function useProjects(params?: {
  status?: string;
  phase?: string;
  search?: string;
  sortBy?: string;
  sortOrder?: string;
  archived?: boolean;
}) {
  return useQuery({
    queryKey: ['projects', params],
    queryFn: () => api.get('/projects', { params }).then((r) => r.data),
  });
}

// Unscoped {id, name} list for cross-project attribution (e.g. the New Lead project
// picker) — project-scoped roles like SALES/MARKETING can attribute a lead to any
// project, not only ones they're a member of. Dashboards/lists stay scoped; this doesn't.
export function useProjectOptions() {
  const can = useCan('project:view');
  return useQuery({
    queryKey: ['projects', 'options'],
    queryFn: () => api.get('/projects/options').then((r) => r.data as { id: string; name: string }[]),
    enabled: can,
  });
}

// Slice 2 — Project Health Scores (bulk for the projects list)
export function useProjectHealthBulk(projectIds: string[]) {
  const idsCsv = [...projectIds].sort().join(',');
  return useQuery({
    queryKey: ['project-health-bulk', idsCsv],
    queryFn: () =>
      api.get('/projects/health/bulk', { params: { ids: idsCsv } }).then((r) => r.data as Record<
        string,
        { score: number; breakdown: Record<string, { score: number; reason: string }> }
      >),
    enabled: idsCsv.length > 0,
    staleTime: 5 * 60 * 1000,
  });
}

export function useProjectHealth(projectId: string) {
  return useQuery({
    queryKey: ['project-health', projectId],
    queryFn: () =>
      api.get(`/projects/${projectId}/health`).then((r) => r.data as {
        score: number;
        breakdown: Record<string, { score: number; reason: string }>;
      }),
    enabled: !!projectId,
    staleTime: 5 * 60 * 1000,
  });
}

export function useProjectMembers(projectId: string) {
  return useQuery({
    queryKey: ['project-members', projectId],
    queryFn: () => api.get(`/projects/${projectId}/members`).then((r) => r.data),
    enabled: !!projectId,
  });
}

export function useAddProjectMember() {
  const qc = useQueryClient();
  return useMutation({
    // roles[] is the multi-role form (a member may be Finance AND Legal on one project);
    // role is the legacy single-role field the API still accepts and mirrors from roles[0].
    mutationFn: ({ projectId, data }: { projectId: string; data: { userId: string; role?: string; roles?: string[] } }) =>
      api.post(`/projects/${projectId}/members`, data).then((r) => r.data),
    onSuccess: (_d, v) => qc.invalidateQueries({ queryKey: ['project-members', v.projectId] }),
  });
}

/**
 * Add a whole batch of members in ONE request.
 *
 * Deliberately not a Promise.all over useAddProjectMember: the API throttles at 10
 * requests/second, so a parallel loop silently dropped everyone past the tenth — picking 19
 * people added 10 and failed 9. One request also means the batch is all-or-nothing server
 * side, so the roster can never end up half-populated.
 */
export function useAddProjectMembers() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ projectId, members }: {
      projectId: string;
      members: { userId: string; roles: string[] }[];
    }) => api.post(`/projects/${projectId}/members/bulk`, { members }).then((r) => r.data),
    onSuccess: (_d, v) => qc.invalidateQueries({ queryKey: ['project-members', v.projectId] }),
  });
}

export function useRemoveProjectMember() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ projectId, userId }: { projectId: string; userId: string }) =>
      api.delete(`/projects/${projectId}/members/${userId}`).then((r) => r.data),
    onSuccess: (_d, v) => qc.invalidateQueries({ queryKey: ['project-members', v.projectId] }),
  });
}

export function useProject(id: string) {
  return useQuery({
    queryKey: ['project', id],
    queryFn: () => api.get(`/projects/${id}`).then((r) => r.data),
    enabled: !!id,
  });
}

export function useProjectActivity(projectId: string, page = 1) {
  return useQuery({
    queryKey: ['project', 'activity', projectId, page],
    queryFn: () => api.get(`/projects/${projectId}/activity`, { params: { page, limit: 60 } }).then((r) => r.data),
    enabled: !!projectId,
    staleTime: 30_000,
  });
}

// ---- Financial Summary ----
// buildingId/unitId scope the summary to one building or unit — used by the Budget
// tab's filter (backend prioritizes unitId > buildingId > projectId, same as the
// dedicated useBuildingFinancialSummary/useUnitFinancialSummary hooks below).
export function useFinancialSummary(projectId: string, buildingId?: string, unitId?: string) {
  const can = useCan('budget:view');
  return useQuery({
    queryKey: ['financials', projectId, buildingId, unitId],
    queryFn: () => api.get('/budgets/summary', { params: { projectId, buildingId, unitId } }).then((r) => r.data),
    enabled: can && (!!projectId),
  });
}

export function useBuildingFinancialSummary(buildingId: string) {
  const can = useCan('budget:view');
  return useQuery({
    queryKey: ['financials', 'building', buildingId],
    queryFn: () => api.get('/budgets/summary', { params: { buildingId } }).then((r) => r.data),
    enabled: can && (!!buildingId),
  });
}

export function useUnitFinancialSummary(unitId: string) {
  const can = useCan('budget:view');
  return useQuery({
    queryKey: ['financials', 'unit', unitId],
    queryFn: () => api.get('/budgets/summary', { params: { unitId } }).then((r) => r.data),
    enabled: can && (!!unitId),
  });
}

export function useBudgetByBuildingUnitReport(projectId: string) {
  const can = useCan('budget:view');
  return useQuery({
    queryKey: ['financials', 'report', projectId],
    queryFn: () => api.get('/budgets/report', { params: { projectId } }).then((r) => r.data),
    enabled: can && (!!projectId),
  });
}

// ---- Budget Lines ----
// buildingId/unitId narrow a project-wide list down to one building or unit — used by
// the Budget tab's filter. Omit both for the project-wide list (existing behavior).
export function useBudgetLines(projectId: string, buildingId?: string, unitId?: string) {
  const can = useCan('budget:view');
  return useQuery({
    queryKey: ['budgets', projectId, buildingId, unitId],
    queryFn: () => api.get('/budgets', { params: { projectId, buildingId, unitId } }).then((r) => r.data),
    enabled: can && (!!projectId),
  });
}

export function useBuildingBudgetLines(buildingId: string) {
  const can = useCan('budget:view');
  return useQuery({
    queryKey: ['budgets', 'building', buildingId],
    queryFn: () => api.get('/budgets', { params: { buildingId } }).then((r) => r.data),
    enabled: can && (!!buildingId),
  });
}

export function useUnitBudgetLines(unitId: string) {
  const can = useCan('budget:view');
  return useQuery({
    queryKey: ['budgets', 'unit', unitId],
    queryFn: () => api.get('/budgets', { params: { unitId } }).then((r) => r.data),
    enabled: can && (!!unitId),
  });
}

export function useCreateBudget() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (data: Record<string, unknown>) =>
      api.post('/budgets', data).then((r) => r.data),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['budgets'] });
      qc.invalidateQueries({ queryKey: ['financials'] });
    },
  });
}

export function useUpdateBudget() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, data }: { id: string; data: Record<string, unknown> }) =>
      api.put(`/budgets/${id}`, data).then((r) => r.data),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['budgets'] });
      qc.invalidateQueries({ queryKey: ['financials'] });
    },
  });
}

export function useDeleteBudget() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api.delete(`/budgets/${id}`).then((r) => r.data),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['budgets'] });
      qc.invalidateQueries({ queryKey: ['financials'] });
    },
  });
}

// ---- Milestones ----
export function useMilestones(projectId: string) {
  const can = useCan('milestone:view');
  return useQuery({
    queryKey: ['milestones', projectId],
    queryFn: () => api.get('/milestones', { params: { projectId } }).then((r) => r.data),
    enabled: can && (!!projectId),
  });
}

export function useUpdateMilestone() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, data }: { id: string; data: Record<string, unknown> }) =>
      api.put(`/milestones/${id}`, data).then((r) => r.data),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['milestones'] }),
  });
}

export function useCreateMilestone() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (data: Record<string, unknown>) =>
      api.post('/milestones', data).then((r) => r.data),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['milestones'] }),
  });
}

export function useDeleteMilestone() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api.delete(`/milestones/${id}`).then((r) => r.data),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['milestones'] }),
  });
}

// ---- Units ----
/**
 * Units for a project, or for a single building when `buildingId` is given.
 *
 * The building page used to call this with the projectId and filter in the browser,
 * pulling every unit in the project to display one building's. The API has supported
 * `?buildingId=` all along.
 *
 * No permission gate: unit:view is held by every role (see the useCan note above).
 */
export function useUnits(projectId: string, buildingId?: string) {
  return useQuery({
    queryKey: ['units', projectId, buildingId ?? 'all'],
    queryFn: () =>
      api.get('/units', { params: buildingId ? { buildingId } : { projectId } }).then((r) => r.data),
    enabled: !!buildingId || !!projectId,
  });
}

export function useInventory(filters?: {
  status?: string;
  unitType?: string;
  projectId?: string;
  search?: string;
}) {
  return useQuery({
    queryKey: ['inventory', filters],
    queryFn: () => api.get('/units/inventory', { params: filters }).then((r) => r.data),
  });
}

export function useUnit(id: string) {
  return useQuery({
    queryKey: ['unit', id],
    queryFn: () => api.get(`/units/${id}`).then((r) => r.data),
    enabled: !!id,
  });
}

/**
 * The unit's occupancy history — tenancies, sales and vacancy windows, plus lifetime
 * totals. Server-computed: vacancy comes from the unit_status_events log, so the gap
 * before the first lease and the vacancy open right now both appear. Neither was
 * derivable from the lease rows this used to be built from on the client.
 */
export function useUnitHistory(id?: string) {
  return useQuery({
    queryKey: ['unit-history', id],
    queryFn: () => api.get(`/units/${id}/history`).then((r) => r.data),
    enabled: !!id,
  });
}

// ---- Unit timeline (December plan, phase 4) ----

export type TimelineCategory = 'LEADS' | 'DEAL' | 'PAYMENTS' | 'SITE' | 'NOTES' | 'FILES';

/** One thing that happened to a unit, from any of the places it is recorded. */
export type TimelineEntry = {
  id: string;
  type: string;
  category: TimelineCategory;
  at: string;
  title: string;
  detail: string | null;
  actor: { id: string; name: string } | null;
  amount: number | null;
  ref: { kind: string; id: string } | null;
  extra?: Record<string, any>;
};

export type UnitTimeline = {
  entries: TimelineEntry[];
  counts: Record<TimelineCategory, number>;
  /** A source failed to load: the feed is shown, with a note that it may be missing things. */
  partial: boolean;
};

/**
 * Everything recorded about a unit in one feed, newest first: leads, site visits, deal
 * stages, payments, site updates, notes, Updates posts and files. Server-merged, and
 * filtered to what the viewer may see. Refreshed after any successful change anywhere in
 * the app (see the MutationCache in main.tsx), so it never needs its own invalidation list.
 */
export function useUnitTimeline(unitId?: string) {
  return useQuery<UnitTimeline>({
    queryKey: ['unit-timeline', unitId],
    queryFn: () => api.get(`/units/${unitId}/timeline`).then((r) => r.data),
    enabled: !!unitId,
  });
}

// ---- Unit Comments ----
export function useUnitComments(unitId: string) {
  return useQuery({
    queryKey: ['comments', 'unit', unitId],
    queryFn: () => api.get('/comments', { params: { unitId } }).then((r) => r.data),
    enabled: !!unitId,
  });
}

export function useProjectComments(projectId: string) {
  return useQuery({
    queryKey: ['comments', 'project', projectId],
    queryFn: () => api.get('/comments', { params: { projectId } }).then((r) => r.data),
    enabled: !!projectId,
  });
}

export function useRecentComments(limit = 20) {
  return useQuery({
    queryKey: ['comments-recent', limit],
    queryFn: () => api.get('/comments/recent', { params: { limit } }).then((r) => r.data),
  });
}

export function useCreateComment() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (data: { unitId?: string; projectId?: string; content: string; commentType?: string }) =>
      api.post('/comments', data).then((r) => r.data),
    onSuccess: (_d, vars) => {
      if (vars.unitId) qc.invalidateQueries({ queryKey: ['comments', 'unit', vars.unitId] });
      if (vars.projectId) qc.invalidateQueries({ queryKey: ['comments', 'project', vars.projectId] });
      qc.invalidateQueries({ queryKey: ['comments-recent'] });
      qc.invalidateQueries({ queryKey: ['dashboard'] });
      qc.invalidateQueries({ queryKey: ['units'] });
    },
  });
}

export function useDeleteComment() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, source }: { id: string; source: 'unit' | 'project' }) =>
      api.delete(`/comments/${source}/${id}`).then((r) => r.data),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['comments'] });
      qc.invalidateQueries({ queryKey: ['comments-recent'] });
      qc.invalidateQueries({ queryKey: ['dashboard'] });
      qc.invalidateQueries({ queryKey: ['units'] });
    },
  });
}

// ---- Monthly Lease Income ----
export function useMonthlyLeaseIncome(projectId: string) {
  const can = useCan('lease:view');
  return useQuery({
    queryKey: ['lease-income', projectId],
    queryFn: () => api.get('/units/lease-income', { params: { projectId } }).then((r) => r.data),
    enabled: can && (!!projectId),
  });
}

// ---- Leases ----
export function useLeases(projectId: string) {
  const can = useCan('lease:view');
  return useQuery({
    queryKey: ['leases', projectId],
    queryFn: () => api.get('/leases', { params: { projectId } }).then((r) => r.data),
    enabled: can && (!!projectId),
  });
}

export function useRentRoll(projectId: string) {
  const can = useCan('lease:view');
  return useQuery({
    queryKey: ['rent-roll', projectId],
    queryFn: () => api.get('/leases/rent-roll', { params: { projectId } }).then((r) => r.data),
    enabled: can && (!!projectId),
  });
}

/**
 * Everything a lease write can touch downstream.
 *
 * Saving a lease seeds its deposit / NNN / TI obligations from the headline terms and
 * regenerates its rent schedule. Neither of those was invalidated, so the server did the
 * work and the panels kept rendering cached emptiness — a TI allowance typed on the lease
 * form appeared nowhere until a hard reload. Prefix-invalidated because a save may touch
 * any lease on the unit, and the caller does not always know which.
 */
function invalidateAfterLeaseWrite(qc: ReturnType<typeof useQueryClient>) {
  qc.invalidateQueries({ queryKey: ['leases'] });
  qc.invalidateQueries({ queryKey: ['rent-roll'] });
  qc.invalidateQueries({ queryKey: ['units'] });
  qc.invalidateQueries({ queryKey: ['unit'] });
  qc.invalidateQueries({ queryKey: ['unit-history'] });
  qc.invalidateQueries({ queryKey: ['lease-obligations'] });
  qc.invalidateQueries({ queryKey: ['obligation-summary'] });
  qc.invalidateQueries({ queryKey: ['lease-rent-periods'] });
  qc.invalidateQueries({ queryKey: ['lease-rent-summary'] });
  // Ending a tenancy voids invoices and releases the unit, so the collection ledger
  // and every feed that reads unit status go stale too. Left out until T1.2, which is
  // how a unit could read AVAILABLE on one panel and LEASED on the next.
  qc.invalidateQueries({ queryKey: ['lease-rent-invoices'] });
  qc.invalidateQueries({ queryKey: ['rent-invoices'] });
  qc.invalidateQueries({ queryKey: ['lease-assignments'] });
  qc.invalidateQueries({ queryKey: ['exceptions'] });
  // A lease that becomes active writes its "Lease signed" step (December plan, phase 3).
  qc.invalidateQueries({ queryKey: ['dealEvents', 'lease'] });
}

export function useCreateLease() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (data: Record<string, unknown>) =>
      api.post('/leases', data).then((r) => r.data),
    onSuccess: () => {
      invalidateAfterLeaseWrite(qc);
    },
  });
}

export function useUpdateLease() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, data }: { id: string; data: Record<string, unknown> }) =>
      api.put(`/leases/${id}`, data).then((r) => r.data),
    onSuccess: () => invalidateAfterLeaseWrite(qc),
  });
}

/**
 * End a tenancy — the one action behind turnover, renewal and relocation.
 *
 * Server-side this caps the rent schedule, voids unpaid invoices past the move-out
 * date, records the deposit decision and releases the unit. That is a lot of
 * aggregates for one POST, which is exactly why it goes through
 * invalidateAfterLeaseWrite rather than invalidating ['leases'] alone.
 */
export function useEndTenancy() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, data }: { id: string; data: Record<string, unknown> }) =>
      api.post(`/leases/${id}/end-tenancy`, data).then((r) => r.data),
    onSuccess: () => invalidateAfterLeaseWrite(qc),
  });
}

/**
 * The live units of one multi-unit letting, plus anything that would block ending it on a
 * given date. Read-only, so it can run as the dialog opens.
 */
export function useDealPreview(projectId: string, ref: string | null, terminationDate?: string) {
  return useQuery({
    queryKey: ['leases', 'deal', projectId, ref, terminationDate],
    queryFn: () => api
      .get('/leases/deal', { params: { projectId, ref, terminationDate } })
      .then((r) => r.data),
    enabled: !!projectId && !!ref,
  });
}

/**
 * End every lease of a multi-unit letting at once.
 *
 * Deliberately one request, never a loop over useEndTenancy: six units let under one
 * signed lease end together or not at all, and six calls are six transactions — plus the
 * tenth request of any second is refused by the API throttle.
 */
export function useEndDealTenancy() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (data: Record<string, unknown>) =>
      api.post('/leases/deal/end', data).then((r) => r.data),
    onSuccess: () => invalidateAfterLeaseWrite(qc),
  });
}

/**
 * Assign a lease to a new tenant. Unlike ending a tenancy this touches nothing but the
 * tenant's identity — but the unit timeline and the lease list both display the name,
 * so the same invalidation applies.
 */
export function useAssignTenant() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, data }: { id: string; data: Record<string, unknown> }) =>
      api.post(`/leases/${id}/assign-tenant`, data).then((r) => r.data),
    onSuccess: () => invalidateAfterLeaseWrite(qc),
  });
}

/**
 * Enter a tenancy that has already ended (H2 backfill).
 *
 * Writes a lease, its schedule and a complete ledger in one call, so every aggregate on
 * the unit page moves at once — hence the full invalidation rather than just ['leases'].
 */
export function useBackfillTenancy() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (data: Record<string, unknown>) =>
      api.post('/leases/backfill', data).then((r) => r.data),
    onSuccess: () => invalidateAfterLeaseWrite(qc),
  });
}

// ─────────── Bulk rent history import (R1/R2/R8) ───────────

/**
 * Downloads the .xlsx template. Not a plain `<a href>` — the route sits behind
 * JwtAuthGuard like every other endpoint, and a bare browser navigation would not carry
 * the Authorization header axios attaches. Fetched as a blob through the authenticated
 * client instead, then saved via a throwaway object URL.
 */
export function useDownloadImportTemplate() {
  return useMutation({
    mutationFn: async () => {
      const res = await api.get('/leases/backfill/template', { responseType: 'blob' });
      const url = URL.createObjectURL(res.data as Blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = 'rent-history-import-template.xlsx';
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    },
  });
}

/** Parses and validates an uploaded file — no writes. Returns the row-by-row preview. */
export function usePreviewLeaseImport() {
  return useMutation({
    mutationFn: ({ file, projectId, defaultBrokerId, rowOverrides, acceptProjectLabels }: {
      file: File; projectId: string;
      defaultBrokerId?: string;
      /** Values typed into the preview to fix a row, keyed by sheet row number. */
      rowOverrides?: Record<number, Record<string, unknown>>;
      /** Sheet Project labels the reviewer confirmed mean THIS project. */
      acceptProjectLabels?: string[];
    }) => {
      const form = new FormData();
      form.append('file', file);
      form.append('projectId', projectId);
      if (defaultBrokerId) form.append('defaultBrokerId', defaultBrokerId);
      if (rowOverrides && Object.keys(rowOverrides).length) {
        form.append('rowOverrides', JSON.stringify(rowOverrides));
      }
      if (acceptProjectLabels?.length) {
        form.append('acceptProjectLabels', JSON.stringify(acceptProjectLabels));
      }
      // Content-Type deliberately NOT set — see usePresignedUpload's note on why.
      return api.post('/leases/backfill/import/preview', form).then((r) => r.data);
    },
  });
}

/** Commits previously-previewed rows — one backfillTenancy() per row, server-side. */
export function useCommitLeaseImport() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (rows: Record<string, unknown>[]) =>
      api.post('/leases/backfill/import/commit', { rows }).then((r) => r.data),
    onSuccess: () => invalidateAfterLeaseWrite(qc),
  });
}

// ─────────── Generic column-mapping import (R9) — the client's OWN spreadsheet, any layout ───────────

/** Structural analysis only — no DB lookups. Returns orientation + a suggested field per column. */
export function useAnalyzeGenericLeaseImport() {
  return useMutation({
    mutationFn: (file: File) => {
      const form = new FormData();
      form.append('file', file);
      return api.post('/leases/backfill/import/analyze', form).then((r) => r.data);
    },
  });
}

/** Same output shape as usePreviewLeaseImport, but parsed via a user-confirmed column mapping. */
export function usePreviewMappedLeaseImport() {
  return useMutation({
    mutationFn: ({ file, projectId, mapping, defaultBrokerId, rowBrokerOverrides, rowOverrides, acceptProjectLabels }: {
      file: File; projectId: string;
      mapping: { orientation: 'rows' | 'columns'; columns: Array<{ columnIndex: number; field: string; splitPart?: 'psf' | 'total' }> };
      defaultBrokerId?: string;
      rowBrokerOverrides?: Record<number, string>;
      rowOverrides?: Record<number, Record<string, unknown>>;
      /** Sheet Project labels the reviewer confirmed mean THIS project. */
      acceptProjectLabels?: string[];
    }) => {
      const form = new FormData();
      form.append('file', file);
      form.append('projectId', projectId);
      form.append('mapping', JSON.stringify(mapping));
      if (defaultBrokerId) form.append('defaultBrokerId', defaultBrokerId);
      if (rowBrokerOverrides && Object.keys(rowBrokerOverrides).length) {
        form.append('rowBrokerOverrides', JSON.stringify(rowBrokerOverrides));
      }
      if (rowOverrides && Object.keys(rowOverrides).length) {
        form.append('rowOverrides', JSON.stringify(rowOverrides));
      }
      if (acceptProjectLabels?.length) {
        form.append('acceptProjectLabels', JSON.stringify(acceptProjectLabels));
      }
      return api.post('/leases/backfill/import/preview-mapped', form).then((r) => r.data);
    },
  });
}

// ─────────── Bulk sale history import (R5) ───────────

/** Same reasoning as useDownloadImportTemplate on the rent-history side. */
export function useDownloadSaleImportTemplate() {
  return useMutation({
    mutationFn: async () => {
      const res = await api.get('/sales/backfill/template', { responseType: 'blob' });
      const url = URL.createObjectURL(res.data as Blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = 'sale-history-import-template.xlsx';
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    },
  });
}

export function usePreviewSaleImport() {
  return useMutation({
    mutationFn: ({ file, projectId, overrides }: {
      file: File;
      projectId: string;
      /** Per-row corrections typed into the review table, keyed by sheet row number (R11).
       * Re-validated server-side by the same code that validates the file's own cells. */
      overrides?: Record<number, Record<string, string>>;
    }) => {
      const form = new FormData();
      form.append('file', file);
      form.append('projectId', projectId);
      if (overrides && Object.keys(overrides).length > 0) form.append('overrides', JSON.stringify(overrides));
      return api.post('/sales/backfill/import/preview', form).then((r) => r.data);
    },
  });
}

/**
 * Commits previously-previewed rows — one backfillSale() per row. Invalidated broadly,
 * not just ['sales']: a backfilled sale can end a tenancy (touches leases/rent-roll) and
 * always writes an occupancy event (touches unit-history) — the same blast radius
 * invalidateAfterLeaseWrite exists for, on the sale side.
 */
export function useCommitSaleImport() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (rows: Record<string, unknown>[]) =>
      api.post('/sales/backfill/import/commit', { rows }).then((r) => r.data),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['sales'] });
      invalidateAfterLeaseWrite(qc);
    },
  });
}

/**
 * R27 — the Founder gate on deleting a backfilled tenancy. Generalized by R6 to also
 * cover backfilled sales — see useRequestSaleHistoricalDeletion below.
 *
 * Three calls rather than one "delete with approval": approving authorises the delete, it
 * does not perform it. Collapsing them would make the approval a click-through instead of
 * a decision. Deciding/cancelling/listing live under the shared /historical-deletions
 * routes — a Founder's queue mixes leases and sales, and a request row already names
 * which it is.
 */
export function useRequestHistoricalDeletion() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ leaseId, reason }: { leaseId: string; reason: string }) =>
      api.post(`/leases/${leaseId}/request-deletion`, { reason }).then((r) => r.data),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['historical-deletions'] }),
  });
}

export function useHistoricalDeletionRequests(status = 'PENDING') {
  // Gated on backfill, not delete — the requester has to see their own pending request.
  const can = useCan('unit:history:backfill');
  return useQuery({
    queryKey: ['historical-deletions', status],
    queryFn: () =>
      api.get('/historical-deletions', { params: { status } }).then((r) => r.data),
    enabled: can,
  });
}

export function useCancelHistoricalDeletion() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (requestId: string) =>
      api.post(`/historical-deletions/${requestId}/cancel`).then((r) => r.data),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['historical-deletions'] }),
  });
}

export function useDecideHistoricalDeletion() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ requestId, approve, note }: { requestId: string; approve: boolean; note?: string }) =>
      api.post(`/historical-deletions/${requestId}/decide`, { approve, note })
        .then((r) => r.data),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['historical-deletions'] }),
  });
}

export function useDeleteLease() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api.delete(`/leases/${id}`).then((r) => r.data),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['leases'] });
      qc.invalidateQueries({ queryKey: ['rent-roll'] });
      qc.invalidateQueries({ queryKey: ['units'] });
      qc.invalidateQueries({ queryKey: ['unit'] });
      qc.invalidateQueries({ queryKey: ['unit-history'] });
      // A historical delete consumes its approval, so the Founder queue changes too.
      qc.invalidateQueries({ queryKey: ['historical-deletions'] });
    },
  });
}

// ---- Sales ----
export function useSalesPipeline(projectId: string) {
  const can = useCan('sales:view');
  return useQuery({
    queryKey: ['sales', projectId],
    queryFn: () => api.get('/sales/pipeline', { params: { projectId } }).then((r) => r.data),
    enabled: can && (!!projectId),
  });
}

export function useCreateSale() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (data: Record<string, unknown>) =>
      api.post('/sales', data).then((r) => r.data),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['sales'] });
      qc.invalidateQueries({ queryKey: ['units'] });
    },
  });
}

export function useUpdateSale() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, data }: { id: string; data: Record<string, unknown> }) =>
      api.put(`/sales/${id}`, data).then((r) => r.data),
    onSuccess: (_d, v) => {
      qc.invalidateQueries({ queryKey: ['sales'] });
      qc.invalidateQueries({ queryKey: ['units'] });
      // A status or stage-date change writes or moves a step in the sale's history.
      qc.invalidateQueries({ queryKey: ['dealEvents', 'sale', v.id] });
    },
  });
}

export function useApproveSaleDiscount() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api.post(`/sales/${id}/approve-discount`).then((r) => r.data),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['sales'] }),
  });
}

export function useDeleteSale() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api.delete(`/sales/${id}`).then((r) => r.data),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['sales'] });
      qc.invalidateQueries({ queryKey: ['units'] });
      qc.invalidateQueries({ queryKey: ['unit'] });
      qc.invalidateQueries({ queryKey: ['unit-history'] });
      // A historical delete consumes its approval, so the Founder queue changes too.
      qc.invalidateQueries({ queryKey: ['historical-deletions'] });
    },
  });
}

/**
 * R6 — the sale-side counterpart of useRequestHistoricalDeletion. Only for a backfilled
 * sale; a live sale is deleted directly through useDeleteSale.
 */
export function useRequestSaleHistoricalDeletion() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ saleId, reason }: { saleId: string; reason: string }) =>
      api.post(`/sales/${saleId}/request-deletion`, { reason }).then((r) => r.data),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['historical-deletions'] }),
  });
}

// ---- Loans ----
/**
 * Loans for a project, or only those secured on one building.
 *
 * Project scope already includes building-level loans (LoansService.findByProject ORs on
 * building.projectId), so the building scope is a strict subset — not a rival definition.
 */
export function useLoans(projectId: string, buildingId?: string) {
  const can = useCan('loan:view');
  return useQuery({
    queryKey: ['loans', projectId, buildingId ?? 'all'],
    queryFn: () =>
      api.get('/loans', { params: buildingId ? { buildingId } : { projectId } }).then((r) => r.data),
    enabled: can && (!!buildingId || !!projectId),
  });
}

export function useCreateLoan() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (data: Record<string, unknown>) => api.post('/loans', data).then((r) => r.data),
    onSuccess: (_r, v: any) => {
      qc.invalidateQueries({ queryKey: ['loans', v.projectId] });
    },
  });
}

export function useUpdateLoan() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, ...data }: { id: string;[k: string]: unknown }) =>
      api.put(`/loans/${id}`, data).then((r) => r.data),
    onSuccess: (_r, v: any) => {
      qc.invalidateQueries({ queryKey: ['loans', v.projectId] });
    },
  });
}

export function useDeleteLoan() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id }: { id: string; projectId: string }) => api.delete(`/loans/${id}`).then((r) => r.data),
    onSuccess: (_r, v) => {
      qc.invalidateQueries({ queryKey: ['loans', v.projectId] });
    },
  });
}

export function useMonthlyPayments(projectId: string) {
  const can = useCan('loan:view');
  return useQuery({
    queryKey: ['monthly-payments', projectId],
    queryFn: () => api.get('/loans/monthly-payments', { params: { projectId } }).then((r) => r.data),
    enabled: can && (!!projectId),
  });
}

// ---- Commitments ----
export function useCommitments(projectId: string, buildingId?: string, unitId?: string) {
  const can = useCan('financial:view');
  return useQuery({
    queryKey: ['commitments', projectId, buildingId, unitId],
    queryFn: () => api.get('/commitments', { params: { projectId, buildingId, unitId } }).then((r) => r.data),
    enabled: can && (!!projectId),
  });
}

export function useCreateCommitment() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (data: Record<string, unknown>) =>
      api.post('/commitments', data).then((r) => r.data),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['commitments'] });
      qc.invalidateQueries({ queryKey: ['financials'] });
    },
  });
}

export function useUpdateCommitment() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, data }: { id: string; data: Record<string, unknown> }) =>
      api.put(`/commitments/${id}`, data).then((r) => r.data),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['commitments'] });
      qc.invalidateQueries({ queryKey: ['financials'] });
    },
  });
}

export function useDeleteCommitment() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api.delete(`/commitments/${id}`).then((r) => r.data),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['commitments'] });
      qc.invalidateQueries({ queryKey: ['financials'] });
    },
  });
}

// ---- KPI ----
export function useKpiHistory(projectId: string) {
  const can = useCan('financial:view');
  return useQuery({
    queryKey: ['kpi', projectId],
    queryFn: () => api.get('/kpi/history', { params: { projectId } }).then((r) => r.data),
    enabled: can && (!!projectId),
  });
}

// ---- Users (Admin) ----
/** Self-service identity update. Never accepts role/email/isActive — the API rejects them. */
export function useUpdateMyProfile() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (data: { name?: string; avatarUrl?: string; phone?: string; jobTitle?: string }) =>
      api.patch('/users/me', data).then((r) => r.data),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['users'] }),
  });
}

/** Requires the current password; the API revokes every other session on success. */
export function useChangePassword() {
  return useMutation({
    mutationFn: (data: { currentPassword: string; newPassword: string }) =>
      api.post('/auth/change-password', data).then((r) => r.data),
  });
}

/**
 * People that work can be assigned to. Use this for any assignee picker — `useUsers()`
 * hits an admin-only route (`user:manage`), so pickers built on it showed
 * "Missing permissions: user:manage" and an empty list to every non-admin.
 */
export function useAssignableUsers() {
  return useQuery({
    queryKey: ['users', 'assignable'],
    queryFn: () => api.get('/users/assignable').then((r) => r.data),
  });
}

export function useUsers(enabled = true) {
  const can = useCan('user:manage');
  return useQuery({
    queryKey: ['users'],
    queryFn: () => api.get('/users').then((r) => r.data),
    // `can` covers the user:manage check the call sites used to do by hand. The
    // parameter is still honoured for callers that suppress the fetch for their own
    // reasons (a collapsed panel, a modal that has not opened yet).
    enabled: enabled && can,
  });
}

export function useUpdateUserRole() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, role }: { id: string; role: string }) =>
      api.patch(`/users/${id}/role`, { role }).then((r) => r.data),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['users'] }),
  });
}

export function useUpdateUserRoles() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, roles }: { id: string; roles: string[] }) =>
      api.patch(`/users/${id}/roles`, { roles }).then((r) => r.data),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['users'] }),
  });
}

/** Per-person access grants (ACCESS_GRANTS keys on the API) — e.g. Ads & Campaigns view/manage. */
export function useUpdateAccessGrants() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, grants }: { id: string; grants: string[] }) =>
      api.patch(`/users/${id}/access-grants`, { grants }).then((r) => r.data),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['users'] }),
  });
}

export function useToggleUserActive() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, isActive }: { id: string; isActive: boolean }) =>
      api.patch(`/users/${id}/status`, { isActive }).then((r) => r.data),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['users'] }),
  });
}

// ---- Audit ----
export function useAuditLog(params?: {
  action?: string;
  entity?: string;
  userId?: string;
  startDate?: string;
  endDate?: string;
  page?: number;
  limit?: number;
}) {
  const can = useCan('audit:view');
  return useQuery({
    queryKey: ['audit', params],
    queryFn: () => api.get('/audit', { params }).then((r) => r.data),
    enabled: can,
    // Paging through a log is a read-back-and-forth motion; without this every page
    // change blanks the table and re-runs the empty state.
    placeholderData: (prev) => prev,
  });
}

/** Distinct actions/entities/actors present in the log — populates the filter controls. */
export function useAuditFilterOptions() {
  const can = useCan('audit:view');
  return useQuery({
    queryKey: ['audit', 'filters'],
    queryFn: () => api.get('/audit/filters').then((r) => r.data),
    enabled: can,
    staleTime: 5 * 60_000,
  });
}

// ---- Project Mutations ----
export function useCreateProject() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (data: Record<string, unknown>) =>
      api.post('/projects', data).then((r) => r.data),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['projects'] });
      qc.invalidateQueries({ queryKey: ['dashboard'] });
    },
  });
}

export function useUpdateProject() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, data }: { id: string; data: Record<string, unknown> }) =>
      api.put(`/projects/${id}`, data).then((r) => r.data),
    onSuccess: (_d, vars) => {
      qc.invalidateQueries({ queryKey: ['projects'] });
      qc.invalidateQueries({ queryKey: ['project', vars.id] });
      qc.invalidateQueries({ queryKey: ['dashboard'] });
    },
  });
}

/** Set/clear the project's approved budget (control total). Gated server-side by budget:edit. */
export function useSetApprovedBudget() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, approvedBudget }: { id: string; approvedBudget: number | null }) =>
      api.put(`/projects/${id}/approved-budget`, { approvedBudget }).then((r) => r.data),
    onSuccess: (_d, vars) => {
      qc.invalidateQueries({ queryKey: ['project', vars.id] });
      qc.invalidateQueries({ queryKey: ['projects'] });
    },
  });
}

/**
 * Marks a project as already built, or not. A built project has no budget: its spend shows
 * as Expenses and it drops out of every budget-used figure (client, 8 Dec 2026).
 */
export function useSetAlreadyBuilt() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, alreadyBuilt }: { id: string; alreadyBuilt: boolean }) =>
      api.put(`/projects/${id}/already-built`, { alreadyBuilt }).then((r) => r.data),
    onSuccess: (_d, vars) => {
      qc.invalidateQueries({ queryKey: ['project', vars.id] });
      qc.invalidateQueries({ queryKey: ['projects'] });
      qc.invalidateQueries({ queryKey: ['dashboard'] });
      qc.invalidateQueries({ queryKey: ['reports'] });
    },
  });
}

/** Archives a project — reversible, see useRestoreProject. */
export function useDeleteProject() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api.delete(`/projects/${id}`).then((r) => r.data),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['projects'] });
      qc.invalidateQueries({ queryKey: ['dashboard'] });
    },
  });
}

export function useRestoreProject() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api.post(`/projects/${id}/restore`).then((r) => r.data),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['projects'] });
      qc.invalidateQueries({ queryKey: ['dashboard'] });
    },
  });
}

/** Permanent, unrecoverable. Destroys the project and everything under it. */
export function useHardDeleteProject() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api.delete(`/projects/${id}/hard`).then((r) => r.data),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['projects'] });
      qc.invalidateQueries({ queryKey: ['dashboard'] });
    },
  });
}

// ---- Unit Mutations ----
export function useCreateUnit() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (data: Record<string, unknown>) =>
      api.post('/units', data).then((r) => r.data),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['units'] }),
  });
}

export function useUpdateUnit() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, data }: { id: string; data: Record<string, unknown> }) =>
      api.put(`/units/${id}`, data).then((r) => r.data),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['units'] }),
  });
}

export function useUpdateUnitStatus() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, status }: { id: string; status: string }) =>
      api.patch(`/units/${id}/status`, { status }).then((r) => r.data),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['units'] }),
  });
}

export function useDeleteUnit() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: string | { id: string; force?: boolean }) => {
      const params = typeof input === 'string' ? { id: input } : input;
      const url = `/units/${params.id}${params.force ? '?force=true' : ''}`;
      return api.delete(url).then((r) => r.data);
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: ['units'] }),
  });
}

export function useCombineUnits() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (data: { buildingId: string; sourceUnitIds: string[]; unitNumber: string; unitType?: string; notes?: string }) =>
      api.post('/units/combine', data).then((r) => r.data),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['units'] }); },
  });
}

// ---- Building Queries ----
export function useBuildings(projectId: string, archived = false) {
  return useQuery({
    // `archived` is part of the key: the two lists are different answers to the same
    // question, and sharing one cache entry made the toggle show stale rows.
    queryKey: ['buildings', projectId, archived],
    queryFn: () => api
      .get('/buildings', { params: { projectId, ...(archived ? { archived: true } : {}) } })
      .then((r) => r.data),
    enabled: !!projectId,
  });
}

export function useBuilding(id: string) {
  return useQuery({
    queryKey: ['building', id],
    queryFn: () => api.get(`/buildings/${id}`).then((r) => r.data),
    enabled: !!id,
  });
}

export function useCreateBuilding() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (data: Record<string, unknown>) =>
      api.post('/buildings', data).then((r) => r.data),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['buildings'] }),
  });
}

export function useUpdateBuilding() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, data }: { id: string; data: Record<string, unknown> }) =>
      api.put(`/buildings/${id}`, data).then((r) => r.data),
    onSuccess: (_d, vars) => {
      qc.invalidateQueries({ queryKey: ['buildings'] });
      // The single-building read is a DIFFERENT key from the list. Invalidating only the
      // list left the building detail page showing the values it had before the edit,
      // which is exactly the screen the edit was launched from.
      qc.invalidateQueries({ queryKey: ['building', vars.id] });
      // Project.phase is derived from max(building phases), so a phase edit changes the
      // project header too.
      qc.invalidateQueries({ queryKey: ['project'] });
      qc.invalidateQueries({ queryKey: ['projects'] });
    },
  });
}

export function useDeleteBuilding() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: string | { id: string; force?: boolean }) => {
      const params = typeof input === 'string' ? { id: input } : input;
      const url = `/buildings/${params.id}${params.force ? '?force=true' : ''}`;
      return api.delete(url).then((r) => r.data);
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['buildings'] });
      qc.invalidateQueries({ queryKey: ['units'] });
    },
  });
}

/** Un-archive a building, bringing back the units archived alongside it. */
export function useRestoreBuilding() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api.post(`/buildings/${id}/restore`).then((r) => r.data),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['buildings'] });
      qc.invalidateQueries({ queryKey: ['units'] });
      qc.invalidateQueries({ queryKey: ['projects'] });
    },
  });
}

/**
 * Permanently delete a building. Irreversible, and NOT the same as the archive: this
 * destroys every unit, lease, sale and loan beneath it. Gated on building:hardDelete.
 */
export function useHardDeleteBuilding() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api.delete(`/buildings/${id}/hard`).then((r) => r.data),
    onSuccess: () => {
      // Everything downstream of a building can have gone with it.
      qc.invalidateQueries({ queryKey: ['buildings'] });
      qc.invalidateQueries({ queryKey: ['units'] });
      qc.invalidateQueries({ queryKey: ['leases'] });
      qc.invalidateQueries({ queryKey: ['sales'] });
      qc.invalidateQueries({ queryKey: ['projects'] });
    },
  });
}

export function useReorderBuildings() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (data: { projectId: string; buildingIds: string[] }) =>
      api.patch('/buildings/reorder', data).then((r) => r.data),
    onSuccess: (_d, vars) => qc.invalidateQueries({ queryKey: ['buildings', vars.projectId] }),
  });
}

// ---- User Mutations ----
export function useCreateUser() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (data: Record<string, unknown>) =>
      api.post('/users', data).then((r) => r.data),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['users'] }),
  });
}

export function useUpdateUser() {
  const qc = useQueryClient();
  return useMutation({
    // Admin edit of another user's details. Role/roles/status have their own routes —
    // they are not accepted here and the DTO rejects them.
    mutationFn: ({ id, data }: { id: string; data: { name?: string; email?: string; phone?: string; jobTitle?: string } }) =>
      api.put(`/users/${id}`, data).then((r) => r.data),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['users'] }),
  });
}

export function useDeleteUser() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api.delete(`/users/${id}`).then((r) => r.data),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['users'] }),
  });
}

/**
 * Admin reset of another user's password. Returns { sessionsRevoked } — surface it, the
 * admin should know the user was signed out everywhere.
 *
 * No cache invalidation: nothing in the users list reflects a password.
 */
export function useSetUserPassword() {
  return useMutation({
    mutationFn: ({ id, newPassword }: { id: string; newPassword: string }) =>
      api.patch(`/users/${id}/password`, { newPassword }).then((r) => r.data),
  });
}

// ---- Roles ----
export function useRoleCounts() {
  const can = useCan('user:manage');
  return useQuery({
    queryKey: ['roles', 'counts'],
    queryFn: () => api.get('/users/roles').then((r) => r.data),
    enabled: can,
  });
}

export function useRoleDefinitions() {
  const can = useCan('user:manage');
  return useQuery({
    queryKey: ['roles', 'definitions'],
    queryFn: () => api.get('/users/roles/definitions').then((r) => r.data),
    enabled: can,
  });
}

// ---- Reports ----
export function usePortfolioReport() {
  const can = useCan('financial:view');
  return useQuery({
    queryKey: ['report-portfolio'],
    queryFn: () => api.get('/reports/portfolio').then((r) => r.data),
    enabled: can,
  });
}

/**
 * Interior / fit-out (TI) financial summary.
 *
 * Scoped SERVER-side by projectId, unlike the other report hooks which fetch everything
 * and filter by project NAME in the tab. The interior aggregate is genuinely per-project
 * (commitment is derived per fit-out contract), so filtering it client-side by name would
 * mean re-deriving totals the server already computed correctly.
 */
export function useInteriorReport(projectId?: string) {
  const can = useCan('financial:view');
  return useQuery({
    queryKey: ['report-interior', projectId ?? 'all'],
    queryFn: () =>
      api.get('/reports/interior', { params: projectId ? { projectId } : {} }).then((r) => r.data),
    enabled: can,
  });
}

export function useSalesReport() {
  const can = useCan('sales:view');
  return useQuery({
    queryKey: ['report-sales'],
    queryFn: () => api.get('/reports/sales-summary').then((r) => r.data),
    enabled: can,
  });
}

export function useRevenueReport() {
  const can = useCan('lease:view');
  return useQuery({
    queryKey: ['report-revenue'],
    queryFn: () => api.get('/reports/revenue').then((r) => r.data),
    enabled: can,
  });
}

export function useDebtReport() {
  const can = useCan('loan:view');
  return useQuery({
    queryKey: ['report-debt'],
    queryFn: () => api.get('/reports/debt').then((r) => r.data),
    enabled: can,
  });
}

export function useUnitSalesReport() {
  const can = useCan('sales:view');
  return useQuery({
    queryKey: ['report-unit-sales'],
    queryFn: () => api.get('/reports/unit-sales').then((r) => r.data),
    enabled: can,
  });
}

export function useVacancyReport(params?: { projectId?: string; minDays?: number }) {
  const can = useCan('sales:view');
  return useQuery({
    queryKey: ['report-vacancy', params],
    queryFn: () => api.get('/reports/vacancy', { params }).then((r) => r.data),
    enabled: can,
  });
}

// ---- MFA ----
export function useMfaSetup() {
  return useMutation({
    mutationFn: () => api.post('/auth/mfa/setup').then((r) => r.data),
  });
}

export function useMfaEnable() {
  const qc = useQueryClient();
  const patchUser = useAuthStore((s) => s.patchUser);
  return useMutation({
    mutationFn: (token: string) => api.post('/auth/mfa/enable', { token }).then((r) => r.data),
    // Without this, the current session's own MfaSetupModal keeps showing "not
    // enabled" until the next full login — the mutation succeeded on the server,
    // but nothing told the local user object it had.
    onSuccess: () => {
      patchUser({ mfaEnabled: true });
      qc.invalidateQueries({ queryKey: ['users'] });
    },
  });
}

export function useMfaDisable() {
  const qc = useQueryClient();
  const patchUser = useAuthStore((s) => s.patchUser);
  return useMutation({
    mutationFn: (token: string) => api.post('/auth/mfa/disable', { token }).then((r) => r.data),
    onSuccess: () => {
      patchUser({ mfaEnabled: false });
      qc.invalidateQueries({ queryKey: ['users'] });
    },
  });
}

export function useMfaVerify() {
  return useMutation({
    mutationFn: (token: string) => api.post('/auth/mfa/verify', { token }).then((r) => r.data),
  });
}

// ---- Notifications ----
export function useNotifications(limit = 20) {
  return useQuery({
    queryKey: ['notifications', limit],
    queryFn: () => api.get('/notifications', { params: { limit } }).then((r) => r.data),
    staleTime: 30000, // socket push invalidates; this is the fallback refetch window
  });
}

export function useMarkNotificationsRead() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (ids?: string[]) => api.post('/notifications/read', { ids }).then((r) => r.data),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['notifications'] }),
  });
}

export function useNotificationPreferences() {
  return useQuery({
    queryKey: ['notification-prefs'],
    queryFn: () => api.get('/notifications/preferences').then((r) => r.data),
  });
}

/**
 * Delivery is split per channel: `enabled` drives in-app, `emailEnabled` drives
 * email. `emailEnabled` is deliberately nullable — null means "fall back to this
 * type's tier default" (ACTION types email, FYI types are in-app only), so it is
 * NOT interchangeable with false. Both fields are optional so a caller can move
 * one channel without restating the other.
 */
export function useUpdateNotificationPreference() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ type, enabled, emailEnabled }: { type: string; enabled?: boolean; emailEnabled?: boolean | null }) =>
      api
        .put('/notifications/preferences', {
          type,
          ...(enabled === undefined ? {} : { enabled }),
          ...(emailEnabled === undefined ? {} : { emailEnabled }),
        })
        .then((r) => r.data),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['notification-prefs'] }),
  });
}

export interface NotificationPreference {
  type: string;
  enabled: boolean;
  /** null = use the tier default; true/false = explicit user override. */
  emailEnabled?: boolean | null;
  tier?: 'ACTION' | 'FYI';
}

// ---- Leads ----
export function useLeadDashboard(params?: { projectId?: string }) {
  const can = useCan('lead:view');
  return useQuery({
    queryKey: ['leads', 'dashboard', params],
    queryFn: () => api.get('/leads/dashboard', { params }).then((r) => r.data),
    enabled: can,
  });
}

export function useLeads(
  // campaignId was missing here while the API supported it end-to-end, so the campaign
  // filter was unreachable from the UI for purely type-level reasons. `source` was the
  // mirror image: present here, silently ignored by the service. Both are real now.
  params?: {
    projectId?: string; status?: string; source?: string; unitId?: string;
    assignedTo?: string; unassigned?: boolean; search?: string; brokerId?: string;
    campaignId?: string; via?: string; followUpBefore?: string;
  },
  // The lead:view check that used to live here is now `can`, below. The parameter
  // remains for callers that suppress the fetch for their own reasons.
  enabled = true,
) {
  const can = useCan('lead:view');
  return useQuery({
    queryKey: ['leads', params],
    queryFn: () => api.get('/leads', { params }).then((r) => r.data),
    enabled: enabled && can,
  });
}

export function useLead(id: string) {
  return useQuery({
    queryKey: ['lead', id],
    queryFn: () => api.get(`/leads/${id}`).then((r) => r.data),
    enabled: !!id,
  });
}

/** Website forms waiting for someone to pick their project. The rest became leads by themselves. */
export function useWebsiteInquiries() {
  const can = useCan('lead:create');
  return useQuery({
    queryKey: ['website-inquiries'],
    queryFn: () => api.get('/website-inquiries').then((r) => r.data),
    enabled: can,
  });
}

export function useAssignWebsiteInquiry() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, ...data }: { id: string; projectId: string; remember?: boolean }) =>
      api.post(`/website-inquiries/${id}/assign`, data).then((r) => r.data),
    // Refreshed on failure too: the usual one is a colleague having just dealt with it.
    onSettled: () => {
      qc.invalidateQueries({ queryKey: ['website-inquiries'] });
      qc.invalidateQueries({ queryKey: ['leads'] });
    },
  });
}

export function useDismissWebsiteInquiry() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api.post(`/website-inquiries/${id}/dismiss`).then((r) => r.data),
    onSettled: () => qc.invalidateQueries({ queryKey: ['website-inquiries'] }),
  });
}

export function useLeadActivities(leadId: string) {
  return useQuery({
    queryKey: ['lead-activities', leadId],
    queryFn: () => api.get(`/leads/${leadId}/activities`).then((r) => r.data),
    enabled: !!leadId,
  });
}

export function useCreateLead() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (data: Record<string, unknown>) => api.post('/leads', data).then((r) => r.data),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['leads'] }),
  });
}

export function useUpdateLead() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, data }: { id: string; data: Record<string, unknown> }) =>
      api.put(`/leads/${id}`, data).then((r) => r.data),
    onSuccess: (_d, vars) => {
      qc.invalidateQueries({ queryKey: ['leads'] });
      qc.invalidateQueries({ queryKey: ['lead', vars.id] });
    },
  });
}

/** Makes the person opening a website enquiry its owner, unless somebody already is. */
export function useClaimWebsiteLead() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (leadId: string) =>
      api.post<{ claimed: boolean }>(`/website-inquiries/leads/${leadId}/open`).then((r) => r.data),
    onSuccess: ({ claimed }, leadId) => {
      if (!claimed) return;
      qc.invalidateQueries({ queryKey: ['leads'] });
      qc.invalidateQueries({ queryKey: ['lead', leadId] });
    },
  });
}

export function useDeleteLead() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api.delete(`/leads/${id}`).then((r) => r.data),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['leads'] }),
  });
}

export function useAddLeadActivity() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ leadId, data }: { leadId: string; data: Record<string, unknown> }) =>
      api.post(`/leads/${leadId}/activities`, data).then((r) => r.data),
    onSuccess: (_d, vars) => {
      qc.invalidateQueries({ queryKey: ['lead-activities', vars.leadId] });
      qc.invalidateQueries({ queryKey: ['lead', vars.leadId] });
      // The list carries callCount / lastCall per row, and the calendar reads the
      // per-date roll-up — both go stale the moment an activity is logged.
      qc.invalidateQueries({ queryKey: ['leads'] });
      qc.invalidateQueries({ queryKey: ['lead-calls', vars.leadId] });
    },
  });
}

export function useUpdateLeadActivity() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ leadId, activityId, data }: { leadId: string; activityId: string; data: Record<string, unknown> }) =>
      api.put(`/leads/${leadId}/activities/${activityId}`, data).then((r) => r.data),
    onSuccess: (_d, vars) => {
      qc.invalidateQueries({ queryKey: ['lead-activities', vars.leadId] });
      qc.invalidateQueries({ queryKey: ['lead', vars.leadId] });
      // Changing a CALL to an EMAIL, or moving its date, shifts the call count, last call
      // and the calendar dots just as logging one does.
      qc.invalidateQueries({ queryKey: ['leads'] });
      qc.invalidateQueries({ queryKey: ['lead-calls', vars.leadId] });
    },
  });
}

/** Call count, last call with its note, and the per-date roll-up the calendar dots. */
export function useLeadCalls(leadId?: string) {
  const can = useCan('lead:view');
  return useQuery({
    queryKey: ['lead-calls', leadId],
    queryFn: () => api.get(`/leads/${leadId}/calls`).then((r) => r.data),
    enabled: can && !!leadId,
  });
}

export function useConvertLead() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, unitId, saleData }: { id: string; unitId: string; saleData: Record<string, unknown> }) =>
      api.post(`/leads/${id}/convert`, { unitId, ...saleData }).then((r) => r.data),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['leads'] });
      qc.invalidateQueries({ queryKey: ['sales'] });
    },
  });
}

/**
 * Replace a lead's campaign and source tags (December plan, phase 2). The main one of each
 * is mirrored onto the lead, so the list, the campaign chips and Campaign ROI all move.
 */
export function useSetLeadTags() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, data }: {
      id: string;
      data: { campaignIds: string[]; primaryCampaignId?: string | null; sources: string[]; primarySource?: string };
    }) => api.put(`/leads/${id}/tags`, data).then((r) => r.data),
    onSuccess: (_d, vars) => {
      qc.invalidateQueries({ queryKey: ['leads'] });
      qc.invalidateQueries({ queryKey: ['lead', vars.id] });
      qc.invalidateQueries({ queryKey: ['campaigns'] });
      // The campaign drawer's lead list (['campaign', id, 'leads']).
      qc.invalidateQueries({ queryKey: ['campaign'] });
    },
  });
}

/** Add campaigns and/or sources to many leads at once. Adds only; nothing is removed. */
export function useBulkTagLeads() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (data: { leadIds: string[]; campaignIds?: string[]; sources?: string[] }) =>
      api.post('/leads/bulk-tags', data).then((r) => r.data as { updated: number }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['leads'] });
      qc.invalidateQueries({ queryKey: ['lead'] });
      qc.invalidateQueries({ queryKey: ['campaigns'] });
      // The campaign drawer's lead list (['campaign', id, 'leads']).
      qc.invalidateQueries({ queryKey: ['campaign'] });
    },
  });
}

/** Turn a lead into a lease. Credits the lead's main campaign and its broker. */
export function useConvertLeadToLease() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, data }: { id: string; data: Record<string, unknown> }) =>
      api.post(`/leads/${id}/convert-lease`, data).then((r) => r.data),
    onSuccess: (_d, vars) => {
      qc.invalidateQueries({ queryKey: ['leads'] });
      qc.invalidateQueries({ queryKey: ['lead', vars.id] });
      qc.invalidateQueries({ queryKey: ['leases'] });
      qc.invalidateQueries({ queryKey: ['units'] });
      qc.invalidateQueries({ queryKey: ['unit'] });
      qc.invalidateQueries({ queryKey: ['campaigns'] });
    },
  });
}

// ---- Campaigns (Sprint 2 — marketing-spend attribution) ----

export function useCampaigns(params?: { projectId?: string; status?: string; channel?: string }) {
  const can = useCan('campaign:view');
  return useQuery({
    queryKey: ['campaigns', params],
    queryFn: () => api.get('/campaigns', { params }).then((r) => r.data),
    enabled: can,
  });
}

export function useCampaign(id: string) {
  return useQuery({
    queryKey: ['campaign', id],
    queryFn: () => api.get(`/campaigns/${id}`).then((r) => r.data),
    enabled: !!id,
  });
}

/** The leads a campaign brought in (scoped to the viewer's projects; hiddenCount = the rest). */
export function useCampaignLeads(id: string | null | undefined) {
  const can = useCan('campaign:view');
  return useQuery({
    queryKey: ['campaign', id, 'leads'],
    queryFn: () => api.get(`/campaigns/${id}/leads`).then((r) => r.data as {
      leads: any[]; hiddenCount: number; deals?: any[]; hiddenDealCount?: number;
    }),
    enabled: can && !!id,
  });
}

export function useCampaignPerformance(params?: { projectId?: string; from?: string; to?: string }) {
  const can = useCan('campaign:view');
  return useQuery({
    queryKey: ['campaigns', 'performance', params],
    queryFn: () => api.get('/campaigns/performance', { params }).then((r) => r.data),
    enabled: can,
  });
}

export function useCampaignSpendTrend(params?: { projectId?: string; monthsBack?: number }) {
  const can = useCan('campaign:view');
  return useQuery({
    queryKey: ['campaigns', 'spend-trend', params],
    queryFn: () => api.get('/campaigns/spend-trend', { params }).then((r) => r.data),
    enabled: can,
  });
}

export function useCampaignSpendByCampaign(params?: { projectId?: string }) {
  const can = useCan('campaign:view');
  return useQuery({
    queryKey: ['campaigns', 'spend-by-campaign', params],
    queryFn: () => api.get('/campaigns/spend-by-campaign', { params }).then((r) => r.data),
    enabled: can,
  });
}

export function useCreateCampaign() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (data: Record<string, unknown>) => api.post('/campaigns', data).then((r) => r.data),
    onSuccess: () => refreshCampaignFigures(qc),
  });
}

/**
 * A campaign's dates, status, fee, cap and links feed every Ads figure (funnel, budgets,
 * daily sheet, months, splits), so a change to it refreshes them all, not just the list.
 */
function refreshCampaignFigures(qc: ReturnType<typeof useQueryClient>) {
  return Promise.all(
    ['campaigns', 'campaign', 'campaign-days', 'campaign-daily', 'campaign-funnel', 'campaign-budgets', 'campaign-months', 'campaign-splits']
      .map((key) => qc.invalidateQueries({ queryKey: [key] })),
  );
}

export function useUpdateCampaign() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, data }: { id: string; data: Record<string, unknown> }) =>
      api.put(`/campaigns/${id}`, data).then((r) => r.data),
    onSuccess: () => refreshCampaignFigures(qc),
  });
}

export function useDeleteCampaign() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api.delete(`/campaigns/${id}`).then((r) => r.data),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['campaigns'] }),
  });
}

export function useRecordCampaignSpend() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ campaignId, data }: { campaignId: string; data: Record<string, unknown> }) =>
      api.post(`/campaigns/${campaignId}/spend`, data).then((r) => r.data),
    onSuccess: () => refreshCampaignFigures(qc),
  });
}

// ---- Role-Based Dashboards ----
export function useFounderDashboard() {
  const can = useCan('unit:view');
  return useQuery({
    queryKey: ['dashboard', 'founder'],
    queryFn: () => api.get('/dashboard/founder').then((r) => r.data),
    staleTime: 5 * 60 * 1000,
    enabled: can,
  });
}

export function useFinanceDashboard() {
  const can = useCan('financial:view');
  return useQuery({
    queryKey: ['dashboard', 'finance'],
    queryFn: () => api.get('/dashboard/finance').then((r) => r.data),
    staleTime: 5 * 60 * 1000,
    enabled: can,
  });
}

export function useConstructionDashboard() {
  const can = useCan('unit:view');
  return useQuery({
    queryKey: ['dashboard', 'construction'],
    queryFn: () => api.get('/dashboard/construction').then((r) => r.data),
    staleTime: 5 * 60 * 1000,
    enabled: can,
  });
}

export function useSalesDashboard() {
  const can = useCan('unit:view');
  return useQuery({
    queryKey: ['dashboard', 'sales'],
    queryFn: () => api.get('/dashboard/sales').then((r) => r.data),
    staleTime: 5 * 60 * 1000,
    enabled: can,
  });
}

// ---- QuickBooks ----
export function useQBStatus() {
  const can = useCan('quickbooks:manage');
  return useQuery({
    queryKey: ['qb-status'],
    queryFn: () => api.get('/quickbooks/status').then((r) => r.data),
    enabled: can,
  });
}

export function useQBSync() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => api.post('/quickbooks/sync').then((r) => r.data),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['qb-status'] });
      qc.invalidateQueries({ queryKey: ['financials'] });
    },
  });
}

export function useCashFlowForecast(projectId: string, months?: number) {
  const can = useCan('financial:view');
  return useQuery({
    queryKey: ['cashflow-forecast', projectId, months],
    queryFn: () => api.get('/cashflow/forecast', { params: { projectId, months } }).then((r) => r.data),
    enabled: can && (!!projectId),
  });
}

/** Portfolio-wide cashflow forecast across the viewer's projects. */
export function useCashflowPortfolio(months?: number) {
  const can = useCan('financial:view');
  return useQuery({
    queryKey: ['cashflow-portfolio', months],
    queryFn: () => api.get('/cashflow/portfolio', { params: { months } }).then((r) => r.data),
    enabled: can,
  });
}

/** Budget cash-obligations by category, M/Q/A. Omit projectId for portfolio. */
export function useBudgetObligations(projectId?: string, granularity: 'month' | 'quarter' | 'year' = 'month') {
  const can = useCan('budget:view');
  return useQuery({
    queryKey: ['budget-obligations', projectId ?? 'portfolio', granularity],
    queryFn: () => api.get('/cashflow/obligations', { params: { projectId, granularity } }).then((r) => r.data),
    enabled: can,
  });
}

export function useCreateCashFlowEntry() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (data: Record<string, unknown>) => api.post('/cashflow', data).then((r) => r.data),
    onSuccess: (_r, v: any) => {
      qc.invalidateQueries({ queryKey: ['cashflow', v.projectId] });
      qc.invalidateQueries({ queryKey: ['cashflow-forecast', v.projectId] });
    },
  });
}

export function useDeleteCashFlowEntry() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id }: { id: string; projectId: string }) =>
      api.delete(`/cashflow/${id}`).then((r) => r.data),
    onSuccess: (_r, v) => {
      qc.invalidateQueries({ queryKey: ['cashflow', v.projectId] });
      qc.invalidateQueries({ queryKey: ['cashflow-forecast', v.projectId] });
    },
  });
}

// ---- Draw Management ----
export function useProjectDraws(projectId: string) {
  const can = useCan('draw:view');
  return useQuery({
    queryKey: ['draws', projectId],
    queryFn: () => api.get('/loans/draws', { params: { projectId } }).then((r) => r.data),
    enabled: can && (!!projectId),
  });
}

export function useCreateDraw() {
  const qc = useQueryClient();
  return useMutation({
    // projectId is only used for cache invalidation below — it must NOT go in the
    // POST body (CreateDrawDto uses forbidNonWhitelisted → "property projectId should not exist").
    mutationFn: ({ loanId, projectId: _projectId, ...data }: { loanId: string; projectId: string;[k: string]: unknown }) =>
      api.post(`/loans/${loanId}/draws`, data).then((r) => r.data),
    onSuccess: (_r, v: any) => qc.invalidateQueries({ queryKey: ['draws', v.projectId] }),
  });
}

export function useUpdateDraw() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({
      id, projectId: _projectId, ...data
    }: {
      id: string;
      projectId: string;
      amount?: number;
      requestedAmount?: number;
      requestDate?: string;
      expectedFundingDate?: string;
      notes?: string;
    }) =>
      api.patch(`/loans/draws/${id}`, data).then((r) => r.data),
    onSuccess: (_r, v) => qc.invalidateQueries({ queryKey: ['draws', v.projectId] }),
  });
}

export function useDeleteDraw() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id }: { id: string; projectId: string }) =>
      api.delete(`/loans/draws/${id}`).then((r) => r.data),
    onSuccess: (_r, v) => qc.invalidateQueries({ queryKey: ['draws', v.projectId] }),
  });
}

// ---- Draw Schedule ----
export function useDrawSchedule(loanId: string) {
  return useQuery({
    queryKey: ['draw-schedule', loanId],
    queryFn: () => api.get(`/loans/${loanId}/schedule`).then((r) => r.data),
    enabled: !!loanId,
  });
}

export function useUpsertDrawScheduleLine() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ loanId, ...data }: {
      loanId: string;
      drawNumber: number;
      plannedAmount: number;
      plannedDate: string;
      description?: string;
    }) => api.post(`/loans/${loanId}/schedule`, data).then((r) => r.data),
    onSuccess: (_r, v) => qc.invalidateQueries({ queryKey: ['draw-schedule', v.loanId] }),
  });
}

export function useDeleteDrawScheduleLine() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, loanId }: { id: string; loanId: string }) =>
      api.delete(`/loans/schedule/${id}`).then((r) => r.data),
    onSuccess: (_r, v) => qc.invalidateQueries({ queryKey: ['draw-schedule', v.loanId] }),
  });
}

// ---- Vendors ----
export function useVendors() {
  const can = useCan('vendor:view');
  return useQuery({
    queryKey: ['vendors'],
    queryFn: () => api.get('/vendors').then((r) => r.data),
    enabled: can,
  });
}

export function useCreateVendor() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (data: Record<string, unknown>) => api.post('/vendors', data).then((r) => r.data),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['vendors'] }),
  });
}

export function useUpdateVendor() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, ...data }: { id: string;[k: string]: unknown }) =>
      api.put(`/vendors/${id}`, data).then((r) => r.data),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['vendors'] }),
  });
}

// ---- Contracts ----
export function useContracts(projectId: string) {
  const can = useCan('vendor:view');
  return useQuery({
    queryKey: ['contracts', projectId],
    queryFn: () => api.get('/contracts', { params: { projectId } }).then((r) => r.data),
    enabled: can && (!!projectId),
  });
}

export function useContractSummary(projectId: string) {
  const can = useCan('vendor:view');
  return useQuery({
    queryKey: ['contracts-summary', projectId],
    queryFn: () => api.get('/contracts/summary', { params: { projectId } }).then((r) => r.data),
    enabled: can && (!!projectId),
  });
}

export function useCreateContract() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (data: Record<string, unknown>) => api.post('/contracts', data).then((r) => r.data),
    onSuccess: (_r, v: any) => {
      qc.invalidateQueries({ queryKey: ['contracts', v.projectId] });
      qc.invalidateQueries({ queryKey: ['contracts-summary', v.projectId] });
    },
  });
}

export function useUpdateContract() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, ...data }: { id: string; projectId: string;[k: string]: unknown }) =>
      api.put(`/contracts/${id}`, data).then((r) => r.data),
    onSuccess: (_r, v) => {
      qc.invalidateQueries({ queryKey: ['contracts', v.projectId] });
      qc.invalidateQueries({ queryKey: ['contracts-summary', v.projectId] });
    },
  });
}

export function useDeleteContract() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, projectId }: { id: string; projectId: string }) =>
      api.delete(`/contracts/${id}`).then((r) => r.data),
    onSuccess: (_r, v) => {
      qc.invalidateQueries({ queryKey: ['contracts', v.projectId] });
      qc.invalidateQueries({ queryKey: ['contracts-summary', v.projectId] });
    },
  });
}

export function useAddChangeOrder() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ contractId, ...data }: { contractId: string; projectId: string;[k: string]: unknown }) =>
      api.post(`/contracts/${contractId}/change-orders`, data).then((r) => r.data),
    onSuccess: (_r, v) => qc.invalidateQueries({ queryKey: ['contracts', v.projectId] }),
  });
}

export function useApproveChangeOrder() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, status, projectId }: { id: string; status: string; projectId: string }) =>
      api.patch(`/contracts/change-orders/${id}/status`, { status }).then((r) => r.data),
    onSuccess: (_r, v) => {
      qc.invalidateQueries({ queryKey: ['contracts', v.projectId] });
      qc.invalidateQueries({ queryKey: ['contracts-summary', v.projectId] });
    },
  });
}

export function useAddContractPayment() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ contractId, ...data }: { contractId: string; projectId: string;[k: string]: unknown }) =>
      api.post(`/contracts/${contractId}/payments`, data).then((r) => r.data),
    onSuccess: (_r, v) => {
      qc.invalidateQueries({ queryKey: ['contracts', v.projectId] });
      qc.invalidateQueries({ queryKey: ['contracts-summary', v.projectId] });
    },
  });
}

// ---- Documents ----
export function useDocuments(params: {
  projectId?: string; unitId?: string; buildingId?: string; saleId?: string; leadId?: string;
  interiorProjectId?: string;
}) {
  const can = useCan('document:view');
  return useQuery({
    queryKey: ['documents', params],
    queryFn: () => api.get('/documents', { params }).then((r) => r.data),
    // buildingId belongs in this list. Leaving it out meant `useDocuments({ buildingId })`
    // — the building's whole Documents card — never issued a request at all, so the card
    // read "No documents attached to this building" no matter what was filed against it.
    enabled: can && (!!(params.projectId || params.unitId || params.buildingId || params.saleId
      || params.leadId || params.interiorProjectId)),
    staleTime: 0, // S3 signed URLs must always be fresh — never serve from cache
  });
}

export function useInteriorDocuments(interiorProjectId?: string) {
  const can = useCan('document:view');
  return useQuery({
    queryKey: ['documents', { interiorProjectId }],
    queryFn: () => api.get('/documents', { params: { interiorProjectId } }).then((r) => r.data),
    enabled: can && (!!interiorProjectId),
    staleTime: 0,
  });
}

export function useUploadDocument() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (formData: FormData) =>
      api.post('/documents', formData, {
        headers: { 'Content-Type': 'multipart/form-data' },
      }).then((r) => r.data),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['documents'] }),
  });
}

export function useDeleteDocument() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api.delete(`/documents/${id}`).then((r) => r.data),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['documents'] }),
  });
}

export function useRenameDocument() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, fileName }: { id: string; fileName: string }) =>
      api.patch(`/documents/${id}`, { fileName }).then((r) => r.data),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['documents'] }),
  });
}

export function useReplaceDocument() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, file, fileName }: { id: string; file: File; fileName?: string }) => {
      const fd = new FormData();
      fd.append('file', file);
      if (fileName) fd.append('fileName', fileName);
      return api.post(`/documents/${id}/replace`, fd, {
        headers: { 'Content-Type': 'multipart/form-data' },
      }).then((r) => r.data);
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: ['documents'] }),
  });
}

// GET /documents/:id/versions is what `replaceFile` has been archiving into all along —
// this was the one caller-less half of that feature, so a superseded version was
// unrecoverable from the UI even though the API had kept it the whole time.
export function useDocumentVersions(documentId: string | undefined, enabled = false) {
  const can = useCan('document:view');
  return useQuery({
    queryKey: ['documents', documentId, 'versions'],
    queryFn: () => api.get(`/documents/${documentId}/versions`).then((r) => r.data),
    enabled: can && !!documentId && enabled,
    staleTime: 0, // signed URLs must always be fresh
  });
}

// ---- Investors ----
export function useInvestors() {
  const can = useCan('investor:view');
  return useQuery({
    queryKey: ['investors'],
    queryFn: () => api.get('/investors').then((r) => r.data),
    enabled: can,
  });
}

export function useInvestor(id: string) {
  return useQuery({
    queryKey: ['investor', id],
    queryFn: () => api.get(`/investors/${id}`).then((r) => r.data),
    enabled: !!id,
  });
}

export function useInvestorSummary() {
  const can = useCan('investor:view');
  return useQuery({
    queryKey: ['investor-summary'],
    queryFn: () => api.get('/investors/summary').then((r) => r.data),
    enabled: can,
  });
}

export function useCreateInvestor() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (data: Record<string, unknown>) => api.post('/investors', data).then((r) => r.data),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['investors'] });
      qc.invalidateQueries({ queryKey: ['investor-summary'] });
    },
  });
}

export function useUpdateInvestor() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, ...data }: { id: string;[k: string]: unknown }) =>
      api.put(`/investors/${id}`, data).then((r) => r.data),
    onSuccess: (_r, v) => {
      qc.invalidateQueries({ queryKey: ['investors'] });
      qc.invalidateQueries({ queryKey: ['investor', v.id] });
    },
  });
}

export function useAddPosition() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ investorId, ...data }: { investorId: string;[k: string]: unknown }) =>
      api.post(`/investors/${investorId}/positions`, data).then((r) => r.data),
    onSuccess: (_r, v) => {
      qc.invalidateQueries({ queryKey: ['investor', v.investorId] });
      qc.invalidateQueries({ queryKey: ['investors'] });
    },
  });
}

export function useCreateCapitalCall() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (data: Record<string, unknown>) =>
      api.post('/investors/capital-calls', data).then((r) => r.data),
    onSuccess: (_r, v: any) => {
      qc.invalidateQueries({ queryKey: ['investor', v.investorId] });
      qc.invalidateQueries({ queryKey: ['investors'] });
    },
  });
}

export function useMarkCapitalCallPaid() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id }: { id: string; investorId: string }) =>
      api.patch(`/investors/capital-calls/${id}/paid`).then((r) => r.data),
    onSuccess: (_r, v) => {
      qc.invalidateQueries({ queryKey: ['investor', v.investorId] });
      qc.invalidateQueries({ queryKey: ['investors'] });
    },
  });
}

export function useCreateDistribution() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (data: Record<string, unknown>) =>
      api.post('/investors/distributions', data).then((r) => r.data),
    onSuccess: (_r, v: any) => {
      qc.invalidateQueries({ queryKey: ['investor', v.investorId] });
      qc.invalidateQueries({ queryKey: ['investors'] });
      qc.invalidateQueries({ queryKey: ['investor-summary'] });
    },
  });
}

// ---- Tasks ----
export function useTasks(params?: {
  projectId?: string;
  buildingId?: string;
  unitId?: string;
  assignedTo?: string;
  status?: string;
  priority?: string;
  /** 'TASK' = admin work items, 'CONSTRUCTION' = the site board. Omit for both. */
  kind?: string;
}) {
  // task:view, not project:view — TasksController enforces the former on its reads now,
  // so VIEWER and LEGAL (who are deliberately not granted it) must not ask.
  const can = useCan('task:view');
  return useQuery({
    queryKey: ['tasks', params],
    queryFn: () => api.get('/tasks', { params }).then((r) => r.data),
    enabled: can,
  });
}

export function useTask(id: string) {
  const can = useCan('task:view');
  return useQuery({
    queryKey: ['task', id],
    queryFn: () => api.get(`/tasks/${id}`).then((r) => r.data),
    enabled: !!id && can,
  });
}

export function useCreateTask() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (data: Record<string, unknown>) =>
      api.post('/tasks', data).then((r) => r.data),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['tasks'] }),
  });
}

export function useUpdateTask() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, data }: { id: string; data: Record<string, unknown> }) =>
      api.put(`/tasks/${id}`, data).then((r) => r.data),
    onSuccess: (_d, vars) => {
      qc.invalidateQueries({ queryKey: ['tasks'] });
      qc.invalidateQueries({ queryKey: ['task', vars.id] });
    },
  });
}

export function useDeleteTask() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api.delete(`/tasks/${id}`).then((r) => r.data),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['tasks'] }),
  });
}

/** Day-wise progress updates on one item, newest day first. */
export function useTaskUpdates(taskId?: string) {
  const can = useCan('task:view');
  return useQuery({
    queryKey: ['task-updates', taskId],
    queryFn: () => api.get(`/tasks/${taskId}/updates`).then((r) => r.data),
    enabled: !!taskId && can,
  });
}

export function useAddTaskUpdate() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ taskId, data }: { taskId: string; data: Record<string, unknown> }) =>
      api.post(`/tasks/${taskId}/updates`, data).then((r) => r.data),
    onSuccess: (_d, vars) => {
      qc.invalidateQueries({ queryKey: ['task-updates', vars.taskId] });
      // The board shows an update COUNT per row, so the list is stale too.
      qc.invalidateQueries({ queryKey: ['tasks'] });
    },
  });
}

export function useAddTaskUpdatePhoto() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ updateId, storagePath, caption }: {
      updateId: string; storagePath: string; caption?: string; taskId?: string;
    }) => api.post(`/tasks/updates/${updateId}/photos`, { storagePath, caption }).then((r) => r.data),
    onSuccess: (_d, vars) => qc.invalidateQueries({ queryKey: ['task-updates', vars.taskId] }),
  });
}

export function useDeleteTaskUpdate() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ updateId }: { updateId: string; taskId?: string }) =>
      api.delete(`/tasks/updates/${updateId}`).then((r) => r.data),
    onSuccess: (_d, vars) => {
      qc.invalidateQueries({ queryKey: ['task-updates', vars.taskId] });
      qc.invalidateQueries({ queryKey: ['tasks'] });
    },
  });
}

export function useTaskComments(taskId: string) {
  const can = useCan('task:view');
  return useQuery({
    queryKey: ['task-comments', taskId],
    queryFn: () => api.get(`/tasks/${taskId}/comments`).then((r) => r.data),
    enabled: !!taskId && can,
  });
}

export function useCreateTaskComment() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ taskId, content }: { taskId: string; content: string }) =>
      api.post(`/tasks/${taskId}/comments`, { content }).then((r) => r.data),
    onSuccess: (_d, vars) => {
      qc.invalidateQueries({ queryKey: ['task-comments', vars.taskId] });
      qc.invalidateQueries({ queryKey: ['task', vars.taskId] });
    },
  });
}

export function useDeleteTaskComment() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ taskId, commentId }: { taskId: string; commentId: string }) =>
      api.delete(`/tasks/${taskId}/comments/${commentId}`).then((r) => r.data),
    onSuccess: (_d, vars) => {
      qc.invalidateQueries({ queryKey: ['task-comments', vars.taskId] });
      qc.invalidateQueries({ queryKey: ['task', vars.taskId] });
    },
  });
}

export function useUploadTaskAttachment() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ taskId, formData }: { taskId: string; formData: FormData }) =>
      api.post(`/tasks/${taskId}/attachments`, formData, {
        headers: { 'Content-Type': 'multipart/form-data' },
      }).then((r) => r.data),
    onSuccess: (_d, vars) => {
      qc.invalidateQueries({ queryKey: ['task', vars.taskId] });
      qc.invalidateQueries({ queryKey: ['tasks'] });
    },
  });
}

export function useDeleteTaskAttachment() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ taskId, attachmentId }: { taskId: string; attachmentId: string }) =>
      api.delete(`/tasks/${taskId}/attachments/${attachmentId}`).then((r) => r.data),
    onSuccess: (_d, vars) => {
      qc.invalidateQueries({ queryKey: ['task', vars.taskId] });
    },
  });
}

/**
 * Download a task attachment.
 *
 * The link used to point straight at `/uploads/tasks/<name>`, a static mount that no
 * guard covered and that neither nginx nor the Vite dev proxy forwarded — so the file was
 * readable by anyone holding the URL and the button saved the SPA's own index.html. The
 * bytes now come from an authenticated `/api` route, which means the same treatment as the
 * import templates above: a bare browser navigation would not carry the Authorization
 * header axios attaches, so fetch as a blob and save via a throwaway object URL.
 */
export function useDownloadTaskAttachment() {
  return useMutation({
    mutationFn: async ({ attachmentId, fileName }: { attachmentId: string; fileName: string }) => {
      const res = await api.get(`/tasks/attachments/${attachmentId}/download`, {
        responseType: 'blob',
      });
      const url = URL.createObjectURL(res.data as Blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = fileName;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    },
  });
}

// ---- Global Update Board ----
//
// Org-wide chat/announcement feed — NOT project-scoped, distinct from the Task/
// kind=CONSTRUCTION board above. See docs/client-discovery/UPDATE_BOARD_DESIGN.md.

export function useUpdateBoardPosts(params?: {
  projectId?: string;
  buildingId?: string;
  unitId?: string;
  assignedTo?: string;
  status?: string;
  priority?: string;
  search?: string;
  pinned?: boolean;
  /** Default: only posts still on the board. 'only': posts filed on their unit. */
  filed?: 'include' | 'only';
}) {
  return useQuery({
    queryKey: ['update-board', params],
    queryFn: () => api.get('/update-board', { params }).then((r) => r.data),
  });
}

export function useUpdateBoardPost(id: string) {
  return useQuery({
    queryKey: ['update-board-post', id],
    queryFn: () => api.get(`/update-board/${id}`).then((r) => r.data),
    enabled: !!id,
  });
}

export function useCreateUpdateBoardPost() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (data: Record<string, unknown>) =>
      api.post('/update-board', data).then((r) => r.data),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['update-board'] }),
  });
}

export function useUpdateUpdateBoardPost() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, data }: { id: string; data: Record<string, unknown> }) =>
      api.put(`/update-board/${id}`, data).then((r) => r.data),
    onSuccess: (_d, vars) => {
      qc.invalidateQueries({ queryKey: ['update-board'] });
      qc.invalidateQueries({ queryKey: ['update-board-post', vars.id] });
    },
  });
}

export function useDeleteUpdateBoardPost() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api.delete(`/update-board/${id}`).then((r) => r.data),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['update-board'] }),
  });
}

export function useUpdateBoardComments(postId: string) {
  return useQuery({
    queryKey: ['update-board-comments', postId],
    queryFn: () => api.get(`/update-board/${postId}/comments`).then((r) => r.data),
    enabled: !!postId,
  });
}

/**
 * File a finished update on its unit, off the board (or bring it back). A reply to a filed
 * update reopens it on the board by itself, server-side.
 */
export function useFileUpdateToUnit() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, file }: { id: string; file: boolean }) =>
      (file ? api.post(`/update-board/${id}/file-to-unit`) : api.delete(`/update-board/${id}/file-to-unit`)).then((r) => r.data),
    onSuccess: (_d, vars) => {
      qc.invalidateQueries({ queryKey: ['update-board'] });
      qc.invalidateQueries({ queryKey: ['update-board-post', vars.id] });
    },
  });
}

export function useCreateUpdateBoardComment() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ postId, content }: { postId: string; content: string }) =>
      api.post(`/update-board/${postId}/comments`, { content }).then((r) => r.data),
    onSuccess: (d, vars) => {
      qc.invalidateQueries({ queryKey: ['update-board-comments', vars.postId] });
      qc.invalidateQueries({ queryKey: ['update-board-post', vars.postId] });
      // A reply to an update filed on its unit puts it back on the board.
      if (d?.reopened) qc.invalidateQueries({ queryKey: ['update-board'] });
    },
  });
}

export function useDeleteUpdateBoardComment() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ postId, commentId }: { postId: string; commentId: string }) =>
      api.delete(`/update-board/${postId}/comments/${commentId}`).then((r) => r.data),
    onSuccess: (_d, vars) => {
      qc.invalidateQueries({ queryKey: ['update-board-comments', vars.postId] });
      qc.invalidateQueries({ queryKey: ['update-board-post', vars.postId] });
    },
  });
}

/** Records an attachment already uploaded via usePresignedUpload (category 'update-board'). */
export function useAddUpdateBoardAttachment() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ postId, storagePath, fileName, mimeType }: {
      postId: string; storagePath: string; fileName: string; mimeType?: string;
    }) => api.post(`/update-board/${postId}/attachments`, { storagePath, fileName, mimeType }).then((r) => r.data),
    onSuccess: (_d, vars) => {
      qc.invalidateQueries({ queryKey: ['update-board-post', vars.postId] });
      // The feed row shows an attachment COUNT, so the list is stale too — same reason
      // useAddTaskUpdate invalidates ['tasks'] alongside ['task-updates', ...].
      qc.invalidateQueries({ queryKey: ['update-board'] });
    },
  });
}

export function useDeleteUpdateBoardAttachment() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ postId, attachmentId }: { postId: string; attachmentId: string }) =>
      api.delete(`/update-board/${postId}/attachments/${attachmentId}`).then((r) => r.data),
    onSuccess: (_d, vars) => {
      qc.invalidateQueries({ queryKey: ['update-board-post', vars.postId] });
      qc.invalidateQueries({ queryKey: ['update-board'] });
    },
  });
}

// ---- Unit Construction Checklist ----
//
// A fixed, ordered per-unit stage checklist — separate from the Task/kind=CONSTRUCTION
// "Updates Board" hooks above. See construction-checklist.service.ts on the API side.

export function useConstructionTemplate(buildingId?: string) {
  const can = useCan('checklist:view');
  return useQuery({
    queryKey: ['construction-template', buildingId],
    queryFn: () => api.get('/construction-checklist/template', { params: { buildingId } }).then((r) => r.data),
    enabled: can && (!!buildingId),
  });
}

/**
 * The stage names a unit can be given — the `construction_stage` option catalogue, the
 * same mechanism behind Project Status, Project Phase and Unit Type, edited in
 * Admin -> Options.
 *
 * This replaced a list DERIVED from stages already recorded in the same project. Deriving
 * it meant the picker was empty on every project that had not used the feature yet (which
 * was six of eight), so "Add a stage" fell back to a bare text box and "Track a unit"
 * dead-ended — while where it HAD been used, free text had produced four rival numbering
 * schemes that no rollup could group.
 */
export function useStageCatalogue() {
  return useCustomOptions('construction_stage');
}

/**
 * Stage names running on real units that the catalogue does not offer: one-offs typed
 * through the escape hatch, plus the legacy names the catalogue migration retired.
 * Admin lists them so a useful one can be promoted; nothing here is offered in a picker.
 */
export function useAdHocStages(buildingId?: string, projectId?: string) {
  const can = useCan('checklist:view');
  return useQuery({
    queryKey: ['ad-hoc-stages', buildingId, projectId],
    queryFn: () => api
      .get('/construction-checklist/ad-hoc-stages', { params: { buildingId, projectId } })
      .then((r) => r.data as { label: string; usedOn: number }[]),
    enabled: can,
  });
}

export function useAddConstructionTemplateItem() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ buildingId, label }: { buildingId: string; label: string }) =>
      api.post('/construction-checklist/template', { label }, { params: { buildingId } }).then((r) => r.data),
    onSuccess: (_d, vars) => qc.invalidateQueries({ queryKey: ['construction-template', vars.buildingId] }),
  });
}

export function useDeleteConstructionTemplateItem() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ templateItemId }: { templateItemId: string; buildingId: string }) =>
      api.delete(`/construction-checklist/template/${templateItemId}`).then((r) => r.data),
    onSuccess: (_d, vars) => qc.invalidateQueries({ queryKey: ['construction-template', vars.buildingId] }),
  });
}

export function useUnitConstructionStages(unitId?: string) {
  // Gated like every other checklist hook. Without this the query fires for a role that
  // lacks checklist:view, the API 403s, and the axios interceptor raises a "Missing
  // permissions" toast on a page the person is otherwise entitled to see — and it keeps
  // firing on refetch even after the component that wanted it stopped rendering.
  const can = useCan('checklist:view');
  return useQuery({
    queryKey: ['construction-stages', unitId],
    queryFn: () => api.get('/construction-checklist/unit', { params: { unitId } }).then((r) => r.data),
    enabled: can && (!!unitId),
  });
}

export function useApplyConstructionTemplate() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ unitId }: { unitId: string }) =>
      api.post(`/construction-checklist/unit/${unitId}/apply-template`).then((r) => r.data),
    onSuccess: (_d, vars) => {
      qc.invalidateQueries({ queryKey: ['construction-stages', vars.unitId] });
      qc.invalidateQueries({ queryKey: ['construction-rollup'] });
    },
  });
}

/**
 * Several stages in ONE request. Never loop useAddUnitConstructionStage to do this — the
 * API throttles at 10 requests/second and quietly drops the rest, which on a seventeen-
 * stage template leaves a checklist that looks finished and is missing half its steps.
 */
export function useAddUnitConstructionStages() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ unitId, labels }: { unitId: string; labels: string[] }) =>
      api.post(`/construction-checklist/unit/${unitId}/stages`, { labels }).then((r) => r.data),
    onSuccess: (_d, vars) => {
      qc.invalidateQueries({ queryKey: ['construction-stages', vars.unitId] });
      qc.invalidateQueries({ queryKey: ['missing-template-steps', vars.unitId] });
      qc.invalidateQueries({ queryKey: ['construction-rollup'] });
      qc.invalidateQueries({ queryKey: ['site-tracker'] });
    },
  });
}

export function useReorderUnitConstructionStages() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ unitId, stageIds }: { unitId: string; stageIds: string[] }) =>
      api.patch(`/construction-checklist/unit/${unitId}/stages/order`, { stageIds }).then((r) => r.data),
    onSuccess: (_d, vars) => {
      qc.invalidateQueries({ queryKey: ['construction-stages', vars.unitId] });
      qc.invalidateQueries({ queryKey: ['construction-rollup'] });
      qc.invalidateQueries({ queryKey: ['site-tracker'] });
    },
  });
}

export function useAddUnitConstructionStage() {
  const qc = useQueryClient();
  return useMutation({
    // Takes the whole field set now — a stage is created from a form, not as a bare row
    // that then needs six more edits.
    mutationFn: ({ unitId, ...body }: { unitId: string } & Record<string, unknown>) =>
      api.post(`/construction-checklist/unit/${unitId}/stage`, body).then((r) => r.data),
    onSuccess: (_d, vars) => {
      qc.invalidateQueries({ queryKey: ['construction-stages', vars.unitId] });
      qc.invalidateQueries({ queryKey: ['missing-template-steps', vars.unitId] });
      qc.invalidateQueries({ queryKey: ['construction-rollup'] });
      qc.invalidateQueries({ queryKey: ['site-tracker'] });
    },
  });
}

export function useUpdateConstructionStage() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ stageId, unitId, data }: { stageId: string; unitId: string; data: Record<string, unknown> }) =>
      api.patch(`/construction-checklist/stage/${stageId}`, data).then((r) => r.data),
    onSuccess: (_d, vars) => {
      qc.invalidateQueries({ queryKey: ['construction-stages', vars.unitId] });
      // Prefix match — covers both the per-project rollup and the all-projects
      // dashboard rollup, so an inline status change there reflects immediately.
      qc.invalidateQueries({ queryKey: ['construction-rollup'] });
    },
  });
}

export function useAddStagePhoto() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ stageId, storagePath, caption }: { stageId: string; unitId: string; storagePath: string; caption?: string }) =>
      api.post(`/construction-checklist/stage/${stageId}/photos`, { storagePath, caption }).then((r) => r.data),
    onSuccess: (_d, vars) => {
      qc.invalidateQueries({ queryKey: ['construction-stages', vars.unitId] });
      qc.invalidateQueries({ queryKey: ['site-tracker'] });
    },
  });
}

export function useRemoveStagePhoto() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ photoId }: { photoId: string; unitId: string }) =>
      api.delete(`/construction-checklist/photos/${photoId}`).then((r) => r.data),
    onSuccess: (_d, vars) => {
      qc.invalidateQueries({ queryKey: ['construction-stages', vars.unitId] });
    },
  });
}

export function useDeleteConstructionStage() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ stageId }: { stageId: string; unitId: string }) =>
      api.delete(`/construction-checklist/stage/${stageId}`).then((r) => r.data),
    onSuccess: (_d, vars) => {
      qc.invalidateQueries({ queryKey: ['construction-stages', vars.unitId] });
      qc.invalidateQueries({ queryKey: ['construction-rollup'] });
      // The Site Tracker renders this same checklist inside an expanded row and reads its
      // own copy of the counts. Without this the grid keeps showing 7/18 after the row it
      // is displaying has been deleted underneath it.
      qc.invalidateQueries({ queryKey: ['site-tracker'] });
    },
  });
}

/** Delete every stage on a unit in one request — see the note on the bulk add. */
export function useClearUnitChecklist() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ unitId }: { unitId: string }) =>
      api.delete(`/construction-checklist/unit/${unitId}/stages`).then((r) => r.data as {
        deleted: number; photosDeleted: number; updatesUnpinned: number;
      }),
    onSuccess: (_d, vars) => {
      qc.invalidateQueries({ queryKey: ['construction-stages', vars.unitId] });
      qc.invalidateQueries({ queryKey: ['construction-rollup'] });
      qc.invalidateQueries({ queryKey: ['site-tracker'] });
      qc.invalidateQueries({ queryKey: ['unit', vars.unitId] });
    },
  });
}

/**
 * Take a unit off the Site Tracker. The unit itself is not deleted — see
 * UnitsService.untrackFromSiteTracker.
 */
export function useUntrackUnit() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ unitId }: { unitId: string }) =>
      api.delete(`/units/${unitId}/site-tracker`).then((r) => r.data as {
        stagesDeleted: number; photosDeleted: number; updatesUnpinned: number;
        assigneesCleared: number; blockerCleared: boolean;
        /** Other units released from this row's job (it led one). */
        unitsReleased?: number;
        /** The unit was a member of a job and has simply left it. */
        leftJob?: boolean;
      }),
    onSuccess: (_d, vars) => {
      qc.invalidateQueries({ queryKey: ['site-tracker'] });
      qc.invalidateQueries({ queryKey: ['construction-stages', vars.unitId] });
      qc.invalidateQueries({ queryKey: ['construction-rollup'] });
      qc.invalidateQueries({ queryKey: ['unit', vars.unitId] });
    },
  });
}

// No projectId means "every project I can see" — the backend resolves that to the
// caller's accessible projects for a scoped role, or no filter at all otherwise.
export function useConstructionRollup(projectId?: string) {
  const can = useCan('checklist:view');
  return useQuery({
    queryKey: ['construction-rollup', projectId ?? 'all'],
    queryFn: () => api.get('/construction-checklist/rollup', { params: { projectId } }).then((r) => r.data),
    enabled: can,
  });
}

// ---- Site Tracker (Phase 5) ----
// The cross-property construction grid. `siteTracker:view` is a narrower gate than
// `unit:view` on purpose — see the permission comment in packages/shared.

export function useSiteTracker(
  filters: Record<string, string | undefined>,
  opts?: { enabled?: boolean },
) {
  const can = useCan('siteTracker:view');
  // Only the keys that are actually set take part in the query key, so an untouched
  // filter never splits the cache into a second identical entry.
  const active = Object.fromEntries(
    Object.entries(filters).filter(([, v]) => !!v),
  ) as Record<string, string>;
  return useQuery({
    queryKey: ['site-tracker', active],
    queryFn: () => api.get('/site-tracker', { params: active }).then((r) => r.data),
    // `enabled` is how a caller says "not yet" — Track a unit waits for a property to be
    // chosen rather than pulling every unit in the portfolio to fill a disabled dropdown.
    enabled: can && (opts?.enabled ?? true),
  });
}

export function useUpdateSiteTracker() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ unitId, data }: { unitId: string; data: Record<string, unknown> }) =>
      api.patch(`/units/${unitId}/site-tracker`, data).then((r) => r.data),
    onSuccess: (_d, vars) => {
      qc.invalidateQueries({ queryKey: ['site-tracker'] });
      qc.invalidateQueries({ queryKey: ['unit', vars.unitId] });
      // Blocker and the checklist rollup read the same units — keep the Construction
      // dashboard in step with an edit made here.
      qc.invalidateQueries({ queryKey: ['construction-rollup'] });
    },
  });
}

export function useSetUnitAssignees() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ unitId, userIds }: { unitId: string; userIds: string[] }) =>
      api.put(`/units/${unitId}/assignees`, { userIds }).then((r) => r.data),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['site-tracker'] }); },
  });
}

/**
 * Which other units this unit's tracker row covers — one job across several units
 * ("Units 805, 807, 809"). Full replacement; [] makes it a single-unit row again.
 */
export function useSetSiteGroup() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ unitId, unitIds }: { unitId: string; unitIds: string[] }) =>
      api.put(`/units/${unitId}/site-group`, { unitIds }).then((r) => r.data as {
        leadId: string; label: string; units: { id: string; unitNumber: string }[];
      }),
    onSuccess: (_d, vars) => {
      qc.invalidateQueries({ queryKey: ['site-tracker'] });
      qc.invalidateQueries({ queryKey: ['unit', vars.unitId] });
    },
  });
}

/** Follow (or stop following) a unit's site notifications without being an owner. */
export function useWatchUnit() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ unitId, watch }: { unitId: string; watch: boolean }) =>
      (watch ? api.post(`/units/${unitId}/watch`) : api.delete(`/units/${unitId}/watch`)).then((r) => r.data),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['site-tracker'] }); },
  });
}

export interface SiteTrackerImportResult {
  applied: boolean;
  groups: { name: string; projectId: string | null; candidates: { id: string; name: string }[] }[];
  rows: {
    group: string; row: number; label: string;
    status: 'ready' | 'imported' | 'skipped' | 'unmatched' | 'error';
    projectId: string | null; building: string | null;
    units: { id: string; unitNumber: string }[];
    stages: number; blocker: 'YES' | 'NO' | null; priority: string | null;
    owners: string[]; messages: string[];
  }[];
  warnings: string[];
  totals: Record<'ready' | 'imported' | 'skipped' | 'unmatched' | 'error', number>;
}

/** Preview (apply=false) or apply the monday Site Tracker export. Founder / Super Admin. */
export function useSiteTrackerImport() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ file, apply, projectMap }: { file: File; apply: boolean; projectMap: Record<string, string> }) => {
      const form = new FormData();
      form.append('file', file);
      form.append('apply', apply ? 'true' : 'false');
      form.append('projectMap', JSON.stringify(projectMap));
      return api.post('/site-tracker/import', form).then((r) => r.data as SiteTrackerImportResult);
    },
    onSuccess: (data) => {
      if (data.applied) {
        qc.invalidateQueries({ queryKey: ['site-tracker'] });
        qc.invalidateQueries({ queryKey: ['construction-rollup'] });
      }
    },
  });
}

// The checklist-template hooks lived here. Their only caller was the Checklist Templates
// screen, removed along with the work-type field that selected a template; unit checklists
// now come from the building's stage list. The API routes remain and still serve the units
// already seeded from a template.

// ---- Organizations ----

export function useOrganizations() {
  const can = useCan('org:manage');
  return useQuery({
    queryKey: ['organizations'],
    queryFn: () => api.get('/organizations').then((r) => r.data),
    enabled: can,
  });
}

/**
 * Org-level tuning (sale-stage probabilities and the alert thresholds).
 *
 * The server returns the schema defaults when no row exists — same shape, with
 * `usingDefaults: true` — so callers never need a "not configured yet" branch.
 * Gated on org:manage because that is what the endpoint requires; without the guard the
 * query fires and 403s for everyone else.
 */
export function useOrgSettings(orgId?: string) {
  const can = useCan('org:manage');
  return useQuery({
    queryKey: ['org-settings', orgId],
    queryFn: () => api.get(`/organizations/${orgId}/settings`).then((r) => r.data),
    enabled: !!orgId && can,
  });
}

export function useUpdateOrgSettings() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ orgId, data }: { orgId: string; data: Record<string, unknown> }) =>
      api.patch(`/organizations/${orgId}/settings`, data).then((r) => r.data),
    onSuccess: (_d, v) => {
      qc.invalidateQueries({ queryKey: ['org-settings', v.orgId] });
      // The forecast reads these probabilities, so a saved change that left the pipeline
      // numbers stale would look like the setting had not applied.
      qc.invalidateQueries({ queryKey: ['sales-forecast'] });
      qc.invalidateQueries({ queryKey: ['sales'] });
    },
  });
}

// ─────────── Slice 5: Budget Revisions ───────────
export function useBudgetRevisions(budgetLineId: string | undefined) {
  return useQuery({
    queryKey: ['budget-revisions', budgetLineId],
    queryFn: () => api.get(`/budgets/${budgetLineId}/revisions`).then((r) => r.data),
    enabled: !!budgetLineId,
  });
}
/** Project-wide budget change log (every revision across all lines, newest first). */
export function useProjectBudgetRevisions(projectId: string | undefined) {
  const can = useCan('budget:view');
  return useQuery({
    queryKey: ['budget-revisions', 'project', projectId],
    queryFn: () => api.get('/budgets/revisions', { params: { projectId } }).then((r) => r.data),
    enabled: can && (!!projectId),
  });
}
export function useApproveBudgetRevision() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (revisionId: string) =>
      api.post(`/budgets/revisions/${revisionId}/approve`).then((r) => r.data),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['budget-revisions'] }),
  });
}

// ─────────── Slice 6: Sales forecast ───────────
export function useSalesForecast(projectId: string | undefined) {
  const can = useCan('sales:view');
  return useQuery({
    queryKey: ['sales-forecast', projectId],
    queryFn: () => api.get('/sales/forecast', { params: { projectId } }).then((r) => r.data as {
      totalPipelineValue: number;
      weightedForecast: number;
      byStage: Array<{ stage: string; count: number; value: number; weighted: number; probability: number }>;
      closedYtd: number;
    }),
    enabled: can && (!!projectId),
    staleTime: 60_000,
  });
}

// ─────────── Slice 7: Milestone deps ───────────
export function useSetMilestoneDependency() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, dependsOnId }: { id: string; dependsOnId: string | null }) =>
      api.patch(`/milestones/${id}/depends-on`, { dependsOnId }).then((r) => r.data),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['milestones'] }),
  });
}

// ─────────── Slice 8: Draws workflow ───────────
export function useDraw(drawId: string | undefined) {
  return useQuery({
    queryKey: ['draw', drawId],
    queryFn: () => api.get(`/draws/${drawId}`).then((r) => r.data),
    enabled: !!drawId,
  });
}
export function useDrawChecklist(drawId: string | undefined) {
  return useQuery({
    queryKey: ['draw-checklist', drawId],
    queryFn: () => api.get(`/draws/${drawId}/checklist`).then((r) => r.data as Array<{
      type: string; required: boolean; uploaded: number;
    }>),
    enabled: !!drawId,
  });
}
function drawAction(action: string) {
  return ({ id, ...body }: { id: string; comment?: string; reason?: string; fundedAt?: string }) =>
    api.post(`/draws/${id}/${action}`, body).then((r) => r.data);
}
export function useDrawWorkflow() {
  const qc = useQueryClient();
  const inv = (id: string) => {
    qc.invalidateQueries({ queryKey: ['draw', id] });
    qc.invalidateQueries({ queryKey: ['draw-checklist', id] });
    qc.invalidateQueries({ queryKey: ['draws'] });
    qc.invalidateQueries({ queryKey: ['project-health'] });
    qc.invalidateQueries({ queryKey: ['dashboard'] });
  };
  return {
    submit:          useMutation({ mutationFn: drawAction('submit'),           onSuccess: (_d, v) => inv(v.id) }),
    approveInternal: useMutation({ mutationFn: drawAction('approve-internal'), onSuccess: (_d, v) => inv(v.id) }),
    submitToLender:  useMutation({ mutationFn: drawAction('submit-to-lender'), onSuccess: (_d, v) => inv(v.id) }),
    markFunded:      useMutation({ mutationFn: drawAction('mark-funded'),      onSuccess: (_d, v) => inv(v.id) }),
    reject:          useMutation({ mutationFn: drawAction('reject'),           onSuccess: (_d, v) => inv(v.id) }),
    returnForInfo:   useMutation({ mutationFn: drawAction('return-for-info'), onSuccess: (_d, v) => inv(v.id) }),
    cancel:          useMutation({ mutationFn: drawAction('cancel'),           onSuccess: (_d, v) => inv(v.id) }),
    // Dates on a locked draw (Founder / Finance). A new funded date also moves the draw's
    // Actual, and the request date feeds the loan tables — refresh those too.
    correctDates:    useMutation({
      mutationFn: drawAction('correct-dates'),
      onSuccess: (_d, v) => {
        inv(v.id);
        qc.invalidateQueries({ queryKey: ['loans'] });
        qc.invalidateQueries({ queryKey: ['actuals'] });
      },
    }),
  };
}
export function useAttachDrawDocument() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ drawId, ...data }: {
      drawId: string;
      documentType: 'LIEN_WAIVER' | 'INSPECTION_REPORT' | 'SWORN_STATEMENT' | 'VENDOR_INVOICE' | 'CHANGE_ORDER' | 'OTHER';
      storagePath: string;
      filename: string;
    }) => api.post(`/draws/${drawId}/documents`, data).then((r) => r.data),
    onSuccess: (_d, v) => {
      qc.invalidateQueries({ queryKey: ['draw', v.drawId] });
      qc.invalidateQueries({ queryKey: ['draw-checklist', v.drawId] });
    },
  });
}
export function useRemoveDrawDocument() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (documentId: string) =>
      api.delete(`/draws/documents/${documentId}`).then((r) => r.data),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['draw'] });
      qc.invalidateQueries({ queryKey: ['draw-checklist'] });
    },
  });
}

export function useRenameDrawDocument() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ documentId, filename }: { documentId: string; filename: string }) =>
      api.patch(`/draws/documents/${documentId}`, { filename }).then((r) => r.data),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['draw'] });
      qc.invalidateQueries({ queryKey: ['draw-checklist'] });
    },
  });
}

// Actuals (POSTed expenses) — for variance computation
export function useActuals(projectId: string | undefined, buildingId?: string, unitId?: string) {
  const can = useCan('financial:view');
  return useQuery({
    queryKey: ['actuals', projectId, buildingId, unitId],
    queryFn: () => api.get('/actuals', { params: { projectId, buildingId, unitId } }).then((r) => r.data),
    enabled: can && (!!projectId),
  });
}

// ─────────── Presigned Supabase upload ───────────
// Two-step upload: (1) get URL from API, (2) PUT file to Supabase directly.
// Returns a thin client wrapper that does both.
/**
 * Upload a file and get its storage path back.
 *
 * Goes THROUGH the API rather than browser → S3 direct. A presigned PUT is cross-origin
 * and needs a CORS rule on the bucket; without one the browser blocks it at preflight and
 * every upload dies as an opaque "Failed to fetch" — which is what was happening to site
 * photos and building images. This route is same-origin, so it works whatever the bucket
 * allows.
 *
 * Name and return shape are unchanged so every existing caller keeps working. Once the
 * bucket has a CORS rule, `presigned-upload` is still there and worth switching back to
 * for genuinely large files.
 */
export function usePresignedUpload() {
  return useMutation({
    mutationFn: async ({ file, projectId, projectName, category }: {
      file: File; projectId?: string; projectName?: string; category?: string;
    }) => {
      const form = new FormData();
      form.append('file', file);
      if (projectId) form.append('projectId', projectId);
      if (projectName) form.append('projectName', projectName);
      if (category) form.append('category', category);
      // Content-Type is deliberately NOT set: the browser has to add the multipart
      // boundary itself, and setting it by hand produces a body the server cannot parse.
      const { data } = await api.post<{ storagePath: string; publicUrl: string; filename: string }>(
        '/documents/upload-file',
        form,
      );
      return { storagePath: data.storagePath, publicUrl: data.publicUrl, filename: data.filename };
    },
  });
}

// ─────────── Exception Feed ───────────
export function useExceptions(projectId?: string) {
  return useQuery({
    queryKey: ['exceptions', projectId ?? 'portfolio'],
    queryFn: () => api.get('/exceptions', { params: projectId ? { projectId } : {} }).then((r) => r.data as Array<{
      id: string;
      severity: 'critical' | 'warning' | 'info';
      category: string;
      title: string;
      detail?: string;
      meta?: string;
      href?: string;
      createdAt?: string;
    }>),
    staleTime: 60_000,
  });
}

// ─────────── Milestone Photos ───────────
export function useMilestonePhotos(milestoneId: string | undefined) {
  return useQuery({
    queryKey: ['milestone-photos', milestoneId],
    queryFn: () => api.get(`/milestones/${milestoneId}/photos`).then((r) => r.data),
    enabled: !!milestoneId,
  });
}
export function useAttachMilestonePhoto() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ milestoneId, ...body }: { milestoneId: string; storagePath: string; caption?: string }) =>
      api.post(`/milestones/${milestoneId}/photos`, body).then((r) => r.data),
    onSuccess: (_d, v) => {
      qc.invalidateQueries({ queryKey: ['milestone-photos', v.milestoneId] });
      qc.invalidateQueries({ queryKey: ['milestones'] });
    },
  });
}
export function useDeleteMilestonePhoto() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (photoId: string) =>
      api.delete(`/milestones/photos/${photoId}`).then((r) => r.data),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['milestone-photos'] });
      qc.invalidateQueries({ queryKey: ['milestones'] });
    },
  });
}

export type DrawScheduleOption = {
  id: string;
  drawNumber: number;
  plannedAmount: number;
  plannedDate: string;
  loanId: string;
  loanLabel: string;
};

/**
 * Aggregate draw schedule across every loan on a project — for the milestone
 * "Linked Draw" picker. Returns a flat list of { id, label, loanId } per
 * schedule line.
 */
export function useProjectDrawSchedules(projectId: string | undefined) {
  const can = useCan('loan:view');
  return useQuery({
    queryKey: ['project-draw-schedules', projectId],
    // One aggregate request. This used to read /loans and then fan out one
    // GET /loans/:id/schedule per loan through Promise.all — every call landing on the
    // same route handler, which the throttler caps at 10/sec. A project with 11+ loans
    // would start 429ing, and Promise.all rejects on the first failure, so the picker
    // emptied itself entirely rather than losing one loan's lines.
    queryFn: () =>
      api.get<DrawScheduleOption[]>('/loans/draw-schedules', { params: { projectId } })
        .then((r) => r.data),
    enabled: can && (!!projectId),
  });
}

// ============================================================================
// Interior / Fit-Out module (Phase 1)
// ============================================================================

export function useInteriorProjects(params?: { unitId?: string; buildingId?: string; projectId?: string; status?: string }) {
  const can = useCan('interior:view');
  return useQuery({
    queryKey: ['interior', params],
    queryFn: () => api.get('/interior', { params }).then((r) => r.data),
    enabled: can,
  });
}

export function useInteriorProject(id?: string) {
  return useQuery({
    queryKey: ['interior', 'detail', id],
    queryFn: () => api.get(`/interior/${id}`).then((r) => r.data),
    enabled: !!id,
  });
}

export function useInteriorPortfolio() {
  const can = useCan('interior:view');
  return useQuery({
    queryKey: ['interior', 'portfolio'],
    queryFn: () => api.get('/interior/portfolio').then((r) => r.data),
    enabled: can,
  });
}

function invalidateInterior(qc: ReturnType<typeof useQueryClient>) {
  qc.invalidateQueries({ queryKey: ['interior'] });
}

export function useCreateInterior() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (data: Record<string, any>) => api.post('/interior', data).then((r) => r.data),
    onSuccess: () => invalidateInterior(qc),
  });
}

export function useUpdateInterior() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, data }: { id: string; data: Record<string, any> }) =>
      api.patch(`/interior/${id}`, data).then((r) => r.data),
    onSuccess: () => invalidateInterior(qc),
  });
}

/**
 * Advance a fit-out one phase.
 *
 * `force` + `forceReason` hand over despite open punch-list items — the client's own
 * 2026-08-14 escape hatch for a real handover held up by one cosmetic snag whose
 * contractor has left site. The API demands the reason, stamps it onto handoverNotes and
 * records the request in the audit log; it refuses `force` without one. Until these two
 * fields were passed the backend override existed but nothing could reach it, so an open
 * snag was an unconditional dead end in the UI.
 */
export function useAdvanceInteriorPhase() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, target, handoverSignedBy, handoverNotes, force, forceReason }: {
      id: string; target: string; handoverSignedBy?: string; handoverNotes?: string;
      force?: boolean; forceReason?: string;
    }) =>
      api.post(`/interior/${id}/advance`, { target, handoverSignedBy, handoverNotes, force, forceReason }).then((r) => r.data),
    onSuccess: () => invalidateInterior(qc),
  });
}

export function useApproveInterior() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, kind }: { id: string; kind: 'client' | 'city' }) =>
      api.post(`/interior/${id}/approve-${kind}`).then((r) => r.data),
    onSuccess: () => invalidateInterior(qc),
  });
}

export function useDeleteInterior() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api.delete(`/interior/${id}`).then((r) => r.data),
    onSuccess: () => invalidateInterior(qc),
  });
}

export function useAddInteriorInvoice() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, data }: { id: string; data: Record<string, any> }) =>
      api.post(`/interior/${id}/invoices`, data).then((r) => r.data),
    onSuccess: () => invalidateInterior(qc),
  });
}

/**
 * Move an invoice through PENDING -> APPROVED -> PAID, or correct its number/date.
 * Approval is reversible; PAID is not — void instead (see useVoidInteriorInvoice).
 */
export function useUpdateInteriorInvoice() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, invoiceId, data }: { id: string; invoiceId: string; data: Record<string, any> }) =>
      api.patch(`/interior/${id}/invoices/${invoiceId}`, data).then((r) => r.data),
    onSuccess: () => invalidateInterior(qc),
  });
}

/** Void an invoice. The API also reverses the Actual that mirrors it into TI spend. */
export function useVoidInteriorInvoice() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, invoiceId }: { id: string; invoiceId: string }) =>
      api.delete(`/interior/${id}/invoices/${invoiceId}`).then((r) => r.data),
    onSuccess: () => {
      invalidateInterior(qc);
      // The void deletes a paired Actual, so anything reading project spend is now stale.
      qc.invalidateQueries({ queryKey: ['actuals'] });
      qc.invalidateQueries({ queryKey: ['report-interior'] });
      // ...and removes the bill's invoice file(s), so every Documents list is stale too.
      qc.invalidateQueries({ queryKey: ['documents'] });
    },
  });
}

export function useAddSnag() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, data }: { id: string; data: Record<string, any> }) =>
      api.post(`/interior/${id}/snags`, data).then((r) => r.data),
    onSuccess: () => invalidateInterior(qc),
  });
}

/**
 * Resolving a snag now REQUIRES an "after" photo as proof of the fix (client decision
 * 2026-08-14). The API refuses a bodyless resolve, so this call carries the storage path
 * returned by usePresignedUpload.
 */
export function useResolveSnag() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ snagId, afterPhotoPath }: { snagId: string; afterPhotoPath: string }) =>
      api.post(`/interior/snags/${snagId}/resolve`, { afterPhotoPath }).then((r) => r.data),
    onSuccess: () => invalidateInterior(qc),
  });
}

export function useUpdateSnag() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, data }: { id: string; data: Record<string, any> }) =>
      api.patch(`/interior/snags/${id}`, data).then((r) => r.data),
    onSuccess: () => invalidateInterior(qc),
  });
}

// ─────── Interior job costing (client, 2026-10-17 — replaces BuilderTrend) ───────
// One read (`/interior/:id/costing`) carries the estimate, budget, change orders, POs, bills,
// activity and the caller's `can` flags; every write below invalidates the whole interior key,
// so the budget re-computes on the server rather than being patched up in the browser.

export function useInteriorCosting(id?: string) {
  return useQuery({
    queryKey: ['interior', 'costing', id],
    queryFn: () => api.get(`/interior/${id}/costing`).then((r) => r.data),
    enabled: !!id,
  });
}

export function useInteriorCostCodes(includeInactive = false) {
  const can = useCan('interior:view');
  return useQuery({
    queryKey: ['interior', 'cost-codes', includeInactive],
    queryFn: () => api.get('/interior-costing/cost-codes', { params: includeInactive ? { includeInactive: 'true' } : {} }).then((r) => r.data),
    enabled: can,
    staleTime: 5 * 60_000,
  });
}

export function useInteriorCostingSettings() {
  const can = useCan('interior:view');
  return useQuery({
    queryKey: ['interior', 'costing-settings'],
    queryFn: () => api.get('/interior-costing/settings').then((r) => r.data),
    enabled: can,
  });
}

/** Super Admin only (system:config): who may lock, unlock and approve, and the CO limit. */
export function useUpdateInteriorCostingSettings() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (data: Record<string, any>) => api.put('/interior-costing/settings', data).then((r) => r.data),
    onSuccess: () => invalidateInterior(qc),
  });
}

export function useSaveInteriorCostCode() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, data }: { id?: string; data: Record<string, any> }) =>
      (id ? api.patch(`/interior-costing/cost-codes/${id}`, data) : api.post('/interior-costing/cost-codes', data)).then((r) => r.data),
    onSuccess: () => invalidateInterior(qc),
  });
}

/** Estimate lines: add (no lineId), inline-edit one cell (lineId + data), or remove. */
export function useSaveEstimateLine() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, lineId, data }: { id: string; lineId?: string; data: Record<string, any> }) =>
      (lineId ? api.patch(`/interior/${id}/estimate/lines/${lineId}`, data) : api.post(`/interior/${id}/estimate/lines`, data)).then((r) => r.data),
    onSuccess: () => invalidateInterior(qc),
  });
}

export function useRemoveEstimateLine() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, lineId }: { id: string; lineId: string }) =>
      api.delete(`/interior/${id}/estimate/lines/${lineId}`).then((r) => r.data),
    onSuccess: () => invalidateInterior(qc),
  });
}

/** submit · send-back · lock · unlock (unlock carries the reason the API demands). */
export function useEstimateAction() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, action, reason }: { id: string; action: 'submit' | 'send-back' | 'lock' | 'unlock'; reason?: string }) =>
      api.post(`/interior/${id}/estimate/${action}`, action === 'unlock' ? { reason } : {}).then((r) => r.data),
    onSuccess: () => invalidateInterior(qc),
  });
}

export function useCreateInteriorChangeOrder() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, data }: { id: string; data: Record<string, any> }) =>
      api.post(`/interior/${id}/change-orders`, data).then((r) => r.data),
    onSuccess: () => invalidateInterior(qc),
  });
}

export function useDecideInteriorChangeOrder() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, coId, decision }: { id: string; coId: string; decision: 'APPROVE' | 'REJECT' }) =>
      api.post(`/interior/${id}/change-orders/${coId}/decide`, { decision }).then((r) => r.data),
    onSuccess: () => invalidateInterior(qc),
  });
}

export function useCreateInteriorPurchaseOrder() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, data }: { id: string; data: Record<string, any> }) =>
      api.post(`/interior/${id}/purchase-orders`, data).then((r) => r.data),
    onSuccess: () => {
      invalidateInterior(qc);
      qc.invalidateQueries({ queryKey: ['vendors'] }); // a typed supplier name may have created one
    },
  });
}

/** send (DRAFT -> PENDING) · approve · void · complete / reopen the work. */
export function useInteriorPurchaseOrderAction() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, poId, action, complete }: { id: string; poId: string; action: 'send' | 'approve' | 'void' | 'complete'; complete?: boolean }) =>
      api.post(`/interior/${id}/purchase-orders/${poId}/${action}`, action === 'complete' ? { complete } : {}).then((r) => r.data),
    onSuccess: () => invalidateInterior(qc),
  });
}

// ============================================================================
// Sale Payment Schedule (Phase 1)
// ============================================================================

export function useSalePayments(saleId?: string) {
  return useQuery({
    queryKey: ['salePayments', saleId],
    queryFn: () => api.get(`/sales/${saleId}/payments`).then((r) => r.data),
    enabled: !!saleId,
  });
}

export function useReceivables(weeks = 4) {
  // Must match the backend's actual guard — GET /sales/receivables requires
  // financial:view, not interior:finance. The mismatched gate silently hid this
  // widget from FINANCE/EXECUTIVE (who have financial:view but not interior:finance).
  const can = useCan('financial:view');
  return useQuery({
    queryKey: ['receivables', weeks],
    queryFn: () => api.get('/sales/receivables', { params: { weeks } }).then((r) => r.data),
    enabled: can,
  });
}

function invalidatePayments(qc: ReturnType<typeof useQueryClient>, saleId?: string) {
  qc.invalidateQueries({ queryKey: ['salePayments', saleId] });
  qc.invalidateQueries({ queryKey: ['receivables'] });
}

export function useAddSalePayment() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ saleId, data }: { saleId: string; data: Record<string, any> }) =>
      api.post(`/sales/${saleId}/payments`, data).then((r) => r.data),
    onSuccess: (_d, v) => invalidatePayments(qc, v.saleId),
  });
}

export function useApplyPaymentTemplate() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ saleId, template }: { saleId: string; template: string }) =>
      api.post(`/sales/${saleId}/payments/from-template`, { template }).then((r) => r.data),
    onSuccess: (_d, v) => invalidatePayments(qc, v.saleId),
  });
}

export function useSeedEqualPayments() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ saleId, count }: { saleId: string; count: number }) =>
      api.post(`/sales/${saleId}/payments/equal`, { count }).then((r) => r.data),
    onSuccess: (_d, v) => invalidatePayments(qc, v.saleId),
  });
}

export function useClearSalePayments() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ saleId }: { saleId: string }) =>
      api.delete(`/sales/${saleId}/payments`).then((r) => r.data),
    onSuccess: (_d, v) => invalidatePayments(qc, v.saleId),
  });
}

export function useUpdateSalePayment() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, data, saleId: _s }: { id: string; data: Record<string, any>; saleId?: string }) =>
      api.patch(`/sales/payments/${id}`, data).then((r) => r.data),
    onSuccess: (_d, v) => invalidatePayments(qc, v.saleId),
  });
}

/** One payment received against an installment: its own receipt, dated the day it arrived. */
export type LogPaymentInput = {
  amount: number;
  /** YYYY-MM-DD. Left out means today. */
  paidAt?: string;
  method?: string;
  reference?: string;
  notes?: string;
};

export function useLogPayment() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, saleId: _s, ...data }: LogPaymentInput & { id: string; saleId?: string }) =>
      api.post(`/sales/payments/${id}/log`, data).then((r) => r.data),
    onSuccess: (_d, v) => invalidatePayments(qc, v.saleId),
  });
}

/** Take back a receipt logged in error; the installment is rebuilt from the ones left. */
export function useRemoveSaleReceipt() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ receiptId, saleId: _s }: { receiptId: string; saleId?: string }) =>
      api.delete(`/sales/payments/receipts/${receiptId}`).then((r) => r.data),
    onSuccess: (_d, v) => invalidatePayments(qc, v.saleId),
  });
}

// ============================================================================
// Deal stages (December plan, phase 3): the dated history of a sale or lease
// ============================================================================

export type DealEvent = {
  id: string;
  saleId: string | null;
  leaseId: string | null;
  kind: string;
  fromStatus: string | null;
  occurredAt: string;
  source: 'AUTO' | 'BACKFILL' | 'MANUAL' | string;
  note: string | null;
  recordedBy: { id: string; name: string } | null;
};

export function useDealEvents(scope: 'sale' | 'lease', id?: string) {
  return useQuery<DealEvent[]>({
    queryKey: ['dealEvents', scope, id],
    queryFn: () => api.get(`/${scope === 'sale' ? 'sales' : 'leases'}/${id}/events`).then((r) => r.data),
    enabled: !!id,
  });
}

function invalidateDealEvents(qc: ReturnType<typeof useQueryClient>, scope: 'sale' | 'lease', id: string) {
  qc.invalidateQueries({ queryKey: ['dealEvents', scope, id] });
  // Moving a sale stage's date writes the sale's own LOI / contract / closing date too.
  if (scope === 'sale') {
    qc.invalidateQueries({ queryKey: ['sales'] });
    qc.invalidateQueries({ queryKey: ['unit'] });
    qc.invalidateQueries({ queryKey: ['unit-history'] });
  }
}

export function useUpdateDealEvent() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ scope, eventId, data }: {
      scope: 'sale' | 'lease'; parentId: string; eventId: string; data: { occurredAt?: string; note?: string | null };
    }) => api.patch(`/${scope === 'sale' ? 'sales' : 'leases'}/events/${eventId}`, data).then((r) => r.data),
    onSuccess: (_d, v) => invalidateDealEvents(qc, v.scope, v.parentId),
  });
}

export function useAddLeaseEvent() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ leaseId, data }: { leaseId: string; data: { kind: string; occurredAt: string; note?: string } }) =>
      api.post(`/leases/${leaseId}/events`, data).then((r) => r.data),
    onSuccess: (_d, v) => invalidateDealEvents(qc, 'lease', v.leaseId),
  });
}

export function useRemoveLeaseEvent() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ eventId }: { leaseId: string; eventId: string }) =>
      api.delete(`/leases/events/${eventId}`).then((r) => r.data),
    onSuccess: (_d, v) => invalidateDealEvents(qc, 'lease', v.leaseId),
  });
}

export function useDeleteSalePayment() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, saleId: _s }: { id: string; saleId?: string }) =>
      api.delete(`/sales/payments/${id}`).then((r) => r.data),
    onSuccess: (_d, v) => invalidatePayments(qc, v.saleId),
  });
}

// ============================================================================
// Daily Construction Logs (Phase 4)
// ============================================================================

export function useDailyLogs(projectId?: string, buildingId?: string, unitId?: string) {
  const can = useCan('dailylog:view');
  return useQuery({
    queryKey: ['daily-logs', projectId, buildingId ?? 'all', unitId ?? 'all'],
    queryFn: () => api.get('/daily-logs', { params: { projectId, buildingId, unitId } }).then((r) => r.data),
    // A unit-scoped feed is valid on its own — the API accepts any one of the three
    // filters, so requiring projectId here would leave the unit feed permanently disabled.
    enabled: can && (!!projectId || !!unitId),
  });
}

function invalidateDailyLogs(qc: ReturnType<typeof useQueryClient>) {
  qc.invalidateQueries({ queryKey: ['daily-logs'] });
  // The Site Tracker renders a per-unit update count off the same rows, so a post from
  // anywhere has to refresh it or the grid shows a stale number.
  qc.invalidateQueries({ queryKey: ['site-tracker'] });
}

export function useCreateDailyLog() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (data: Record<string, any>) => api.post('/daily-logs', data).then((r) => r.data),
    onSuccess: () => invalidateDailyLogs(qc),
  });
}

export function useUpdateDailyLog() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, data }: { id: string; data: Record<string, any> }) =>
      api.patch(`/daily-logs/${id}`, data).then((r) => r.data),
    onSuccess: () => invalidateDailyLogs(qc),
  });
}

export function useDeleteDailyLog() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api.delete(`/daily-logs/${id}`).then((r) => r.data),
    onSuccess: () => invalidateDailyLogs(qc),
  });
}

export function useAddDailyLogPhoto() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, storagePath, caption }: { id: string; storagePath: string; caption?: string }) =>
      api.post(`/daily-logs/${id}/photos`, { storagePath, caption }).then((r) => r.data),
    onSuccess: () => invalidateDailyLogs(qc),
  });
}

export function useRemoveDailyLogPhoto() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (photoId: string) => api.delete(`/daily-logs/photos/${photoId}`).then((r) => r.data),
    onSuccess: () => invalidateDailyLogs(qc),
  });
}

// ============================================================================
// Brokers / referral tracking (Phase 4)
// ============================================================================

export function useBrokers(includeInactive = false) {
  const can = useCan('broker:view');
  return useQuery({
    queryKey: ['brokers', includeInactive],
    queryFn: () => api.get('/brokers', { params: { includeInactive } }).then((r) => r.data),
    enabled: can,
  });
}

export function useBrokerReport() {
  const can = useCan('broker:view');
  return useQuery({
    queryKey: ['brokers', 'report'],
    queryFn: () => api.get('/brokers/report').then((r) => r.data),
    enabled: can,
  });
}

function invalidateBrokers(qc: ReturnType<typeof useQueryClient>) {
  qc.invalidateQueries({ queryKey: ['brokers'] });
}

export function useCreateBroker() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (data: Record<string, any>) => api.post('/brokers', data).then((r) => r.data),
    onSuccess: () => invalidateBrokers(qc),
  });
}

export function useUpdateBroker() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, data }: { id: string; data: Record<string, any> }) =>
      api.patch(`/brokers/${id}`, data).then((r) => r.data),
    onSuccess: () => invalidateBrokers(qc),
  });
}

export function useDeleteBroker() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api.delete(`/brokers/${id}`).then((r) => r.data),
    onSuccess: () => invalidateBrokers(qc),
  });
}

export function useBrokerSales(brokerId?: string) {
  return useQuery({
    queryKey: ['brokers', 'sales', brokerId],
    queryFn: () => api.get(`/brokers/${brokerId}/sales`).then((r) => r.data),
    enabled: !!brokerId,
  });
}

export function useMarkBrokerCommissionPaid() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (saleId: string) =>
      api.patch(`/brokers/sales/${saleId}/mark-commission-paid`).then((r) => r.data),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['brokers'] });
      qc.invalidateQueries({ queryKey: ['sales'] });
    },
  });
}

// ---- Broker deals (December plan, phase 6) ----
// What an expanded broker row shows: every sale and lease credited to them with its commission
// paid and owed, their rate at each property, and the leads they brought.

export type BrokerRateSource = 'DEAL' | 'PROPERTY' | 'BROKER' | null;

export interface BrokerDeal {
  key: string;
  kind: 'SALE' | 'LEASE';
  id: string;
  project: { id: string; name: string };
  building: { id: string; name: string } | null;
  unit: { id: string; unitNumber: string } | null;
  combinedDealRef: string | null;
  party: string;
  status: string;
  value: number | null;
  termMonths: number | null;
  date: string | null;
  pct: number | null;
  pctSource: BrokerRateSource;
  basis: string | null;
  commission: number | null;
  earned: boolean;
  estimate: number | null;
  paid: number;
  owed: number;
  installments: { id: string; sequence: number; amount: number; paidAt: string | null; notes: string | null }[];
}

export interface BrokerDealsData {
  broker: { id: string; name: string; company: string | null; commissionRate: number | null; commissionFlat: number | null };
  totals: { deals: number; closedValue: number; earned: number; paid: number; owed: number; missingCommission: number; leads: number };
  rates: { projectId: string; projectName: string; ratePct: number; notes: string | null }[];
  deals: BrokerDeal[];
  leads: { id: string; name: string; status: string; createdAt: string; project: { id: string; name: string }; unit: { id: string; unitNumber: string } | null }[];
}

export interface BrokerTagResult {
  linked: string[];
  already: string[];
  conflicts: { label: string; dealId: string; broker: string }[];
  missing: { label: string; unitId: string | null; buildingId: string | null }[];
}

export function useBrokerDeals(brokerId?: string) {
  return useQuery<BrokerDealsData>({
    queryKey: ['brokers', 'deals', brokerId],
    queryFn: () => api.get(`/brokers/${brokerId}/deals`).then((r) => r.data),
    enabled: !!brokerId,
  });
}

export function useSetBrokerRate() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ brokerId, projectId, ratePct, notes }: { brokerId: string; projectId: string; ratePct: number; notes?: string }) =>
      api.put(`/brokers/${brokerId}/rates/${projectId}`, { ratePct, notes }).then((r) => r.data),
    onSuccess: () => invalidateBrokers(qc),
  });
}

export function useRemoveBrokerRate() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ brokerId, projectId }: { brokerId: string; projectId: string }) =>
      api.delete(`/brokers/${brokerId}/rates/${projectId}`).then((r) => r.data),
    onSuccess: () => invalidateBrokers(qc),
  });
}

export function useTagBrokerDeals() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ brokerId, ...body }: {
      brokerId: string; projectId: string; kind: 'SALE' | 'LEASE'; unitIds?: string[]; buildingId?: string; replace?: boolean;
    }) => api.post<BrokerTagResult>(`/brokers/${brokerId}/tag`, body).then((r) => r.data),
    onSuccess: () => {
      invalidateBrokers(qc);
      qc.invalidateQueries({ queryKey: ['sales'] });
      qc.invalidateQueries({ queryKey: ['leases'] });
      qc.invalidateQueries({ queryKey: ['unit'] });
    },
  });
}

export function useSetBrokerDealCommission() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ brokerId, kind, dealId, pct, basis }: { brokerId: string; kind: 'SALE' | 'LEASE'; dealId: string; pct: number; basis?: string }) =>
      api.patch(`/brokers/${brokerId}/${kind === 'SALE' ? 'sales' : 'leases'}/${dealId}/commission`, { pct, basis }).then((r) => r.data),
    onSuccess: () => {
      invalidateBrokers(qc);
      qc.invalidateQueries({ queryKey: ['sales'] });
      qc.invalidateQueries({ queryKey: ['leases'] });
    },
  });
}

export function useAddCommissionInstallment() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ kind, dealId, amount, paidAt, notes }: { kind: 'SALE' | 'LEASE'; dealId: string; amount: number; paidAt?: string; notes?: string }) =>
      api.post(`/brokers/${kind === 'SALE' ? 'sales' : 'leases'}/${dealId}/commission-installments`, { amount, paidAt, notes }).then((r) => r.data),
    onSuccess: () => invalidateBrokers(qc),
  });
}

export function useMarkCommissionInstallmentPaid() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ installmentId, paidAt }: { installmentId: string; paidAt: string }) =>
      api.patch(`/brokers/commission-installments/${installmentId}/mark-paid`, { paidAt }).then((r) => r.data),
    onSuccess: () => invalidateBrokers(qc),
  });
}

// ============================================================================
// Multi-unit interest / per-unit waitlist (Phase 4)
// ============================================================================

export function useUnitWaitlist(unitId?: string) {
  const can = useCan('lead:view');
  return useQuery({
    queryKey: ['unit-waitlist', unitId],
    queryFn: () => api.get('/leads/waitlist', { params: { unitId } }).then((r) => r.data),
    enabled: can && (!!unitId),
  });
}

function invalidateInterest(qc: ReturnType<typeof useQueryClient>) {
  qc.invalidateQueries({ queryKey: ['unit-waitlist'] });
  qc.invalidateQueries({ queryKey: ['leads'] });
  qc.invalidateQueries({ queryKey: ['lead'] });
}

export function useAddLeadInterest() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ leadId, unitId, note }: { leadId: string; unitId: string; note?: string }) =>
      api.post(`/leads/${leadId}/interests`, { unitId, note }).then((r) => r.data),
    onSuccess: () => invalidateInterest(qc),
  });
}

export function useRemoveLeadInterest() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (interestId: string) => api.delete(`/leads/interests/${interestId}`).then((r) => r.data),
    onSuccess: () => invalidateInterest(qc),
  });
}

// ============================================================================
// Real-time notifications via Socket.io (falls back to staleTime polling)
// ============================================================================

export function useNotificationsSocket() {
  const qc = useQueryClient();
  const token = useAuthStore.getState().accessToken;

  useEffect(() => {
    if (!token) return;
    let socket: any;
    import('socket.io-client').then(({ io }) => {
      socket = io('/notifications', {
        path: '/socket.io',
        auth: { token },
        transports: ['websocket', 'polling'],
        reconnection: true,
        reconnectionDelay: 2000,
      });
      socket.on('notification', () => {
        qc.invalidateQueries({ queryKey: ['notifications'] });
      });
    });
    return () => { socket?.disconnect(); };
  }, [token, qc]);
}

// ============================================================================
// Custom Options (admin-configurable dropdown values)
// ============================================================================

export function useCustomOptions(category: string) {
  return useQuery({
    queryKey: ['custom-options', category],
    queryFn: () => api.get('/custom-options', { params: { category } }).then((r) => r.data as CustomOption[]),
    staleTime: 5 * 60 * 1000, // cache for 5 min — changes infrequently
    enabled: !!category,
  });
}

export function useCreateCustomOption() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (data: { category: string; value: string; label: string; color?: string; sortOrder?: number }) =>
      api.post('/custom-options', data).then((r) => r.data),
    onSuccess: (_data, vars) => {
      qc.invalidateQueries({ queryKey: ['custom-options', vars.category] });
      qc.invalidateQueries({ queryKey: ['custom-options-categories'] });
    },
  });
}

export function useUpdateCustomOption() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, ...data }: { id: string; label?: string; color?: string; sortOrder?: number }) =>
      api.patch(`/custom-options/${id}`, data).then((r) => r.data),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['custom-options'] }),
  });
}

/**
 * Reorder a whole category at once.
 *
 * Not a swap-two-rows call: a swap is two writes, and between them both rows hold the same
 * sortOrder, so the list re-sorts under the person clicking and a quick second click acts
 * on stale positions. Send the order you want; the API applies it in one transaction.
 */
export function useReorderCustomOptions() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ category, ids }: { category: string; ids: string[] }) =>
      api.patch('/custom-options/reorder', { category, ids }).then((r) => r.data),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['custom-options'] }),
  });
}

export function useDeleteCustomOption() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api.delete(`/custom-options/${id}`).then((r) => r.data),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['custom-options'] }),
  });
}

export interface CustomOption {
  id: string;
  category: string;
  value: string;
  label: string;
  color?: string | null;
  sortOrder: number;
  isSystem: boolean;
  isActive: boolean;
}

// ============================================================================
// Lease rent timeline (escalation periods)
// ============================================================================
// Money comes back from the API as strings (Prisma Decimal serializes to string).
// These hooks pass the payload through untouched — format in the component.

export function useLeaseRentPeriods(leaseId?: string) {
  return useQuery({
    queryKey: ['lease-rent-periods', leaseId],
    queryFn: () => api.get(`/leases/${leaseId}/rent-periods`).then((r) => r.data),
    enabled: !!leaseId,
  });
}

export function useLeaseRentSummary(leaseId?: string) {
  return useQuery({
    queryKey: ['lease-rent-summary', leaseId],
    queryFn: () => api.get(`/leases/${leaseId}/rent-summary`).then((r) => r.data),
    enabled: !!leaseId,
  });
}

// Rewriting the rent timeline changes this lease's periods/summary *and* every
// aggregate that reads lease rent. Those live under ['leases', projectId],
// ['rent-roll', projectId] and ['lease-income', projectId] — invalidating the
// prefix covers whichever project this lease belongs to (same broad-prefix
// approach as useCreateLease/useUpdateLease above).
function invalidateRentPeriods(qc: ReturnType<typeof useQueryClient>, leaseId?: string) {
  if (leaseId) {
    qc.invalidateQueries({ queryKey: ['lease-rent-periods', leaseId] });
    qc.invalidateQueries({ queryKey: ['lease-rent-summary', leaseId] });
  } else {
    qc.invalidateQueries({ queryKey: ['lease-rent-periods'] });
    qc.invalidateQueries({ queryKey: ['lease-rent-summary'] });
  }
  qc.invalidateQueries({ queryKey: ['leases'] });
  qc.invalidateQueries({ queryKey: ['rent-roll'] });
  qc.invalidateQueries({ queryKey: ['lease-income'] });
}

/** Build the full escalation schedule for a lease from its terms. */
export function useGenerateRentPeriods() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ leaseId, data }: { leaseId: string; data?: Record<string, any> }) =>
      api.post(`/leases/${leaseId}/rent-periods/generate`, data ?? {}).then((r) => r.data),
    onSuccess: (_d, v) => invalidateRentPeriods(qc, v.leaseId),
  });
}

/** Re-cut only the not-yet-started periods, leaving billed history intact. */
/**
 * DELIBERATELY UNEXPOSED — do not "wire these up" without asking first.
 *
 * The four rent-period hooks below (correct / corrections / add-manual / regenerate-future)
 * all had UI once. `6e0318e` cut LeaseRentSchedule from 802 lines to 44 and removed the
 * period table, "Add rent change", "Regenerate future" and the correction flow with it —
 * see that component's docblock, which records the decision and notes the endpoints are
 * unaffected.
 *
 * So an audit that finds them uncalled is finding a product decision, not a bug. They are
 * kept because the endpoints are real and the UI may come back; restoring any of them is
 * Prime's call. `lease:history:correct` in particular is the only permission in the system
 * that can rewrite a figure a tenant was already invoiced for.
 */
export function useRegenerateFutureRentPeriods() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ leaseId, data }: { leaseId: string; data?: Record<string, any> }) =>
      api.post(`/leases/${leaseId}/rent-periods/regenerate-future`, data ?? {}).then((r) => r.data),
    onSuccess: (_d, v) => invalidateRentPeriods(qc, v.leaseId),
  });
}

/** Insert a one-off period (negotiated step, abatement, holdover…). */
export function useAddManualRentPeriod() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ leaseId, data }: { leaseId: string; data: Record<string, any> }) =>
      api.post(`/leases/${leaseId}/rent-periods/manual`, data).then((r) => r.data),
    onSuccess: (_d, v) => invalidateRentPeriods(qc, v.leaseId),
  });
}

/**
 * R22 — correct a rent period that has already been billed.
 *
 * Invalidates the invoice queries too, not only the schedule: a correction flags the
 * months that were billed from the old figure, and a ledger still showing them clean is
 * the exact thing the flag exists to prevent.
 */
export function useCorrectRentPeriod() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ periodId, data }: { periodId: string; data: Record<string, any> }) =>
      api.patch(`/leases/rent-periods/${periodId}/correct`, data).then((r) => r.data),
    onSuccess: (_d, _v) => {
      invalidateRentPeriods(qc);
      qc.invalidateQueries({ queryKey: ['lease-rent-invoices'] });
      qc.invalidateQueries({ queryKey: ['lease-rent-invoice-summary'] });
      qc.invalidateQueries({ queryKey: ['lease-rent-corrections'] });
      qc.invalidateQueries({ queryKey: ['unit-history'] });
    },
  });
}

/** The provenance trail — every correction on a lease, newest first. */
export function useLeaseRentCorrections(leaseId?: string) {
  return useQuery({
    queryKey: ['lease-rent-corrections', leaseId],
    queryFn: () => api.get(`/leases/${leaseId}/rent-corrections`).then((r) => r.data),
    enabled: !!leaseId,
  });
}

/** Acknowledge a flagged invoice. Records that somebody looked; changes no money. */
export function useClearInvoiceReview() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (invoiceId: string) =>
      api.post(`/leases/rent-invoices/${invoiceId}/clear-review`).then((r) => r.data),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['lease-rent-invoices'] });
      qc.invalidateQueries({ queryKey: ['lease-rent-invoice-summary'] });
    },
  });
}

// ============================================================================
// Lease obligations (security deposits + TI allowances)
// ============================================================================

export function useLeaseObligations(leaseId?: string) {
  return useQuery({
    queryKey: ['lease-obligations', leaseId],
    queryFn: () => api.get(`/leases/${leaseId}/obligations`).then((r) => r.data),
    enabled: !!leaseId,
  });
}

export function useUnitObligationSummary(unitId?: string) {
  return useQuery({
    queryKey: ['obligation-summary', 'unit', unitId],
    queryFn: () => api.get(`/leases/obligation-summary/unit/${unitId}`).then((r) => r.data),
    enabled: !!unitId,
  });
}

export function useBuildingObligationSummary(buildingId?: string) {
  return useQuery({
    queryKey: ['obligation-summary', 'building', buildingId],
    queryFn: () => api.get(`/leases/obligation-summary/building/${buildingId}`).then((r) => r.data),
    enabled: !!buildingId,
  });
}

/**
 * Obligation writes are addressed by obligation/payment id, so the mutation
 * can't derive which rollups moved. Callers pass the ids they already have
 * (same trick as useDeleteComment's `{ id, source }` and useDeleteSalePayment's
 * `{ id, saleId }`): leaseId for the list, plus unitId/buildingId for the
 * rollups. A unit-level obligation rolls into its building too, so unless both
 * legs are known we sweep the whole ['obligation-summary', …] prefix rather
 * than leave one side stale.
 */
type ObligationScope = { leaseId?: string; unitId?: string; buildingId?: string };

function invalidateObligations(qc: ReturnType<typeof useQueryClient>, v: ObligationScope) {
  qc.invalidateQueries({ queryKey: v.leaseId ? ['lease-obligations', v.leaseId] : ['lease-obligations'] });
  if (v.unitId && v.buildingId) {
    qc.invalidateQueries({ queryKey: ['obligation-summary', 'unit', v.unitId] });
    qc.invalidateQueries({ queryKey: ['obligation-summary', 'building', v.buildingId] });
  } else {
    qc.invalidateQueries({ queryKey: ['obligation-summary'] });
  }
}

export function useCreateLeaseObligation() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ leaseId, data }: ObligationScope & { leaseId: string; data: Record<string, any> }) =>
      api.post(`/leases/${leaseId}/obligations`, data).then((r) => r.data),
    onSuccess: (_d, v) => invalidateObligations(qc, v),
  });
}

export function useUpdateLeaseObligation() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ obligationId, data }: ObligationScope & { obligationId: string; data: Record<string, any> }) =>
      api.put(`/leases/obligations/${obligationId}`, data).then((r) => r.data),
    onSuccess: (_d, v) => invalidateObligations(qc, v),
  });
}

export function useDeleteLeaseObligation() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ obligationId }: ObligationScope & { obligationId: string }) =>
      api.delete(`/leases/obligations/${obligationId}`).then((r) => r.data),
    onSuccess: (_d, v) => invalidateObligations(qc, v),
  });
}

/** Forgive the outstanding balance (e.g. deposit waived at signing). */
export function useWaiveLeaseObligation() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ obligationId, data }: ObligationScope & { obligationId: string; data?: Record<string, any> }) =>
      api.post(`/leases/obligations/${obligationId}/waive`, data ?? {}).then((r) => r.data),
    onSuccess: (_d, v) => invalidateObligations(qc, v),
  });
}

export function useRecordObligationPayment() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ obligationId, data }: ObligationScope & { obligationId: string; data: Record<string, any> }) =>
      api.post(`/leases/obligations/${obligationId}/payments`, data).then((r) => r.data),
    onSuccess: (_d, v) => invalidateObligations(qc, v),
  });
}

export function useDeleteObligationPayment() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ paymentId }: ObligationScope & { paymentId: string }) =>
      api.delete(`/leases/obligation-payments/${paymentId}`).then((r) => r.data),
    onSuccess: (_d, v) => invalidateObligations(qc, v),
  });
}

// ============================================================================
// Rent invoices (monthly rent billing + collection)
// ============================================================================
// Money is passed through untouched — the API serialises Prisma Decimal to
// strings, so amounts stay strings all the way to the formatter.

export function useLeaseRentInvoices(leaseId?: string) {
  return useQuery({
    queryKey: ['lease-rent-invoices', leaseId],
    queryFn: () => api.get(`/leases/${leaseId}/rent-invoices`).then((r) => r.data),
    enabled: !!leaseId,
  });
}

/** { billed, collected, outstanding, overdueCount } — money fields are strings. */
export function useLeaseRentInvoiceSummary(leaseId?: string) {
  return useQuery({
    queryKey: ['lease-rent-invoice-summary', leaseId],
    queryFn: () => api.get(`/leases/${leaseId}/rent-invoice-summary`).then((r) => r.data),
    enabled: !!leaseId,
  });
}

/**
 * Payment writes are addressed by invoice id, so the mutation can't derive which
 * views moved. Callers pass the ids they already hold (same approach as
 * ObligationScope above): leaseId for the lease's list + summary, unitId for the
 * cross-lease unit view. Touching one invoice moves all three, so they are always
 * invalidated together; a missing leg falls back to sweeping that prefix rather
 * than leaving it stale.
 */
type RentInvoiceScope = { leaseId?: string; unitId?: string };

function invalidateRentInvoices(qc: ReturnType<typeof useQueryClient>, v: RentInvoiceScope) {
  qc.invalidateQueries({ queryKey: v.leaseId ? ['lease-rent-invoices', v.leaseId] : ['lease-rent-invoices'] });
  qc.invalidateQueries({
    queryKey: v.leaseId ? ['lease-rent-invoice-summary', v.leaseId] : ['lease-rent-invoice-summary'],
  });
  qc.invalidateQueries({ queryKey: v.unitId ? ['rent-invoices', 'unit', v.unitId] : ['rent-invoices'] });
}

/** Backfill/generate invoices for a lease from its rent timeline. */
export function useGenerateRentInvoices() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ leaseId, data }: RentInvoiceScope & { leaseId: string; data?: Record<string, any> }) =>
      api.post(`/leases/${leaseId}/rent-invoices/generate`, data ?? {}).then((r) => r.data),
    onSuccess: (_d, v) => invalidateRentInvoices(qc, v),
  });
}

/** Record (or correct) a payment against one invoice: { amountPaid, paidAt?, method?, reference?, notes? }. */
export function useRecordRentPayment() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ invoiceId, data }: RentInvoiceScope & { invoiceId: string; data: Record<string, any> }) =>
      api.patch(`/leases/rent-invoices/${invoiceId}/payment`, data).then((r) => r.data),
    onSuccess: (_d, v) => invalidateRentInvoices(qc, v),
  });
}

/** Clear a mis-keyed payment, returning the invoice to unpaid. */
export function useClearRentPayment() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ invoiceId }: RentInvoiceScope & { invoiceId: string }) =>
      api.delete(`/leases/rent-invoices/${invoiceId}/payment`).then((r) => r.data),
    onSuccess: (_d, v) => invalidateRentInvoices(qc, v),
  });
}

/** Forgive an invoice (abatement, goodwill credit…) — requires a reason. */
export function useWaiveRentInvoice() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ invoiceId, data }: RentInvoiceScope & { invoiceId: string; data: { reason: string } }) =>
      api.post(`/leases/rent-invoices/${invoiceId}/waive`, data).then((r) => r.data),
    onSuccess: (_d, v) => invalidateRentInvoices(qc, v),
  });
}

// ---- Activity Log (Updates section, second tab) ----
// Reads /audit/activity, NOT /audit. The admin audit endpoint returns whole rows
// including the before/after values and needs `audit:view`; this one is permission-
// filtered per entity server-side and carries no values, so it is safe for everyone who
// can open the Updates section. See AuditService.activityFeed.

export function useActivityFeed(params: { page?: number; limit?: number; userId?: string; area?: string } = {}) {
  const can = useCan('updateBoard:view');
  return useQuery({
    queryKey: ['activity-feed', params.page ?? 1, params.limit ?? 30, params.userId ?? '', params.area ?? ''],
    queryFn: () => api.get('/audit/activity', { params }).then((r) => r.data),
    enabled: can,
    // The feed is append-only history; keeping the previous page on screen while the next
    // one loads avoids the list collapsing to a spinner on every page step.
    placeholderData: (prev: any) => prev,
  });
}

export function useActivityActors() {
  const can = useCan('updateBoard:view');
  return useQuery({
    queryKey: ['activity-actors'],
    queryFn: () => api.get('/audit/activity/actors').then((r) => r.data),
    enabled: can,
  });
}

// ---- Site Visits ----------------------------------------------------------
// Scheduling: the host publishes availability, a rep books an open slot, leadership
// confirms. See docs/client-discovery/LEADS_BOARD_AND_SITE_VISIT_SPEC.md.

/** The dashboard queue. Shape depends on the viewer: approvers get `pending`, reps get `mine`. */
export function useSiteVisitAttention() {
  const can = useCan('siteVisit:view');
  return useQuery({
    queryKey: ['site-visits', 'attention'],
    queryFn: () => api.get('/site-visits/attention').then((r) => r.data),
    enabled: can,
    // The card is a queue somebody else fills, so it goes stale on its own — same 30s
    // cadence the notification bell already polls at.
    refetchInterval: 30_000,
  });
}

export function useSiteVisits(params?: {
  status?: string; hostId?: string; leadId?: string; requestedById?: string; from?: string; to?: string;
}) {
  const can = useCan('siteVisit:view');
  return useQuery({
    queryKey: ['site-visits', params],
    queryFn: () => api.get('/site-visits', { params }).then((r) => r.data),
    enabled: can,
  });
}

/** Bookable slots. Disabled until a host and range are chosen — there is nothing to ask for otherwise. */
export function useVisitSlots(params: { hostId?: string; from?: string; to?: string }) {
  const can = useCan('siteVisit:view');
  return useQuery({
    queryKey: ['visit-slots', params],
    queryFn: () => api.get('/visit-availability/slots', { params }).then((r) => r.data),
    enabled: can && !!params.hostId && !!params.from && !!params.to,
  });
}

export function useVisitPolicy() {
  const can = useCan('siteVisit:view');
  return useQuery({
    queryKey: ['visit-policy'],
    queryFn: () => api.get('/visit-availability/policy').then((r) => r.data),
    enabled: can,
  });
}

export function useVisitAvailability(hostId?: string) {
  const can = useCan('siteVisit:view');
  return useQuery({
    queryKey: ['visit-availability', hostId],
    queryFn: () => api.get('/visit-availability', { params: hostId ? { hostId } : undefined }).then((r) => r.data),
    enabled: can,
  });
}

/**
 * Booking, deciding and moving all invalidate BOTH site-visits and visit-slots: a slot
 * that was just taken must disappear from every open picker, and one just freed by a
 * rejection must come back. Leaving slots cached is how a picker starts offering times
 * that 409 the moment anyone clicks them.
 */
const invalidateVisits = (qc: ReturnType<typeof useQueryClient>) => {
  qc.invalidateQueries({ queryKey: ['site-visits'] });
  qc.invalidateQueries({ queryKey: ['visit-slots'] });
  qc.invalidateQueries({ queryKey: ['leads'] });
};

export function useRequestSiteVisit() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (data: Record<string, unknown>) => api.post('/site-visits', data).then((r) => r.data),
    onSuccess: () => invalidateVisits(qc),
  });
}

export function useDecideSiteVisit() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, confirmed, decisionNote }: { id: string; confirmed: boolean; decisionNote?: string }) =>
      api.post(`/site-visits/${id}/decide`, { confirmed, decisionNote }).then((r) => r.data),
    onSuccess: () => invalidateVisits(qc),
  });
}

export function useRescheduleSiteVisit() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, ...body }: { id: string; startsAt: string; endsAt?: string; reason?: string }) =>
      api.post(`/site-visits/${id}/reschedule`, body).then((r) => r.data),
    onSuccess: () => invalidateVisits(qc),
  });
}

export function useCancelSiteVisit() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, reason }: { id: string; reason?: string }) =>
      api.post(`/site-visits/${id}/cancel`, { reason }).then((r) => r.data),
    onSuccess: () => invalidateVisits(qc),
  });
}

export function useRecordVisitOutcome() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, result, note }: { id: string; result: string; note?: string }) =>
      api.post(`/site-visits/${id}/outcome`, { result, note }).then((r) => r.data),
    onSuccess: () => invalidateVisits(qc),
  });
}

export function useCreateAvailability() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (data: Record<string, unknown>) => api.post('/visit-availability', data).then((r) => r.data),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['visit-availability'] }); qc.invalidateQueries({ queryKey: ['visit-slots'] }); },
  });
}

export function useUpdateAvailability() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, data }: { id: string; data: Record<string, unknown> }) =>
      api.put(`/visit-availability/${id}`, data).then((r) => r.data),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['visit-availability'] }); qc.invalidateQueries({ queryKey: ['visit-slots'] }); },
  });
}

export function useDeleteAvailability() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api.delete(`/visit-availability/${id}`).then((r) => r.data),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['visit-availability'] }); qc.invalidateQueries({ queryKey: ['visit-slots'] }); },
  });
}

// ---- Lead discussion thread -----------------------------------------------
// Conversation ABOUT a lead, kept separate from the activity log that records what was
// DONE to it. @mentions are resolved server-side from the plain-text body.

export function useLeadComments(leadId?: string) {
  const can = useCan('lead:view');
  return useQuery({
    queryKey: ['lead-comments', leadId],
    queryFn: () => api.get(`/leads/${leadId}/comments`).then((r) => r.data),
    enabled: can && !!leadId,
  });
}

export function useAddLeadComment() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ leadId, content }: { leadId: string; content: string }) =>
      api.post(`/leads/${leadId}/comments`, { content }).then((r) => r.data),
    onSuccess: (_d, vars) => qc.invalidateQueries({ queryKey: ['lead-comments', vars.leadId] }),
  });
}

export function useUpdateLeadComment() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ commentId, content }: { commentId: string; content: string; leadId: string }) =>
      api.put(`/leads/comments/${commentId}`, { content }).then((r) => r.data),
    onSuccess: (_d, vars) => qc.invalidateQueries({ queryKey: ['lead-comments', vars.leadId] }),
  });
}

export function useDeleteLeadComment() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ commentId }: { commentId: string; leadId: string }) =>
      api.delete(`/leads/comments/${commentId}`).then((r) => r.data),
    onSuccess: (_d, vars) => qc.invalidateQueries({ queryKey: ['lead-comments', vars.leadId] }),
  });
}

/** One visit by id. Used to resolve a legacy `/leads?visit=<id>` deep link to its lead. */
export function useSiteVisit(id?: string) {
  const can = useCan('siteVisit:view');
  return useQuery({
    queryKey: ['site-visit', id],
    queryFn: () => api.get(`/site-visits/${id}`).then((r) => r.data),
    enabled: can && !!id,
  });
}

/**
 * Publish several availability rules in one request — a full week, every day, a month.
 * Deliberately ONE call: the throttler truncates parallel per-item write loops, so seven
 * separate posts can silently land as four.
 */
export function useCreateAvailabilityBulk() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (rules: Record<string, unknown>[]) =>
      api.post('/visit-availability/bulk', { rules }).then((r) => r.data),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['visit-availability'] });
      qc.invalidateQueries({ queryKey: ['visit-slots'] });
    },
  });
}

// ---- Deals & Collections (December plan, phase 5) ----
// One row per sale or lease (a multi-unit deal is one row), one column per month. Read-only:
// payments are written through the sale payment log and the rent ledger, so the global
// MutationCache in main.tsx refreshes this feed after any of them.

export type CollectionItemState = 'PAID' | 'PARTIAL' | 'DUE' | 'OVERDUE' | 'SCHEDULED' | 'WAIVED' | 'FREE' | 'UNBILLED';
export type CollectionRowState = 'OVERDUE' | 'DUE' | 'PAID_UP' | 'FULLY_PAID' | 'NO_SCHEDULE' | 'ENDED';

export interface CollectionItem {
  id: string;
  source: 'INSTALLMENT' | 'RENT' | 'OBLIGATION';
  dealId: string;
  unitLabel: string | null;
  label: string;
  month: string | null;
  dueDate: string | null;
  amount: number;
  paid: number;
  paidAt: string | null;
  method: string | null;
  reference: string | null;
  state: CollectionItemState;
  projected: boolean;
  outgoing?: boolean;
  receipts?: { amount: number; paidAt: string; method: string | null; reference: string | null }[];
}

export interface CollectionRow {
  key: string;
  kind: 'SALE' | 'LEASE';
  dealIds: string[];
  combinedDealRef: string | null;
  project: { id: string; name: string };
  building: { id: string; name: string } | null;
  units: { id: string; unitNumber: string; unitType: string; sqft: number | null }[];
  wholeBuilding: boolean;
  party: string;
  dealStatus: string;
  price: number | null;
  paidToDate: number;
  balance: number;
  /** Sales: the part of the price no installment covers yet. */
  unscheduled: number;
  overdue: number;
  overdueSince: string | null;
  dueNow: number;
  nextDue: string | null;
  paidCount: number;
  count: number;
  lastPaidAt: string | null;
  paidThrough: string | null;
  deposit: { amount: number; paid: number | null; state: 'PAID' | 'PARTIAL' | 'OPEN' | 'WAIVED' | 'UNTRACKED' } | null;
  prepaid: number | null;
  collectedThisMonth: number;
  state: CollectionRowState;
  dates: { closing: string | null; leaseEnd: string | null; endedOn: string | null };
  months: Record<string, CollectionItem[]>;
  undated: CollectionItem[];
  earlier: { count: number; open: number };
}

export interface MissingRecord {
  unitId: string;
  unitNumber: string;
  unitType: string;
  sqft: number | null;
  status: string;
  need: 'SALE' | 'LEASE';
  building: { id: string; name: string };
  project: { id: string; name: string };
}

export interface CollectionsFeed {
  today: string;
  months: string[];
  rows: CollectionRow[];
  missing: MissingRecord[];
  canSeeSales: boolean;
  canSeeLeases: boolean;
  totals: { overdue: number; dueNow: number; collectedThisMonth: number; deals: number; missing: number };
}

export interface CollectionDeal {
  row: CollectionRow;
  sales: {
    id: string; buyer: string | null; status: string; salePrice: number | null; depositAmt: number | null;
    loiDate: string | null; contractDate: string | null; closingDate: string | null; expectedCloseDate: string | null;
    broker: { id: string; name: string } | null; campaign: { id: string; name: string } | null;
    brokerCommissionPct: number | null; brokerCommissionAmt: number | null;
    unit: { id: string; unitNumber: string; status: string } | null;
  }[];
  leases: {
    id: string; tenantName: string; tenantBrand: string | null; status: string; monthlyRent: number;
    leaseStart: string | null; rentStartDate: string | null; leaseEnd: string | null; terminationDate: string | null;
    rentDueDay: number | null; escalationPct: number | null; escalationFreq: number | null;
    securityDeposit: number | null; tiAllowance: number | null;
    broker: { id: string; name: string } | null; campaign: { id: string; name: string } | null;
    unit: { id: string; unitNumber: string; status: string } | null;
  }[];
}

export function useCollections(params: { from?: string; to?: string; projectId?: string; buildingId?: string; kind?: string }) {
  const clean = Object.fromEntries(Object.entries(params).filter(([, v]) => v));
  return useQuery<CollectionsFeed>({
    queryKey: ['collections', clean],
    queryFn: () => api.get('/collections', { params: clean }).then((r) => r.data),
    // Moving the month window keeps the sheet on screen instead of flashing a spinner.
    placeholderData: (prev) => prev,
  });
}

export function useCollectionDeal(kind?: 'SALE' | 'LEASE', ids?: string[]) {
  const key = ids?.join(',') ?? '';
  return useQuery<CollectionDeal>({
    queryKey: ['collections', 'deal', kind, key],
    queryFn: () => api.get('/collections/deal', { params: { kind, ids: key } }).then((r) => r.data),
    enabled: !!kind && key.length > 0,
  });
}
