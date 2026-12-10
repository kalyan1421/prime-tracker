import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import api from '../lib/api';
import { useAuthStore } from '../store/authStore';

// ---- Ads & Campaigns phase 1: daily numbers and the funnel ----

export type DayValue = {
  id: string;
  spend: number;
  impressions: number | null;
  reach: number | null;
  clicks: number | null;
  platformLeads: number | null;
  note: string | null;
  source: string;
  enteredBy: { id: string; name: string };
  updatedAt: string;
  /** The day's spend put on one place instead of the split (R9). */
  pin: (DayPin & { label: string }) | null;
};

export type PlaceKind = 'project' | 'building' | 'unit';
export type DayPin = { kind: PlaceKind; id: string };

export type DaysSheetRow = {
  campaign: { id: string; name: string; channel: string; channelOther?: string | null; status: string; startDate: string | null; endDate: string | null };
  days: Record<string, DayValue | null>;
  expected: Record<string, boolean>;
  trackerLeads: Record<string, number>;
  previous: { spend: number; impressions: number | null; clicks: number | null; platformLeads: number | null } | null;
  /** The places the campaign's split (in force on the last day shown) shares spend across. */
  targets?: (DayPin & { label: string })[];
};

export type DaysSheet = { from: string; to: string; today: string; dates: string[]; rows: DaysSheetRow[] };

export type SaveDayRow = {
  campaignId: string;
  date: string;
  /** Left out: the stored figure stays. A new day needs it. */
  spend?: number;
  impressions?: number | null;
  reach?: number | null;
  clicks?: number | null;
  platformLeads?: number | null;
  note?: string | null;
  pin?: DayPin | null;
};

export type CampaignDailyRow = {
  date: string;
  entered: boolean;
  expected: boolean;
  spend: number | null;
  impressions: number | null;
  clicks: number | null;
  platformLeads: number | null;
  trackerLeads: number;
  note: string | null;
  ctr: number | null;
  cpc: number | null;
  cpl: number | null;
};

export type CampaignDaily = {
  campaignId: string;
  from: string;
  to: string;
  rows: CampaignDailyRow[];
  totals: { spend: number; impressions: number; clicks: number; platformLeads: number; trackerLeads: number; ctr: number | null; cpc: number | null; cpl: number | null };
  missingDays: number;
};

export type FunnelRow = {
  key: string;
  label: string;
  sublabel: string | null;
  spend: number | null;
  /** Spend records behind the row; 0 = nothing entered (not the same as $0 entered). */
  entries: number;
  impressions: number;
  clicks: number;
  platformLeads: number;
  leads: number;
  won: number;
  visits: number;
  deals: number;
  sales: number;
  leases: number;
  /** null when it would show deal values from a project the viewer isn't on. */
  revenue: number | null;
  revenueHidden?: boolean;
  cpl: number | null;
  cpw: number | null;
  cpv: number | null;
  cpd: number | null;
  roi: number | null;
  ctr: number | null;
  cpc: number | null;
  /** Leads that name this campaign but whose main campaign is another (R15). Never added. */
  assisted?: number;
  /** Spam and duplicates: out of leads and cost per lead (R10). */
  junk?: number;
  reviewed?: number;
  good?: number;
  cpgl?: number | null;
  qualityRate?: number | null;
};

export type FunnelGroupBy = 'total' | 'campaign' | 'project' | 'building' | 'unit' | 'day';

export type FunnelParams = {
  from: string;
  to: string;
  groupBy?: FunnelGroupBy;
  campaignId?: string;
  projectId?: string;
  buildingId?: string;
  compare?: boolean;
};

export type FunnelResponse = {
  from: string;
  to: string;
  groupBy: FunnelGroupBy;
  spendAllocated: boolean;
  totals: FunnelRow;
  previous?: FunnelRow;
  rows: FunnelRow[];
};

function useCanView() {
  return useAuthStore((s) => s.hasPermission)('campaign:view');
}

/** The daily sheet: one row per listed campaign, one cell per day. */
export function useCampaignDays(from: string, to: string, enabled = true) {
  const can = useCanView();
  return useQuery({
    queryKey: ['campaign-days', from, to],
    queryFn: () => api.get('/campaigns/days', { params: { from, to } }).then((r) => r.data as DaysSheet),
    enabled: can && enabled && !!from && !!to,
  });
}

/**
 * Returned from onSuccess, so mutateAsync resolves only once the new figures are in and a
 * page clearing its drafts doesn't flash the old ones. Budgets pace on the same spend.
 */
function invalidateAfterDayChange(qc: ReturnType<typeof useQueryClient>) {
  return Promise.all(
    ['campaign-days', 'campaign-daily', 'campaign-funnel', 'campaign-budgets', 'campaigns', 'campaign']
      .map((key) => qc.invalidateQueries({ queryKey: [key] })),
  );
}

export function useSaveCampaignDays() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (rows: SaveDayRow[]) =>
      api.put('/campaigns/days', { rows }).then((r) => r.data as { created: number; updated: number; unchanged: number }),
    onSuccess: () => invalidateAfterDayChange(qc),
  });
}

export function useDeleteCampaignDay() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ campaignId, date }: { campaignId: string; date: string }) =>
      api.delete(`/campaigns/${campaignId}/days/${date}`).then((r) => r.data),
    onSuccess: () => invalidateAfterDayChange(qc),
  });
}

/** One campaign's last N days, for the Daily tab of the campaign panel. */
export function useCampaignDaily(campaignId: string | null | undefined, days = 30) {
  const can = useCanView();
  return useQuery({
    queryKey: ['campaign-daily', campaignId, days],
    queryFn: () => api.get(`/campaigns/${campaignId}/daily`, { params: { days } }).then((r) => r.data as CampaignDaily),
    enabled: can && !!campaignId,
  });
}

/** Spend → leads → won → visits → deals, totalled or grouped. */
export function useCampaignFunnel(params: FunnelParams, enabled = true) {
  const can = useCanView();
  return useQuery({
    queryKey: ['campaign-funnel', params],
    queryFn: () =>
      api.get('/campaigns/funnel', {
        params: { ...params, compare: params.compare ? 'true' : undefined },
      }).then((r) => r.data as FunnelResponse),
    enabled: can && enabled && !!params.from && !!params.to,
  });
}

// ---- Ads & Campaigns phase 2: budgets, caps, splits, monthly stats, lead quality ----

export type PaceStatus = 'not_started' | 'on_track' | 'over' | 'under' | 'used';

export type Pacing = {
  amount: number;
  spent: number;
  used: number;
  pace: number | null;
  status: PaceStatus;
  dailyNeeded: number | null;
  daysGone: number;
  daysInMonth: number;
};

export type BudgetScope = 'PORTFOLIO' | 'PROJECT' | 'BUILDING' | 'UNIT' | 'CAMPAIGN';

export type BudgetLine = {
  scope: BudgetScope;
  scopeId: string;
  label: string;
  parentKey: string | null;
  key: string;
  meta: { channel?: string; channelOther?: string | null; status?: string; unitCount?: number } | null;
  monthly: (Pacing & { alert80At: string | null; alert100At: string | null }) | null;
  lifetime: { amount: number; spent: number; used: number; alert80At: string | null; alert100At: string | null } | null;
  spentMonth: number;
  spentAllTime: number;
  childrenMonthly: number | null;
};

export type BudgetSheet = { month: string; daysInMonth: number; daysGone: number; lines: BudgetLine[] };

export type BudgetSaveRow = { scope: BudgetScope; scopeId: string; monthly?: number | null; lifetime?: number | null };

export type CampaignBudgetStatus = {
  monthly: Pacing | null;
  lifetime: { amount: number; spent: number; used: number } | null;
};

export type Place = {
  id: string;
  name: string;
  buildings: { id: string; name: string; units: { id: string; label: string }[] }[];
};

export type SplitMethod = 'EVEN' | 'PERCENT' | 'FIXED';

export type SplitTarget = {
  id: string;
  kind: PlaceKind;
  placeId: string;
  label: string;
  pct: number | null;
  fixedMonthly: number | null;
};

export type SplitVersion = {
  id: string;
  effectiveFrom: string;
  method: SplitMethod;
  createdBy: string | null;
  createdAt: string;
  targets: SplitTarget[];
};

export type SplitList = {
  campaignId: string;
  suggestedStart: string | null;
  linkedProjects: { id: string; name: string }[];
  versions: SplitVersion[];
};

export type SaveSplit = {
  effectiveFrom: string;
  method: SplitMethod;
  targets: { projectId?: string | null; buildingId?: string | null; unitId?: string | null; pct?: number | null; fixedMonthly?: number | null }[];
};

export type CampaignMonthRow = {
  month: string;
  spend: number;
  views: number | null;
  inquiries: number | null;
  note: string | null;
  trackerLeads: number;
  costPerInquiry: number | null;
  costPerLead: number | null;
};

export type LeadQuality = 'GOOD_FIT' | 'NOT_A_FIT' | 'SPAM' | 'DUPLICATE';

function invalidateSpendViews(qc: ReturnType<typeof useQueryClient>) {
  for (const key of ['campaign-budgets', 'campaign-splits', 'campaign-days', 'campaign-daily', 'campaign-funnel', 'campaign-months', 'campaigns', 'campaign']) {
    qc.invalidateQueries({ queryKey: [key] });
  }
}

/** Every place and campaign with its monthly budget, lifetime cap, spend and pacing. */
export function useCampaignBudgets(month: string) {
  const can = useCanView();
  return useQuery({
    queryKey: ['campaign-budgets', month],
    queryFn: () => api.get('/campaigns/budgets', { params: { month } }).then((r) => r.data as BudgetSheet),
    enabled: can && !!month,
  });
}

export function useSaveCampaignBudgets() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: { month: string; rows: BudgetSaveRow[] }) =>
      api.put('/campaigns/budgets', body).then((r) => r.data as { changed: number }),
    onSuccess: () => invalidateSpendViews(qc),
  });
}

/** Projects with their buildings and units, for the split and pin pickers. */
export function useCampaignPlaces(enabled = true) {
  const can = useCanView();
  return useQuery({
    queryKey: ['campaign-places'],
    queryFn: () => api.get('/campaigns/places').then((r) => r.data as Place[]),
    enabled: can && enabled,
    staleTime: 5 * 60_000,
  });
}

export function useCampaignSplits(campaignId: string | null | undefined) {
  const can = useCanView();
  return useQuery({
    queryKey: ['campaign-splits', campaignId],
    queryFn: () => api.get(`/campaigns/${campaignId}/splits`).then((r) => r.data as SplitList),
    enabled: can && !!campaignId,
  });
}

export function useSaveCampaignSplit() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ campaignId, body }: { campaignId: string; body: SaveSplit }) =>
      api.put(`/campaigns/${campaignId}/splits`, body).then((r) => r.data as { id: string; effectiveFrom: string; replaced: boolean; earlierSharingKeptFrom: string | null }),
    onSuccess: () => invalidateSpendViews(qc),
  });
}

export function useDeleteCampaignSplit() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ campaignId, effectiveFrom }: { campaignId: string; effectiveFrom: string }) =>
      api.delete(`/campaigns/${campaignId}/splits/${effectiveFrom}`).then((r) => r.data),
    onSuccess: () => invalidateSpendViews(qc),
  });
}

/** Monthly fee, listing views, inquiries and tracker leads for the last 12 months (R13). */
export function useCampaignMonths(campaignId: string | null | undefined, enabled = true) {
  const can = useCanView();
  return useQuery({
    queryKey: ['campaign-months', campaignId],
    queryFn: () => api.get(`/campaigns/${campaignId}/months`).then((r) => r.data as { monthlyFee: number | null; months: CampaignMonthRow[] }),
    enabled: can && enabled && !!campaignId,
  });
}

export function useSaveCampaignMonth() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ campaignId, month, body }: { campaignId: string; month: string; body: { views?: number | null; inquiries?: number | null; note?: string | null } }) =>
      api.put(`/campaigns/${campaignId}/months/${month}`, body).then((r) => r.data),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['campaign-months'] }),
  });
}

/** Good fit / not a fit / spam / duplicate, with a reason (R10). null clears it. */
export function useSetLeadQuality() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ leadId, quality, reason }: { leadId: string; quality: LeadQuality | null; reason?: string | null }) =>
      api.put(`/leads/${leadId}/quality`, { quality, reason }).then((r) => r.data),
    onSuccess: () => {
      for (const key of ['campaign', 'campaigns', 'campaign-funnel', 'leads', 'lead']) qc.invalidateQueries({ queryKey: [key] });
    },
  });
}

/** Pace status → chip text and colour, shared by the budget page, table and panel. */
export const PACE_LABEL: Record<PaceStatus, string> = {
  not_started: 'Not started',
  on_track: 'On track',
  over: 'Overpacing',
  under: 'Underpacing',
  used: 'Budget used',
};

export const PACE_COLOR: Record<PaceStatus, 'default' | 'success' | 'warning' | 'danger' | 'primary'> = {
  not_started: 'default',
  on_track: 'success',
  over: 'warning',
  under: 'primary',
  used: 'danger',
};

// ---- CSV import (phase 2, PRD R12) ----

export type ImportField = 'date' | 'campaignName' | 'campaignId' | 'spend' | 'impressions' | 'reach' | 'clicks' | 'platformLeads' | 'note';
export type ImportPreset = 'meta' | 'google' | 'template' | 'custom';
export type ImportMapping = Record<ImportField, string | null>;
export type ImportOptions = {
  preset?: ImportPreset | null;
  mapping?: Partial<ImportMapping> | null;
  /** File campaign key → tracker campaign id, or 'skip'. */
  campaignMatches?: Record<string, string> | null;
};
type DayNumbers = { spend: number; impressions: number | null; reach: number | null; clicks: number | null; platformLeads: number | null; note: string | null };

export type ImportPlanRow = {
  line: number;
  date: string;
  key: string;
  campaignId: string | null;
  action: 'create' | 'update' | 'unchanged' | 'skip';
  reason?: string;
  spend: number;
  values: DayNumbers;
  diffs?: Record<string, [number | string | null, number | string | null]>;
  overManual?: boolean;
};

export type ImportFileCampaign = {
  key: string;
  name: string;
  externalId: string | null;
  rows: number;
  spend: number;
  match: { id: string; name: string; by: 'id' | 'name' | 'chosen' } | null;
  problem?: string;
  skipped?: boolean;
  setsExternalId: boolean;
};

export type ImportPlan = {
  preset: ImportPreset;
  headers: string[];
  headerLine: number;
  mapping: ImportMapping;
  rememberedMapping: boolean;
  issues: { line: number; message: string }[];
  skippedLines: number;
  firstDay: string | null;
  lastDay: string | null;
  campaigns: ImportFileCampaign[];
  rows: ImportPlanRow[];
  totals: { create: number; update: number; unchanged: number; skip: number; overManual: number; fileSpend: number; spendChange: number };
  trackerCampaigns: { id: string; name: string; channel: string; channelOther?: string | null; externalId: string | null }[];
};

export type ImportResult = { batchId: string | null; created: number; updated: number; unchanged: number; skipped: number };

export type ImportBatch = {
  id: string;
  fileName: string;
  preset: ImportPreset | null;
  rowCount: number;
  created: number;
  updated: number;
  unchanged: number;
  skipped: number;
  createdAt: string;
  importedByName: string | null;
  undoneAt: string | null;
  undoneByName: string | null;
  firstDay: string | null;
  lastDay: string | null;
};

function importForm(file: File, options: ImportOptions) {
  const form = new FormData();
  form.append('file', file);
  form.append('options', JSON.stringify(options));
  return form;
}

/** Dry run: what importing this file would change. Writes nothing. */
export function usePreviewImport() {
  return useMutation({
    // Content-Type left unset so the browser adds the multipart boundary.
    mutationFn: ({ file, options }: { file: File; options: ImportOptions }) =>
      api.post('/campaigns/import/preview', importForm(file, options)).then((r) => r.data as ImportPlan),
  });
}

export function useCommitImport() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ file, options }: { file: File; options: ImportOptions }) =>
      api.post('/campaigns/import', importForm(file, options)).then((r) => r.data as ImportResult),
    onSuccess: () => {
      invalidateSpendViews(qc);
      qc.invalidateQueries({ queryKey: ['campaign-imports'] });
    },
  });
}

export function useImportBatches() {
  const can = useCanView();
  return useQuery({
    queryKey: ['campaign-imports'],
    queryFn: () => api.get('/campaigns/import/batches').then((r) => r.data as ImportBatch[]),
    enabled: can,
  });
}

export function useUndoImport() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (batchId: string) =>
      api.post(`/campaigns/import/batches/${batchId}/undo`).then((r) => r.data as { removed: number; restored: number; kept: number }),
    onSuccess: () => {
      invalidateSpendViews(qc);
      qc.invalidateQueries({ queryKey: ['campaign-imports'] });
    },
  });
}
