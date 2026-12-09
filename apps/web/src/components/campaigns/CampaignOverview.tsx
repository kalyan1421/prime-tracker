import { useMemo, useRef, useState } from 'react';
import { Button, Card, CardBody, CardHeader, Spinner, Switch, Tab, Tabs, Tooltip } from '@heroui/react';
import { useNavigate } from 'react-router-dom';
import { FiChevronRight, FiExternalLink } from 'react-icons/fi';
import { useAuthStore } from '../../store/authStore';
import { useCampaignDays, useCampaignFunnel, type FunnelGroupBy, type FunnelRow } from '../../hooks/useCampaignDays';
import { addDays, centralToday, fmtDayShort } from '../../utils/centralTime';
import { errMsg, fmt } from '../../utils/fmt';
import DateRangePicker, { defaultRange, type DateRange } from './DateRangePicker';

/**
 * Ads & Campaigns overview (PRD R1, 9 Dec 2026): each role opens on its own handful of
 * overall numbers, and every number leads one level down — project → building → unit,
 * or campaign → day — with the same date range.
 */

type View = 'founders' | 'agency' | 'sales' | 'finance';

const VIEW_LABEL: Record<View, string> = { founders: 'Founders', agency: 'Agency', sales: 'Sales', finance: 'Finance' };

const ROLE_VIEW: Record<string, View> = {
  SUPER_ADMIN: 'founders', FOUNDER: 'founders', EXECUTIVE: 'founders',
  MARKETING: 'agency', SALES: 'sales',
  FINANCE: 'finance', ACCOUNTING: 'finance', AR_AP: 'finance',
};

const VIEW_KEY = 'campaigns.overview.view';

function viewsFor(role: string | undefined, roles: string[] | undefined): View[] {
  const all = [role, ...(roles ?? [])].filter(Boolean) as string[];
  if (all.includes('SUPER_ADMIN')) return ['founders', 'agency', 'sales', 'finance'];
  const main = ROLE_VIEW[role ?? ''] ?? 'founders';
  const out: View[] = [main];
  for (const r of all) {
    const v = ROLE_VIEW[r];
    if (v && !out.includes(v)) out.push(v);
  }
  return out;
}

type Level =
  | { kind: 'project' }
  | { kind: 'campaign' }
  | { kind: 'building'; projectId: string; projectName: string }
  | { kind: 'unit'; projectId: string; projectName: string; buildingId: string; buildingName: string }
  | { kind: 'day'; campaignId: string; campaignName: string };

const money = (n: number | null | undefined) => (n == null ? '—' : fmt(n));
const count = (n: number | null | undefined) => (n == null ? '—' : n.toLocaleString('en-US'));
const times = (n: number | null | undefined) => (n == null ? '—' : `${n >= 10 ? n.toFixed(0) : n.toFixed(1)}×`);
const pct = (n: number | null | undefined) => (n == null ? '—' : `${(n * 100).toFixed(n < 0.1 ? 2 : 1)}%`);

/** "+9 on previous period", "down $40 on previous period"… */
function change(cur: number | null | undefined, prev: number | null | undefined, kind: 'money' | 'count'): string {
  if (prev == null || cur == null) return 'No earlier figure to compare';
  const d = cur - prev;
  if (Math.abs(d) < (kind === 'money' ? 0.5 : 1)) return 'Same as previous period';
  const v = kind === 'money' ? fmt(Math.abs(d)) : Math.abs(d).toLocaleString('en-US');
  return `${d > 0 ? '+' : '−'}${v} on previous period`;
}

/** Cost figures: lower is better, so say "down from" / "up from". */
function costChange(cur: number | null | undefined, prev: number | null | undefined): string {
  if (prev == null) return 'No earlier figure to compare';
  if (cur == null) return `Was ${fmt(prev)}`;
  if (Math.abs(cur - prev) < 0.5) return 'Same as previous period';
  return `${cur < prev ? 'Down' : 'Up'} from ${fmt(prev)}`;
}

function Tile({ label, value, sub, onPress, hint }: { label: string; value: string; sub: string; onPress: () => void; hint?: string }) {
  const body = (
    <button
      type="button"
      onClick={onPress}
      // A <button> centres its content vertically, so tiles whose label wraps pushed their
      // value lower than the tile beside them (design audit, 9 Dec 2026). Pin to the top.
      className="w-full h-full flex flex-col justify-start text-left bg-white px-4 py-3 hover:bg-gray-50 focus-visible:outline-2 focus-visible:outline-blue-500 focus-visible:-outline-offset-2"
    >
      <span className="block text-xs text-gray-500">{label}</span>
      <span className="block text-2xl sm:text-3xl font-semibold text-gray-900 tabular-nums mt-1 whitespace-nowrap">{value}</span>
      <span className="block text-xs text-gray-500 mt-1">{sub}</span>
    </button>
  );
  return hint ? <Tooltip content={hint} delay={400}><div className="h-full">{body}</div></Tooltip> : body;
}

export default function CampaignOverview({ onOpenCampaign }: { onOpenCampaign: (campaignId: string) => void }) {
  const user = useAuthStore((s) => s.user);
  const navigate = useNavigate();
  const views = useMemo(() => viewsFor(user?.role, user?.roles), [user?.role, user?.roles]);
  const [view, setViewState] = useState<View>(() => {
    const saved = localStorage.getItem(VIEW_KEY) as View | null;
    return saved && views.includes(saved) ? saved : views[0];
  });
  const setView = (v: View) => {
    setViewState(v);
    localStorage.setItem(VIEW_KEY, v);
    setLevel({ kind: v === 'agency' || v === 'sales' ? 'campaign' : 'project' });
  };
  const [range, setRange] = useState<DateRange>(defaultRange);
  const [level, setLevel] = useState<Level>({ kind: view === 'agency' || view === 'sales' ? 'campaign' : 'project' });
  const tableRef = useRef<HTMLDivElement>(null);

  const totalsQ = useCampaignFunnel({ from: range.from, to: range.to, groupBy: 'total', compare: true });
  const byCampaignQ = useCampaignFunnel({ from: range.from, to: range.to, groupBy: 'campaign' }, view === 'agency');
  const today = centralToday();
  const yesterday = addDays(today, -1);
  const sheetQ = useCampaignDays(addDays(today, -7), yesterday, view === 'agency');

  const t = totalsQ.data?.totals;
  const p = totalsQ.data?.previous;

  const goTable = (l?: Level) => {
    if (l) setLevel(l);
    tableRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  // Agency figures from the daily sheet: yesterday's coverage and the last 7 days' gaps.
  const agency = useMemo(() => {
    const rows = sheetQ.data?.rows ?? [];
    let expectedY = 0, enteredY = 0, missing7 = 0;
    for (const r of rows) {
      if (r.expected[yesterday]) { expectedY++; if (r.days[yesterday]) enteredY++; }
      for (const d of sheetQ.data?.dates ?? []) if (r.expected[d] && !r.days[d]) missing7++;
    }
    const gap = (byCampaignQ.data?.rows ?? []).reduce((s, r) => s + Math.max(0, r.platformLeads - r.leads), 0);
    return { expectedY, enteredY, missing7, gap };
  }, [sheetQ.data, byCampaignQ.data, yesterday]);

  const tiles: { label: string; value: string; sub: string; onPress: () => void; hint?: string }[] = !t ? [] : (() => {
    const wonHint = 'Leads from this period whose status is now Won';
    switch (view) {
      case 'agency':
        return [
          {
            label: `Updated for ${fmtDayShort(yesterday)}`,
            value: sheetQ.data ? `${agency.enteredY} of ${agency.expectedY}` : '…',
            sub: agency.expectedY === agency.enteredY ? 'Every running campaign is in' : 'Campaigns with yesterday entered',
            onPress: () => navigate(`/campaigns/daily?date=${yesterday}`),
          },
          {
            label: 'Days missing (last 7)',
            value: sheetQ.data ? count(agency.missing7) : '…',
            sub: 'Campaign-days with no numbers yet',
            onPress: () => navigate(`/campaigns/daily?date=${yesterday}&view=week`),
          },
          { label: 'Spend', value: money(t.spend), sub: change(t.spend, p?.spend, 'money'), onPress: () => goTable({ kind: 'campaign' }) },
          {
            label: 'Platform leads not in tracker',
            value: byCampaignQ.data ? count(agency.gap) : '…',
            sub: `${count(t.platformLeads)} reported by Meta/Google, ${count(t.leads)} in the tracker`,
            hint: 'Per campaign: leads the ad platform reported minus leads entered in the tracker',
            onPress: () => goTable({ kind: 'campaign' }),
          },
          { label: 'Cost per lead', value: money(t.cpl), sub: costChange(t.cpl, p?.cpl), onPress: () => goTable({ kind: 'campaign' }) },
          { label: 'Click-through rate', value: pct(t.ctr), sub: `${count(t.clicks)} clicks from ${count(t.impressions)} views`, onPress: () => goTable({ kind: 'campaign' }) },
        ];
      case 'sales':
        return [
          { label: 'New campaign leads', value: count(t.leads), sub: change(t.leads, p?.leads, 'count'), onPress: () => goTable({ kind: 'campaign' }) },
          { label: 'Won leads', value: count(t.won), sub: change(t.won, p?.won, 'count'), hint: wonHint, onPress: () => goTable({ kind: 'campaign' }) },
          { label: 'Site visits', value: count(t.visits), sub: change(t.visits, p?.visits, 'count'), onPress: () => goTable({ kind: 'campaign' }) },
          { label: 'Deals', value: count(t.deals), sub: `${t.sales} sales, ${t.leases} leases`, onPress: () => goTable({ kind: 'campaign' }) },
        ];
      case 'finance':
        return [
          { label: 'Spend', value: money(t.spend), sub: change(t.spend, p?.spend, 'money'), onPress: () => goTable({ kind: 'project' }) },
          { label: 'Revenue credited', value: money(t.revenue), sub: 'Closed sales + first-year rent', onPress: () => goTable({ kind: 'project' }) },
          { label: 'Return on spend', value: times(t.roi), sub: p?.roi != null ? `Was ${times(p.roi)}` : 'Revenue ÷ spend', onPress: () => goTable({ kind: 'project' }) },
          { label: 'Cost per lead', value: money(t.cpl), sub: costChange(t.cpl, p?.cpl), onPress: () => goTable({ kind: 'project' }) },
          { label: 'Cost per deal', value: money(t.cpd), sub: costChange(t.cpd, p?.cpd), onPress: () => goTable({ kind: 'project' }) },
          { label: 'Deals', value: count(t.deals), sub: `${t.sales} sales, ${t.leases} leases`, onPress: () => goTable({ kind: 'project' }) },
        ];
      default:
        return [
          { label: 'Spend', value: money(t.spend), sub: change(t.spend, p?.spend, 'money'), onPress: () => goTable({ kind: 'project' }) },
          { label: 'Leads', value: count(t.leads), sub: change(t.leads, p?.leads, 'count'), onPress: () => goTable({ kind: 'project' }) },
          { label: 'Won leads', value: count(t.won), sub: change(t.won, p?.won, 'count'), hint: wonHint, onPress: () => goTable({ kind: 'project' }) },
          { label: 'Site visits', value: count(t.visits), sub: change(t.visits, p?.visits, 'count'), onPress: () => goTable({ kind: 'project' }) },
          { label: 'Cost per won lead', value: money(t.cpw), sub: costChange(t.cpw, p?.cpw), onPress: () => goTable({ kind: 'campaign' }) },
          { label: 'Return on spend', value: times(t.roi), sub: 'Closed sales + first-year rent', onPress: () => goTable({ kind: 'project' }) },
        ];
    }
  })();

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <DateRangePicker value={range} onChange={setRange} />
        {views.length > 1 && (
          <Tabs
            size="sm"
            aria-label="Overview for"
            selectedKey={view}
            onSelectionChange={(k) => setView(k as View)}
          >
            {views.map((v) => <Tab key={v} title={VIEW_LABEL[v]} />)}
          </Tabs>
        )}
      </div>

      {totalsQ.isLoading ? (
        <div className="py-12 flex justify-center"><Spinner /></div>
      ) : totalsQ.isError ? (
        <p className="text-sm text-rose-700">{errMsg(totalsQ.error, 'Could not load the overview')}</p>
      ) : (
        <div className={`grid gap-px bg-gray-200 border border-gray-200 rounded-xl overflow-hidden grid-cols-2 ${tiles.length > 4 ? 'lg:grid-cols-6 md:grid-cols-3' : 'md:grid-cols-4'}`}>
          {tiles.map((tile) => <Tile key={tile.label} {...tile} />)}
        </div>
      )}

      <div ref={tableRef} className="scroll-mt-4">
        <DrillTable range={range} level={level} setLevel={setLevel} onOpenCampaign={onOpenCampaign} />
      </div>
    </div>
  );
}

function DrillTable({ range, level, setLevel, onOpenCampaign }: {
  range: DateRange;
  level: Level;
  setLevel: (l: Level) => void;
  onOpenCampaign: (campaignId: string) => void;
}) {
  const [showAll, setShowAll] = useState(false);
  const groupBy: FunnelGroupBy = level.kind;
  const q = useCampaignFunnel({
    from: range.from,
    to: range.to,
    groupBy,
    projectId: level.kind === 'building' ? level.projectId : undefined,
    buildingId: level.kind === 'unit' ? level.buildingId : undefined,
    campaignId: level.kind === 'day' ? level.campaignId : undefined,
  });

  const rows = q.data?.rows ?? [];
  const isEmpty = (r: FunnelRow) => !r.spend && !r.leads && !r.won && !r.visits && !r.deals && !r.impressions && !r.platformLeads;
  const shown = showAll || level.kind === 'day' ? rows : rows.filter((r) => !isEmpty(r));
  const hiddenCount = rows.length - shown.length;
  const spendShown = q.data?.spendAllocated !== false;
  const root: Level = level.kind === 'day' || level.kind === 'campaign' ? { kind: 'campaign' } : { kind: 'project' };

  // Not "Overview": that is already the tab's name (design audit, 9 Dec 2026).
  const crumbs: { label: string; to?: Level }[] = [{ label: root.kind === 'campaign' ? 'All campaigns' : 'All projects', to: root }];
  if (level.kind === 'building' || level.kind === 'unit') {
    crumbs.push({ label: level.projectName, to: { kind: 'building', projectId: level.projectId, projectName: level.projectName } });
  }
  if (level.kind === 'unit') crumbs.push({ label: level.buildingName });
  if (level.kind === 'day') crumbs.push({ label: level.campaignName });
  crumbs[crumbs.length - 1] = { label: crumbs[crumbs.length - 1].label };

  const drill = (r: FunnelRow): Level | null => {
    switch (level.kind) {
      case 'project': return r.key === 'unallocated' ? null : { kind: 'building', projectId: r.key, projectName: r.label };
      case 'building': return r.key === 'none' ? null : { kind: 'unit', projectId: level.projectId, projectName: level.projectName, buildingId: r.key, buildingName: r.label };
      case 'campaign': return { kind: 'day', campaignId: r.key, campaignName: r.label };
      default: return null;
    }
  };

  const label = (r: FunnelRow) => (level.kind === 'day' ? fmtDayShort(r.label) : r.label);

  return (
    <Card shadow="sm">
      <CardHeader className="flex flex-wrap items-center justify-between gap-2 pb-2">
        <nav aria-label="Breadcrumb" className="flex flex-wrap items-center gap-1 text-sm">
          {crumbs.map((c, i) => (
            <span key={i} className="flex items-center gap-1">
              {i > 0 && <FiChevronRight aria-hidden className="text-gray-400" />}
              {c.to ? (
                <button type="button" className="text-blue-700 hover:underline" onClick={() => setLevel(c.to!)}>{c.label}</button>
              ) : (
                <span className="font-semibold text-gray-800">{c.label}</span>
              )}
            </span>
          ))}
          {level.kind === 'day' && (
            <span className="ml-1 text-gray-500">· by day</span>
          )}
        </nav>
        <div className="flex items-center gap-3">
          {(level.kind === 'project' || level.kind === 'campaign') && (
            <Tabs size="sm" aria-label="Group by" selectedKey={level.kind} onSelectionChange={(k) => setLevel({ kind: k as 'project' | 'campaign' })}>
              <Tab key="project" title="By project" />
              <Tab key="campaign" title="By campaign" />
            </Tabs>
          )}
          {level.kind === 'day' && (
            <Button size="sm" variant="flat" endContent={<FiExternalLink />} onPress={() => onOpenCampaign(level.campaignId)}>
              Open campaign
            </Button>
          )}
        </div>
      </CardHeader>
      <CardBody className="pt-0">
        {q.isLoading ? (
          <div className="py-10 flex justify-center"><Spinner size="sm" /></div>
        ) : q.isError ? (
          <p className="text-sm text-rose-700">{errMsg(q.error, 'Could not load this breakdown')}</p>
        ) : shown.length === 0 ? (
          <p className="text-sm text-gray-500 py-6 text-center">Nothing recorded in this period.</p>
        ) : (
          <div className="overflow-x-auto -mx-3 px-3">
            <table className="w-full text-sm min-w-[760px]">
              <thead>
                <tr className="text-xs text-gray-500 border-b border-gray-100">
                  <th className="text-left py-2 pr-3 font-medium sticky left-0 bg-white">{level.kind === 'day' ? 'Day' : level.kind === 'campaign' ? 'Campaign' : level.kind === 'project' ? 'Project' : level.kind === 'building' ? 'Building' : 'Unit'}</th>
                  <th className="text-right py-2 pr-3 font-medium">Spend</th>
                  <th className="text-right py-2 pr-3 font-medium">Leads</th>
                  <th className="text-right py-2 pr-3 font-medium">Won</th>
                  <th className="text-right py-2 pr-3 font-medium">Visits</th>
                  <th className="text-right py-2 pr-3 font-medium">Deals</th>
                  <th className="text-right py-2 pr-3 font-medium">Cost/lead</th>
                  <th className="text-right py-2 pr-3 font-medium">Cost/won</th>
                  <th className="text-right py-2 pr-3 font-medium">Cost/visit</th>
                  <th className="text-right py-2 pr-3 font-medium">Cost/deal</th>
                  <th className="text-right py-2 font-medium">Return</th>
                </tr>
              </thead>
              <tbody>
                {shown.map((r) => {
                  const next = drill(r);
                  return (
                    <tr
                      key={r.key}
                      className={`border-b border-gray-50 ${next ? 'hover:bg-gray-50 cursor-pointer' : ''}`}
                      onClick={next ? () => setLevel(next) : undefined}
                    >
                      <td className="py-2 pr-3 sticky left-0 bg-white">
                        {next ? (
                          <button
                            type="button"
                            className="text-left font-medium text-gray-900 hover:text-blue-700 hover:underline focus-visible:outline-2 focus-visible:outline-blue-500 rounded inline-flex items-center gap-1"
                            onClick={(e) => { e.stopPropagation(); setLevel(next); }}
                          >
                            {label(r)} <FiChevronRight aria-hidden className="text-gray-400" />
                          </button>
                        ) : (
                          <span className="font-medium text-gray-800">{label(r)}</span>
                        )}
                        {r.sublabel && <span className="block text-[11px] text-gray-500">{r.sublabel.replace(/_/g, ' ')}</span>}
                      </td>
                      <td className="py-2 pr-3 text-right tabular-nums">
                        {!spendShown ? '—' : level.kind === 'day' && r.entries === 0
                          ? <span className="text-xs text-gray-500">Not entered</span>
                          : money(r.spend)}
                      </td>
                      <td className="py-2 pr-3 text-right tabular-nums">{count(r.leads)}</td>
                      <td className="py-2 pr-3 text-right tabular-nums">{count(r.won)}</td>
                      <td className="py-2 pr-3 text-right tabular-nums">{count(r.visits)}</td>
                      <td className="py-2 pr-3 text-right tabular-nums">{count(r.deals)}</td>
                      <td className="py-2 pr-3 text-right tabular-nums text-gray-600">{spendShown ? money(r.cpl) : '—'}</td>
                      <td className="py-2 pr-3 text-right tabular-nums text-gray-600">{spendShown ? money(r.cpw) : '—'}</td>
                      <td className="py-2 pr-3 text-right tabular-nums text-gray-600">{spendShown ? money(r.cpv) : '—'}</td>
                      <td className="py-2 pr-3 text-right tabular-nums text-gray-600">{spendShown ? money(r.cpd) : '—'}</td>
                      <td className="py-2 text-right tabular-nums font-medium">{spendShown ? times(r.roi) : '—'}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
        <div className="flex flex-wrap items-center justify-between gap-2 mt-2">
          <p className="text-xs text-gray-500">
            {!spendShown
              ? 'Spend is split by building and unit in phase 2, so it shows here as —.'
              : level.kind === 'project'
                ? 'A campaign linked to several projects has its spend split evenly between them.'
                : level.kind === 'campaign'
                  ? 'A lead tagged with two campaigns counts under both; deals count under the one campaign they name.'
                  : ''}
          </p>
          {level.kind !== 'day' && (hiddenCount > 0 || showAll) && (
            <Switch size="sm" isSelected={showAll} onValueChange={setShowAll}>
              Show rows with nothing recorded{hiddenCount > 0 ? ` (${hiddenCount})` : ''}
            </Switch>
          )}
        </div>
      </CardBody>
    </Card>
  );
}
