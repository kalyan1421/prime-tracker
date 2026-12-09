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
};

export type DaysSheetRow = {
  campaign: { id: string; name: string; channel: string; status: string; startDate: string | null; endDate: string | null };
  days: Record<string, DayValue | null>;
  expected: Record<string, boolean>;
  trackerLeads: Record<string, number>;
  previous: { spend: number; impressions: number | null; clicks: number | null; platformLeads: number | null } | null;
};

export type DaysSheet = { from: string; to: string; today: string; dates: string[]; rows: DaysSheetRow[] };

export type SaveDayRow = {
  campaignId: string;
  date: string;
  spend: number;
  impressions?: number | null;
  reach?: number | null;
  clicks?: number | null;
  platformLeads?: number | null;
  note?: string | null;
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
  revenue: number;
  cpl: number | null;
  cpw: number | null;
  cpv: number | null;
  cpd: number | null;
  roi: number | null;
  ctr: number | null;
  cpc: number | null;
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

function invalidateAfterDayChange(qc: ReturnType<typeof useQueryClient>) {
  for (const key of ['campaign-days', 'campaign-daily', 'campaign-funnel', 'campaigns', 'campaign']) {
    qc.invalidateQueries({ queryKey: [key] });
  }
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
