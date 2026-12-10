import { useMemo, useState } from 'react';
import { Button, Card, CardBody, CardHeader, Spinner, Tab, Tabs } from '@heroui/react';
import { Link } from 'react-router-dom';
import {
  Bar, BarChart, CartesianGrid, Cell, ComposedChart, LabelList, Legend, Line, ResponsiveContainer, Tooltip, XAxis, YAxis,
} from 'recharts';
import { useCampaignFunnel } from '../../hooks/useCampaignDays';
import { addDays, centralToday, fmtDayMonth, fmtMonth, startOfMonth, startOfWeek } from '../../utils/centralTime';
import { errMsg, fmt, fmtAxisMoney } from '../../utils/fmt';
import DateRangePicker, { defaultRange, type DateRange } from './DateRangePicker';

/**
 * The two Campaigns-tab charts (PRD R5). "Spend by campaign" used to list every campaign
 * at $0 on an empty axis with names running into each other; it now lists only campaigns
 * with spend in the period. "Spend over time" now reads the daily numbers too, by day,
 * week or month, with leads drawn over the bars.
 */

const CHANNEL_FILL: Record<string, string> = {
  META: '#3b82f6', GOOGLE_ADS: '#10b981', NEWSPAPER: '#f59e0b', BROKER: '#a855f7',
  EMAIL: '#06b6d4', SIGNAGE: '#ef4444', EVENT: '#84cc16', OTHER: '#94a3b8',
};

const NAME_CHARS = 24;

function NoSpend() {
  return (
    <div className="py-10 text-center">
      <p className="text-sm text-gray-500">No spend logged for this period.</p>
      <Button as={Link} to="/campaigns/daily" size="sm" variant="flat" color="primary" className="mt-3">
        Open daily update
      </Button>
    </div>
  );
}

/** One-line campaign name, cut with "…"; the full name shows on hover. */
function NameTick({ x, y, payload }: { x?: number; y?: number; payload?: { value: string } }) {
  const full = payload?.value ?? '';
  const short = full.length > NAME_CHARS ? `${full.slice(0, NAME_CHARS - 1)}…` : full;
  return (
    <g transform={`translate(${x ?? 0},${y ?? 0})`}>
      <title>{full}</title>
      <text x={-6} y={0} dy={4} textAnchor="end" fontSize={12} fill="#374151">{short}</text>
    </g>
  );
}

export default function CampaignCharts() {
  const [range, setRange] = useState<DateRange>(defaultRange);
  return (
    <div className="space-y-4">
      <SpendByCampaign range={range} setRange={setRange} />
      <SpendOverTime />
    </div>
  );
}

function SpendByCampaign({ range, setRange }: { range: DateRange; setRange: (r: DateRange) => void }) {
  const q = useCampaignFunnel({ from: range.from, to: range.to, groupBy: 'campaign' });
  const rows = useMemo(
    () => (q.data?.rows ?? [])
      .filter((r) => (r.spend ?? 0) > 0)
      .map((r) => ({ key: r.key, name: r.label, channel: r.sublabel ?? 'OTHER', spend: r.spend ?? 0 }))
      .sort((a, b) => b.spend - a.spend),
    [q.data],
  );

  return (
    <Card shadow="sm">
      {/* Title and period on one line: the outside label pushed the select above the title's
          baseline (design audit, 9 Dec 2026). */}
      <CardHeader className="pb-2 flex flex-wrap items-center justify-between gap-2">
        <p className="font-semibold text-sm text-gray-700">Spend by campaign</p>
        <DateRangePicker value={range} onChange={setRange} label="Period" hideLabel />
      </CardHeader>
      <CardBody className="pt-0">
        {q.isLoading ? (
          <div className="py-10 flex justify-center"><Spinner size="sm" /></div>
        ) : q.isError ? (
          <p className="text-sm text-rose-700">{errMsg(q.error, 'Could not load spend')}</p>
        ) : rows.length === 0 ? (
          <NoSpend />
        ) : (
          <ResponsiveContainer width="100%" height={Math.max(160, rows.length * 34 + 24)}>
            <BarChart data={rows} layout="vertical" margin={{ top: 4, right: 64, bottom: 0, left: 0 }}>
              <CartesianGrid strokeDasharray="3 3" stroke="#f3f4f6" horizontal={false} />
              <XAxis type="number" tick={{ fontSize: 11 }} tickFormatter={fmtAxisMoney} />
              <YAxis type="category" dataKey="name" width={170} tick={<NameTick />} interval={0} />
              <Tooltip formatter={(v: number) => fmt(v)} labelFormatter={(l: string) => l} />
              <Bar dataKey="spend" name="Spend" radius={[0, 4, 4, 0]} barSize={20}>
                {rows.map((r) => <Cell key={r.key} fill={CHANNEL_FILL[r.channel] || '#94a3b8'} />)}
                <LabelList dataKey="spend" position="right" formatter={(v: number) => fmt(v)} style={{ fontSize: 11, fill: '#374151' }} />
              </Bar>
            </BarChart>
          </ResponsiveContainer>
        )}
      </CardBody>
    </Card>
  );
}

type Grain = 'day' | 'week' | 'month';

function SpendOverTime() {
  const [grain, setGrain] = useState<Grain>('day');
  const today = centralToday();
  const from = grain === 'day' ? addDays(today, -29)
    : grain === 'week' ? startOfWeek(addDays(today, -7 * 11))
      : startOfMonth(addDays(startOfMonth(today), -150));
  const q = useCampaignFunnel({ from, to: today, groupBy: 'day' });

  const series = useMemo(() => {
    const buckets = new Map<string, { key: string; label: string; spend: number; leads: number }>();
    for (const r of q.data?.rows ?? []) {
      const key = grain === 'day' ? r.key : grain === 'week' ? startOfWeek(r.key) : r.key.slice(0, 7);
      const label = grain === 'day' ? fmtDayMonth(key) : grain === 'week' ? `W/c ${fmtDayMonth(key)}` : fmtMonth(key);
      const b = buckets.get(key) ?? { key, label, spend: 0, leads: 0 };
      b.spend += r.spend ?? 0;
      b.leads += r.leads;
      buckets.set(key, b);
    }
    return [...buckets.values()].sort((a, b) => a.key.localeCompare(b.key));
  }, [q.data, grain]);
  const totalSpend = series.reduce((s, b) => s + b.spend, 0);

  return (
    <Card shadow="sm">
      <CardHeader className="pb-2 flex flex-wrap items-center justify-between gap-2">
        <p className="font-semibold text-sm text-gray-700">Spend over time</p>
        <Tabs size="sm" aria-label="Spend over time by" selectedKey={grain} onSelectionChange={(k) => setGrain(k as Grain)}>
          <Tab key="day" title="Daily" />
          <Tab key="week" title="Weekly" />
          <Tab key="month" title="Monthly" />
        </Tabs>
      </CardHeader>
      <CardBody className="pt-0">
        {q.isLoading ? (
          <div className="py-10 flex justify-center"><Spinner size="sm" /></div>
        ) : q.isError ? (
          <p className="text-sm text-rose-700">{errMsg(q.error, 'Could not load spend')}</p>
        ) : totalSpend === 0 ? (
          <NoSpend />
        ) : (
          <ResponsiveContainer width="100%" height={260}>
            <ComposedChart data={series} margin={{ top: 8, right: 8, bottom: 0, left: 0 }}>
              <CartesianGrid strokeDasharray="3 3" stroke="#f3f4f6" vertical={false} />
              <XAxis dataKey="label" tick={{ fontSize: 11 }} interval="preserveStartEnd" minTickGap={16} />
              <YAxis yAxisId="spend" tick={{ fontSize: 11 }} tickFormatter={fmtAxisMoney} width={52} />
              <YAxis yAxisId="leads" orientation="right" tick={{ fontSize: 11 }} allowDecimals={false} width={32} />
              <Tooltip
                formatter={(v: number, name: string) => (name === 'Spend' ? fmt(v) : v.toLocaleString('en-US'))}
              />
              <Legend wrapperStyle={{ fontSize: 12 }} />
              <Bar yAxisId="spend" dataKey="spend" name="Spend" fill="#3b82f6" radius={[3, 3, 0, 0]} maxBarSize={28} />
              {/* A dot on every zero day read as noise; mark only days that had leads. */}
              <Line
                yAxisId="leads" dataKey="leads" name="Leads" type="monotone" stroke="#e8590c" strokeWidth={2}
                dot={(p: { cx?: number; cy?: number; value?: number; index?: number }) =>
                  p.value ? <circle key={p.index} cx={p.cx} cy={p.cy} r={3} fill="#e8590c" /> : <g key={p.index} />}
                activeDot={{ r: 4 }}
              />
            </ComposedChart>
          </ResponsiveContainer>
        )}
      </CardBody>
    </Card>
  );
}
