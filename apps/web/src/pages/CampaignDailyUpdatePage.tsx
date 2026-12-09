import { useEffect, useMemo, useState } from 'react';
import { Button, Card, CardBody, Chip, Input, Spinner, Tab, Tabs, Tooltip, addToast } from '@heroui/react';
import { Link, useSearchParams } from 'react-router-dom';
import { FiArrowLeft, FiChevronLeft, FiChevronRight, FiUploadCloud } from 'react-icons/fi';
import { useAuthStore } from '../store/authStore';
import {
  useCampaignDays, useSaveCampaignDays, type DayValue, type DaysSheetRow, type SaveDayRow, type PlaceKind,
} from '../hooks/useCampaignDays';
import { addDays, centralToday, daysBetween, fmtDayLong, fmtDayShort, isDay } from '../utils/centralTime';
import { errMsg } from '../utils/fmt';

/**
 * Daily update (PRD R2, 9 Dec 2026). Prime's agency enters yesterday's numbers from Meta
 * and Google Ads Manager each morning: one row per running campaign, one record per
 * campaign per day. The week view catches up several days at once.
 */

type Field = 'spend' | 'impressions' | 'clicks' | 'platformLeads' | 'note' | 'pin';
type Draft = Partial<Record<Field, string>>;
const COUNT_FIELDS: Field[] = ['impressions', 'clicks', 'platformLeads'];
const FIELD_LABEL: Record<Field, string> = {
  spend: 'Spend', impressions: 'Impressions', clicks: 'Clicks', platformLeads: 'Platform leads', note: 'Note', pin: 'Spend goes to',
};
/** Text fields compare as text; the rest as numbers. */
const isText = (f: Field) => f === 'note' || f === 'pin';

const cellKey = (campaignId: string, date: string) => `${campaignId}|${date}`;

function savedText(v: DayValue | null | undefined, f: Field): string {
  if (!v) return '';
  // A pin is held as "kind:id"; '' means the campaign's split.
  if (f === 'pin') return v.pin ? `${v.pin.kind}:${v.pin.id}` : '';
  const x = v[f];
  if (x == null) return '';
  // Always two decimals, as Ads Manager shows it: "45" read like a count (design audit).
  return f === 'spend' ? Number(x).toFixed(2) : String(x);
}

/** Read-only display: "$1,045.20", "5,820", "—". */
function shownText(raw: string, f: Field): string {
  if (raw === '') return '—';
  if (f === 'note') return raw;
  const n = Number(raw);
  if (!Number.isFinite(n)) return raw;
  return f === 'spend'
    ? `$${n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
    : n.toLocaleString('en-US');
}

function cleanNumber(s: string) {
  return s.replace(/[$,\s]/g, '');
}

/** An error message for one field, or null. */
function fieldError(f: Field, raw: string | undefined): string | null {
  if (raw == null || f === 'pin') return null;
  if (f === 'note') return raw.length > 500 ? 'Keep the note under 500 characters' : null;
  const s = cleanNumber(raw);
  if (s === '') return f === 'spend' ? 'Enter spend (0 if nothing ran)' : null;
  if (f === 'spend') return /^\d+(\.\d{1,2})?$/.test(s) ? null : 'A dollar amount, e.g. 42.10';
  return /^\d+$/.test(s) ? null : 'A whole number';
}

export default function CampaignDailyUpdatePage() {
  const [sp, setSp] = useSearchParams();
  const canEdit = useAuthStore((s) => s.hasPermission)('campaign:spend');
  const today = centralToday();
  const requested = sp.get('date');
  const date = isDay(requested) && requested <= today ? requested : addDays(today, -1);
  const view: 'day' | 'week' = sp.get('view') === 'week' ? 'week' : 'day';
  const from = view === 'week' ? addDays(date, -6) : date;

  const q = useCampaignDays(from, date);
  const save = useSaveCampaignDays();
  const [drafts, setDrafts] = useState<Record<string, Draft>>({});
  const [showErrors, setShowErrors] = useState(false);

  const rowsById = useMemo(() => new Map((q.data?.rows ?? []).map((r) => [r.campaign.id, r])), [q.data]);

  // Drafts that still differ from what is stored.
  const dirty = useMemo(() => {
    const out: [string, Draft][] = [];
    for (const [k, d] of Object.entries(drafts)) {
      const [cid, day] = k.split('|');
      const saved = rowsById.get(cid)?.days[day] ?? null;
      const changed = (Object.keys(d) as Field[]).some((f) => {
        const a = isText(f) ? (d[f] ?? '').trim() : cleanNumber(d[f] ?? '');
        const b = savedText(saved, f);
        return isText(f) ? a !== b : (a === '' ? b !== '' : Number(a) !== Number(b === '' ? NaN : b));
      });
      if (changed) out.push([k, d]);
    }
    return out;
  }, [drafts, rowsById]);

  useEffect(() => {
    if (dirty.length === 0) return;
    const warn = (e: BeforeUnloadEvent) => { e.preventDefault(); e.returnValue = ''; };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty.length]);

  const go = (next: { date?: string; view?: 'day' | 'week' }) => {
    if (dirty.length > 0 && !window.confirm('You have unsaved numbers. Discard them?')) return;
    setDrafts({});
    setShowErrors(false);
    const p = new URLSearchParams(sp);
    p.set('date', next.date ?? date);
    if ((next.view ?? view) === 'week') p.set('view', 'week'); else p.delete('view');
    setSp(p, { replace: true });
  };

  const setField = (campaignId: string, day: string, f: Field, v: string) =>
    setDrafts((all) => ({ ...all, [cellKey(campaignId, day)]: { ...all[cellKey(campaignId, day)], [f]: v } }));

  const nothingRan = (campaignId: string, day: string) =>
    setDrafts((all) => ({
      ...all,
      [cellKey(campaignId, day)]: { ...all[cellKey(campaignId, day)], spend: '0', impressions: '', clicks: '', platformLeads: '' },
    }));

  const value = (r: DaysSheetRow, day: string, f: Field) =>
    drafts[cellKey(r.campaign.id, day)]?.[f] ?? savedText(r.days[day], f);

  const errorFor = (r: DaysSheetRow, day: string, f: Field): string | null => {
    const d = drafts[cellKey(r.campaign.id, day)];
    if (!d) return null;
    // A new day needs a spend figure even if only the counts were typed.
    if (f === 'spend' && d.spend == null && !r.days[day]) return 'Enter spend (0 if nothing ran)';
    return fieldError(f, d[f]);
  };

  const handleSave = async () => {
    const rows: SaveDayRow[] = [];
    let invalid = false;
    for (const [k, d] of dirty) {
      const [cid, day] = k.split('|');
      const r = rowsById.get(cid);
      if (!r) continue;
      if ((['spend', ...COUNT_FIELDS, 'note'] as Field[]).some((f) => errorFor(r, day, f))) { invalid = true; continue; }
      const saved = r.days[day];
      const spend = d.spend != null ? Number(cleanNumber(d.spend)) : Number(saved?.spend ?? 0);
      const row: SaveDayRow = { campaignId: cid, date: day, spend };
      for (const f of COUNT_FIELDS) {
        if (d[f] != null) row[f as 'impressions' | 'clicks' | 'platformLeads'] = cleanNumber(d[f]!) === '' ? null : Number(cleanNumber(d[f]!));
      }
      if (d.note != null) row.note = d.note.trim() === '' ? null : d.note.trim();
      if (d.pin != null) {
        const [kind, id] = d.pin.split(':');
        row.pin = d.pin === '' ? null : { kind: kind as PlaceKind, id };
      }
      rows.push(row);
    }
    if (invalid) {
      setShowErrors(true);
      addToast({ title: 'Some numbers need fixing before saving', color: 'warning' });
      return;
    }
    if (rows.length === 0) return;
    try {
      const res = await save.mutateAsync(rows);
      const n = res.created + res.updated;
      addToast({ title: n === 1 ? 'Saved 1 day' : `Saved ${n} days`, color: 'success' });
      setDrafts({});
      setShowErrors(false);
    } catch (err) {
      addToast({ title: errMsg(err, 'Could not save the numbers'), color: 'danger' });
    }
  };

  const dates = daysBetween(from, date);

  return (
    <div className="p-4 sm:p-6 space-y-4 max-w-7xl mx-auto pb-24">
      <div className="flex items-start justify-between gap-3 flex-wrap">
        <div className="min-w-0">
          <Link to="/campaigns" className="text-sm text-blue-700 hover:underline inline-flex items-center gap-1">
            <FiArrowLeft aria-hidden /> Ads & Campaigns
          </Link>
          <h1 className="text-2xl font-semibold text-gray-800 mt-1">{canEdit ? 'Daily update' : 'Daily numbers'}</h1>
          <p className="text-sm text-gray-500 mt-1">
            Numbers from Meta and Google Ads Manager for one day. Days are US Central time.
          </p>
        </div>
        {canEdit && (
          <Button as={Link} to="/campaigns/import" size="sm" variant="flat" startContent={<FiUploadCloud aria-hidden />}>
            Import from CSV
          </Button>
        )}
      </div>

      <div className="flex flex-wrap items-end gap-3">
        <div>
          <span className="block text-xs text-gray-600 mb-1" aria-hidden>{view === 'week' ? 'Week ending' : 'Day'}</span>
          <div className="flex items-center gap-1">
            <Button isIconOnly size="sm" variant="flat" aria-label="Previous day" onPress={() => go({ date: addDays(date, -1) })}>
              <FiChevronLeft />
            </Button>
            <Input
              size="sm" type="date" aria-label={view === 'week' ? 'Week ending' : 'Day'} className="w-44"
              value={date} max={today}
              onValueChange={(v) => { if (isDay(v) && v <= today) go({ date: v }); }}
            />
            <Button isIconOnly size="sm" variant="flat" aria-label="Next day" isDisabled={date >= today} onPress={() => go({ date: addDays(date, 1) })}>
              <FiChevronRight />
            </Button>
          </div>
        </div>
        <Tabs size="sm" aria-label="View" selectedKey={view} onSelectionChange={(k) => go({ view: k as 'day' | 'week' })}>
          <Tab key="day" title="Day" />
          <Tab key="week" title="Week" />
        </Tabs>
        <p className="text-sm text-gray-600 pb-1.5">
          {view === 'day' ? fmtDayLong(date) : `${fmtDayShort(from)} to ${fmtDayShort(date)}`}
        </p>
      </div>

      {q.isLoading ? (
        <div className="py-16 flex justify-center"><Spinner /></div>
      ) : q.isError || !q.data ? (
        <p className="text-sm text-rose-700">{errMsg(q.error, 'Could not load the daily numbers')}</p>
      ) : q.data.rows.length === 0 ? (
        <Card shadow="sm"><CardBody className="py-10 text-center text-sm text-gray-500">
          No campaign was running {view === 'day' ? 'on this day' : 'in this week'}. Campaigns show here while their status is Active.
        </CardBody></Card>
      ) : view === 'day' ? (
        <>
          {/* On a phone the table showed one column at a time and hid the status; each campaign
              becomes a card there (design audit, 9 Dec 2026). */}
          <div className="md:hidden">
            <DayCards
              rows={q.data.rows} day={date} canEdit={canEdit} showErrors={showErrors}
              value={value} errorFor={errorFor} setField={setField} nothingRan={nothingRan}
              isDraft={(cid) => !!drafts[cellKey(cid, date)] && dirty.some(([k]) => k === cellKey(cid, date))}
            />
          </div>
          <div className="hidden md:block">
            <DayTable
              rows={q.data.rows} day={date} canEdit={canEdit} showErrors={showErrors}
              value={value} errorFor={errorFor} setField={setField} nothingRan={nothingRan}
              isDraft={(cid) => !!drafts[cellKey(cid, date)] && dirty.some(([k]) => k === cellKey(cid, date))}
            />
          </div>
        </>
      ) : (
        <WeekTable
          rows={q.data.rows} dates={dates} canEdit={canEdit} showErrors={showErrors}
          value={value} errorFor={errorFor} setField={setField}
        />
      )}

      {canEdit && q.data && q.data.rows.length > 0 && (
        <div className="fixed bottom-0 inset-x-0 z-20 border-t border-gray-200 bg-white/95 backdrop-blur px-4 py-3">
          <div className="max-w-7xl mx-auto flex items-center justify-end gap-3">
            <span className="text-sm text-gray-600" aria-live="polite">
              {dirty.length === 0 ? 'Nothing to save' : dirty.length === 1 ? '1 unsaved day' : `${dirty.length} unsaved days`}
            </span>
            {dirty.length > 0 && (
              <Button size="sm" variant="light" onPress={() => { setDrafts({}); setShowErrors(false); }}>Discard</Button>
            )}
            <Button size="sm" color="primary" isDisabled={dirty.length === 0} isLoading={save.isPending} onPress={handleSave}>
              Save all
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}

type CellProps = {
  canEdit: boolean;
  showErrors: boolean;
  value: (r: DaysSheetRow, day: string, f: Field) => string;
  errorFor: (r: DaysSheetRow, day: string, f: Field) => string | null;
  setField: (campaignId: string, day: string, f: Field, v: string) => void;
};

function NumInput({ r, day, f, placeholder, props, wide, full }: {
  r: DaysSheetRow; day: string; f: Field; placeholder?: string; props: CellProps; wide?: boolean; full?: boolean;
}) {
  const err = props.showErrors ? props.errorFor(r, day, f) : null;
  return (
    <div>
      <input
        type="text"
        inputMode={f === 'spend' ? 'decimal' : 'numeric'}
        aria-label={`${FIELD_LABEL[f]} for ${r.campaign.name} on ${fmtDayShort(day)}`}
        aria-invalid={!!err}
        value={props.value(r, day, f)}
        placeholder={placeholder}
        onChange={(e) => props.setField(r.campaign.id, day, f, e.target.value)}
        className={`${full ? 'w-full' : wide ? 'w-24' : 'w-20'} rounded-md border px-2 py-1.5 text-right tabular-nums text-sm placeholder:text-gray-500 focus:outline-2 focus:outline-blue-500 ${err ? 'border-rose-400 bg-rose-50' : 'border-gray-300 bg-white'}`}
      />
      {err && <p className={`text-[11px] text-rose-700 mt-0.5 ${full ? '' : 'max-w-[8rem]'}`}>{err}</p>}
    </div>
  );
}

function StatusChip({ r, day, unsaved }: { r: DaysSheetRow; day: string; unsaved: boolean }) {
  const saved = r.days[day];
  if (unsaved) return <Chip size="sm" variant="flat" color="primary" className="text-[11px]">Unsaved</Chip>;
  if (saved) {
    return (
      <Tooltip content={`By ${saved.enteredBy.name}`} delay={300}>
        <span><Chip size="sm" variant="flat" color="success" className="text-[11px]">Saved</Chip></span>
      </Tooltip>
    );
  }
  if (r.expected[day]) return <Chip size="sm" variant="flat" color="warning" className="text-[11px]">Missing</Chip>;
  return <Chip size="sm" variant="flat" className="text-[11px]">Not running</Chip>;
}

/**
 * Put one day's spend on a single place instead of the split (Ads phase 2, PRD R9), e.g.
 * the day an ad ran only for Building 2. Only for campaigns that have a split.
 */
function PinSelect({ r, day, props, full }: { r: DaysSheetRow; day: string; props: CellProps; full?: boolean }) {
  const saved = r.days[day]?.pin ?? null;
  const options = [...(r.targets ?? [])];
  if (saved && !options.some((t) => t.kind === saved.kind && t.id === saved.id)) options.push(saved);
  const value = props.value(r, day, 'pin');
  if (!props.canEdit) {
    const shown = options.find((t) => `${t.kind}:${t.id}` === value);
    return <span className="text-sm text-gray-700">{shown ? shown.label : 'The split'}</span>;
  }
  return (
    <select
      aria-label={`Where ${r.campaign.name}'s spend on ${fmtDayShort(day)} goes`}
      value={value}
      onChange={(e) => props.setField(r.campaign.id, day, 'pin', e.target.value)}
      className={`${full ? 'w-full' : 'w-32'} rounded-md border border-gray-300 bg-white px-2 py-1.5 text-sm focus:outline-2 focus:outline-blue-500`}
    >
      <option value="">The split</option>
      {options.map((t) => <option key={`${t.kind}:${t.id}`} value={`${t.kind}:${t.id}`}>All on {t.label}</option>)}
    </select>
  );
}

function CampaignCell({ r }: { r: DaysSheetRow }) {
  return (
    <td className="py-2 pl-3 pr-3 sticky left-0 bg-white z-10 min-w-[8rem] sm:min-w-[9.5rem] max-w-[16rem]">
      <span className="block font-medium text-gray-900 break-words">{r.campaign.name}</span>
      <span className="text-[11px] text-gray-500">
        {r.campaign.channel.replace(/_/g, ' ')}{r.campaign.status !== 'ACTIVE' ? ` · ${r.campaign.status.toLowerCase()}` : ''}
      </span>
    </td>
  );
}

const CARD_FIELDS: { f: 'spend' | 'impressions' | 'clicks' | 'platformLeads'; label: string }[] = [
  { f: 'spend', label: 'Spend ($)' },
  { f: 'impressions', label: 'Impressions' },
  { f: 'clicks', label: 'Clicks' },
  { f: 'platformLeads', label: 'Platform leads' },
];

/** The day view on a phone: one card per campaign, every field visible without scrolling sideways. */
function DayCards({ rows, day, nothingRan, isDraft, ...props }: CellProps & {
  rows: DaysSheetRow[]; day: string; nothingRan: (cid: string, day: string) => void; isDraft: (cid: string) => boolean;
}) {
  const hint = (r: DaysSheetRow, f: 'spend' | 'impressions' | 'clicks' | 'platformLeads') =>
    r.previous && r.previous[f] != null ? String(r.previous[f]) : '';
  return (
    <div className="space-y-3">
      {rows.map((r) => (
        <Card key={r.campaign.id} shadow="sm">
          <CardBody className="p-4 space-y-3">
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <p className="font-medium text-gray-900 break-words">{r.campaign.name}</p>
                <p className="text-[11px] text-gray-500">
                  {r.campaign.channel.replace(/_/g, ' ')} · {r.trackerLeads[day] ?? 0} tracker {(r.trackerLeads[day] ?? 0) === 1 ? 'lead' : 'leads'}
                </p>
              </div>
              <div className="flex flex-col items-end gap-1 shrink-0">
                <StatusChip r={r} day={day} unsaved={isDraft(r.campaign.id)} />
                {props.canEdit && !r.days[day] && (
                  <button type="button" className="text-xs text-blue-700 hover:underline py-1" onClick={() => nothingRan(r.campaign.id, day)}>
                    Nothing ran
                  </button>
                )}
              </div>
            </div>
            <div className="grid grid-cols-2 gap-3">
              {CARD_FIELDS.map(({ f, label }) => (
                <div key={f}>
                  <span className="block text-xs text-gray-500 mb-1" aria-hidden>{label}</span>
                  {props.canEdit
                    ? <NumInput r={r} day={day} f={f} full placeholder={hint(r, f)} props={props} />
                    : <span className="block text-sm tabular-nums text-gray-900">{shownText(props.value(r, day, f), f)}</span>}
                </div>
              ))}
            </div>
            {(r.targets?.length ?? 0) > 0 && (
              <div>
                <span className="block text-xs text-gray-500 mb-1" aria-hidden>Spend goes to</span>
                <PinSelect r={r} day={day} props={props} full />
              </div>
            )}
            {props.canEdit ? (
              <div>
                <span className="block text-xs text-gray-500 mb-1" aria-hidden>Note</span>
                <input
                  type="text"
                  aria-label={`Note for ${r.campaign.name} on ${fmtDayShort(day)}`}
                  value={props.value(r, day, 'note')}
                  onChange={(e) => props.setField(r.campaign.id, day, 'note', e.target.value)}
                  maxLength={500}
                  placeholder="e.g. new video creative"
                  className="w-full rounded-md border border-gray-300 px-2 py-1.5 text-sm placeholder:text-gray-500 focus:outline-2 focus:outline-blue-500"
                />
              </div>
            ) : props.value(r, day, 'note') ? (
              <p className="text-sm text-gray-700">{props.value(r, day, 'note')}</p>
            ) : null}
          </CardBody>
        </Card>
      ))}
    </div>
  );
}

function DayTable({ rows, day, nothingRan, isDraft, ...props }: CellProps & {
  rows: DaysSheetRow[]; day: string; nothingRan: (cid: string, day: string) => void; isDraft: (cid: string) => boolean;
}) {
  const hint = (r: DaysSheetRow, f: 'spend' | 'impressions' | 'clicks' | 'platformLeads') =>
    r.previous && r.previous[f] != null ? String(r.previous[f]) : '';
  const anySplit = rows.some((r) => (r.targets?.length ?? 0) > 0);
  return (
    <Card shadow="sm">
      <CardBody className="p-0 overflow-x-auto">
        <table className="w-full text-sm min-w-[900px]">
          <thead>
            <tr className="text-xs text-gray-500 border-b border-gray-100">
              <th className="text-left py-2 pl-3 pr-3 font-medium sticky left-0 bg-white z-10">Campaign</th>
              <th className="text-right py-2 pr-3 font-medium">Spend ($)</th>
              <th className="text-right py-2 pr-3 font-medium">Impressions</th>
              <th className="text-right py-2 pr-3 font-medium">Clicks</th>
              <th className="text-right py-2 pr-3 font-medium">Platform leads</th>
              <th className="text-right py-2 pr-3 font-medium">
                <Tooltip content="Leads created in the tracker that day with this campaign" delay={300}>
                  <span className="underline decoration-dotted cursor-help">Tracker leads</span>
                </Tooltip>
              </th>
              {anySplit && (
                <th className="text-left py-2 pr-3 font-medium">
                  <Tooltip content="Leave on the split, or put the whole day on one place" delay={300}>
                    <span className="underline decoration-dotted cursor-help">Spend goes to</span>
                  </Tooltip>
                </th>
              )}
              <th className="text-left py-2 pr-3 font-medium">Note</th>
              <th className="text-left py-2 pr-3 font-medium">Status</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.campaign.id} className="border-b border-gray-50 align-top">
                <CampaignCell r={r} />
                {props.canEdit ? (
                  <>
                    <td className="py-2 pr-3"><div className="flex justify-end"><NumInput r={r} day={day} f="spend" wide placeholder={hint(r, 'spend')} props={props} /></div></td>
                    <td className="py-2 pr-3"><div className="flex justify-end"><NumInput r={r} day={day} f="impressions" wide placeholder={hint(r, 'impressions')} props={props} /></div></td>
                    <td className="py-2 pr-3"><div className="flex justify-end"><NumInput r={r} day={day} f="clicks" placeholder={hint(r, 'clicks')} props={props} /></div></td>
                    <td className="py-2 pr-3"><div className="flex justify-end"><NumInput r={r} day={day} f="platformLeads" placeholder={hint(r, 'platformLeads')} props={props} /></div></td>
                  </>
                ) : (
                  (['spend', 'impressions', 'clicks', 'platformLeads'] as Field[]).map((f) => (
                    <td key={f} className="py-2 pr-3 text-right tabular-nums">{shownText(props.value(r, day, f), f)}</td>
                  ))
                )}
                <td className="py-2 pr-3 text-right tabular-nums pt-3.5">{r.trackerLeads[day] ?? 0}</td>
                {anySplit && (
                  <td className="py-2 pr-3">
                    {(r.targets?.length ?? 0) > 0 ? <PinSelect r={r} day={day} props={props} /> : <span className="text-gray-500 text-sm">—</span>}
                  </td>
                )}
                <td className="py-2 pr-3">
                  {props.canEdit ? (
                    <input
                      type="text"
                      aria-label={`Note for ${r.campaign.name} on ${fmtDayShort(day)}`}
                      value={props.value(r, day, 'note')}
                      onChange={(e) => props.setField(r.campaign.id, day, 'note', e.target.value)}
                      maxLength={500}
                      placeholder="e.g. new video creative"
                      className={`${anySplit ? 'w-32' : 'w-48'} rounded-md border border-gray-300 px-2 py-1.5 text-sm placeholder:text-gray-500 focus:outline-2 focus:outline-blue-500`}
                    />
                  ) : (
                    <span className="text-gray-700">{props.value(r, day, 'note')}</span>
                  )}
                </td>
                <td className="py-2 pr-3">
                  <div className="flex flex-col items-start gap-1 pt-1">
                    <StatusChip r={r} day={day} unsaved={isDraft(r.campaign.id)} />
                    {props.canEdit && !r.days[day] && (
                      <button type="button" className="text-[11px] text-blue-700 hover:underline" onClick={() => nothingRan(r.campaign.id, day)}>
                        Nothing ran
                      </button>
                    )}
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </CardBody>
    </Card>
  );
}

function WeekTable({ rows, dates, ...props }: CellProps & { rows: DaysSheetRow[]; dates: string[] }) {
  return (
    <Card shadow="sm">
      <CardBody className="p-0 overflow-x-auto">
        <table className="w-full text-sm min-w-[900px]">
          <thead>
            <tr className="text-xs text-gray-500 border-b border-gray-100">
              <th className="text-left py-2 pl-3 pr-3 font-medium sticky left-0 bg-white z-10">Campaign · spend ($)</th>
              {dates.map((d) => <th key={d} className="text-right py-2 pr-3 font-medium whitespace-nowrap">{fmtDayShort(d)}</th>)}
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.campaign.id} className="border-b border-gray-50 align-top">
                <CampaignCell r={r} />
                {dates.map((d) => {
                  const missing = r.expected[d] && !r.days[d];
                  const leads = r.trackerLeads[d] ?? 0;
                  return (
                    <td key={d} className="py-2 pr-3">
                      <div className={`flex flex-col items-end gap-0.5 ${missing ? 'rounded-md ring-1 ring-amber-400 p-0.5' : ''}`}>
                        {props.canEdit ? (
                          <NumInput r={r} day={d} f="spend" props={props} />
                        ) : (
                          <span className="tabular-nums">{props.value(r, d, 'spend') || (missing ? 'Missing' : '—')}</span>
                        )}
                        <span className="text-[11px] text-gray-500 tabular-nums">{leads === 1 ? '1 lead' : `${leads} leads`}</span>
                      </div>
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
        <p className="text-xs text-gray-500 px-3 py-2">
          Amber outline: a running campaign with no numbers for that day. Switch to Day for views, clicks, platform leads and notes.
        </p>
      </CardBody>
    </Card>
  );
}
