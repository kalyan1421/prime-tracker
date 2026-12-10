import { useEffect, useMemo, useState } from 'react';
import { Button, Chip, Input, Spinner, Switch, Tab, Tabs, addToast } from '@heroui/react';
import { Link, useSearchParams } from 'react-router-dom';
import { FiArrowLeft, FiChevronDown, FiChevronLeft, FiChevronRight, FiCopy, FiInfo, FiSearch } from 'react-icons/fi';
import api from '../lib/api';
import { useAuthStore } from '../store/authStore';
import {
  PACE_COLOR, PACE_LABEL, useCampaignBudgets, useSaveCampaignBudgets,
  type BudgetLine, type BudgetSaveRow, type BudgetSheet,
} from '../hooks/useCampaignDays';
import { centralToday } from '../utils/centralTime';
import { errMsg, fmt } from '../utils/fmt';
import { ErrorState } from '../components/ui';
import { channelLabel } from '../utils/channels';

/**
 * Budgets (Ads phase 2, PRD R8 + R9): a monthly budget and a lifetime cap for the whole
 * portfolio, each project, building and unit, and each campaign, with spend so far and
 * how fast it is going. Spend reaches places through each campaign's split.
 */

type Draft = { monthly?: string; lifetime?: string };

const isMonth = (m: string | null): m is string => !!m && /^\d{4}-(0[1-9]|1[0-2])$/.test(m);
const shiftMonth = (m: string, by: number) => {
  const d = new Date(Date.UTC(Number(m.slice(0, 4)), Number(m.slice(5, 7)) - 1 + by, 1));
  return d.toISOString().slice(0, 7);
};
const monthName = (m: string, withYear = true) =>
  new Date(`${m}-01T12:00:00Z`).toLocaleDateString('en-US', { month: 'long', ...(withYear ? { year: 'numeric' } : {}), timeZone: 'UTC' });
const pct = (n: number) => `${Math.round(n * 100)}%`;
const money2 = (n: number) => (Number.isInteger(n) ? String(n) : n.toFixed(2));

const CHILD_WORD: Record<string, string> = { PORTFOLIO: 'Projects', PROJECT: 'Buildings', BUILDING: 'Units' };

export default function CampaignBudgetsPage() {
  const canEdit = useAuthStore((s) => s.hasPermission)('campaign:spend');
  const [params, setParams] = useSearchParams();
  // Read once: recomputed each render, the default month would move at Central midnight on
  // the last day while someone was typing, and take their figures with it.
  const [thisMonth] = useState(() => centralToday().slice(0, 7));
  const month = isMonth(params.get('month')) ? params.get('month')! : thisMonth;
  const [drafts, setDrafts] = useState<Record<string, Draft>>({});
  const unsaved = Object.keys(drafts).length > 0;
  const setMonth = (m: string) => {
    if (m === month) return;
    // Same question the Daily page asks: a month change starts a fresh sheet.
    if (unsaved && !window.confirm('You have unsaved budgets. Discard them?')) return;
    const p = new URLSearchParams(params);
    if (m === thisMonth) p.delete('month'); else p.set('month', m);
    setParams(p, { replace: true });
  };
  const view = params.get('view') === 'campaigns' ? 'campaigns' : 'places';
  const setView = (v: string) => {
    const p = new URLSearchParams(params);
    if (v === 'campaigns') p.set('view', 'campaigns'); else p.delete('view');
    setParams(p, { replace: true });
  };

  const sheetQ = useCampaignBudgets(month);
  const save = useSaveCampaignBudgets();
  const [expanded, setExpanded] = useState<Set<string>>(new Set(['portfolio']));
  const [query, setQuery] = useState('');
  const [showFinished, setShowFinished] = useState(false);
  const [copying, setCopying] = useState(false);
  useEffect(() => { setDrafts({}); }, [month]);
  useEffect(() => {
    if (!unsaved) return;
    const warn = (e: BeforeUnloadEvent) => { e.preventDefault(); e.returnValue = ''; };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [unsaved]);

  const sheet = sheetQ.data;
  const lines = sheet?.lines ?? [];
  const byKey = useMemo(() => new Map(lines.map((l) => [l.key, l])), [lines]);
  const children = useMemo(() => {
    const m = new Map<string, BudgetLine[]>();
    for (const l of lines) {
      if (!l.parentKey) continue;
      m.set(l.parentKey, [...(m.get(l.parentKey) ?? []), l]);
    }
    return m;
  }, [lines]);

  const changes = useMemo(() => buildChanges(drafts, byKey), [drafts, byKey]);
  const invalid = changes.problems.length > 0;

  const setDraft = (key: string, field: keyof Draft, value: string) =>
    setDrafts((d) => ({ ...d, [key]: { ...d[key], [field]: value } }));

  const toggle = (key: string) => setExpanded((s) => {
    const n = new Set(s);
    if (n.has(key)) n.delete(key); else n.add(key);
    return n;
  });

  const copyLastMonth = async () => {
    const prev = shiftMonth(month, -1);
    setCopying(true);
    try {
      const prevSheet: BudgetSheet = (await api.get('/campaigns/budgets', { params: { month: prev } })).data;
      let n = 0;
      const next = { ...drafts };
      for (const pl of prevSheet.lines) {
        const cur = byKey.get(pl.key);
        if (!pl.monthly || !cur || cur.monthly || next[pl.key]?.monthly) continue;
        next[pl.key] = { ...next[pl.key], monthly: money2(pl.monthly.amount) };
        n++;
      }
      setDrafts(next);
      addToast({
        title: n ? `Filled ${n} ${n === 1 ? 'budget' : 'budgets'} from ${monthName(prev, false)}` : `Nothing to copy from ${monthName(prev, false)}`,
        description: n ? 'Check them, then save.' : 'Every budget it had is already set here.',
        color: n ? 'success' : 'default',
      });
    } catch (err) {
      addToast({ title: errMsg(err, 'Could not read last month'), color: 'danger' });
    } finally {
      setCopying(false);
    }
  };

  const submit = async () => {
    if (invalid || changes.rows.length === 0) return;
    try {
      const res = await save.mutateAsync({ month, rows: changes.rows });
      setDrafts({});
      addToast({ title: res.changed === 1 ? '1 budget saved' : `${res.changed} budgets saved`, color: 'success' });
    } catch (err) {
      addToast({ title: errMsg(err, 'Could not save the budgets'), color: 'danger' });
    }
  };

  // Which place rows show: everything under an expanded parent, or, while searching,
  // every match and the rows above it.
  const visiblePlaces = useMemo(() => {
    const out: { line: BudgetLine; depth: number }[] = [];
    const q = query.trim().toLowerCase();
    const matches = new Set<string>();
    if (q) {
      for (const l of lines) {
        if (l.scope === 'CAMPAIGN' || !l.label.toLowerCase().includes(q)) continue;
        let k: string | null = l.key;
        while (k) { matches.add(k); k = byKey.get(k)?.parentKey ?? null; }
      }
    }
    const walk = (key: string, depth: number) => {
      const line = byKey.get(key);
      if (!line) return;
      if (q && !matches.has(key)) return;
      out.push({ line, depth });
      if (q || expanded.has(key)) for (const c of children.get(key) ?? []) walk(c.key, depth + 1);
    };
    walk('portfolio', 0);
    return out;
  }, [lines, byKey, children, expanded, query]);

  const campaignLines = lines.filter((l) => l.scope === 'CAMPAIGN'
    && (showFinished || l.meta?.status !== 'COMPLETED' || l.monthly || l.lifetime || drafts[l.key]));

  const portfolio = byKey.get('portfolio');
  const overPace = lines.filter((l) => l.scope === 'CAMPAIGN' && l.monthly && (l.monthly.status === 'over' || l.monthly.status === 'used')).length;
  const daysLeft = sheet ? sheet.daysInMonth - sheet.daysGone : 0;

  return (
    <div className="p-4 sm:p-6 space-y-4 max-w-7xl mx-auto pb-28">
      <div className="flex items-start justify-between flex-wrap gap-3">
        <div className="min-w-0">
          <Link to="/campaigns" className="text-sm text-blue-700 hover:underline inline-flex items-center gap-1">
            <FiArrowLeft aria-hidden /> Ads & Campaigns
          </Link>
          <h1 className="text-2xl font-semibold text-gray-800 mt-1">Budgets</h1>
          <p className="text-sm text-gray-500 mt-1">
            A monthly budget and a lifetime cap for each project, building, unit and campaign, and how fast spend is going against them.
          </p>
        </div>
        <div className="flex items-center gap-1" role="group" aria-label="Month">
          <Button size="sm" variant="light" isIconOnly aria-label="Previous month" onPress={() => setMonth(shiftMonth(month, -1))}><FiChevronLeft /></Button>
          <span className="text-sm font-medium text-gray-800 min-w-[8.5rem] text-center tabular-nums" aria-live="polite">{monthName(month)}</span>
          <Button size="sm" variant="light" isIconOnly aria-label="Next month" onPress={() => setMonth(shiftMonth(month, 1))}><FiChevronRight /></Button>
          {month !== thisMonth && <Button size="sm" variant="flat" onPress={() => setMonth(thisMonth)}>This month</Button>}
        </div>
      </div>

      <div className="flex items-start gap-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900">
        <FiInfo aria-hidden className="mt-0.5 shrink-0" />
        <p>
          The tracker warns founders and the agency at 80% and 100% of a budget or cap. It can't stop Meta or Google
          spending: lower the budget in the ad platform too.
        </p>
      </div>

      {sheetQ.isLoading ? (
        <div className="py-16 flex justify-center"><Spinner /></div>
      ) : sheetQ.isError || !sheet ? (
        <ErrorState message={errMsg(sheetQ.error, 'Could not load the budgets')} />
      ) : (
        <>
          <div className="grid grid-cols-2 md:grid-cols-4 gap-px bg-gray-200 border border-gray-200 rounded-xl overflow-hidden">
            <Tile label="Portfolio budget" value={portfolio?.monthly ? fmt(portfolio.monthly.amount) : 'Not set'} sub={monthName(month)} />
            <Tile label="Spent" value={fmt(portfolio?.spentMonth ?? 0)} sub={portfolio?.monthly ? `${pct(portfolio.monthly.used)} of the budget` : `${sheet.daysGone} of ${sheet.daysInMonth} days gone`} />
            <Tile
              label="Pace"
              value={portfolio?.monthly && portfolio.monthly.pace != null ? pct(portfolio.monthly.pace) : '—'}
              sub={portfolio?.monthly ? PACE_LABEL[portfolio.monthly.status] : 'Set a portfolio budget to see pace'}
            />
            <Tile
              label="Campaigns ahead of budget"
              value={String(overPace)}
              sub={daysLeft > 0 && month === thisMonth ? `${daysLeft} ${daysLeft === 1 ? 'day' : 'days'} left in ${monthName(month, false)}` : 'Overpacing or used up'}
            />
          </div>

          <div className="flex items-center justify-between flex-wrap gap-2">
            <Tabs aria-label="Budgets by" variant="underlined" selectedKey={view} onSelectionChange={(k) => setView(String(k))}>
              <Tab key="places" title="Projects, buildings, units" />
              <Tab key="campaigns" title="Campaigns" />
            </Tabs>
            {canEdit && (
              <Button size="sm" variant="bordered" startContent={<FiCopy aria-hidden />} onPress={copyLastMonth} isLoading={copying}>
                Copy {monthName(shiftMonth(month, -1), false)}'s budgets
              </Button>
            )}
          </div>

          {view === 'places' ? (
            <div className="space-y-2">
              <Input
                size="sm"
                className="max-w-sm"
                aria-label="Find a project, building or unit"
                placeholder="Find a project, building or unit"
                startContent={<FiSearch aria-hidden className="text-gray-500" />}
                value={query}
                onValueChange={setQuery}
                isClearable
                onClear={() => setQuery('')}
              />
              <BudgetTable>
                {visiblePlaces.map(({ line, depth }) => (
                  <BudgetRow
                    key={line.key}
                    line={line}
                    depth={depth}
                    hasChildren={(children.get(line.key)?.length ?? 0) > 0}
                    expanded={!!query.trim() || expanded.has(line.key)}
                    onToggle={() => toggle(line.key)}
                    draft={drafts[line.key]}
                    onDraft={(f, v) => setDraft(line.key, f, v)}
                    canEdit={canEdit}
                  />
                ))}
                {visiblePlaces.length === 0 && <p className="px-3 py-6 text-sm text-gray-500">Nothing matches “{query}”.</p>}
              </BudgetTable>
            </div>
          ) : (
            <div className="space-y-2">
              <Switch size="sm" isSelected={showFinished} onValueChange={setShowFinished}>Show completed campaigns</Switch>
              <BudgetTable>
                {campaignLines.map((line) => (
                  <BudgetRow
                    key={line.key}
                    line={line}
                    depth={0}
                    hasChildren={false}
                    expanded={false}
                    onToggle={() => {}}
                    draft={drafts[line.key]}
                    onDraft={(f, v) => setDraft(line.key, f, v)}
                    canEdit={canEdit}
                  />
                ))}
                {campaignLines.length === 0 && <p className="px-3 py-6 text-sm text-gray-500">No campaigns yet.</p>}
              </BudgetTable>
            </div>
          )}
        </>
      )}

      {canEdit && (changes.rows.length > 0 || invalid) && (
        <div className="fixed bottom-0 inset-x-0 z-30 border-t border-gray-200 bg-white/95 backdrop-blur px-4 py-3 shadow-[0_-4px_12px_rgba(0,0,0,0.04)]">
          <div className="max-w-7xl mx-auto flex items-center justify-between gap-3 flex-wrap">
            <p className={`text-sm ${invalid ? 'text-rose-700' : 'text-gray-700'}`} role={invalid ? 'alert' : undefined}>
              {invalid ? changes.problems[0] : `${changes.rows.length} ${changes.rows.length === 1 ? 'change' : 'changes'} not saved yet`}
            </p>
            <div className="flex gap-2">
              <Button size="sm" variant="light" onPress={() => setDrafts({})}>Discard</Button>
              <Button size="sm" color="primary" onPress={submit} isLoading={save.isPending} isDisabled={invalid}>Save budgets</Button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

/** Drafts → the rows to send, leaving out anything unchanged. Blank removes a budget. */
function buildChanges(drafts: Record<string, Draft>, byKey: Map<string, BudgetLine>) {
  const rows: BudgetSaveRow[] = [];
  const problems: string[] = [];
  for (const [key, d] of Object.entries(drafts)) {
    const line = byKey.get(key);
    if (!line) continue;
    const row: BudgetSaveRow = { scope: line.scope, scopeId: line.scopeId };
    let changed = false;
    for (const field of ['monthly', 'lifetime'] as const) {
      const raw = d[field];
      if (raw === undefined) continue;
      const current = field === 'monthly' ? line.monthly?.amount ?? null : line.lifetime?.amount ?? null;
      const text = raw.replace(/[$,\s]/g, '');
      if (text === '') {
        if (current != null) { row[field] = null; changed = true; }
        continue;
      }
      const n = Number(text);
      if (!Number.isFinite(n) || n < 0) {
        problems.push(`${line.label}: enter an amount of $0 or more`);
        continue;
      }
      const v = Math.round(n * 100) / 100;
      if (v !== current) { row[field] = v; changed = true; }
    }
    if (changed) rows.push(row);
  }
  return { rows, problems };
}

function Tile({ label, value, sub }: { label: string; value: string; sub: string }) {
  return (
    <div className="bg-white px-4 py-3">
      <span className="block text-xs text-gray-500">{label}</span>
      <span className="block text-2xl font-semibold text-gray-900 tabular-nums mt-1 whitespace-nowrap">{value}</span>
      <span className="block text-xs text-gray-500 mt-1">{sub}</span>
    </div>
  );
}

// The table lays out as a grid from lg up (sidebar open, ~970px of content); below that each
// row is a small card of labelled fields.
const GRID = 'lg:grid lg:grid-cols-[minmax(10rem,1fr)_7.5rem_6.5rem_7.5rem_6rem_7.5rem_6.5rem] lg:gap-x-3 lg:items-center';

function BudgetTable({ children }: { children: React.ReactNode }) {
  return (
    <div className="rounded-xl border border-gray-200 bg-white overflow-hidden">
      <div className={`hidden ${GRID} px-3 py-2 border-b border-gray-100 text-xs font-medium text-gray-500`}>
        <span>Name</span>
        <span>Monthly budget</span>
        <span className="text-right">Spent this month</span>
        <span>Pace</span>
        {/* "Needed" read as a target to hit; it is the most a day can spend and stay on budget. */}
        <span className="text-right" title="Budget left ÷ days left in the month">Per day left</span>
        <span>Lifetime cap</span>
        <span className="text-right">Spent all time</span>
      </div>
      <div className="divide-y divide-gray-100">{children}</div>
    </div>
  );
}

function BudgetRow({ line, depth, hasChildren, expanded, onToggle, draft, onDraft, canEdit }: {
  line: BudgetLine;
  depth: number;
  hasChildren: boolean;
  expanded: boolean;
  onToggle: () => void;
  draft: Draft | undefined;
  onDraft: (field: keyof Draft, value: string) => void;
  canEdit: boolean;
}) {
  const m = line.monthly;
  const lt = line.lifetime;
  const monthlyText = draft?.monthly ?? (m ? money2(m.amount) : '');
  const lifetimeText = draft?.lifetime ?? (lt ? money2(lt.amount) : '');
  const sub = line.scope === 'BUILDING'
    ? `${line.meta?.unitCount ?? 0} ${line.meta?.unitCount === 1 ? 'unit' : 'units'}`
    : line.scope === 'CAMPAIGN'
      ? [channelLabel(line.meta?.channel, line.meta?.channelOther, true), String(line.meta?.status ?? '').toLowerCase()].filter(Boolean).join(' · ')
      : null;
  const childWord = CHILD_WORD[line.scope];
  const childSum = line.childrenMonthly;
  const childOver = childSum != null && m && childSum > m.amount + 0.005;

  return (
    <div className={`px-3 py-2.5 ${GRID} ${depth === 0 && line.scope !== 'CAMPAIGN' ? 'bg-gray-50/60' : ''}`}>
      <div className="flex items-center gap-1.5 min-w-0 mb-2 lg:mb-0" style={{ paddingLeft: `${Math.min(depth, 3) * 1.1}rem` }}>
        {hasChildren ? (
          <button
            type="button"
            onClick={onToggle}
            aria-expanded={expanded}
            aria-label={`${expanded ? 'Hide' : 'Show'} what is under ${line.label}`}
            className="h-6 w-6 shrink-0 inline-flex items-center justify-center rounded text-gray-500 hover:bg-gray-100 focus-visible:outline-2 focus-visible:outline-blue-500"
          >
            {expanded ? <FiChevronDown aria-hidden /> : <FiChevronRight aria-hidden />}
          </button>
        ) : <span className="w-6 shrink-0" aria-hidden />}
        <div className="min-w-0">
          <p className={`text-sm text-gray-900 break-words ${depth === 0 || line.scope === 'PROJECT' ? 'font-semibold' : 'font-medium'}`}>{line.label}</p>
          {sub && <p className="text-xs text-gray-500">{sub}</p>}
        </div>
      </div>

      <div className="grid grid-cols-2 sm:grid-cols-3 gap-x-3 gap-y-2 pl-7 lg:pl-0 lg:contents">
        <Field label="Monthly budget">
          {canEdit ? (
            <Input
              size="sm"
              aria-label={`${line.label} monthly budget`}
              inputMode="decimal"
              placeholder="None"
              startContent={<span className="text-gray-500 text-sm">$</span>}
              value={monthlyText}
              onValueChange={(v) => onDraft('monthly', v)}
              classNames={{ input: 'tabular-nums' }}
            />
          ) : <span className="text-sm tabular-nums text-gray-800">{m ? fmt(m.amount) : <span className="text-gray-500">None</span>}</span>}
          {childWord && childSum != null && (
            <span className={`block text-[11px] mt-0.5 ${childOver ? 'text-amber-700' : 'text-gray-500'}`}>
              {childWord}: {fmt(childSum)}{childOver ? ' (more)' : ''}
            </span>
          )}
        </Field>
        <Field label="Spent this month" right>
          <span className="text-sm tabular-nums text-gray-800">{fmt(line.spentMonth)}</span>
          {m && <span className="block text-[11px] text-gray-500 tabular-nums">{pct(m.used)} used</span>}
        </Field>
        <Field label="Pace">
          {m ? (
            <div className="flex items-center gap-1.5 flex-wrap">
              <Chip size="sm" variant="flat" color={PACE_COLOR[m.status]} className="text-[11px]">{PACE_LABEL[m.status]}</Chip>
              {m.pace != null && <span className="text-xs tabular-nums text-gray-600">{pct(m.pace)}</span>}
            </div>
          ) : <span className="text-sm text-gray-500">—</span>}
        </Field>
        <Field label="Per day left" right>
          <span className="text-sm tabular-nums text-gray-800">
            {m && m.dailyNeeded != null ? fmt(m.dailyNeeded) : <span className="text-gray-500">—</span>}
          </span>
        </Field>
        <Field label="Lifetime cap">
          {canEdit ? (
            <Input
              size="sm"
              aria-label={`${line.label} lifetime cap`}
              inputMode="decimal"
              placeholder="None"
              startContent={<span className="text-gray-500 text-sm">$</span>}
              value={lifetimeText}
              onValueChange={(v) => onDraft('lifetime', v)}
              classNames={{ input: 'tabular-nums' }}
            />
          ) : <span className="text-sm tabular-nums text-gray-800">{lt ? fmt(lt.amount) : <span className="text-gray-500">None</span>}</span>}
        </Field>
        <Field label="Spent all time" right>
          <span className="text-sm tabular-nums text-gray-800">{fmt(line.spentAllTime)}</span>
          {lt && (
            <span className={`block text-[11px] tabular-nums ${lt.used >= 1 ? 'text-rose-700' : lt.used >= 0.8 ? 'text-amber-700' : 'text-gray-500'}`}>
              {pct(lt.used)} of cap
            </span>
          )}
        </Field>
      </div>
    </div>
  );
}

function Field({ label, right, children }: { label: string; right?: boolean; children: React.ReactNode }) {
  return (
    <div className={right ? 'lg:text-right' : ''}>
      <span className="block text-[11px] text-gray-500 mb-0.5 lg:hidden">{label}</span>
      {children}
    </div>
  );
}
