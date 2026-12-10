import { Chip, Spinner } from '@heroui/react';
import { Bar, CartesianGrid, ComposedChart, Line, ResponsiveContainer, Scatter, Tooltip, XAxis, YAxis } from 'recharts';
import { useCampaignDaily, type CampaignDailyRow } from '../../hooks/useCampaignDays';
import { fmtDayMonth, fmtDayShort } from '../../utils/centralTime';
import { errMsg, fmt, fmtAxisMoney } from '../../utils/fmt';

/** A campaign's last 30 days (PRD R3): spend bars, tracker leads as a line, notes marked. */

const money2 = (n: number | null) => (n == null ? '—' : n.toLocaleString('en-US', { style: 'currency', currency: 'USD', minimumFractionDigits: 2, maximumFractionDigits: 2 }));
const count = (n: number | null) => (n == null ? '—' : n.toLocaleString('en-US'));
const pct = (n: number | null) => (n == null ? '—' : `${(n * 100).toFixed(n < 0.1 ? 2 : 1)}%`);

function Stat({ label, value, tone }: { label: string; value: string; tone?: 'warn' }) {
  return (
    <div className={`rounded-lg px-3 py-2 ${tone === 'warn' ? 'bg-amber-50' : 'bg-gray-50'}`}>
      <p className="text-[11px] uppercase tracking-wide text-gray-500">{label}</p>
      <p className={`text-base font-semibold tabular-nums ${tone === 'warn' ? 'text-amber-800' : 'text-gray-900'}`}>{value}</p>
    </div>
  );
}

type Point = CampaignDailyRow & { label: string; noteMark: number | null };

function DayTooltip({ active, payload }: { active?: boolean; payload?: { payload: Point }[] }) {
  if (!active || !payload?.length) return null;
  const d = payload[0].payload;
  return (
    <div className="rounded-md border border-gray-200 bg-white px-3 py-2 text-xs shadow-sm max-w-[16rem]">
      <p className="font-semibold text-gray-800">{fmtDayShort(d.date)}</p>
      {d.entered ? (
        <>
          <p>Spend {money2(d.spend)}</p>
          <p>Tracker leads {d.trackerLeads}{d.platformLeads != null ? ` · platform ${d.platformLeads}` : ''}</p>
          {d.clicks != null && <p>Clicks {count(d.clicks)} · CTR {pct(d.ctr)}</p>}
        </>
      ) : (
        <p className={d.expected ? 'text-amber-700' : 'text-gray-500'}>{d.expected ? 'No numbers entered' : 'Not running'}{d.trackerLeads ? ` · ${d.trackerLeads} tracker leads` : ''}</p>
      )}
      {d.note && <p className="mt-1 text-gray-700 whitespace-pre-wrap break-words">Note: {d.note}</p>}
    </div>
  );
}

export default function CampaignDailyTab({ campaignId }: { campaignId: string }) {
  const q = useCampaignDaily(campaignId, 30);

  if (q.isLoading) return <div className="py-10 flex justify-center"><Spinner size="sm" /></div>;
  if (q.isError || !q.data) return <p className="text-sm text-rose-700">{errMsg(q.error, 'Could not load the daily numbers')}</p>;

  const { totals, missingDays } = q.data;
  // Start the chart and table at the campaign's first day: a campaign that began a week ago
  // showed three empty weeks first (design audit, 9 Dec 2026).
  const firstLive = q.data.rows.findIndex((r) => r.entered || r.expected || r.trackerLeads > 0);
  const rows = firstLive > 0 ? q.data.rows.slice(firstLive) : q.data.rows;
  const maxLeads = Math.max(1, ...rows.map((r) => r.trackerLeads));
  const points: Point[] = rows.map((r) => ({ ...r, label: fmtDayMonth(r.date), noteMark: r.note ? maxLeads : null }));
  const anyEntered = rows.some((r) => r.entered);

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
        <Stat label={firstLive > 0 ? 'Spend since start' : 'Spend (30 days)'} value={money2(totals.spend)} />
        <Stat label="Tracker leads" value={count(totals.trackerLeads)} />
        <Stat label="Cost per lead" value={totals.cpl == null ? '—' : fmt(totals.cpl)} />
        <Stat label="Click-through rate" value={pct(totals.ctr)} />
        <Stat label="Cost per click" value={money2(totals.cpc)} />
        <Stat label="Days missing" value={String(missingDays)} tone={missingDays > 0 ? 'warn' : undefined} />
      </div>

      {anyEntered ? (
        <div>
          <ResponsiveContainer width="100%" height={220}>
            <ComposedChart data={points} margin={{ top: 8, right: 4, bottom: 0, left: 0 }}>
              <CartesianGrid strokeDasharray="3 3" stroke="#f3f4f6" vertical={false} />
              <XAxis dataKey="label" tick={{ fontSize: 11 }} interval="preserveStartEnd" minTickGap={14} />
              <YAxis yAxisId="spend" tick={{ fontSize: 11 }} tickFormatter={fmtAxisMoney} width={48} />
              <YAxis yAxisId="leads" orientation="right" tick={{ fontSize: 11 }} allowDecimals={false} width={28} domain={[0, maxLeads]} />
              <Tooltip content={<DayTooltip />} />
              <Bar yAxisId="spend" dataKey="spend" name="Spend" fill="#3b82f6" radius={[3, 3, 0, 0]} maxBarSize={18} />
              <Line yAxisId="leads" dataKey="trackerLeads" name="Tracker leads" stroke="#e8590c" strokeWidth={2} dot={false} type="monotone" />
              <Scatter yAxisId="leads" dataKey="noteMark" name="Note" fill="#7c3aed" shape="diamond" />
            </ComposedChart>
          </ResponsiveContainer>
          <p className="text-[11px] text-gray-500 mt-1">
            Bars: spend · line: leads entered in the tracker · purple marks: days with a note. Gaps are days with no numbers.
          </p>
        </div>
      ) : (
        <p className="text-sm text-gray-500">No daily numbers entered in the last 30 days.</p>
      )}

      <div className="overflow-x-auto">
        <table className="w-full text-sm min-w-[560px]">
          <thead>
            <tr className="text-xs text-gray-500 border-b border-gray-100">
              <th className="text-left py-1.5 pr-3 font-medium">Day</th>
              <th className="text-right py-1.5 pr-3 font-medium">Spend</th>
              <th className="text-right py-1.5 pr-3 font-medium">Views</th>
              <th className="text-right py-1.5 pr-3 font-medium">Clicks</th>
              <th className="text-right py-1.5 pr-3 font-medium">CTR</th>
              <th className="text-right py-1.5 pr-3 font-medium">Platform leads</th>
              <th className="text-right py-1.5 pr-3 font-medium">Tracker leads</th>
              <th className="text-left py-1.5 font-medium">Note</th>
            </tr>
          </thead>
          <tbody>
            {[...rows].reverse().filter((r) => r.entered || r.expected || r.trackerLeads > 0).map((r) => (
              <tr key={r.date} className="border-b border-gray-50 align-top">
                <td className="py-1.5 pr-3 whitespace-nowrap">{fmtDayShort(r.date)}</td>
                <td className="py-1.5 pr-3 text-right tabular-nums">
                  {r.entered ? money2(r.spend) : r.expected
                    ? <Chip size="sm" variant="flat" color="warning" className="text-[11px]">Missing</Chip>
                    : <span className="text-gray-500">—</span>}
                </td>
                <td className="py-1.5 pr-3 text-right tabular-nums">{count(r.impressions)}</td>
                <td className="py-1.5 pr-3 text-right tabular-nums">{count(r.clicks)}</td>
                <td className="py-1.5 pr-3 text-right tabular-nums">{pct(r.ctr)}</td>
                <td className="py-1.5 pr-3 text-right tabular-nums">{count(r.platformLeads)}</td>
                <td className="py-1.5 pr-3 text-right tabular-nums">{r.trackerLeads}</td>
                <td className="py-1.5 text-gray-700 break-words max-w-[14rem]">{r.note ?? ''}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
