import { useEffect, useState } from 'react';
import { Input, addToast } from '@heroui/react';
import { useSetLeadQuality, type LeadQuality } from '../../hooks/useCampaignDays';
import { errMsg } from '../../utils/fmt';

/**
 * One click to say what a lead was worth (Ads phase 2, PRD R10), right in the campaign
 * panel. Spam and duplicates leave the campaign's lead count and cost per lead; the
 * good-fit share gives the quality rate and the cost per good lead.
 */

const OPTIONS: { value: LeadQuality; label: string; on: string }[] = [
  { value: 'GOOD_FIT', label: 'Good fit', on: 'bg-emerald-600 text-white border-emerald-600' },
  { value: 'NOT_A_FIT', label: 'Not a fit', on: 'bg-gray-700 text-white border-gray-700' },
  { value: 'SPAM', label: 'Spam', on: 'bg-rose-600 text-white border-rose-600' },
  { value: 'DUPLICATE', label: 'Duplicate', on: 'bg-amber-600 text-white border-amber-600' },
];

export const QUALITY_LABEL: Record<LeadQuality, string> = {
  GOOD_FIT: 'Good fit', NOT_A_FIT: 'Not a fit', SPAM: 'Spam', DUPLICATE: 'Duplicate',
};

export default function LeadQualityBar({ leadId, quality, reason, canEdit, leadName }: {
  leadId: string;
  quality: LeadQuality | null;
  reason: string | null;
  canEdit: boolean;
  leadName: string;
}) {
  const set = useSetLeadQuality();
  const [text, setText] = useState(reason ?? '');
  useEffect(() => { setText(reason ?? ''); }, [reason]);

  if (!canEdit) {
    return quality ? (
      <p className="text-xs text-gray-600">
        {QUALITY_LABEL[quality]}{reason ? `: ${reason}` : ''}
      </p>
    ) : null;
  }

  const pick = async (q: LeadQuality) => {
    const next = quality === q ? null : q;
    try {
      await set.mutateAsync({ leadId, quality: next, reason: next ? (text.trim() || null) : null });
    } catch (err) {
      addToast({ title: errMsg(err, 'Could not save'), color: 'danger' });
    }
  };

  const saveReason = async () => {
    if (!quality || (text.trim() || null) === (reason ?? null)) return;
    try {
      await set.mutateAsync({ leadId, quality, reason: text.trim() || null });
    } catch (err) {
      addToast({ title: errMsg(err, 'Could not save the reason'), color: 'danger' });
    }
  };

  return (
    <div className="space-y-1.5">
      <div className="flex flex-wrap gap-1.5" role="group" aria-label={`How good a lead is ${leadName}?`}>
        {OPTIONS.map((o) => {
          const on = quality === o.value;
          return (
            <button
              key={o.value}
              type="button"
              aria-pressed={on}
              disabled={set.isPending}
              onClick={() => pick(o.value)}
              className={`min-h-8 px-2.5 rounded-full border text-xs font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-blue-500 disabled:opacity-60 ${
                on ? o.on : 'bg-white text-gray-700 border-gray-300 hover:bg-gray-50'}`}
            >
              {o.label}
            </button>
          );
        })}
      </div>
      {quality && (
        <Input
          size="sm"
          aria-label={`Reason for ${leadName}`}
          placeholder="Reason (optional)"
          value={text}
          onValueChange={setText}
          onBlur={saveReason}
          onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); }}
          maxLength={300}
          className="max-w-md"
        />
      )}
    </div>
  );
}
