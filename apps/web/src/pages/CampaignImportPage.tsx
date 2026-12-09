import { useMemo, useRef, useState } from 'react';
import { Button, Chip, Spinner, addToast } from '@heroui/react';
import { Link } from 'react-router-dom';
import { FiAlertTriangle, FiArrowLeft, FiDownload, FiFileText, FiRotateCcw, FiUploadCloud } from 'react-icons/fi';
import {
  useCommitImport, useImportBatches, usePreviewImport, useUndoImport,
  type ImportField, type ImportOptions, type ImportPlan, type ImportPlanRow,
} from '../hooks/useCampaignDays';
import { useAuthStore } from '../store/authStore';
import { errMsg, fmtDateShort } from '../utils/fmt';
import { ErrorState } from '../components/ui';

/**
 * Import daily numbers from a CSV (Ads phase 2, PRD R12): a Meta Ads Manager or Google Ads
 * export broken down by day, or the tracker's template. The file is read and checked first
 * (nothing saved); importing writes only days that differ, and each import can be undone.
 */

const FIELDS: { key: ImportField; label: string; required?: boolean }[] = [
  { key: 'date', label: 'Day', required: true },
  { key: 'campaignName', label: 'Campaign name' },
  { key: 'campaignId', label: 'Campaign ID' },
  { key: 'spend', label: 'Amount spent', required: true },
  { key: 'impressions', label: 'Impressions' },
  { key: 'reach', label: 'Reach' },
  { key: 'clicks', label: 'Clicks' },
  { key: 'platformLeads', label: 'Leads (platform)' },
  { key: 'note', label: 'Note' },
];

const PRESET_LABEL: Record<string, string> = {
  meta: 'Meta Ads Manager export', google: 'Google Ads report', template: 'Tracker template', custom: 'Other CSV',
};

const DIFF_LABEL: Record<string, string> = {
  spend: 'Spend', impressions: 'Impressions', reach: 'Reach', clicks: 'Clicks', platformLeads: 'Leads', note: 'Note',
};

const TEMPLATE = 'date,campaign,campaign_id,spend,impressions,reach,clicks,platform_leads,note\n2026-12-01,Meta - Lewisville retail,,125.40,5820,4100,96,3,\n';

const usd2 = (n: number) => new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(n);
const count = (n: number) => n.toLocaleString('en-US');
const plural = (n: number, one: string, many = `${one}s`) => `${count(n)} ${n === 1 ? one : many}`;
const span = (a: string | null, b: string | null) => (!a ? '' : a === b ? fmtDateShort(a) : `${fmtDateShort(a)} – ${fmtDateShort(b)}`);
const showValue = (field: string, v: number | string | null) => (v == null || v === '' ? 'blank' : field === 'spend' ? usd2(Number(v)) : typeof v === 'number' ? count(v) : `“${v}”`);

type RowFilter = 'update' | 'create' | 'skip' | 'unchanged';
const FILTERS: { key: RowFilter; label: string }[] = [
  { key: 'update', label: 'Changed' },
  { key: 'create', label: 'New' },
  { key: 'skip', label: 'Skipped' },
  { key: 'unchanged', label: 'Same as saved' },
];
const SHOW_ROWS = 200;

function downloadTemplate() {
  const url = URL.createObjectURL(new Blob([TEMPLATE], { type: 'text/csv' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = 'campaign-days-template.csv';
  a.click();
  URL.revokeObjectURL(url);
}

export default function CampaignImportPage() {
  const canImport = useAuthStore((s) => s.hasPermission)('campaign:spend');
  const preview = usePreviewImport();
  const commit = useCommitImport();
  const [file, setFile] = useState<File | null>(null);
  const [plan, setPlan] = useState<ImportPlan | null>(null);
  const [options, setOptions] = useState<ImportOptions>({});
  const [filter, setFilter] = useState<RowFilter | null>(null);
  const [showColumns, setShowColumns] = useState(false);
  const [dragging, setDragging] = useState(false);
  const input = useRef<HTMLInputElement>(null);

  const run = (f: File, opts: ImportOptions) => {
    preview.mutate({ file: f, options: opts }, {
      onSuccess: (p) => {
        setPlan(p);
        if (p.issues.some((i) => i.message.startsWith('Pick the column'))) setShowColumns(true);
      },
      onError: (e) => addToast({ title: errMsg(e, 'Could not read the file'), color: 'danger' }),
    });
  };

  const choose = (f: File | undefined) => {
    if (!f) return;
    setFile(f);
    setPlan(null);
    setFilter(null);
    setShowColumns(false);
    setOptions({});
    run(f, {});
  };

  const change = (next: ImportOptions) => {
    setOptions(next);
    if (file) run(file, next);
  };

  const reset = () => {
    setFile(null);
    setPlan(null);
    setOptions({});
    setFilter(null);
    if (input.current) input.current.value = '';
  };

  const doImport = () => {
    if (!file) return;
    commit.mutate({ file, options: { ...options, preset: plan?.preset ?? options.preset ?? null } }, {
      onSuccess: (r) => {
        addToast({
          title: r.batchId ? `Imported ${plan ? span(plan.firstDay, plan.lastDay) : ''}` : 'Nothing to import',
          description: r.batchId
            ? `${plural(r.created, 'new day')}, ${plural(r.updated, 'changed day')}. You can undo it below.`
            : 'Every day in the file matches what is already saved.',
          color: r.batchId ? 'success' : 'default',
        });
        reset();
      },
      onError: (e) => addToast({ title: errMsg(e, 'Could not import the file'), color: 'danger' }),
    });
  };

  const toSave = plan ? plan.totals.create + plan.totals.update : 0;
  const activeFilter: RowFilter = filter ?? (plan && plan.totals.update ? 'update' : plan && plan.totals.create ? 'create' : 'skip');

  return (
    <div className={`p-4 sm:p-6 space-y-4 max-w-6xl mx-auto ${plan ? 'pb-28' : ''}`}>
      <div className="min-w-0">
        <Link to="/campaigns/daily" className="text-sm text-blue-700 hover:underline inline-flex items-center gap-1">
          <FiArrowLeft aria-hidden /> {canImport ? 'Daily update' : 'Daily numbers'}
        </Link>
        <h1 className="text-2xl font-semibold text-gray-800 mt-1">{canImport ? 'Import from CSV' : 'CSV imports'}</h1>
        <p className="text-sm text-gray-500 mt-1 max-w-3xl">
          {canImport
            ? 'Upload a day-by-day export from Meta Ads Manager or Google Ads, or the tracker\'s template. You\'ll see what changes before anything is saved, and every import can be undone.'
            : 'Files the agency has imported from Meta and Google Ads. Only people who enter ad spend can import or undo.'}
        </p>
      </div>

      {canImport && !plan && (
        <section className="rounded-xl border border-gray-200 bg-white p-4 sm:p-5 space-y-4">
          <div
            onDragOver={(e) => { e.preventDefault(); setDragging(true); }}
            onDragLeave={() => setDragging(false)}
            onDrop={(e) => { e.preventDefault(); setDragging(false); choose(e.dataTransfer.files?.[0]); }}
            className={`flex flex-col items-center justify-center gap-2 rounded-lg border-2 border-dashed px-4 py-10 text-center transition-colors ${dragging ? 'border-blue-400 bg-blue-50' : 'border-gray-300 bg-gray-50'}`}
          >
            {preview.isPending ? (
              <>
                <Spinner size="sm" />
                <p className="text-sm text-gray-600">Reading {file?.name}…</p>
              </>
            ) : (
              <>
                <FiUploadCloud aria-hidden className="text-2xl text-gray-400" />
                {/* Phones can't drag a file in, so they get the button alone. */}
                <p className="hidden sm:block text-sm text-gray-700">Drop a CSV file here, or</p>
                <Button color="primary" onPress={() => input.current?.click()}>Choose file</Button>
                <p className="text-xs text-gray-500">.csv up to 3 MB</p>
              </>
            )}
            <input
              ref={input}
              type="file"
              accept=".csv,.tsv,.txt,text/csv"
              className="sr-only"
              aria-label="CSV file to import"
              onChange={(e) => choose(e.target.files?.[0])}
            />
          </div>
          <div className="grid gap-3 md:grid-cols-3 text-sm">
            <HowTo title="From Meta">
              Ads Manager → Campaigns → Breakdown → By time → Day. Then Reports → Export table data → .csv.
            </HowTo>
            <HowTo title="From Google Ads">
              Campaigns → Segment → Time → Day. Then Download → .csv.
            </HowTo>
            <HowTo title="Anything else">
              Use the template, or any CSV with a day, a campaign and an amount column; you pick the columns once.
              <button type="button" onClick={downloadTemplate} className="mt-1 inline-flex items-center gap-1 text-blue-700 hover:underline">
                <FiDownload aria-hidden /> Download the template
              </button>
            </HowTo>
          </div>
        </section>
      )}

      {plan && file && (
        <Preview
          plan={plan}
          file={file}
          busy={preview.isPending}
          options={options}
          onChange={change}
          onReset={reset}
          showColumns={showColumns}
          setShowColumns={setShowColumns}
          filter={activeFilter}
          setFilter={setFilter}
        />
      )}

      {/* An open preview was worked out against the days before the undo; read it again. */}
      <History canUndo={canImport} onUndone={() => { if (file) run(file, options); }} />

      {plan && (
        <div className="fixed bottom-0 inset-x-0 z-30 border-t border-gray-200 bg-white/95 backdrop-blur px-4 py-3">
          <div className="max-w-6xl mx-auto flex items-center justify-end gap-3 flex-wrap">
            {/* On a phone the summary takes its own line above the buttons. */}
            <p className="basis-full sm:basis-auto text-sm text-gray-600 sm:text-right" aria-live="polite">
              {toSave === 0
                ? 'Nothing to save: every matched day is the same as what is saved.'
                : <>{plural(toSave, 'day')} will be saved{plan.totals.spendChange !== 0 && <> · spend {plan.totals.spendChange > 0 ? '+' : '−'}{usd2(Math.abs(plan.totals.spendChange))}</>}</>}
            </p>
            <Button variant="flat" onPress={reset} isDisabled={commit.isPending}>Cancel</Button>
            <Button color="primary" onPress={doImport} isLoading={commit.isPending} isDisabled={toSave === 0 || preview.isPending}>
              {toSave === 0 ? 'Import' : `Import ${plural(toSave, 'day')}`}
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}

function HowTo({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className="rounded-lg bg-gray-50 px-3 py-2.5">
      <p className="font-medium text-gray-800">{title}</p>
      <p className="text-gray-600 mt-0.5 flex flex-col items-start">{children}</p>
    </div>
  );
}

function Preview({
  plan, file, busy, options, onChange, onReset, showColumns, setShowColumns, filter, setFilter,
}: {
  plan: ImportPlan; file: File; busy: boolean; options: ImportOptions; onChange: (o: ImportOptions) => void; onReset: () => void;
  showColumns: boolean; setShowColumns: (v: boolean) => void; filter: RowFilter; setFilter: (f: RowFilter) => void;
}) {
  const t = plan.totals;
  const nameOf = useMemo(() => new Map(plan.campaigns.map((c) => [c.key, c.match?.name ?? c.name])), [plan]);
  const rows = plan.rows.filter((r) => r.action === filter);
  const setColumn = (field: ImportField, header: string) =>
    onChange({ ...options, preset: plan.preset, mapping: { ...plan.mapping, [field]: header || null } });
  const setMatch = (key: string, value: string) =>
    onChange({ ...options, campaignMatches: { ...(options.campaignMatches ?? {}), [key]: value } });
  const unmatched = plan.campaigns.filter((c) => !c.match && !c.skipped).length;

  return (
    <section className={`space-y-4 ${busy ? 'opacity-60 pointer-events-none' : ''}`} aria-busy={busy}>
      <div className="flex items-start justify-between gap-3 flex-wrap rounded-xl border border-gray-200 bg-white px-4 py-3">
        <div className="flex items-start gap-3 min-w-0">
          <FiFileText aria-hidden className="text-xl text-gray-400 mt-0.5 shrink-0" />
          <div className="min-w-0">
            <p className="font-medium text-gray-900 break-all">{file.name}</p>
            <p className="text-sm text-gray-500">
              {PRESET_LABEL[plan.preset]}
              {plan.firstDay && <> · {span(plan.firstDay, plan.lastDay)}</>}
              {' · '}{plural(plan.rows.length, 'campaign day')} · {usd2(t.fileSpend)}
            </p>
            {plan.rememberedMapping && <p className="text-xs text-gray-500 mt-0.5">Columns and campaigns matched the way you did last time.</p>}
          </div>
        </div>
        <div className="flex items-center gap-2">
          {busy && <Spinner size="sm" />}
          <Button size="sm" variant="flat" onPress={onReset}>Choose another file</Button>
        </div>
      </div>

      {plan.issues.length > 0 && (
        <div className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900">
          <p className="font-medium flex items-center gap-1.5"><FiAlertTriangle aria-hidden /> {plural(plan.issues.length, 'line')} could not be read</p>
          <ul className="mt-1 space-y-0.5">
            {plan.issues.slice(0, 5).map((i) => <li key={`${i.line}-${i.message}`}>Line {i.line}: {i.message}</li>)}
            {plan.issues.length > 5 && <li>and {plan.issues.length - 5} more</li>}
          </ul>
        </div>
      )}

      <div className="grid grid-cols-2 md:grid-cols-4 gap-px bg-gray-200 border border-gray-200 rounded-xl overflow-hidden">
        <Tile label="New days" value={t.create} />
        <Tile label="Changed days" value={t.update} sub={t.overManual ? `${count(t.overManual)} typed in by hand` : undefined} />
        <Tile label="Same as saved" value={t.unchanged} />
        <Tile label="Skipped" value={t.skip} warn={t.skip > 0} />
      </div>

      {t.overManual > 0 && (
        <p className="flex items-start gap-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900">
          <FiAlertTriangle aria-hidden className="mt-0.5 shrink-0" />
          {plural(t.overManual, 'day')} typed in by hand will take the file's numbers. Check the Changed list; undoing the import puts them back.
        </p>
      )}

      <div className="rounded-xl border border-gray-200 bg-white">
        <div className="flex items-center justify-between gap-2 px-4 py-3 border-b border-gray-100">
          <h2 className="font-semibold text-gray-800">Campaigns in the file</h2>
          {unmatched > 0 && <Chip size="sm" color="warning" variant="flat">{plural(unmatched, 'campaign')} to match</Chip>}
        </div>
        <ul className="divide-y divide-gray-100">
          {plan.campaigns.map((c) => {
            const value = options.campaignMatches?.[c.key] ?? (c.match ? c.match.id : c.skipped ? 'skip' : '');
            return (
              <li key={c.key} className="px-4 py-3 flex flex-col gap-2 md:flex-row md:items-center md:gap-4">
                <div className="min-w-0 md:flex-1">
                  <p className="font-medium text-gray-900 truncate" title={c.name}>{c.name || '(no name)'}</p>
                  <p className="text-xs text-gray-500">
                    {c.externalId && <>ID {c.externalId} · </>}{plural(c.rows, 'day')} · {usd2(c.spend)}
                  </p>
                </div>
                <div className="md:w-72 shrink-0">
                  <select
                    aria-label={`Tracker campaign for ${c.name}`}
                    value={value}
                    onChange={(e) => setMatch(c.key, e.target.value)}
                    className={`w-full rounded-md border bg-white px-2 py-1.5 text-sm focus:outline-2 focus:outline-blue-500 ${c.match || c.skipped ? 'border-gray-300' : 'border-amber-400'}`}
                  >
                    <option value="" disabled>Pick a campaign…</option>
                    {plan.trackerCampaigns.map((tc) => <option key={tc.id} value={tc.id}>{tc.name}</option>)}
                    <option value="skip">Don't import this one</option>
                  </select>
                  <p className={`text-xs mt-1 ${c.match || c.skipped ? 'text-gray-500' : 'text-amber-700'}`}>
                    {c.match
                      ? c.match.by === 'id' ? 'Matched by ID' : c.match.by === 'name' ? 'Matched by name' : 'Matched by you'
                      : c.skipped ? "Won't be imported" : c.problem}
                    {c.setsExternalId && <> · saves ID {c.externalId} on it</>}
                  </p>
                </div>
              </li>
            );
          })}
          {plan.campaigns.length === 0 && <li className="px-4 py-6 text-sm text-gray-500">No campaign rows found. Check the columns below.</li>}
        </ul>
      </div>

      <div className="rounded-xl border border-gray-200 bg-white">
        <button
          type="button"
          onClick={() => setShowColumns(!showColumns)}
          aria-expanded={showColumns}
          className="w-full flex items-center justify-between gap-2 px-4 py-3 text-left"
        >
          <span>
            <span className="font-semibold text-gray-800">Columns</span>
            <span className="block text-xs text-gray-500">Which column in the file holds each number. Saved for the next file with the same columns.</span>
          </span>
          <span className="text-sm text-blue-700 shrink-0">{showColumns ? 'Hide' : 'Change'}</span>
        </button>
        {showColumns && (
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3 px-4 pb-4">
            {FIELDS.map((f) => (
              <label key={f.key} className="text-sm">
                <span className="block text-gray-700 mb-1">{f.label}{f.required && <span className="text-red-700"> *</span>}</span>
                <select
                  value={plan.mapping[f.key] ?? ''}
                  onChange={(e) => setColumn(f.key, e.target.value)}
                  className="w-full rounded-md border border-gray-300 bg-white px-2 py-1.5 text-sm focus:outline-2 focus:outline-blue-500"
                >
                  <option value="">Not in the file</option>
                  {plan.headers.filter(Boolean).map((h) => <option key={h} value={h}>{h}</option>)}
                </select>
              </label>
            ))}
            <p className="text-xs text-gray-500 sm:col-span-2 lg:col-span-3">A campaign name or a campaign ID is needed too.</p>
          </div>
        )}
      </div>

      <div className="rounded-xl border border-gray-200 bg-white">
        <div className="flex gap-1 overflow-x-auto overflow-y-hidden [scrollbar-width:none] [&::-webkit-scrollbar]:hidden px-3 pt-3 border-b border-gray-100" role="tablist" aria-label="Days in the file">
          {FILTERS.map((f) => {
            const n = f.key === 'update' ? t.update : f.key === 'create' ? t.create : f.key === 'skip' ? t.skip : t.unchanged;
            const on = filter === f.key;
            return (
              <button
                key={f.key}
                type="button"
                role="tab"
                aria-selected={on}
                onClick={() => setFilter(f.key)}
                className={`whitespace-nowrap px-3 py-2 text-sm border-b-2 -mb-px ${on ? 'border-blue-600 text-blue-700 font-medium' : 'border-transparent text-gray-600 hover:text-gray-900'}`}
              >
                {f.label} <span className="tabular-nums text-gray-500">{count(n)}</span>
              </button>
            );
          })}
        </div>
        {rows.length === 0 ? (
          <p className="px-4 py-6 text-sm text-gray-500">None.</p>
        ) : (
          <ul className="divide-y divide-gray-100" role="tabpanel">
            {rows.slice(0, SHOW_ROWS).map((r) => <DayRow key={`${r.line}-${r.key}-${r.date}`} row={r} name={nameOf.get(r.key) ?? ''} />)}
            {rows.length > SHOW_ROWS && <li className="px-4 py-2 text-xs text-gray-500">Showing the first {SHOW_ROWS} of {count(rows.length)}.</li>}
          </ul>
        )}
      </div>
    </section>
  );
}

function DayRow({ row, name }: { row: ImportPlanRow; name: string }) {
  return (
    <li className="px-4 py-2.5 grid grid-cols-[5.5rem_1fr] sm:grid-cols-[6rem_minmax(0,14rem)_1fr] gap-x-3 gap-y-0.5 text-sm">
      <span className="text-gray-600 tabular-nums">{fmtDateShort(row.date)}</span>
      <span className="text-gray-900 truncate" title={name}>{name}</span>
      <span className="col-span-2 sm:col-span-1 text-gray-600 min-w-0">
        {row.action === 'update' && row.diffs ? (
          <span className="flex flex-wrap gap-x-3 gap-y-0.5">
            {Object.entries(row.diffs).map(([f, [from, to]]) => (
              <span key={f}>
                {/* A crossed-out "blank" read as a value being removed; an empty cell being filled
                    in says so instead. */}
                {DIFF_LABEL[f] ?? f}{' '}
                {from == null || from === ''
                  ? <><span className="font-medium text-gray-900">{showValue(f, to)}</span> <span className="text-gray-500">(was empty)</span></>
                  : <><span className="text-gray-500 line-through decoration-gray-400">{showValue(f, from)}</span> → <span className="font-medium text-gray-900">{showValue(f, to)}</span></>}
              </span>
            ))}
            {row.overManual && <span className="text-amber-700">typed in by hand</span>}
          </span>
        ) : row.action === 'skip' ? (
          <span className="text-amber-700">{row.reason} <span className="text-gray-500">· line {row.line}</span></span>
        ) : (
          <span className="tabular-nums">
            {usd2(row.values.spend)}
            {row.values.clicks != null && <> · {plural(row.values.clicks, 'click')}</>}
            {row.values.platformLeads != null && <> · {plural(row.values.platformLeads, 'lead')}</>}
          </span>
        )}
      </span>
    </li>
  );
}

function Tile({ label, value, sub, warn }: { label: string; value: number; sub?: string; warn?: boolean }) {
  return (
    <div className="bg-white px-4 py-3">
      <span className="block text-xs text-gray-500">{label}</span>
      <span className={`block text-2xl font-semibold tabular-nums mt-1 ${warn ? 'text-amber-700' : 'text-gray-900'}`}>{count(value)}</span>
      {sub && <span className="block text-xs text-gray-500 mt-0.5">{sub}</span>}
    </div>
  );
}

function History({ canUndo, onUndone }: { canUndo: boolean; onUndone: () => void }) {
  const q = useImportBatches();
  const undo = useUndoImport();
  const [confirm, setConfirm] = useState<string | null>(null);
  if (q.isError) return <ErrorState message={errMsg(q.error, 'Could not load past imports')} />;
  const batches = q.data ?? [];

  const doUndo = (id: string) => {
    undo.mutate(id, {
      onSuccess: (r) => {
        setConfirm(null);
        onUndone();
        addToast({
          title: 'Import undone',
          description: `${plural(r.removed, 'day')} removed, ${plural(r.restored, 'day')} put back${r.kept ? `. ${plural(r.kept, 'day')} edited since the import ${r.kept === 1 ? 'was' : 'were'} left as they are.` : '.'}`,
          color: 'success',
        });
      },
      onError: (e) => addToast({ title: errMsg(e, 'Could not undo the import'), color: 'danger' }),
    });
  };

  return (
    <section className="rounded-xl border border-gray-200 bg-white">
      <h2 className="font-semibold text-gray-800 px-4 py-3 border-b border-gray-100">Past imports</h2>
      {q.isLoading ? (
        <div className="py-6 flex justify-center"><Spinner size="sm" /></div>
      ) : batches.length === 0 ? (
        <p className="px-4 py-6 text-sm text-gray-500">No imports yet.</p>
      ) : (
        <ul className="divide-y divide-gray-100">
          {batches.map((b) => (
            <li key={b.id} className="px-4 py-3 flex flex-col gap-2 sm:flex-row sm:items-center sm:gap-4">
              <div className="min-w-0 flex-1">
                <p className={`font-medium truncate ${b.undoneAt ? 'text-gray-500 line-through' : 'text-gray-900'}`} title={b.fileName}>{b.fileName}</p>
                <p className="text-xs text-gray-500">
                  {fmtDateShort(b.createdAt)}{b.importedByName && <> by {b.importedByName}</>}
                  {b.firstDay && <> · days {span(b.firstDay, b.lastDay)}</>}
                  {' · '}{count(b.created)} new, {count(b.updated)} changed
                </p>
                {b.undoneAt && <p className="text-xs text-gray-500">Undone {fmtDateShort(b.undoneAt)}{b.undoneByName && <> by {b.undoneByName}</>}</p>}
              </div>
              {canUndo && !b.undoneAt && (
                confirm === b.id ? (
                  <div className="flex items-center gap-2">
                    <span className="text-sm text-gray-700">Undo this import?</span>
                    <Button size="sm" variant="flat" onPress={() => setConfirm(null)} isDisabled={undo.isPending}>Keep</Button>
                    <Button size="sm" color="danger" onPress={() => doUndo(b.id)} isLoading={undo.isPending}>Undo</Button>
                  </div>
                ) : (
                  <Button size="sm" variant="flat" startContent={<FiRotateCcw aria-hidden />} onPress={() => setConfirm(b.id)}>Undo</Button>
                )
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
