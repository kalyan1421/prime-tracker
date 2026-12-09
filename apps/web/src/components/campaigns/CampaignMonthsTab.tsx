import { useState } from 'react';
import { Input, Spinner, addToast } from '@heroui/react';
import { useAuthStore } from '../../store/authStore';
import { useCampaignMonths, useSaveCampaignMonth, type CampaignMonthRow } from '../../hooks/useCampaignDays';
import { centralToday } from '../../utils/centralTime';
import { errMsg, fmt } from '../../utils/fmt';

/**
 * Monthly tab of the campaign panel, for fixed-fee channels (Ads phase 2, PRD R13):
 * LoopNet and similar listings, events, broker fees. The fee is added to spend on the 1st
 * of each month; the listing's views and inquiries are typed in from its dashboard.
 */

const monthLabel = (m: string) =>
  new Date(`${m}-01T12:00:00Z`).toLocaleDateString('en-US', { month: 'short', year: 'numeric', timeZone: 'UTC' });

export default function CampaignMonthsTab({ campaignId }: { campaignId: string }) {
  const canEdit = useAuthStore((s) => s.hasPermission)('campaign:spend');
  const q = useCampaignMonths(campaignId);

  if (q.isLoading) return <div className="py-8 flex justify-center"><Spinner size="sm" /></div>;
  if (q.isError || !q.data) return <p className="text-sm text-rose-700">{errMsg(q.error, 'Could not load the months')}</p>;

  const { monthlyFee, months } = q.data;
  const total = months.reduce((s, m) => s + m.spend, 0);
  const inquiries = months.reduce((s, m) => s + (m.inquiries ?? 0), 0);

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
        <Box label="Monthly fee" value={monthlyFee != null ? fmt(monthlyFee) : 'None'} />
        <Box label={months.length >= 12 ? 'Spend, last 12 months' : 'Spend so far'} value={fmt(total)} />
        <Box label={months.length >= 12 ? 'Inquiries, last 12 months' : 'Inquiries so far'} value={String(inquiries)} />
      </div>
      <p className="text-xs text-gray-500">
        The fee is added to spend on the 1st of each month until the campaign ends.
        {canEdit ? ' Type each month\'s listing views and inquiries from the listing dashboard; they save when you leave the box.' : ''}
      </p>
      <div className="responsive-table-wrap">
        <table className="w-full text-sm">
          <thead>
            <tr className="text-xs text-gray-500 border-b border-gray-100">
              <th className="text-left py-1.5 pr-3 font-medium">Month</th>
              <th className="text-right py-1.5 pr-3 font-medium">Spend</th>
              <th className="text-right py-1.5 pr-3 font-medium">Views</th>
              <th className="text-right py-1.5 pr-3 font-medium">Inquiries</th>
              <th className="text-right py-1.5 pr-3 font-medium">Tracker leads</th>
              <th className="text-right py-1.5 font-medium">Cost per inquiry</th>
            </tr>
          </thead>
          <tbody>
            {months.map((m) => <MonthRow key={m.month} campaignId={campaignId} row={m} canEdit={canEdit} />)}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function MonthRow({ campaignId, row, canEdit }: { campaignId: string; row: CampaignMonthRow; canEdit: boolean }) {
  const save = useSaveCampaignMonth();
  const [views, setViews] = useState(row.views != null ? String(row.views) : '');
  const [inquiries, setInquiries] = useState(row.inquiries != null ? String(row.inquiries) : '');
  const future = row.month > centralToday().slice(0, 7);

  const commit = async (field: 'views' | 'inquiries', text: string) => {
    const current = row[field];
    const t = text.trim().replace(/,/g, '');
    const value = t === '' ? null : Number(t);
    if (value !== null && (!Number.isInteger(value) || value < 0)) {
      addToast({ title: `${field === 'views' ? 'Views' : 'Inquiries'} must be a whole number`, color: 'warning' });
      return;
    }
    if (value === current) return;
    try {
      await save.mutateAsync({ campaignId, month: row.month, body: { [field]: value } });
    } catch (err) {
      addToast({ title: errMsg(err, 'Could not save the month'), color: 'danger' });
    }
  };

  const cell = (field: 'views' | 'inquiries', value: string, set: (v: string) => void) => (canEdit && !future ? (
    <Input
      size="sm"
      aria-label={`${field === 'views' ? 'Listing views' : 'Inquiries'} in ${monthLabel(row.month)}`}
      inputMode="numeric"
      placeholder="—"
      className="w-24 ml-auto"
      classNames={{ input: 'text-right tabular-nums' }}
      value={value}
      onValueChange={set}
      onBlur={() => commit(field, value)}
    />
  ) : <span className="tabular-nums">{row[field] ?? <span className="text-gray-500">—</span>}</span>);

  return (
    <tr className="border-b border-gray-50">
      <td className="py-1.5 pr-3 whitespace-nowrap text-gray-800">{monthLabel(row.month)}</td>
      <td className="py-1.5 pr-3 text-right tabular-nums">{fmt(row.spend)}</td>
      <td className="py-1.5 pr-3 text-right">{cell('views', views, setViews)}</td>
      <td className="py-1.5 pr-3 text-right">{cell('inquiries', inquiries, setInquiries)}</td>
      <td className="py-1.5 pr-3 text-right tabular-nums">{row.trackerLeads}</td>
      <td className="py-1.5 text-right tabular-nums text-gray-700">{row.costPerInquiry != null ? fmt(row.costPerInquiry) : '—'}</td>
    </tr>
  );
}

function Box({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-lg bg-gray-50 px-3 py-2">
      <p className="text-[11px] uppercase tracking-wide text-gray-500">{label}</p>
      <p className="text-base font-semibold text-gray-900 tabular-nums">{value}</p>
    </div>
  );
}
