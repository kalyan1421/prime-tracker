import { useEffect, useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import {
  Button, Card, CardBody, Chip, Input, Select, SelectItem, Spinner, Textarea,
  Drawer, DrawerContent, DrawerHeader, DrawerBody,
  ModalContent, ModalHeader, ModalBody, ModalFooter, addToast,
} from '@heroui/react';
import {
  FiDollarSign, FiSearch, FiChevronLeft, FiChevronRight, FiFileText, FiArrowRight, FiFilter,
} from 'react-icons/fi';
import {
  useCollections, useCollectionDeal, useProjects, useBuildings, useDocuments,
  useRecordRentPayment, useClearRentPayment, useGenerateRentInvoices,
  type CollectionRow, type CollectionItem, type CollectionItemState, type MissingRecord,
} from '../hooks/useApi';
import { useAuthStore } from '../store/authStore';
import { LogPaymentModal, PAYMENT_METHOD_LABEL, type PaymentTarget } from '../components/LogPaymentModal';
import { Modal } from '../components/AppModal';
import { FormError } from '../components/FormError';
import { UnitTimeline } from '../components/UnitTimeline';
import { ErrorState, LoadingState, Pagination } from '../components/ui';
import { usePagination } from '../hooks/usePagination';
import { errMsg, fmt, fmtDate, localToday } from '../utils/fmt';

/**
 * Deals & Collections (December plan, phase 5).
 *
 * Renya's "attendance sheet" from the 8 Dec meeting: every sale and lease as a row, grouped
 * by project and building, every month as a column, and in each cell whether that month's
 * rent or installment was paid, and when. Click a month to record what came in; click a deal
 * for its whole record. Replaces the old Receivables widget, which comes back as the Due view.
 *
 * Read-only over the records that own the money. A payment logged here goes through the
 * sale's payment log or the lease's rent ledger, with their checks, so it shows on the sale,
 * the lease and the unit timeline exactly as if it had been entered there.
 */

type StateFilter = '' | 'owed' | 'overdue' | 'due' | 'paid' | 'missing';
type Cell = { row: CollectionRow; month: string; items: CollectionItem[] };
type RentTarget = { row: CollectionRow; item: CollectionItem };
type SaleLogTarget = { saleId: string; target: PaymentTarget };

const PAGE_SIZE = 40;
/** The rent ledger's own list, so a month recorded here reads the same in the Rent panel. */
const RENT_METHODS = ['WIRE', 'CHECK', 'ACH', 'CASH', 'ADJUSTMENT'];
const RENT_METHOD_LABEL: Record<string, string> = { WIRE: 'Wire', CHECK: 'Check', ACH: 'ACH', CASH: 'Cash', ADJUSTMENT: 'Adjustment' };

const DEAL_STATUS: Record<string, string> = {
  LOI_SIGNED: 'LOI signed', UNDER_CONTRACT: 'Under contract', CLOSED: 'Closed',
  ACTIVE: 'Active', EXPIRED: 'Expired', TERMINATED: 'Ended early', DRAFT: 'Draft',
};

const STATE_FILTERS: { key: StateFilter; label: string }[] = [
  { key: '', label: 'All' },
  // The old Receivables view: everything owed now, late or not.
  { key: 'owed', label: 'Owed now' },
  { key: 'overdue', label: 'Overdue' },
  { key: 'due', label: 'Due this month' },
  { key: 'paid', label: 'Paid up' },
  { key: 'missing', label: 'Missing records' },
];

/** Colour is the state: tinted fill, -700 text. Scheduled and not-billed stay plain. */
const STATE_STYLE: Record<CollectionItemState, { label: string; cls: string }> = {
  PAID: { label: 'Paid', cls: 'bg-emerald-50 text-emerald-700 border-emerald-200' },
  PARTIAL: { label: 'Part paid', cls: 'bg-amber-50 text-amber-700 border-amber-200' },
  DUE: { label: 'Due', cls: 'bg-blue-50 text-blue-700 border-blue-200' },
  OVERDUE: { label: 'Overdue', cls: 'bg-rose-50 text-rose-700 border-rose-200' },
  SCHEDULED: { label: 'Scheduled', cls: 'bg-white text-gray-700 border-gray-200' },
  UNBILLED: { label: 'Not billed', cls: 'bg-white text-gray-700 border-dashed border-gray-300' },
  WAIVED: { label: 'Waived', cls: 'bg-gray-50 text-gray-600 border-gray-200' },
  FREE: { label: 'Free month', cls: 'bg-gray-50 text-gray-600 border-gray-200' },
};
const SEVERITY: CollectionItemState[] = ['OVERDUE', 'PARTIAL', 'DUE', 'UNBILLED', 'SCHEDULED', 'PAID', 'WAIVED', 'FREE'];

// ─────── Dates ───────

/** A date typed as a day is read in UTC (the same day everywhere); a timestamp in local time. */
const isDayOnly = (iso: string) => /T(?:00|12):00:00(?:\.000)?Z$/.test(iso);
function day(iso: string | null | undefined, withYear = false): string {
  if (!iso) return '';
  return new Date(iso).toLocaleDateString('en-US', {
    month: 'short', day: 'numeric', ...(withYear ? { year: 'numeric' } : {}),
    ...(isDayOnly(iso) ? { timeZone: 'UTC' } : {}),
  });
}
function monthLabel(m: string, long = false): string {
  return new Date(`${m}-01T00:00:00Z`).toLocaleDateString('en-US', {
    month: long ? 'long' : 'short', year: 'numeric', timeZone: 'UTC',
  });
}
function shiftMonth(m: string, n: number): string {
  const [y, mo] = m.split('-').map(Number);
  return new Date(Date.UTC(y, mo - 1 + n, 1)).toISOString().slice(0, 7);
}

// ─────── Wording ───────

/** "Units 101–106", "Units 203, 204 and 207", "Unit 101", "Whole building". */
export function unitsText(r: Pick<CollectionRow, 'units' | 'wholeBuilding'>): string {
  if (r.wholeBuilding || r.units.length === 0) return 'Whole building';
  if (r.units.length === 1) return `Unit ${r.units[0].unitNumber}`;
  const nums = r.units.map((u) => u.unitNumber);
  const ints = nums.map((n) => (/^\d+$/.test(n) ? Number(n) : NaN));
  const unique = [...new Set(ints)];
  const consecutive = unique.length === ints.length && ints.every((n, i) => !Number.isNaN(n) && (i === 0 || n === ints[i - 1] + 1));
  if (consecutive) return `Units ${nums[0]}–${nums[nums.length - 1]}`;
  const shown = [...new Set(nums)];
  if (shown.length <= 3) return `Units ${shown.slice(0, -1).join(', ')} and ${shown[shown.length - 1]}`;
  return `Units ${shown.slice(0, 3).join(', ')} +${shown.length - 3}`;
}

/** The one line that says where a deal stands. */
export function statusLine(r: CollectionRow): string {
  if (r.kind === 'SALE') {
    if (r.state === 'NO_SCHEDULE') {
      return r.dealStatus === 'CLOSED'
        ? `Closed${r.dates.closing ? ` on ${day(r.dates.closing, true)}` : ''} · no payment schedule recorded`
        : 'No payment schedule yet';
    }
    if (r.state === 'FULLY_PAID') return r.lastPaidAt ? `Fully paid on ${day(r.lastPaidAt, true)}` : 'Fully paid';
    const parts = r.paidCount === r.count
      ? ['Every installment paid']
      : [`${r.paidCount} of ${r.count} paid`, `${fmt(r.balance)} open`];
    if (r.overdue > 0 && r.overdueSince) parts.push(`${fmt(r.overdue)} overdue since ${day(r.overdueSince, true)}`);
    else if (r.nextDue) parts.push(`next due ${day(r.nextDue, true)}`);
    if (r.unscheduled > 0) parts.push(`${fmt(r.unscheduled)} of the price has no installment yet`);
    return parts.join(' · ');
  }
  if (r.state === 'NO_SCHEDULE') return 'No rent ledger yet';
  if (r.state === 'ENDED') return `Ended${r.dates.endedOn ? ` ${day(r.dates.endedOn, true)}` : ''} · nothing owed`;
  const parts: string[] = [];
  if (r.overdue > 0 && r.overdueSince) parts.push(`${fmt(r.overdue)} overdue since ${day(r.overdueSince, true)}`);
  parts.push(r.paidThrough ? `paid through ${monthLabel(r.paidThrough)}` : 'no month paid in full yet');
  if (r.overdue === 0 && r.nextDue) parts.push(`next due ${day(r.nextDue, true)}`);
  if (r.dealStatus !== 'ACTIVE' && r.dates.endedOn) parts.push(`ended ${day(r.dates.endedOn, true)}`);
  const line = parts.join(' · ');
  return line.charAt(0).toUpperCase() + line.slice(1);
}

const lineTone = (r: CollectionRow) =>
  r.state === 'OVERDUE' ? 'text-rose-700'
    : r.state === 'DUE' ? 'text-blue-700'
      : r.state === 'FULLY_PAID' || r.state === 'PAID_UP' || r.state === 'ENDED' ? 'text-emerald-700'
        : 'text-gray-600';

function depositText(d: CollectionRow['deposit']): { main: string; sub?: string; tone?: string } {
  if (!d) return { main: '—' };
  if (d.state === 'UNTRACKED') return { main: `${fmt(d.amount)} agreed`, sub: 'not tracked' };
  if (d.state === 'WAIVED') return { main: 'Waived' };
  if (d.state === 'PAID') return { main: `${fmt(d.amount)} paid`, tone: 'text-emerald-700' };
  if (d.state === 'PARTIAL') return { main: `${fmt(d.paid)} of ${fmt(d.amount)}`, tone: 'text-amber-700' };
  return { main: `${fmt(d.amount)} open`, tone: 'text-rose-700' };
}

/** What one month cell says: the worst state wins the colour; the counts say the rest. */
export function cellSummary(items: CollectionItem[]): { state: CollectionItemState | 'OUTGOING'; title: string; detail: string } {
  const owed = items.filter((i) => !i.outgoing);
  if (owed.length === 0) {
    return { state: 'OUTGOING', title: 'Paid to tenant', detail: fmt(items.reduce((t, i) => t + i.amount, 0)) };
  }
  const worst = SEVERITY.find((s) => owed.some((i) => i.state === s))!;
  if (owed.length === 1) {
    const i = owed[0];
    const label = i.source === 'INSTALLMENT' || i.source === 'OBLIGATION' ? i.label : '';
    switch (i.state) {
      case 'PAID': return { state: 'PAID', title: `Paid${i.paidAt ? ` ${day(i.paidAt)}` : ''}`, detail: label || fmt(i.paid) };
      case 'PARTIAL': return { state: 'PARTIAL', title: 'Part paid', detail: `${fmt(i.paid)} of ${fmt(i.amount)}` };
      case 'OVERDUE': return { state: 'OVERDUE', title: 'Overdue', detail: `${fmt(i.amount - i.paid)}${label ? ` · ${label}` : ''}` };
      case 'DUE': return { state: 'DUE', title: `Due ${day(i.dueDate)}`, detail: `${fmt(i.amount)}${label ? ` · ${label}` : ''}` };
      case 'SCHEDULED': return { state: 'SCHEDULED', title: i.dueDate ? `Due ${day(i.dueDate)}` : 'Scheduled', detail: `${fmt(i.amount)}${label ? ` · ${label}` : ''}` };
      case 'UNBILLED': return { state: 'UNBILLED', title: 'Not billed', detail: fmt(i.amount) };
      default: return { state: i.state, title: STATE_STYLE[i.state].label, detail: label };
    }
  }
  const counts = SEVERITY
    .map((s) => [s, owed.filter((i) => i.state === s).length] as const)
    .filter(([, n]) => n > 0)
    .map(([s, n]) => `${n} ${STATE_STYLE[s].label.toLowerCase()}`);
  const units = new Set(owed.map((i) => i.unitLabel).filter(Boolean)).size;
  const what = units > 1 ? `${units} units` : `${owed.length} items`;
  return counts.length === 1
    ? { state: worst, title: STATE_STYLE[worst].label, detail: `${what} · ${fmt(owed.reduce((t, i) => t + i.amount, 0))}` }
    : { state: worst, title: counts.slice(0, 2).join(' · '), detail: what };
}

// ─────── Page ───────

export default function DealsCollectionsPage() {
  const [sp, setSp] = useSearchParams();
  const stateFilter = (sp.get('state') ?? '') as StateFilter;
  const projectId = sp.get('project') ?? '';
  const buildingId = sp.get('building') ?? '';
  const kind = sp.get('kind') ?? '';
  const from = sp.get('from') ?? '';
  const [search, setSearch] = useState('');
  const setParam = (key: string, value: string) => setSp((p) => {
    if (value) p.set(key, value); else p.delete(key);
    if (key === 'project') p.delete('building');
    return p;
  }, { replace: true });

  const feedQ = useCollections({
    from: from || undefined, to: from ? shiftMonth(from, 5) : undefined,
    projectId: projectId || undefined, buildingId: buildingId || undefined, kind: kind || undefined,
  });
  const { data: projectsData } = useProjects();
  const projects: any[] = Array.isArray(projectsData) ? projectsData : (projectsData as any)?.data ?? [];
  const { data: buildingsData } = useBuildings(projectId);
  const buildings: any[] = Array.isArray(buildingsData) ? buildingsData : (buildingsData as any)?.data ?? [];

  const [openRowKey, setOpenRowKey] = useState<string | null>(null);
  const [cell, setCell] = useState<Cell | null>(null);
  const [rentTarget, setRentTarget] = useState<RentTarget | null>(null);
  const [saleLog, setSaleLog] = useState<SaleLogTarget | null>(null);

  const feed = feedQ.data;
  const months = feed?.months ?? [];
  const thisMonth = feed?.today.slice(0, 7) ?? localToday().slice(0, 7);
  const q = search.trim().toLowerCase();

  const rows = useMemo(() => (feed?.rows ?? []).filter((r) => {
    if (stateFilter === 'overdue' && r.state !== 'OVERDUE') return false;
    if (stateFilter === 'owed' && !(r.overdue > 0 || r.dueNow > 0)) return false;
    if (stateFilter === 'due' && !(r.dueNow > 0)) return false;
    if (stateFilter === 'paid' && !['PAID_UP', 'FULLY_PAID', 'ENDED'].includes(r.state)) return false;
    if (q) {
      const hay = [r.party, r.project.name, r.building?.name, ...r.units.map((u) => u.unitNumber)].join(' ').toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  }), [feed, stateFilter, q]);

  const missing = useMemo(() => (feed?.missing ?? []).filter((m) => !q
    || [m.unitNumber, m.building.name, m.project.name].join(' ').toLowerCase().includes(q)), [feed, q]);

  const { page, setPage, totalPages, paged, total } = usePagination(rows, PAGE_SIZE, [stateFilter, projectId, buildingId, kind, q]);
  // The panel follows the live row, so a payment logged from it shows straight away.
  const openRow = openRowKey ? feed?.rows.find((r) => r.key === openRowKey) ?? null : null;

  const overdueDeals = (feed?.rows ?? []).filter((r) => r.state === 'OVERDUE').length;
  const dueDeals = (feed?.rows ?? []).filter((r) => r.dueNow > 0).length;
  const toggle = (f: StateFilter) => setParam('state', stateFilter === f ? '' : f);

  const actions = {
    onLog: (item: CollectionItem) => {
      setCell(null);
      setSaleLog({ saleId: item.dealId, target: { id: item.id, label: item.label, amount: item.amount, paidAmount: item.paid } });
    },
    onRecordRent: (row: CollectionRow, item: CollectionItem) => { setCell(null); setRentTarget({ row, item }); },
  };

  return (
    <div>
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 mb-4 sm:mb-6">
        <div>
          <h1 className="text-xl sm:text-2xl font-bold text-gray-900 flex items-center gap-2">
            <FiDollarSign className="text-primary" />
            Deals &amp; Collections
          </h1>
          <p className="text-sm text-gray-500 mt-0.5">
            Every sale and lease by month: what was due, what came in, and when.
          </p>
        </div>
      </div>

      {feedQ.isLoading ? <LoadingState message="Loading deals…" /> : feedQ.isError || !feed ? (
        <ErrorState message={errMsg(feedQ.error, 'Could not load deals and collections')} />
      ) : (
        <>
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 mb-4">
            <Tile
              label="Overdue" value={fmt(feed.totals.overdue)}
              sub={`${overdueDeals} ${overdueDeals === 1 ? 'deal' : 'deals'} behind`}
              tone={feed.totals.overdue > 0 ? 'text-rose-700' : 'text-gray-900'}
              active={stateFilter === 'overdue'} onPress={() => toggle('overdue')}
            />
            <Tile
              label="Due this month" value={fmt(feed.totals.dueNow)}
              sub={`${dueDeals} ${dueDeals === 1 ? 'deal' : 'deals'}, not late yet`}
              active={stateFilter === 'due'} onPress={() => toggle('due')}
            />
            <Tile
              label={`Collected in ${monthLabel(thisMonth)}`} value={fmt(feed.totals.collectedThisMonth)}
              sub="Rent, installments and deposits"
            />
            <Tile
              label="Missing records" value={String(feed.totals.missing)}
              sub="Marked sold or leased, no deal recorded"
              tone={feed.totals.missing > 0 ? 'text-amber-700' : 'text-gray-900'}
              active={stateFilter === 'missing'} onPress={() => toggle('missing')}
            />
          </div>

          <Card shadow="sm" className="mb-4">
            <CardBody className="gap-3">
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:flex gap-3 items-end">
                <div className="w-full lg:flex-1 lg:min-w-48">
                  <Input
                    size="sm" aria-label="Search deals"
                    placeholder="Search buyer, tenant, unit, building…"
                    startContent={<FiSearch className="text-gray-400" />}
                    value={search} onValueChange={setSearch} isClearable onClear={() => setSearch('')}
                  />
                </div>
                <Select
                  size="sm" aria-label="Project" placeholder="All projects" className="w-full lg:w-52"
                  selectedKeys={projectId ? [projectId] : []}
                  onSelectionChange={(k) => setParam('project', (Array.from(k)[0] as string) || '')}
                >
                  {projects.map((p) => <SelectItem key={p.id}>{p.name}</SelectItem>)}
                </Select>
                <Select
                  size="sm" aria-label="Building" placeholder={projectId ? 'All buildings' : 'Pick a project first'}
                  className="w-full lg:w-44" isDisabled={!projectId}
                  selectedKeys={buildingId ? [buildingId] : []}
                  onSelectionChange={(k) => setParam('building', (Array.from(k)[0] as string) || '')}
                >
                  {buildings.map((b) => <SelectItem key={b.id}>{b.name}</SelectItem>)}
                </Select>
                <Select
                  size="sm" aria-label="Sales or leases" className="w-full lg:w-40"
                  selectedKeys={[kind || 'ALL']}
                  disallowEmptySelection
                  onSelectionChange={(k) => { const v = Array.from(k)[0] as string; setParam('kind', v === 'ALL' ? '' : v); }}
                >
                  <SelectItem key="ALL">Sales and leases</SelectItem>
                  {feed.canSeeSales ? <SelectItem key="SALE">Sales only</SelectItem> : null}
                  {feed.canSeeLeases ? <SelectItem key="LEASE">Leases only</SelectItem> : null}
                </Select>
              </div>
              <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="Show">
                {STATE_FILTERS.map((f) => (
                  <button
                    key={f.key || 'all'} type="button" aria-pressed={stateFilter === f.key}
                    onClick={() => setParam('state', f.key)}
                    className={`px-3 py-1 rounded-full text-xs font-medium border transition-colors ${
                      stateFilter === f.key
                        ? 'bg-primary text-white border-primary'
                        : 'bg-white text-gray-700 border-gray-200 hover:border-gray-300'
                    }`}
                  >
                    {f.label}
                    {f.key === 'missing' && feed.totals.missing > 0 ? ` ${feed.totals.missing}` : ''}
                  </button>
                ))}
              </div>
            </CardBody>
          </Card>

          {stateFilter === 'missing' ? (
            <MissingRecords items={missing} />
          ) : (
            <>
              <div className="flex flex-wrap items-center justify-between gap-2 mb-2">
                <div className="flex items-center gap-1">
                  <Button isIconOnly size="sm" variant="flat" aria-label="Earlier months"
                    onPress={() => setParam('from', shiftMonth(months[0], -3))}>
                    <FiChevronLeft />
                  </Button>
                  <span className="text-sm font-medium text-gray-800 px-2 whitespace-nowrap">
                    {months.length ? `${monthLabel(months[0])} – ${monthLabel(months[months.length - 1])}` : ''}
                  </span>
                  <Button isIconOnly size="sm" variant="flat" aria-label="Later months"
                    onPress={() => setParam('from', shiftMonth(months[0], 3))}>
                    <FiChevronRight />
                  </Button>
                  {from ? <Button size="sm" variant="light" onPress={() => setParam('from', '')}>Back to this month</Button> : null}
                  {feedQ.isFetching ? <Spinner size="sm" className="ml-1" aria-label="Updating" /> : null}
                </div>
                <p className="text-xs text-gray-500">Click a month to record a payment, or a deal to see all of it.</p>
              </div>

              {rows.length === 0 ? (
                <Card shadow="sm"><CardBody>
                  <div className="text-center py-10 text-gray-500">
                    <FiFilter className="mx-auto text-3xl mb-2" />
                    <p>{feed.rows.length === 0 ? 'No sales or leases to show here yet.' : 'No deals match these filters.'}</p>
                  </div>
                </CardBody></Card>
              ) : (
                <Card shadow="sm">
                  <CardBody className="p-0">
                    {/* Months come straight after the unit, totals at the end, like an
                        attendance sheet. With the totals first, a 1280 or 1366 laptop showed
                        only Sep to Nov and the current month was off the edge (audit, 9 Dec
                        2026). The unit's own line already says what is open and overdue. */}
                    <div className="responsive-table-wrap">
                      <table className="w-full text-sm border-separate border-spacing-0">
                        <thead>
                          <tr className="text-left text-[11px] uppercase tracking-wide text-gray-500">
                            <th scope="col" className="sticky left-0 z-20 bg-gray-50 px-3 py-2 border-b border-r border-gray-200 min-w-[15rem]">Unit and deal</th>
                            {months.map((m) => (
                              <th key={m} scope="col"
                                className={`px-2 py-2 border-b border-gray-200 min-w-[6.75rem] whitespace-nowrap ${m === thisMonth ? 'bg-blue-50 text-blue-700' : 'bg-gray-50'}`}>
                                {monthLabel(m)}{m === thisMonth ? ' · now' : ''}
                              </th>
                            ))}
                            <th scope="col" className="bg-gray-50 px-3 py-2 border-b border-gray-200 text-right whitespace-nowrap">Price / paid</th>
                            <th scope="col" className="bg-gray-50 px-3 py-2 border-b border-gray-200 whitespace-nowrap">Deposit</th>
                            <th scope="col" className="bg-gray-50 px-3 py-2 border-b border-gray-200 text-right whitespace-nowrap">Balance</th>
                          </tr>
                        </thead>
                        <tbody>
                          {paged.map((r, i) => {
                            const prev = paged[i - 1];
                            const heading = !prev || prev.project.id !== r.project.id || prev.building?.id !== r.building?.id;
                            return (
                              <DealRow
                                key={r.key} row={r} months={months} thisMonth={thisMonth}
                                heading={heading ? `${r.project.name}${r.building ? ` · ${r.building.name}` : ''}` : null}
                                onOpen={() => setOpenRowKey(r.key)}
                                onCell={(month, items) => setCell({ row: r, month, items })}
                              />
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                  </CardBody>
                </Card>
              )}
              <Pagination
                page={page} totalPages={totalPages} total={total} pageSize={PAGE_SIZE} itemLabel="deals"
                onPrev={() => setPage((p) => p - 1)} onNext={() => setPage((p) => p + 1)}
              />
            </>
          )}
        </>
      )}

      <CellDialog cell={cell} onClose={() => setCell(null)} {...actions} />
      <RecordRentModal target={rentTarget} onClose={() => setRentTarget(null)} />
      <LogPaymentModal saleId={saleLog?.saleId ?? ''} target={saleLog?.target ?? null} onClose={() => setSaleLog(null)} />
      <DealDrawer row={openRow} onClose={() => setOpenRowKey(null)} {...actions} />
    </div>
  );
}

function Tile({ label, value, sub, tone = 'text-gray-900', active, onPress }: {
  label: string; value: string; sub: string; tone?: string; active?: boolean; onPress?: () => void;
}) {
  const body = (
    <>
      <div className="text-xs font-medium text-gray-600">{label}</div>
      <div className={`text-xl font-bold mt-0.5 ${tone}`}>{value}</div>
      <div className="text-xs text-gray-500 mt-0.5">{sub}</div>
    </>
  );
  const base = 'rounded-xl border bg-white p-3 text-left';
  if (!onPress) return <div className={`${base} border-gray-200`}>{body}</div>;
  return (
    <button
      type="button" aria-pressed={!!active} onClick={onPress}
      className={`${base} transition-colors ${active ? 'border-primary ring-1 ring-primary' : 'border-gray-200 hover:border-gray-300'}`}
    >
      {body}
    </button>
  );
}

// ─────── The sheet ───────

function DealRow({ row: r, months, thisMonth, heading, onOpen, onCell }: {
  row: CollectionRow; months: string[]; thisMonth: string; heading: string | null;
  onOpen: () => void; onCell: (month: string, items: CollectionItem[]) => void;
}) {
  const dep = depositText(r.deposit);
  const u = r.units[0];
  const unitType = r.units.length === 1 && u?.unitType
    ? u.unitType.replace(/_/g, ' ').toLowerCase().replace(/^\w/, (c) => c.toUpperCase())
    : r.units.length > 1 ? `${new Set(r.units.map((x) => x.unitNumber)).size} units ${r.kind === 'SALE' ? 'sold' : 'let'} together` : null;
  const cellCls = 'px-3 py-2 border-b border-gray-100 align-top group-hover:bg-gray-50';
  return (
    <>
      {heading ? (
        <tr>
          <td colSpan={4 + months.length} className="bg-gray-100 px-3 py-1.5 text-xs font-semibold text-gray-700 border-b border-gray-200">
            <span className="sticky left-3">{heading}</span>
          </td>
        </tr>
      ) : null}
      <tr className="group">
        <td className="px-3 py-2 border-b border-r border-gray-100 align-top sticky left-0 z-10 bg-white group-hover:bg-gray-50 min-w-[15rem] max-w-[19rem]">
          <button type="button" onClick={onOpen} className="text-left w-full" aria-label={`Open ${unitsText(r)}, ${r.party}`}>
            <span className="flex items-center gap-1.5 flex-wrap">
              <span className="font-semibold text-gray-900 whitespace-nowrap">{unitsText(r)}</span>
              {unitType ? <span className="text-xs text-gray-500 whitespace-nowrap">{unitType}</span> : null}
              <Chip size="sm" variant="flat" color={r.kind === 'SALE' ? 'secondary' : 'primary'} className="h-5 text-[11px]">
                {r.kind === 'SALE' ? 'Sale' : 'Lease'}
              </Chip>
              {r.dealStatus !== 'CLOSED' && r.dealStatus !== 'ACTIVE' ? (
                <Chip size="sm" variant="flat" className="h-5 text-[11px]">{DEAL_STATUS[r.dealStatus] ?? r.dealStatus}</Chip>
              ) : null}
            </span>
            <span className="block text-sm text-gray-800 truncate">{r.party}</span>
            <span className={`block text-xs mt-0.5 line-clamp-2 ${lineTone(r)}`}>{statusLine(r)}</span>
          </button>
        </td>
        {months.map((m) => {
          const items = r.months[m] ?? [];
          return (
            <td key={m} className={`px-1.5 py-1.5 border-b border-gray-100 align-top ${m === thisMonth ? 'bg-blue-50' : ''}`}>
              {items.length ? <MonthCell month={m} items={items} onOpen={() => onCell(m, items)} /> : null}
            </td>
          );
        })}
        <td className={`${cellCls} text-right whitespace-nowrap`}>
          <span className="block text-gray-900">
            {r.price == null ? '—' : r.kind === 'LEASE' ? <>{fmt(r.price)}<span className="text-xs text-gray-500">/mo</span></> : fmt(r.price)}
          </span>
          <span className="block text-xs text-gray-500">{fmt(r.paidToDate)} paid</span>
        </td>
        <td className={`${cellCls} whitespace-nowrap`}>
          <span className={`block ${dep.tone ?? 'text-gray-900'}`}>{dep.main}</span>
          {dep.sub ? <span className="block text-xs text-gray-500">{dep.sub}</span> : null}
          {r.kind === 'LEASE' && r.prepaid ? <span className="block text-xs text-gray-600">{fmt(r.prepaid)} prepaid</span> : null}
        </td>
        <td className={`${cellCls} text-right whitespace-nowrap`}>
          <span className="block font-medium text-gray-900">{fmt(r.balance)}</span>
          {r.overdue > 0 ? <span className="block text-xs text-rose-700">{fmt(r.overdue)} overdue</span> : null}
          {r.unscheduled > 0 ? <span className="block text-xs text-amber-700">+{fmt(r.unscheduled)} not scheduled</span> : null}
        </td>
      </tr>
    </>
  );
}

function MonthCell({ month, items, onOpen }: { month: string; items: CollectionItem[]; onOpen: () => void }) {
  const s = cellSummary(items);
  const cls = s.state === 'OUTGOING' ? 'bg-purple-50 text-purple-700 border-purple-200' : STATE_STYLE[s.state].cls;
  return (
    <button
      type="button" onClick={onOpen}
      aria-label={`${monthLabel(month, true)}: ${s.title}${s.detail ? `, ${s.detail}` : ''}`}
      className={`w-full text-left rounded-md border px-2 py-1 leading-tight hover:shadow-sm focus-visible:outline-2 focus-visible:outline-primary ${cls}`}
    >
      <span className="block text-xs font-semibold whitespace-nowrap">{s.title}</span>
      {s.detail ? <span className="block text-[11px] truncate max-w-[6.5rem]">{s.detail}</span> : null}
    </button>
  );
}

// ─────── One item, with what can be done about it ───────

function ItemLine({ row, item, onLog, onRecordRent, showMonth }: {
  row: CollectionRow; item: CollectionItem; showMonth?: boolean;
  onLog: (item: CollectionItem) => void;
  onRecordRent: (row: CollectionRow, item: CollectionItem) => void;
}) {
  const { hasPermission } = useAuthStore();
  const generate = useGenerateRentInvoices();
  const style = item.outgoing ? { label: item.state === 'PAID' ? 'Paid out' : 'To pay out', cls: 'bg-purple-50 text-purple-700 border-purple-200' } : STATE_STYLE[item.state];
  const title = item.source === 'RENT'
    ? `${showMonth && item.month ? `${monthLabel(item.month, true)} rent` : item.label}${item.unitLabel ? ` · Unit ${item.unitLabel}` : ''}`
    : `${item.label}${item.unitLabel ? ` · Unit ${item.unitLabel}` : ''}`;
  const unitId = (item.unitLabel ? row.units.find((u) => u.unitNumber === item.unitLabel) : row.units[0])?.id;
  const unitHref = unitId ? `/projects/${row.project.id}/units/${unitId}` : null;
  const owesSomething = item.state !== 'PAID' && item.state !== 'WAIVED' && item.state !== 'FREE';

  const bill = async () => {
    try {
      await generate.mutateAsync({ leaseId: item.dealId });
      addToast({ title: 'Rent billed up to today', color: 'success' });
    } catch (e) {
      addToast({ title: errMsg(e, 'Could not bill the rent'), color: 'danger' });
    }
  };

  let action: React.ReactNode = null;
  if (item.source === 'INSTALLMENT' && owesSomething && hasPermission('payment:log')) {
    action = <Button size="sm" color="primary" variant="flat" onPress={() => onLog(item)}>Log payment</Button>;
  } else if (item.source === 'RENT' && !item.projected && item.state !== 'WAIVED' && item.state !== 'FREE' && hasPermission('rent:collect')) {
    action = (
      <Button size="sm" color="primary" variant={item.state === 'PAID' ? 'light' : 'flat'} onPress={() => onRecordRent(row, item)}>
        {item.state === 'PAID' ? 'Correct' : 'Record rent'}
      </Button>
    );
  } else if (item.source === 'RENT' && item.state === 'UNBILLED' && hasPermission('rent:collect')) {
    action = <Button size="sm" color="primary" variant="flat" isLoading={generate.isPending} onPress={bill}>Bill this month</Button>;
  } else if (item.source === 'OBLIGATION' && owesSomething && unitHref) {
    action = (
      <Button as={Link} to={`${unitHref}?tab=overview`} size="sm" variant="light" endContent={<FiArrowRight />}>
        Record on the lease
      </Button>
    );
  }

  const receipts = item.receipts ?? [];
  return (
    <li className="py-2.5 flex items-start gap-3">
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-2 flex-wrap">
          <span className="text-sm font-medium text-gray-900">{title}</span>
          <span className={`inline-block rounded border px-1.5 text-[11px] font-semibold ${style.cls}`}>{style.label}</span>
        </div>
        <p className="text-xs text-gray-600 mt-0.5">
          {fmt(item.amount)}
          {item.dueDate ? ` · due ${day(item.dueDate, true)}` : owesSomething ? ' · due when its milestone is reached' : ''}
          {item.paid > 0 && item.paid < item.amount ? ` · ${fmt(item.paid)} paid` : ''}
          {item.paid > item.amount && item.amount > 0 ? ` · ${fmt(item.paid)} received` : ''}
        </p>
        {receipts.length > 1 ? (
          <ul className="mt-1 space-y-0.5">
            {receipts.map((rc, i) => (
              <li key={i} className="text-xs text-gray-600">
                {fmt(rc.amount)} on {day(rc.paidAt, true)}
                {rc.method ? ` · ${PAYMENT_METHOD_LABEL[rc.method] ?? RENT_METHOD_LABEL[rc.method] ?? rc.method}` : ''}
                {rc.reference ? ` · ${rc.reference}` : ''}
              </li>
            ))}
          </ul>
        ) : item.paidAt && item.paid > 0 ? (
          <p className="text-xs text-gray-600">
            {item.outgoing ? 'Paid out' : 'Received'} {day(item.paidAt, true)}
            {item.method ? ` · ${PAYMENT_METHOD_LABEL[item.method] ?? RENT_METHOD_LABEL[item.method] ?? item.method}` : ''}
            {item.reference ? ` · ${item.reference}` : ''}
          </p>
        ) : null}
        {item.source === 'RENT' && item.projected && item.state === 'SCHEDULED' ? (
          <p className="text-xs text-gray-500 mt-0.5">
            Billed when the month starts. Rent received early can be recorded on the current month; anything over
            that month's rent shows as prepaid.
          </p>
        ) : null}
        {item.state === 'UNBILLED' ? (
          <p className="text-xs text-gray-500 mt-0.5">This month has started but the rent ledger has no entry for it yet.</p>
        ) : null}
      </div>
      {action ? <div className="shrink-0">{action}</div> : null}
    </li>
  );
}

function CellDialog({ cell, onClose, onLog, onRecordRent }: {
  cell: Cell | null; onClose: () => void;
  onLog: (item: CollectionItem) => void;
  onRecordRent: (row: CollectionRow, item: CollectionItem) => void;
}) {
  return (
    <Modal isOpen={!!cell} onClose={onClose} size="lg">
      <ModalContent>
        {cell ? (
          <>
            <ModalHeader className="flex flex-col gap-0.5">
              <span>{monthLabel(cell.month, true)}</span>
              <span className="text-sm font-normal text-gray-600">{cell.row.party} · {unitsText(cell.row)}</span>
            </ModalHeader>
            <ModalBody>
              <ul className="divide-y divide-gray-100">
                {cell.items.map((i) => (
                  <ItemLine key={i.id} row={cell.row} item={i} onLog={onLog} onRecordRent={onRecordRent} />
                ))}
              </ul>
            </ModalBody>
            <ModalFooter>
              <Button variant="light" onPress={onClose}>Close</Button>
            </ModalFooter>
          </>
        ) : null}
      </ModalContent>
    </Modal>
  );
}

// ─────── Recording a month's rent ───────

const EMPTY_RENT = { amountPaid: '', paidAt: '', method: '', reference: '', notes: '' };

/**
 * The month's TOTAL received, as the rent ledger keeps it: it replaces what was recorded,
 * it is not added to it, so a resubmitted form can never double a month. Zero clears it.
 */
function RecordRentModal({ target, onClose }: { target: RentTarget | null; onClose: () => void }) {
  const record = useRecordRentPayment();
  const clear = useClearRentPayment();
  const [form, setForm] = useState(EMPTY_RENT);
  const [err, setErr] = useState<string | null>(null);
  const set = (k: keyof typeof EMPTY_RENT, v: string) => { setForm((f) => ({ ...f, [k]: v })); setErr(null); };

  useEffect(() => {
    if (!target) return;
    const { item } = target;
    setForm({
      ...EMPTY_RENT,
      amountPaid: String(item.paid > 0 ? item.paid : item.amount),
      paidAt: item.paidAt ? item.paidAt.slice(0, 10) : localToday(),
      method: item.method ?? '',
      reference: item.reference ?? '',
    });
    setErr(null);
  }, [target]);

  const submit = async () => {
    if (!target) return;
    const amount = Number(form.amountPaid);
    if (form.amountPaid.trim() === '' || !Number.isFinite(amount) || amount < 0) { setErr('Enter an amount of zero or more'); return; }
    if (form.paidAt && form.paidAt > localToday()) { setErr('Rent received cannot be dated in the future'); return; }
    const scope = { leaseId: target.item.dealId, invoiceId: target.item.id };
    try {
      if (amount === 0) {
        await clear.mutateAsync(scope);
        addToast({ title: 'Payment cleared', color: 'success' });
      } else {
        await record.mutateAsync({
          ...scope,
          data: {
            amountPaid: amount,
            paidAt: form.paidAt ? new Date(form.paidAt).toISOString() : undefined,
            method: form.method || undefined,
            reference: form.reference.trim() || undefined,
            notes: form.notes.trim() || undefined,
          },
        });
        addToast({ title: 'Rent recorded', color: 'success' });
      }
      onClose();
    } catch (e) {
      setErr(errMsg(e, 'Could not record the rent'));
    }
  };

  const item = target?.item;
  return (
    <Modal isOpen={!!target} onClose={onClose} size="lg">
      <ModalContent>
        <ModalHeader className="flex flex-col gap-0.5">
          <span>Rent for {item?.month ? monthLabel(item.month, true) : ''}</span>
          <span className="text-sm font-normal text-gray-600">
            {target?.row.party}{item?.unitLabel ? ` · Unit ${item.unitLabel}` : target ? ` · ${unitsText(target.row)}` : ''} · {fmt(item?.amount)} due {day(item?.dueDate, true)}
          </span>
        </ModalHeader>
        <ModalBody>
          <FormError message={err} />
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <Input
              type="number" label="Total received for the month ($)" value={form.amountPaid} autoFocus
              onValueChange={(v) => set('amountPaid', v)}
              isInvalid={!!err && !(Number(form.amountPaid) >= 0)}
            />
            <Input
              type="date" label="Received on" value={form.paidAt} max={localToday()}
              onValueChange={(v) => set('paidAt', v)}
              isInvalid={!!err && !!form.paidAt && form.paidAt > localToday()}
            />
            <Select
              label="Method (optional)" selectedKeys={form.method ? [form.method] : []}
              onSelectionChange={(k) => set('method', (Array.from(k)[0] as string) || '')}
            >
              {RENT_METHODS.map((m) => <SelectItem key={m}>{RENT_METHOD_LABEL[m]}</SelectItem>)}
            </Select>
            <Input
              label="Reference (optional)" placeholder="Check no., wire ref" maxLength={120}
              value={form.reference} onValueChange={(v) => set('reference', v)}
            />
          </div>
          <Textarea label="Note (optional)" minRows={1} maxLength={1000} value={form.notes} onValueChange={(v) => set('notes', v)} />
          <p className="text-xs text-gray-500">
            Enter the whole amount received for this month. It replaces what was recorded before rather than
            adding to it; anything over the month's rent shows as prepaid. Enter 0 to clear a mistake.
          </p>
        </ModalBody>
        <ModalFooter>
          <Button variant="light" onPress={onClose}>Cancel</Button>
          <Button color="primary" onPress={submit} isLoading={record.isPending || clear.isPending}>Save</Button>
        </ModalFooter>
      </ModalContent>
    </Modal>
  );
}

// ─────── The side panel ───────

function DealDrawer({ row, onClose, onLog, onRecordRent }: {
  row: CollectionRow | null; onClose: () => void;
  onLog: (item: CollectionItem) => void;
  onRecordRent: (row: CollectionRow, item: CollectionItem) => void;
}) {
  const dealQ = useCollectionDeal(row?.kind, row?.dealIds);
  const { hasPermission } = useAuthStore();
  const [showAll, setShowAll] = useState(false);
  useEffect(() => { setShowAll(false); }, [row?.key]);

  const full = dealQ.data?.row ?? row;
  const items = useMemo(() => {
    if (!full) return [];
    return [...Object.values(full.months).flat(), ...full.undated]
      .sort((a, b) => (a.month ?? '9999').localeCompare(b.month ?? '9999') || (a.dueDate ?? '').localeCompare(b.dueDate ?? ''));
  }, [full]);
  // A ten-year lease has 120 months: show what has happened and the year ahead, the rest on request.
  const horizon = shiftMonth(localToday().slice(0, 7), 12);
  const later = items.filter((i) => i.month && i.month > horizon);
  const shown = showAll ? items : items.filter((i) => !i.month || i.month <= horizon);
  const firstUnit = row?.units[0];
  const unitHref = (id: string) => `/projects/${row?.project.id}/units/${id}`;

  return (
    <Drawer isOpen={!!row} onClose={onClose} placement="right" size="xl" scrollBehavior="inside">
      <DrawerContent>
        {() => (row && full ? (
          <>
            <DrawerHeader className="flex flex-col gap-1.5 border-b border-gray-100">
              <span className="text-lg font-semibold text-gray-900 pr-8">{row.party}</span>
              <span className="text-sm font-normal text-gray-600">
                {unitsText(row)}{row.building ? ` · ${row.building.name}` : ''} · {row.project.name}
              </span>
              <div className="flex flex-wrap items-center gap-1.5">
                <Chip size="sm" variant="flat" color={row.kind === 'SALE' ? 'secondary' : 'primary'} className="text-[11px]">
                  {row.kind === 'SALE' ? 'Sale' : 'Lease'}
                </Chip>
                <Chip size="sm" variant="flat" className="text-[11px]">{DEAL_STATUS[full.dealStatus] ?? full.dealStatus}</Chip>
              </div>
            </DrawerHeader>
            <DrawerBody className="py-4 space-y-5">
              <p className={`text-sm font-semibold ${lineTone(full)}`}>{statusLine(full)}</p>

              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                <Stat label={row.kind === 'SALE' ? 'Price' : 'Rent'} value={full.price == null ? '—' : `${fmt(full.price)}${row.kind === 'LEASE' ? '/mo' : ''}`} />
                <Stat label="Paid to date" value={fmt(full.paidToDate)} />
                <Stat label={row.kind === 'SALE' ? 'Still to pay' : 'Owed now'} value={fmt(full.balance)} tone={full.overdue > 0 ? 'text-rose-700' : undefined} />
                <Stat label="Deposit" value={depositText(full.deposit).main} />
              </div>

              <section>
                <h3 className="text-sm font-semibold text-gray-800 mb-2">The deal</h3>
                {dealQ.isLoading ? <div className="py-4 flex justify-center"><Spinner size="sm" /></div>
                  : dealQ.isError ? <p className="text-sm text-rose-700">{errMsg(dealQ.error, 'Could not load the deal')}</p>
                    : <DealTerms deal={dealQ.data!} />}
              </section>

              <section>
                <h3 className="text-sm font-semibold text-gray-800 mb-1">
                  {row.kind === 'SALE' ? 'Installments' : 'Rent and charges'}
                  <span className="text-gray-500 font-normal"> ({items.filter((i) => !i.projected).length} recorded{later.length || items.some((i) => i.projected) ? ', the rest to come' : ''})</span>
                </h3>
                {items.length === 0 ? (
                  <p className="text-sm text-gray-500">
                    {row.kind === 'SALE' ? 'No payment schedule on this sale yet.' : 'No rent ledger on this lease yet.'}
                    {hasPermission(row.kind === 'SALE' ? 'sales:edit' : 'rent:collect') && firstUnit
                      ? <> Set it up on <Link className="text-primary underline" to={unitHref(firstUnit.id)}>the unit page</Link>.</> : null}
                  </p>
                ) : (
                  <>
                    <ul className="divide-y divide-gray-100">
                      {shown.map((i) => (
                        <ItemLine key={i.id} row={full} item={i} showMonth onLog={onLog} onRecordRent={onRecordRent} />
                      ))}
                    </ul>
                    {later.length > 0 && !showAll ? (
                      <Button size="sm" variant="light" className="mt-1" onPress={() => setShowAll(true)}>
                        Show {later.length} more {later.length === 1 ? 'month' : 'months'} to {monthLabel(later[later.length - 1].month!)}
                      </Button>
                    ) : null}
                  </>
                )}
              </section>

              <DealDocuments row={row} />

              {firstUnit && row.units.length === 1 ? (
                <section>
                  <h3 className="text-sm font-semibold text-gray-800 mb-2">Latest on the unit</h3>
                  <UnitTimeline unitId={firstUnit.id} projectId={row.project.id} compact limit={5} modes={[]} />
                </section>
              ) : null}

              <div className="flex flex-wrap gap-2 pt-1">
                {row.units.slice(0, 6).map((u) => (
                  <Button key={u.id} as={Link} to={unitHref(u.id)} size="sm" variant="flat" endContent={<FiArrowRight />}>
                    Open Unit {u.unitNumber}
                  </Button>
                ))}
              </div>
            </DrawerBody>
          </>
        ) : null)}
      </DrawerContent>
    </Drawer>
  );
}

function Stat({ label, value, tone }: { label: string; value: string; tone?: string }) {
  return (
    <div className="rounded-lg border border-gray-200 px-3 py-2">
      <div className="text-[11px] font-medium text-gray-600">{label}</div>
      <div className={`text-sm font-semibold ${tone ?? 'text-gray-900'}`}>{value}</div>
    </div>
  );
}

function Terms({ rows }: { rows: [string, React.ReactNode][] }) {
  const filled = rows.filter(([, v]) => v !== null && v !== undefined && v !== '' && v !== '—');
  return (
    <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
      {filled.map(([k, v]) => (
        <div key={k} className="contents">
          <dt className="text-gray-600">{k}</dt>
          <dd className="text-gray-900">{v}</dd>
        </div>
      ))}
    </dl>
  );
}

function DealTerms({ deal }: { deal: NonNullable<ReturnType<typeof useCollectionDeal>['data']> }) {
  if (deal.sales.length > 0) {
    const s = deal.sales[0];
    const many = deal.sales.length > 1;
    const total = deal.sales.reduce((t, x) => t + (x.salePrice ?? 0), 0);
    return (
      <Terms rows={[
        ['Buyer', s.buyer ?? 'Not recorded'],
        ['Price', many ? `${fmt(total)} for ${deal.sales.length} units` : s.salePrice == null ? '—' : fmt(s.salePrice)],
        ['Deposit agreed', s.depositAmt ? fmt(deal.sales.reduce((t, x) => t + (x.depositAmt ?? 0), 0)) : null],
        ['LOI signed', s.loiDate ? fmtDate(s.loiDate) : null],
        ['Contract', s.contractDate ? fmtDate(s.contractDate) : null],
        ['Closing', s.closingDate ? fmtDate(s.closingDate) : s.expectedCloseDate ? `Expected ${fmtDate(s.expectedCloseDate)}` : null],
        ['Broker', s.broker ? `${s.broker.name}${s.brokerCommissionPct != null ? ` · ${s.brokerCommissionPct}%` : ''}${s.brokerCommissionAmt != null ? ` (${fmt(s.brokerCommissionAmt)})` : ''}` : null],
        ['Campaign', s.campaign?.name ?? null],
      ]} />
    );
  }
  const l = deal.leases[0];
  if (!l) return null;
  const many = deal.leases.length > 1;
  const rent = deal.leases.reduce((t, x) => t + x.monthlyRent, 0);
  const deposit = deal.leases.reduce((t, x) => t + (x.securityDeposit ?? 0), 0);
  const ti = deal.leases.reduce((t, x) => t + (x.tiAllowance ?? 0), 0);
  return (
    <Terms rows={[
      ['Tenant', l.tenantBrand ? `${l.tenantBrand} (${l.tenantName})` : l.tenantName],
      ['Rent', `${fmt(rent)} a month${many ? ` across ${deal.leases.length} units` : ''}${l.rentDueDay ? `, due on day ${l.rentDueDay}` : ''}`],
      ['Lease start', l.leaseStart ? fmtDate(l.leaseStart) : null],
      ['Rent starts', l.rentStartDate && l.rentStartDate !== l.leaseStart ? fmtDate(l.rentStartDate) : null],
      ['Lease end', l.leaseEnd ? fmtDate(l.leaseEnd) : null],
      ['Moved out', l.terminationDate ? fmtDate(l.terminationDate) : null],
      ['Escalation', l.escalationPct ? `${l.escalationPct}%${l.escalationFreq ? ` every ${l.escalationFreq} months` : ''}` : null],
      ['Security deposit', deposit ? fmt(deposit) : null],
      ['TI allowance', ti ? fmt(ti) : null],
      ['Broker', l.broker?.name ?? null],
      ['Campaign', l.campaign?.name ?? null],
    ]} />
  );
}

function DealDocuments({ row }: { row: CollectionRow }) {
  const unitId = row.units[0]?.id;
  const unitDocs = useDocuments({ unitId });
  const saleDocs = useDocuments({ saleId: row.kind === 'SALE' ? row.dealIds[0] : undefined });
  const { hasPermission } = useAuthStore();
  if (!hasPermission('document:view')) return null;
  const docs: any[] = [];
  const seen = new Set<string>();
  for (const d of [...((saleDocs.data as any[]) ?? []), ...((unitDocs.data as any[]) ?? [])]) {
    if (seen.has(d.id)) continue;
    seen.add(d.id);
    docs.push(d);
  }
  const loading = unitDocs.isLoading || (row.kind === 'SALE' && saleDocs.isLoading);
  return (
    <section>
      <h3 className="text-sm font-semibold text-gray-800 mb-2">Documents</h3>
      {loading ? <div className="py-3 flex justify-center"><Spinner size="sm" /></div>
        : docs.length === 0 ? (
          <p className="text-sm text-gray-500">
            No documents filed on this {row.units.length ? 'unit' : 'deal'} yet.
            {unitId ? <> Add them on <Link className="text-primary underline" to={`/projects/${row.project.id}/units/${unitId}?tab=documents`}>the unit page</Link>.</> : null}
          </p>
        ) : (
          <ul className="divide-y divide-gray-100 border border-gray-100 rounded-lg">
            {docs.slice(0, 8).map((d) => (
              <li key={d.id} className="px-3 py-2 flex items-center gap-2 text-sm">
                <FiFileText className="text-gray-500 shrink-0" />
                {d.fileUrl
                  ? <a href={d.fileUrl} target="_blank" rel="noreferrer" className="truncate text-primary hover:underline">{d.fileName}</a>
                  : <span className="truncate text-gray-900">{d.fileName}</span>}
                <span className="ml-auto text-[11px] text-gray-500 whitespace-nowrap">
                  {String(d.category || '').replace(/_/g, ' ').toLowerCase()}
                </span>
              </li>
            ))}
            {docs.length > 8 && unitId ? (
              <li className="px-3 py-2 text-sm">
                <Link className="text-primary hover:underline" to={`/projects/${row.project.id}/units/${unitId}?tab=documents`}>
                  All {docs.length} documents on the unit page
                </Link>
              </li>
            ) : null}
          </ul>
        )}
    </section>
  );
}

// ─────── Missing records ───────

function MissingRecords({ items }: { items: MissingRecord[] }) {
  const { hasPermission } = useAuthStore();
  if (items.length === 0) {
    return (
      <Card shadow="sm"><CardBody>
        <p className="text-center py-8 text-gray-500">Every unit marked sold, under contract or leased has its deal recorded.</p>
      </CardBody></Card>
    );
  }
  const STATUS: Record<string, string> = { SOLD: 'Sold', UNDER_CONTRACT: 'Under contract', LEASED: 'Leased' };
  return (
    <Card shadow="sm">
      <CardBody className="p-0">
        <p className="px-4 py-3 text-sm text-gray-600 border-b border-gray-100">
          These units are marked sold, under contract or leased, but no sale or lease is recorded on them, so
          their money cannot show here. Record the deal, or correct the unit's status if it is wrong.
        </p>
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="text-left text-[11px] uppercase tracking-wide text-gray-500 bg-gray-50">
                <th scope="col" className="px-4 py-2">Unit</th>
                <th scope="col" className="px-4 py-2">Building</th>
                <th scope="col" className="px-4 py-2">Project</th>
                <th scope="col" className="px-4 py-2">Status says</th>
                <th scope="col" className="px-4 py-2"><span className="sr-only">Action</span></th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-100">
              {items.map((m) => {
                const canRecord = hasPermission(m.need === 'SALE' ? 'sales:edit' : 'lease:edit');
                const href = `/projects/${m.project.id}/units/${m.unitId}`;
                return (
                  <tr key={m.unitId}>
                    <td className="px-4 py-2 font-medium text-gray-900 whitespace-nowrap">Unit {m.unitNumber}</td>
                    <td className="px-4 py-2 text-gray-700">{m.building.name}</td>
                    <td className="px-4 py-2 text-gray-700">{m.project.name}</td>
                    <td className="px-4 py-2">
                      <Chip size="sm" variant="flat" color="warning" className="text-[11px]">{STATUS[m.status] ?? m.status}</Chip>
                    </td>
                    <td className="px-4 py-2 text-right whitespace-nowrap">
                      <Button
                        as={Link} size="sm" variant={canRecord ? 'flat' : 'light'} color={canRecord ? 'primary' : 'default'}
                        to={canRecord ? `${href}?record=${m.need === 'SALE' ? 'sale' : 'lease'}` : href}
                      >
                        {canRecord ? (m.need === 'SALE' ? 'Record the sale' : 'Record the lease') : 'Open unit'}
                      </Button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </CardBody>
    </Card>
  );
}
