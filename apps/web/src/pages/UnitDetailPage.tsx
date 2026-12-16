import { useParams, useNavigate, useLocation, useSearchParams, Link } from 'react-router-dom';
import { useState, useRef, useMemo, useEffect } from 'react';
import {
  Chip, Button, Avatar, Textarea, Select, SelectItem, Switch, Tooltip, Tabs, Tab,
  ModalContent, ModalHeader, ModalBody, ModalFooter, Input, useDisclosure, addToast,
} from '@heroui/react';
import { Modal } from '../components/AppModal';
import { FiAlertTriangle, FiArrowLeft, FiSend, FiTrash2, FiMessageSquare, FiEdit2, FiTarget, FiMail, FiPhone, FiClock, FiFileText, FiDownload, FiHome, FiAlignLeft, FiCheck, FiX, FiUpload, FiEye, FiExternalLink, FiChevronDown, FiChevronRight, FiDollarSign, FiLogOut, FiRepeat, FiLayers, FiCheckSquare, FiUsers, FiClipboard } from 'react-icons/fi';
import { useQueryClient } from '@tanstack/react-query';
import {
  useUnit, useUpdateUnit, useLeads, useDocuments,
  useUnitWaitlist, useCreateLead, useCreateLease, useUpdateLease, useCreateSale, useUploadDocument, useDeleteDocument,
  useRenameDocument, useReplaceDocument, useDocumentVersions, useUnitFinancialSummary, useUnitBudgetLines, useCustomOptions,
  useLeaseRentPeriods, useUnitObligationSummary, useUnitHistory,
  useTasks,
  useLeaseRentInvoices, useBackfillTenancy, useAddSalePayment, useBrokers,
} from '../hooks/useApi';
import { useAuthStore } from '../store/authStore';

const COMMENT_TYPE_COLORS: Record<string, string> = {
  MARKETING: 'bg-purple-100 text-purple-700',
  SALES: 'bg-blue-100 text-blue-700',
  FINANCIAL: 'bg-green-100 text-green-700',
};
import { fmt, fmtDate, fmtPct, errMsg } from '../utils/fmt';
import { StatusBadge, LoadingState, ErrorState, PermissionGate, AddButton } from '../components/ui';
import { TimeOnMarketBar } from '../components/TimeOnMarketBar';
import { UnitTimeline } from '../components/UnitTimeline';
import { InteriorPanel } from '../components/InteriorPanel';
import { UnitFinancingPanel } from '../components/UnitFinancingPanel';
import { SoldUnitPanel } from '../components/SoldUnitPanel';
import { DealStages } from '../components/DealStages';
import { EditSaleDetailsModal } from '../components/EditSaleDetailsModal';
import { SaleGateDocuments } from '../components/SaleGateDocuments';
import {
  DealDocumentsPicker, uploadDealDocuments, failedUploadsMessage,
  SALE_DOC_CATEGORIES, LEASE_DOC_CATEGORIES, type PendingDealDoc,
} from '../components/DealDocumentsPicker';
import { LeaseRentSchedule } from '../components/LeaseRentSchedule';
import { LeaseObligationsPanel } from '../components/LeaseObligationsPanel';
import { EndTenancyDialog, AssignTenantDialog } from '../components/TenancyTransitionDialogs';
import { UnitConstructionPanel } from '../components/ConstructionBoard';
import { UnitConstructionChecklist } from '../components/UnitConstructionChecklist';
import { BackfillTenancyDialog } from '../components/BackfillTenancyDialog';
import {
  TenancyBackfillFields, useTenancyBackfillState,
  requiredBackfillFieldError, buildCollectionOverrides, backfillSuccessToast,
} from '../components/TenancyBackfillFields';
import { HistoricalRecordControls } from '../components/HistoricalRecordControls';
import { TimelineRecordDelete } from '../components/TimelineRecordDelete';
import { RentCollectionPanel } from '../components/RentCollectionPanel';
import { ObligationSummaryCard } from '../components/ObligationSummaryCard';
import { EMPTY_LEASE, validateLeaseForm, buildLeasePayload, LeaseFormFields, leaseToForm } from '../components/LeaseFormFields';
import { DealCampaignSelect } from '../components/DealCampaignSelect';
import { LeadSourceSelect, sourcePayload, sourceProblem } from '../components/LeadSourceSelect';
import { channelLabel } from '../utils/channels';
import {
  TENANTED_STATUSES, tenancyState, fmtChangeValue, changeDelta, summariseChanges,
} from '../utils/tenancy';


const UNIT_STATUSES = ['AVAILABLE', 'UNDER_CONTRACT', 'LEASED', 'SOLD', 'OCCUPIED', 'UNDER_CONSTRUCTION'];

// Single metric cell used inside the unified key-metrics strip.
/** Whole days a unit has been blocked, or null when it is not. */
function blockerDays(since?: string | null) {
  if (!since) return null;
  return Math.floor((Date.now() - new Date(since).getTime()) / 86_400_000);
}

/**
 * One figure in the key-metrics strip. `null` means nobody has recorded it: said in words
 * at body size, not as a headline-sized "—" that reads like a missing number.
 */
/**
 * `text` is for a name rather than a figure. A figure stays one line at full size; a name
 * like a buyer's wraps to two smaller lines, because at a quarter of the card it was cut to
 * a few letters (UI audit, 8 Dec 2026). The full value is in the title either way.
 */
function Metric({ label, value, unit, accent, sub, text }: { label: string; value: string | null; unit?: string; accent?: string; sub?: string; text?: boolean }) {
  return (
    <div className="min-w-0 p-4 sm:p-5">
      <p className="text-[11px] uppercase tracking-wide text-gray-500 font-medium">{label}</p>
      {value === null ? (
        <p className="mt-2.5 text-sm text-gray-500">Not recorded</p>
      ) : (
        <p
          className={`mt-1.5 font-bold ${
            text ? 'line-clamp-2 break-words text-base sm:text-lg leading-snug' : 'truncate text-xl sm:text-2xl tabular-nums'
          } ${accent ?? 'text-gray-900'}`}
          title={value}
        >
          {value}
          {unit && <span className="text-sm font-medium text-gray-500 ml-1">{unit}</span>}
        </p>
      )}
      {sub && <p className="text-[11px] text-gray-500 mt-0.5">{sub}</p>}
    </div>
  );
}

/**
 * Consistent section card shell: icon, title, optional right-side action/hint.
 *
 * The icon slot colours the icon itself, grey. Section icons came in seven colours that
 * meant nothing (design audit, 2026-10-18) and competed with the colours that DO mean
 * something — status chips, overdue dates, money in and out. Pass a bare `<Fi… />`.
 *
 * `empty` collapses the card to its header alone. A card that spends ninety vertical
 * pixels, a centred icon and a border to say "No linked loans" is using real estate to
 * communicate an absence — and on this page four such cards sit in a two-column grid,
 * so the emptiest one used to set the height of the row it was in.
 */
function Section({
  icon, title, subtitle, count, action, children, empty, className = '', id,
}: {
  icon: React.ReactNode;
  title: string;
  /** One line under the title, when the name alone does not say what the section holds. */
  subtitle?: string;
  count?: number;
  action?: React.ReactNode;
  children: React.ReactNode;
  /** Short word for "there is nothing here" — e.g. "None". Collapses the body. */
  empty?: string | null;
  className?: string;
  /** DOM id so other pages (e.g. the Construction dashboard) can deep-link via #hash. */
  id?: string;
}) {
  if (empty) {
    return (
      <div id={id} className={`scroll-mt-20 rounded-2xl border border-gray-200 bg-white overflow-hidden ${className}`}>
        <div className="flex flex-wrap items-center justify-between gap-2 px-5 py-3.5">
          <div className="flex items-center gap-2.5">
            <span className="shrink-0 text-gray-500">{icon}</span>
            <div>
              <h2 className="font-semibold text-sm text-gray-800">{title}</h2>
              {subtitle && <p className="text-[11px] text-gray-500">{subtitle}</p>}
            </div>
          </div>
          <div className="flex items-center gap-3">
            <span className="text-xs text-gray-500">{empty}</span>
            {action}
          </div>
        </div>
      </div>
    );
  }
  return (
    <div id={id} className={`scroll-mt-20 rounded-2xl border border-gray-200 bg-white overflow-hidden ${className}`}>
      <div className="flex flex-wrap items-center justify-between gap-2 px-5 pt-4 pb-3">
        <div className="flex items-center gap-2.5">
          <span className="shrink-0 text-gray-500">{icon}</span>
          <div>
            <h2 className="font-semibold text-sm text-gray-800">
              {title}
              {count != null && count > 0 && <span className="text-gray-500 font-normal ml-1">({count})</span>}
            </h2>
            {subtitle && <p className="text-[11px] text-gray-500">{subtitle}</p>}
          </div>
        </div>
        {action}
      </div>
      <div className="px-5 pb-5">{children}</div>
    </div>
  );
}

// Label/value row used inside detail lists.
function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex items-center justify-between py-2.5">
      <dt className="text-gray-500">{label}</dt>
      <dd className="text-right">{children}</dd>
    </div>
  );
}

// ---- Tabs ----
// Real tabs (design audit, 2026-10-18). The page used to stack eleven sections into one
// 4,300 px scroll under a jump bar that LOOKED like tabs but only scrolled — and on a sold
// unit most of those sections were empty. Each tab now holds one job: the unit at a glance,
// the build, the story so far, the pipeline, the fit-out, the paperwork.
// The tab lives in the URL (?tab=), so a link to "the checklist on Unit 103" still works.
// Activity and History became one Timeline (December plan, phase 4): the client wanted a
// unit's whole story — lead, LOI, contract, every payment, site updates — in one thread.
const UNIT_TABS = ['overview', 'construction', 'timeline', 'leads', 'fitout', 'documents'] as const;
type UnitTab = (typeof UNIT_TABS)[number];

/**
 * The old in-page anchors, mapped to the tab that now holds them. The Construction
 * dashboard and the checklist rollup link to `#construction-checklist`; those links keep
 * landing on the checklist.
 */
const HASH_TO_TAB: Record<string, UnitTab> = {
  'section-overview': 'overview',
  'section-notes': 'overview',
  'construction-checklist': 'construction',
  'section-activity': 'timeline',
  'section-history': 'timeline',
  'section-timeline': 'timeline',
  'section-leads': 'leads',
  'section-interior': 'fitout',
  'section-documents': 'documents',
};

// ---- Unit History timeline ----
// Renders GET /units/:id/history. This used to be derived here on the client from the
// lease and sale arrays, inferring vacancy from the gap between two ENDED leases. That
// could not see three things: the vacancy BEFORE the first lease, the vacancy happening
// RIGHT NOW (no later lease to measure against), and any vacancy on a unit that never
// had a lease at all. The server reads those from the unit_status_events log instead,
// so the clock comes from recorded transitions and only the narrative comes from
// lease/sale rows.

function durationLabel(startISO: string, endISO: string): string {
  const start = new Date(startISO);
  const end = new Date(endISO);
  let months = (end.getFullYear() - start.getFullYear()) * 12 + (end.getMonth() - start.getMonth());
  if (end.getDate() < start.getDate()) months -= 1;
  months = Math.max(0, months);
  const years = Math.floor(months / 12);
  const rem = months % 12;
  const parts: string[] = [];
  if (years > 0) parts.push(`${years} year${years === 1 ? '' : 's'}`);
  if (rem > 0 || years === 0) parts.push(`${rem} month${rem === 1 ? '' : 's'}`);
  return parts.join(', ');
}

/** Compact "1 yr 2 mo" / "45 days" for a day count. */
function daysLabel(days: number): string {
  if (days < 60) return `${days} day${days === 1 ? '' : 's'}`;
  const months = Math.round(days / 30.44);
  if (months < 24) return `${months} month${months === 1 ? '' : 's'}`;
  const years = Math.floor(months / 12);
  const rem = months % 12;
  return rem > 0 ? `${years} yr ${rem} mo` : `${years} year${years === 1 ? '' : 's'}`;
}

const DOT_CLASS: Record<string, string> = {
  vacancy: 'bg-gray-300',
  status: 'bg-amber-400',
  free_rent: 'bg-purple-400',
  fit_out: 'bg-orange-300',
  lease_change: 'bg-indigo-400',
  // Rose reads as an ending without reading as an error — an expiry is routine, and a
  // red dot on every completed tenancy would make a normal history look alarming.
  tenancy_end: 'bg-rose-400',
  assignment: 'bg-violet-500',
};

function entryDot(e: any): string {
  if (e.kind === 'sale') {
    if (e.data?.status === 'CLOSED') return 'bg-emerald-500';
    if (e.data?.status === 'CANCELLED') return 'bg-gray-300';
    return 'bg-amber-400';
  }
  if (e.kind === 'lease') return e.isOngoing ? 'bg-blue-500' : 'bg-gray-400';
  // A scheduled escalation was agreed at signing; a manual change was a decision
  // someone made later. Only the second one is worth anyone's attention.
  if (e.kind === 'rent_change') return e.data?.isScheduled ? 'bg-teal-300' : 'bg-teal-600';
  return DOT_CLASS[e.kind] ?? 'bg-gray-300';
}

/** Rent movements are the noisy entries — a 5-year lease escalating annually adds 5. */
const RENT_KINDS = ['rent_change', 'free_rent'];

/**
 * Lifetime totals above the timeline. Vacant/leased days are the numbers the client
 * asked for ("age unit history whenever unit was available to lease") and are only
 * answerable from the event log — `availableSince` is wiped on every status change.
 */
function UnitHistorySummary({ summary, unitStatus }: { summary: any; unitStatus?: string }) {
  if (!summary) return null;

  // A sold unit is not Prime's to let, so it has no vacancy to report — the API already
  // drops the vacancy entries and zeroes the days (UnitHistoryService.vacancyEntries).
  // Rendering the tile anyway would put a confident "0 days" where the honest answer is
  // "this question no longer applies to this unit".
  const sold = unitStatus === 'SOLD';

  // Day totals are only as old as the occupancy log. On a unit whose only event is the
  // migration bootstrap row, "total leased: 21 days" sitting beside a tenancy that ran
  // from 2020 reads as a bug rather than as a gap in the record — so when the log has
  // nothing but that bootstrap row, the two day tiles say what they are measured from.
  // Inferring the missing days from the lease dates would be the same guesswork the
  // event log exists to replace; entering the history (H2) is the real fix.
  const partial = !!summary.historyStartsAtBootstrap;
  const since = partial ? `since ${fmtDate(summary.firstEventAt)}` : null;

  // The API nulls lifetimeRentCollected/lifetimeSaleProceeds for a caller without
  // lease:view/sales:view (see UnitHistoryService.getHistory) — that's the signal to
  // hide the tile, not `?? 0`, which would show a real-looking "$0" for data that's
  // actually just hidden from this role.
  // A unit that has never had a tenancy has nothing for the leasing tiles to say:
  // "0 days · 0 · $0" is three boxes reporting an absence (design audit, 2026-10-18).
  const everLeased = (summary.tenancyCount ?? 0) > 0;
  const tiles = [
    ...(sold
      ? []
      : [{ label: 'Total vacant', value: daysLabel(summary.totalDaysVacant ?? 0), tone: 'text-gray-700', note: since }]),
    ...(everLeased ? [
      { label: 'Total leased', value: daysLabel(summary.totalDaysLeased ?? 0), tone: 'text-emerald-700', note: since },
      { label: 'Tenancies', value: String(summary.tenancyCount ?? 0), tone: 'text-gray-700', note: null },
      ...(summary.lifetimeRentCollected != null
        ? [{ label: 'Rent collected', value: fmt(summary.lifetimeRentCollected), tone: 'text-emerald-700', note: null }]
        : []),
    ] : []),
  ];
  return (
    <div className="mb-4">
      {/* Data problems the timeline cannot fix and must not hide — most importantly a
          unit marked SOLD that still carries an ACTIVE lease, which keeps the rent
          invoice cron billing a tenant on a unit Prime no longer owns. */}
      {(summary.dataWarnings ?? []).length > 0 && (
        <div className="mb-3 rounded-xl border border-amber-200 bg-amber-50 px-3 py-2.5">
          {summary.dataWarnings.map((w: string, i: number) => (
            <p key={i} className="text-xs text-amber-800 flex items-start gap-1.5">
              <FiAlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
              <span>{w}</span>
            </p>
          ))}
        </div>
      )}
      {/* Never an orphan: a fixed two-column phone grid wrapped three tiles 2 + 1, so three
          share one row. Four on a phone is the one case that needs two rows, and goes 2 + 2. */}
      {tiles.length > 0 && <div className={`grid gap-2 ${tiles.length === 3 ? 'grid-cols-3' : 'grid-cols-2'} sm:grid-cols-4`}>
        {tiles.map((t) => (
          <div key={t.label} className="min-w-0 rounded-xl border border-gray-200 bg-gray-50/60 px-3 py-1.5">
            <p className="text-[11px] font-semibold uppercase tracking-wide text-gray-500">{t.label}</p>
            <p className={`text-sm font-semibold tabular-nums ${t.tone}`}>{t.value}</p>
            {t.note && <p className="text-[11px] text-amber-700 mt-0.5">{t.note}</p>}
          </div>
        ))}
      </div>}
      {summary.isCurrentlyVacant && !sold && (
        <p className="text-xs text-amber-700 mt-2 flex items-center gap-1.5">
          <FiClock className="w-3.5 h-3.5 shrink-0" />
          On the market {daysLabel(summary.currentVacancyDays ?? 0)} — since {fmtDate(summary.vacantSince)}
        </p>
      )}
      {summary.historyStartsAtBootstrap && (
        // Be honest about what the record can and cannot show. Everything this unit
        // has is the migration bootstrap row, so its timeline begins when tracking
        // began, not when the unit did.
        <p className="text-xs text-gray-500 mt-2">
          Tracked history begins {fmtDate(summary.firstEventAt)} — earlier activity was never recorded.
          {' '}Add it with a historical record.
        </p>
      )}
    </div>
  );
}

/**
 * The delete control for one row of the timeline.
 *
 * Until this existed the only way to remove a backfilled record was the Rent History
 * section (leases) or the sold-unit panel (sales) — and the latter renders only the
 * FIRST closed sale, so a unit that was imported twice had duplicate rows on this
 * timeline that no screen could delete. The timeline is where a wrong row is actually
 * noticed, so the control belongs on the row that shows the problem.
 *
 * Live records got one too (2026-09-01). Scoping it to backfilled rows was defensible in
 * the abstract and wrong in practice: a lease typed in by mistake yesterday is exactly as
 * wrong as one imported twice, and a timeline where some rows have the button and others
 * do not reads as broken rather than principled. The two kinds keep different rules —
 * Founder approval for the unregenerable ones, a confirmation for the rest — which is
 * TimelineRecordDelete's job to tell apart.
 */
function HistoricalEntryDelete({ entry }: { entry: any }) {
  const id = entry?.kind === 'lease' ? entry?.data?.leaseId : entry?.data?.saleId;
  if (!id) return null;

  return (
    <TimelineRecordDelete
      record={{
        kind: entry.kind,
        id,
        isHistorical: !!entry.isHistorical,
        isOngoing: !!entry.isOngoing,
        label: entry.title,
        dateRangeLabel: entry.isOngoing
          ? `${fmtDate(entry.startDate)} – present`
          : [fmtDate(entry.startDate), entry.endDate ? fmtDate(entry.endDate) : null]
            .filter(Boolean).join(' – '),
      }}
    />
  );
}

function UnitHistoryTimeline({ unitId, onEditLease, onEditSale }: {
  unitId: string | undefined;
  /**
   * Correcting a past record, not just deleting it. A lease or sale entry offered a
   * delete button and nothing else, so a mistyped closing date meant erasing the record
   * and re-entering it (client, 2026-09-02). Absent when the viewer cannot edit that
   * kind, in which case no pencil is drawn.
   */
  onEditLease?: (leaseId: string) => void;
  onEditSale?: (saleId: string) => void;
}) {
  const { data, isLoading, error } = useUnitHistory(unitId);
  const [showRent, setShowRent] = useState(true);

  if (isLoading) return <LoadingState message="Loading history…" />;
  if (error) return <ErrorState message={errMsg(error, 'Failed to load unit history')} />;

  const all: any[] = data?.entries ?? [];
  // Nothing to lay out: UnitHistoryCard collapses to its header and says so.
  if (all.length === 0) return null;

  // Rent movements can outnumber everything else on a long tenancy, so the timeline
  // has to still be readable as "who was here and when" with them switched off.
  const hasRentEntries = all.some((e) => RENT_KINDS.includes(e.kind));
  const entries = showRent ? all : all.filter((e) => !RENT_KINDS.includes(e.kind));

  return (
    <div>
      <UnitHistorySummary summary={data?.summary} unitStatus={data?.unit?.status} />
      {hasRentEntries && (
        <div className="flex justify-end mb-3">
          <button
            type="button"
            onClick={() => setShowRent((v) => !v)}
            aria-pressed={showRent}
            className={`text-xs px-2.5 py-1 rounded-full border transition-colors ${
              showRent
                ? 'border-teal-200 bg-teal-50 text-teal-700 hover:bg-teal-100'
                : 'border-gray-200 bg-white text-gray-500 hover:bg-gray-50'
            }`}
          >
            {showRent ? 'Hide rent changes' : 'Show rent changes'}
          </button>
        </div>
      )}
      {entries.map((e, i) => {
        // Edit and delete sit in one column at the row's right edge. Inline after the title
        // they wrapped onto a line of their own on a phone, and a red bin on every row was
        // loud for a rare, destructive action — grey now, red only on hover.
        const editLease = e.kind === 'lease' && onEditLease && e.data?.leaseId ? () => onEditLease(e.data.leaseId) : null;
        const editSale = e.kind === 'sale' && onEditSale && e.data?.saleId ? () => onEditSale(e.data.saleId) : null;
        const edit = editLease ?? editSale;
        const hasActions = !!edit || e.kind === 'lease' || e.kind === 'sale';
        return (
        <div key={e.id} className="flex gap-3">
          <div className="flex flex-col items-center">
            <div className={`w-2.5 h-2.5 rounded-full mt-1.5 shrink-0 ${entryDot(e)}`} />
            {i < entries.length - 1 && <div className="w-px flex-1 bg-gray-200 mt-1 mb-1" />}
          </div>
          <div className={`min-w-0 flex-1 ${i < entries.length - 1 ? 'pb-4' : ''}`}>
            {e.kind === 'lease' && (
              <>
                <p className="text-sm font-medium text-gray-900 flex items-center gap-2 flex-wrap">
                  {e.title}
                  {e.isOngoing && (
                    <span className="text-[11px] font-semibold uppercase px-1.5 py-0.5 rounded-full bg-emerald-100 text-emerald-700">
                      Current
                    </span>
                  )}
                  {/* isHistorical means "entered by hand from records," not "this tenancy
                      has ended" — those are independent facts. A lease can be both
                      backfilled AND still running today, so pair it with "Current"
                      instead of contradicting it. */}
                  {e.isHistorical && (
                    <span
                      className="text-[11px] font-semibold uppercase px-1.5 py-0.5 rounded-full bg-gray-100 text-gray-500"
                      title="Entered by hand from records, not recorded live"
                    >
                      {e.isOngoing ? 'Backfilled' : 'Historical'}
                    </span>
                  )}
                </p>
                <p className="text-xs text-gray-500 mt-0.5">
                  {fmtDate(e.startDate)} – {e.isOngoing ? 'present' : fmtDate(e.endDate)}
                  {' · '}{fmt(e.data.monthlyRent)}/mo
                  {e.data.rentPerSqft != null && ` · ${fmt(e.data.rentPerSqft)}/sqft`}
                </p>
                {/* R8 — a historical lease that spanned more than one physical unit
                    (e.g. two adjacent retail suites leased as one deal). */}
                {e.data.combinedWithUnits?.length > 0 && (
                  <p className="text-xs text-gray-500 mt-0.5">
                    Leased together with unit{e.data.combinedWithUnits.length > 1 ? 's' : ''} {e.data.combinedWithUnits.join(', ')}
                  </p>
                )}
                {/* Contracted vs collected, per tenancy — the question "what did this
                    unit actually earn from this tenant" needs both halves. */}
                {(e.data.contracted > 0 || e.data.collected > 0) && (
                  <p className="text-xs text-gray-500 mt-0.5 tabular-nums">
                    Collected {fmt(e.data.collected)} of {fmt(e.data.contracted)}
                    {e.data.outstanding > 0 && (
                      <span className="text-amber-700"> · {fmt(e.data.outstanding)} outstanding</span>
                    )}
                  </p>
                )}
                {!e.isOngoing && (
                  <p className="text-xs text-gray-500 mt-0.5">
                    Lease {String(e.data.status).toLowerCase()} · {durationLabel(e.startDate, e.endDate)}
                  </p>
                )}
              </>
            )}
            {e.kind === 'sale' && (
              <>
                <p className="text-sm font-medium text-gray-900 flex items-center gap-2 flex-wrap">
                  {e.title}
                  {e.isHistorical && (
                    <span className="text-[11px] font-semibold uppercase px-1.5 py-0.5 rounded-full bg-gray-100 text-gray-500">
                      Historical
                    </span>
                  )}
                </p>
                <p className="text-xs text-gray-500 mt-0.5">
                  {fmtDate(e.startDate)}
                  {e.data.salePrice != null && ` · ${fmt(e.data.salePrice)}`}
                </p>
                {e.data.status === 'CANCELLED' && e.data.lostReason && (
                  <p className="text-xs text-gray-500 mt-0.5">
                    Reason: {String(e.data.lostReason).replace(/_/g, ' ')}
                  </p>
                )}
              </>
            )}
            {e.kind === 'vacancy' && (
              <p className="text-sm text-gray-500 italic">
                {e.isOngoing ? (
                  <>Vacant since {fmtDate(e.startDate)} · {daysLabel(e.durationDays)} and counting</>
                ) : (
                  <>Vacant · {fmtDate(e.startDate)} – {fmtDate(e.endDate)} · {daysLabel(e.durationDays)}</>
                )}
              </p>
            )}
            {e.kind === 'status' && (
              <p className="text-sm text-gray-500">
                {e.title}
                <span className="text-xs text-gray-500">
                  {' · '}{fmtDate(e.startDate)}
                  {e.endDate ? ` – ${fmtDate(e.endDate)}` : ' – present'}
                </span>
              </p>
            )}
            {e.kind === 'rent_change' && (
              <>
                <p className="text-sm font-medium text-gray-900 flex items-center gap-2 flex-wrap">
                  {e.title}
                  <span
                    className={`text-[11px] font-semibold uppercase px-1.5 py-0.5 rounded-full ${
                      e.data.isScheduled ? 'bg-gray-100 text-gray-500' : 'bg-teal-100 text-teal-700'
                    }`}
                  >
                    {e.data.isScheduled ? 'Scheduled' : 'Manual'}
                  </span>
                  {/* The schedule is generated for the whole term, so most rows are
                      still ahead. Saying so keeps a "History" panel from asserting
                      future rent as though it had already been charged. */}
                  {e.isProjected && (
                    <span className="text-[11px] font-semibold uppercase px-1.5 py-0.5 rounded-full bg-blue-50 text-blue-600">
                      Upcoming
                    </span>
                  )}
                </p>
                <p className="text-xs text-gray-500 mt-0.5 tabular-nums">
                  {fmtDate(e.startDate)}
                  {' · '}{fmt(e.data.from)} → {fmt(e.data.to)}/mo
                  <span className={e.data.delta >= 0 ? 'text-emerald-700' : 'text-red-700'}>
                    {' '}({e.data.delta >= 0 ? '+' : '−'}{fmt(Math.abs(e.data.delta))})
                  </span>
                  {e.data.escalationPct != null && ` · ${fmtPct(e.data.escalationPct)}`}
                </p>
                {e.data.reason && (
                  <p className="text-xs text-gray-500 mt-0.5">
                    {e.data.reason}
                    {e.data.changedBy?.name && ` — ${e.data.changedBy.name}`}
                  </p>
                )}
              </>
            )}
            {e.kind === 'lease_change' && (
              <>
                <p className="text-sm font-medium text-gray-900">{e.title}</p>
                <p className="text-xs text-gray-500 mt-0.5">
                  {fmtDate(e.startDate)}
                  {e.data.changedBy?.name && ` · ${e.data.changedBy.name}`}
                  {/* What changed, in the header — so the timeline is readable at a
                      glance without reading every row underneath it. */}
                  {summariseChanges(e.data.changes) && (
                    <span className="text-gray-500"> · {summariseChanges(e.data.changes)}</span>
                  )}
                </p>
                {/* Field-by-field, because "the lease was edited" is not an answer to
                    "what changed". Each row also says what the change MEANT — the
                    reader was going to do that arithmetic themselves otherwise. */}
                <ul className="mt-1.5 space-y-1">
                  {(e.data.changes ?? []).map((c: any, i: number) => {
                    const delta = changeDelta(c);
                    return (
                      <li key={i} className="text-xs leading-snug">
                        <span className="text-gray-600">{c.label}</span>
                        <span className="tabular-nums">
                          <span className="text-gray-500"> {fmtChangeValue(c.from, c.type)}</span>
                          <span className="text-gray-300"> → </span>
                          <span className="text-gray-800 font-medium">{fmtChangeValue(c.to, c.type)}</span>
                        </span>
                        {delta && (
                          <span className="ml-1.5 rounded bg-gray-100 px-1.5 py-0.5 text-[11px] text-gray-500 tabular-nums">
                            {delta}
                          </span>
                        )}
                      </li>
                    );
                  })}
                </ul>
              </>
            )}
            {e.kind === 'fit_out' && (
              <>
                <p className="text-sm font-medium text-orange-800">{e.title}</p>
                <p className="text-xs text-gray-500 mt-0.5">
                  {fmtDate(e.startDate)} – {fmtDate(e.endDate)} · {daysLabel(e.durationDays)}
                  {' · '}signed, rent starts {fmtDate(e.data.rentStartDate)}
                </p>
              </>
            )}
            {e.kind === 'free_rent' && (
              <>
                <p className="text-sm font-medium text-purple-800">{e.title}</p>
                <p className="text-xs text-gray-500 mt-0.5">
                  {fmtDate(e.startDate)} – {fmtDate(e.endDate)} · {daysLabel(e.durationDays)} at no rent
                  {e.data.forgoneMonthlyRent != null &&
                    ` · ${fmt(e.data.forgoneMonthlyRent)}/mo abated`}
                </p>
              </>
            )}
            {e.kind === 'tenancy_end' && (
              <>
                <p className="text-sm font-medium text-rose-800">{e.title}</p>
                <p className="text-xs text-gray-500 mt-0.5">
                  {fmtDate(e.startDate)}
                  {/* The gap between when they left and when the contract said they
                      would is the early-termination exposure — the number someone
                      opening this page is most likely looking for. */}
                  {e.data.daysEarly > 0 && (
                    <span className="text-rose-700">
                      {' · '}{daysLabel(e.data.daysEarly)} early (term ran to {fmtDate(e.data.contractedEnd)})
                    </span>
                  )}
                  {e.data.daysHeldOver > 0 && (
                    <span className="text-amber-700">
                      {' · '}held over {daysLabel(e.data.daysHeldOver)} past {fmtDate(e.data.contractedEnd)}
                    </span>
                  )}
                  {e.data.continuesOnThisUnit && e.data.successorTenant && (
                    <span className="text-gray-600">
                      {' · '}continues as {e.data.successorTenant}
                    </span>
                  )}
                </p>
                {e.data.terminationNote && (
                  <p className="text-xs text-gray-600 mt-1 italic">{e.data.terminationNote}</p>
                )}
              </>
            )}
            {e.kind === 'assignment' && (
              <>
                <p className="text-sm font-medium text-violet-800">{e.title}</p>
                <p className="text-xs text-gray-500 mt-0.5">
                  {fmtDate(e.startDate)}
                  {e.data.reason && ` · ${String(e.data.reason).replace(/_/g, ' ').toLowerCase()}`}
                  {/* Says it out loud: an assignment changes who pays, never what they
                      pay. It is the first thing people ask when they see one. */}
                  {' · '}same lease, terms unchanged
                  {e.data.monthlyRent != null && ` (${fmt(e.data.monthlyRent)}/mo)`}
                </p>
                {e.data.note && (
                  <p className="text-xs text-gray-600 mt-1 italic">{e.data.note}</p>
                )}
              </>
            )}
          </div>
          {hasActions && (
            <div className="-mt-1 flex shrink-0 items-start">
              {edit && (
                <Tooltip content={e.kind === 'lease' ? 'Edit this tenancy' : 'Edit this sale'}>
                  <Button
                    isIconOnly size="sm" variant="light"
                    className="text-gray-500 data-[hover=true]:text-blue-600"
                    aria-label={e.kind === 'lease' ? `Edit tenancy ${e.title}` : `Edit sale ${e.title}`}
                    onPress={edit}
                  >
                    <FiEdit2 className="w-3.5 h-3.5" />
                  </Button>
                </Tooltip>
              )}
              <HistoricalEntryDelete entry={e} />
            </div>
          )}
        </div>
        );
      })}
    </div>
  );
}

// ---- Rent history, per unit ----
// The client asked for rent changes to live in the *unit's* history, but rent
// periods hang off a LEASE. A re-let means the unit has several leases, so
// rendering only the current one would silently drop the previous tenant's rent
// story — exactly the history that was asked for.
//
// So: every lease this unit has ever had, newest first, each labelled with its
// tenant and dates. The newest is expanded; older ones collapse to a one-line
// header that still carries tenant, dates and rent, so the unit reads as one
// continuous timeline whether or not you open the tables. Collapsing matters
// here because each schedule is a full multi-row table plus a four-stat strip —
// a unit on its fourth tenant would otherwise be several screens of tables.
//
// Each expanded lease shows BOTH halves of that tenancy's rent story, because
// they answer different questions and are different models: the SCHEDULE is what
// was contracted (periods, escalations, free-rent months — what is owed), the
// LEDGER is what actually happened (one row per month, payments recorded against
// it — what was collected). Reading either alone is how a tenant ends up chased
// for an abated month, or a missed payment goes unnoticed behind a healthy
// schedule, so they are stacked under one tenant header rather than split apart.
//
// Leases arrive on the unit payload from GET /units/:id (already used above for
// the History timeline), so this costs no extra request; only the expanded
// lease's schedule and ledger fetch their own rows.
function UnitRentHistory({
  leases, canEdit, canCollect, unitId, buildingId, onLeaseDeleted,
}: {
  leases: any[];
  canEdit: boolean;
  /** `rent:collect` — recording money received, deliberately not `lease:edit`. */
  canCollect: boolean;
  unitId: string | undefined;
  /** Needed so obligation writes invalidate the BUILDING rollup too, not just the unit's. */
  buildingId: string | undefined;
  /** Refresh the unit + its timeline after a historical record is removed. */
  onLeaseDeleted?: () => void;
}) {
  const ordered = [...(leases || [])].sort(
    (a, b) => new Date(b.leaseStart || 0).getTime() - new Date(a.leaseStart || 0).getTime(),
  );
  const [openIds, setOpenIds] = useState<string[]>(ordered.length > 0 ? [ordered[0].id] : []);

  const toggle = (id: string) =>
    setOpenIds((ids) => (ids.includes(id) ? ids.filter((x) => x !== id) : [...ids, id]));

  if (ordered.length === 0) return null;

  return (
    <div className="space-y-3">
      {ordered.map((l: any) => {
        const ongoing = !['EXPIRED', 'TERMINATED'].includes(l.status);
        const open = openIds.includes(l.id);
        return (
          // One card per lease — the button is its header row, the expanded content is
          // its body, so open and closed read as the same object rather than a floating
          // toggle followed by a separately-chromed pile of unrelated-looking panels.
          <div key={l.id} className="rounded-xl border border-gray-200 bg-white overflow-hidden">
            <button
              type="button"
              onClick={() => toggle(l.id)}
              aria-expanded={open}
              className={`flex w-full items-center justify-between gap-3 px-4 py-3 text-left hover:bg-gray-50 transition-colors ${open ? 'border-b border-gray-100' : ''}`}
            >
              <div className="flex items-center gap-2.5 min-w-0">
                <span className="text-gray-500 shrink-0">
                  {open ? <FiChevronDown className="w-4 h-4" /> : <FiChevronRight className="w-4 h-4" />}
                </span>
                <div className="min-w-0">
                  <p className="text-sm font-semibold text-gray-900 truncate flex items-center gap-2">
                    {l.tenantBrand || l.tenantName || 'Unnamed tenant'}
                    {ongoing ? (
                      <span className="text-[11px] font-semibold uppercase px-1.5 py-0.5 rounded-full bg-emerald-100 text-emerald-700">
                        Current
                      </span>
                    ) : (
                      <span className="text-[11px] font-semibold uppercase px-1.5 py-0.5 rounded-full bg-gray-100 text-gray-500">
                        {String(l.status).toLowerCase()}
                      </span>
                    )}
                    {/* Says the ledger below was typed in, not observed — which changes how
                        much you should trust it and what it takes to delete it. */}
                    {l.isHistorical && (
                      <span className="text-[11px] font-semibold uppercase px-1.5 py-0.5 rounded-full bg-amber-100 text-amber-700">
                        Recorded
                      </span>
                    )}
                  </p>
                  <p className="text-xs text-gray-500 mt-0.5">
                    {fmtDate(l.leaseStart)} – {fmtDate(l.leaseEnd)}
                  </p>
                </div>
              </div>
              <span className="text-sm font-semibold text-gray-700 tabular-nums shrink-0">
                {l.monthlyRent != null ? `${fmt(l.monthlyRent)}/mo` : '—'}
              </span>
            </button>
            {open && (
              <div className="px-4 pt-3 pb-4 space-y-5">
                {/* When the LOI and the lease were signed (December plan, phase 3). A lease
                    has no LOI stage of its own, so that step is entered here by hand. */}
                <DealStages
                  scope="lease" id={l.id} canEdit={canEdit} title="Lease steps"
                  headingClassName="text-[11px] font-bold uppercase tracking-wide text-gray-500"
                />
                <div className="space-y-2 border-t border-gray-100 pt-4">
                  <p className="text-[11px] font-bold uppercase tracking-wide text-gray-500">
                    Rent schedule — what is owed
                  </p>
                  <LeaseRentSchedule leaseId={l.id} canEdit={canEdit} />
                </div>
                <div className="space-y-2 border-t border-gray-100 pt-4">
                  <p className="text-[11px] font-bold uppercase tracking-wide text-gray-500">
                    Rent ledger — what was collected
                  </p>
                  <RentCollectionPanel leaseId={l.id} canCollect={canCollect} unitId={unitId} />
                </div>
                {/* Deposits & TI allowance, per tenancy. The ObligationSummaryCard above
                    the rent history is a read-only unit rollup — it answers "what is
                    outstanding on this unit", not "change this lease's TI allowance".
                    Without this panel the unit page had no write path to an obligation
                    at all, and the team could only edit TI from the project page's
                    Leases tab (client feedback 2026-08-12). */}
                <div className="space-y-2 border-t border-gray-100 pt-4">
                  <p className="text-[11px] font-bold uppercase tracking-wide text-gray-500">
                    Deposits &amp; TI allowance — money owed both ways
                  </p>
                  <LeaseObligationsPanel
                    leaseId={l.id}
                    canEdit={canEdit}
                    unitId={unitId}
                    buildingId={buildingId}
                  />
                </div>
                {/* Last, below the ledger it governs — the approver should have scrolled
                    past what they are about to erase. */}
                {l.isHistorical && (
                  <HistoricalRecordControls
                    record={{
                      kind: 'lease', id: l.id, label: l.tenantName || 'This tenancy',
                      dateRangeLabel: `${fmtDate(l.leaseStart)} – ${fmtDate(l.leaseEnd)}`,
                    }}
                    onDeleted={onLeaseDeleted}
                  />
                )}
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}

/**
 * The History tab's one card: the timeline ("who was here and when"), then — for those same
 * leases — the rent and deposits ("how much, and when did it change").
 *
 * Rent History used to sit under it as a loose heading with its own empty message, the only
 * section on the page that was not a card (design audit, 2026-10-18). Both halves are the
 * unit's record, so they share one card, one empty state and one add action. Recording a past
 * tenancy writes a whole settled ledger; it sits here, with the history, rather than beside the
 * Tenant card's "Add lease", so the heavier action is never the easier slip.
 */
function UnitHistoryCard({
  unitId, leases, buildingId, canViewLeases, canEditLease, canCollect,
  onBackfill, onEditLease, onEditSale, onLeaseDeleted,
}: {
  unitId: string | undefined;
  leases: any[];
  buildingId: string | undefined;
  canViewLeases: boolean;
  canEditLease: boolean;
  canCollect: boolean;
  onBackfill?: () => void;
  onEditLease?: (leaseId: string) => void;
  onEditSale?: (saleId: string) => void;
  onLeaseDeleted?: () => void;
}) {
  // Same query key as the timeline inside, so this costs no second request.
  const { data, isLoading } = useUnitHistory(unitId);
  const showRent = canViewLeases && leases.length > 0;
  const empty = !isLoading && !(data?.entries?.length) && !showRent;

  return (
    <Section
      icon={<FiClock className="w-4 h-4" />}
      title="History"
      empty={empty ? 'None yet' : null}
      action={onBackfill ? <AddButton onPress={onBackfill}>Record a past tenancy</AddButton> : undefined}
    >
      <UnitHistoryTimeline unitId={unitId} onEditLease={onEditLease} onEditSale={onEditSale} />
      {showRent && (
        <div className="mt-5 space-y-3 border-t border-gray-100 pt-4">
          <p className="text-[11px] font-bold uppercase tracking-wide text-gray-500">
            Rent and deposits{leases.length > 1 && ` · ${leases.length} leases`}
          </p>
          {/* Unit-wide rollup — ONLY when there is more than one tenancy to roll up. Each lease
              below already shows its own money-in / money-out; on a single-lease unit the two
              were identical, so the page said "Deposits & Allowances" twice with the same
              numbers. It earns its place only when it aggregates across tenancies. */}
          {leases.length > 1 && <ObligationSummaryCard scope="unit" id={unitId} embedded />}
          <UnitRentHistory
            leases={leases}
            canEdit={canEditLease}
            canCollect={canCollect}
            unitId={unitId}
            buildingId={buildingId}
            onLeaseDeleted={onLeaseDeleted}
          />
        </div>
      )}
    </Section>
  );
}

export default function UnitDetailPage() {
  const { id: projectId, unitId } = useParams<{ id: string; unitId: string }>();
  const navigate = useNavigate();
  const location = useLocation();
  const [searchParams, setSearchParams] = useSearchParams();
  const qc = useQueryClient();
  const { data: unit, isLoading, error } = useUnit(unitId!);

  // Deep-link support (e.g. the Construction dashboard's "Update Unit Progress" picker
  // links straight to #construction-checklist). The target section only exists once the
  // unit has loaded, so this waits on that rather than firing on route mount. Scrolls twice:
  // sibling sections (e.g. the sale payment schedule) finish their own async fetch shortly
  // after mount and grow taller, which drifts an immediate scroll off-target — the second
  // pass corrects for that once the page has settled.
  useEffect(() => {
    if (!unit || !location.hash) return;
    const scrollToTarget = () => {
      const el = document.getElementById(location.hash.slice(1));
      // Sections carry scroll-mt-20, so this and the browser's own #hash jump both stop
      // clear of the sticky top bar instead of tucking the section title under it.
      if (el) el.scrollIntoView({ behavior: 'smooth', block: 'start' });
    };
    const t1 = setTimeout(scrollToTarget, 50);
    const t2 = setTimeout(scrollToTarget, 500);
    return () => { clearTimeout(t1); clearTimeout(t2); };
  }, [unit, location.hash]);

  // The unit payload and its history are two queries over the same underlying rows,
  // so anything that writes a lease, sale or status has to refresh both — otherwise
  // the panels above the timeline update and the timeline silently does not.
  const refreshUnit = () =>
    Promise.all([
      qc.invalidateQueries({ queryKey: ['unit', unitId] }),
      qc.invalidateQueries({ queryKey: ['unit-history', unitId] }),
      // Saving a lease can create or update its deposit / NNN / TI obligations and
      // regenerate its rent schedule. Without these the server did the work and the
      // panels below kept rendering their cached emptiness — a TI allowance typed on
      // the lease form appeared nowhere until a hard reload. Prefix-invalidated rather
      // than keyed per lease, because a save may touch any lease on the unit.
      qc.invalidateQueries({ queryKey: ['lease-obligations'] }),
      qc.invalidateQueries({ queryKey: ['obligation-summary'] }),
      qc.invalidateQueries({ queryKey: ['lease-rent-periods'] }),
      qc.invalidateQueries({ queryKey: ['lease-rent-summary'] }),
    ]);
  const updateUnit = useUpdateUnit();
  const { data: unitTypeOpts = [] } = useCustomOptions('unit_type');
  const { isOpen, onOpen, onClose } = useDisclosure();
  const [form, setForm] = useState<Record<string, string>>({});
  const [primeOwned, setPrimeOwned] = useState(false);
  const { hasPermission } = useAuthStore();
  // The narrower build-field permission: CONSTRUCTION may fix a unit's number, type,
  // size and notes. The commercial inputs inside the modal gate themselves on `unit:edit`.
  const canEditUnit = hasPermission('unit:editBuild');
  const canViewSales = hasPermission('sales:view');
  // Reaching the edit form only needs `unit:editBuild`; the commercial half of it —
  // status, asking price, asking rent, ownership — needs `unit:edit`, matching the
  // server-side allowlist in UnitsService.update exactly.
  const canEditCommercial = hasPermission('unit:edit');
  const canEditSale = hasPermission('sales:edit');
  const canEditLease = hasPermission('lease:edit');
  const canViewLeases = hasPermission('lease:view');
  // Unit loans (Phase 4): add one straight from the unit page.
  const canAddUnitLoan = hasPermission('loan:edit');
  const [addingUnitLoan, setAddingUnitLoan] = useState(false);
  // Recording rent is `rent:collect`, not `lease:edit` — an AR/AP clerk banks a
  // cheque without being able to rewrite the lease terms behind it.
  const canCollectRent = hasPermission('rent:collect');
  const canViewBudget = hasPermission('budget:view');
  const canViewChecklist = hasPermission('checklist:view');
  const canEditChecklist = hasPermission('checklist:edit');
  const canViewSiteTracker = hasPermission('siteTracker:view');
  /**
   * A construction-focused viewer: runs checklists, cannot read leases. That is the
   * Construction role exactly — a PM holds lease:view too. For them the page led with an
   * empty Tenant card and the checklist sat several cards down the masonry, so the one thing
   * they came for was below the fold. Checklist and Activity move to the top instead.
   */
  // Whose unit page opens on the build work rather than the money: the roles that run
  // the site. Expressed as "can edit the checklist AND does not read financials" so it
  // resolves to exactly PROJECT_MANAGER and CONSTRUCTION — PM was previously excluded by
  // a `!canViewLeases` test, which PM fails because they hold lease:view, even though the
  // construction-first ordering is just as right for them. Kept permission-derived rather
  // than a role-name list, which is the thing that has drifted repeatedly in this codebase.
  const constructionFirst = canEditChecklist && !hasPermission('financial:view');
  const { data: budgetSummary } = useUnitFinancialSummary(canViewBudget ? (unitId || '') : '');
  // The line items behind that summary. BudgetLine carries a unitId — a locked client
  // decision — and only the roll-up was ever shown, so a unit could say "spent 30% of
  // $143,500" and never say of what.
  const { data: unitBudgetLines = [] } = useUnitBudgetLines(canViewBudget ? (unitId || '') : '');
  // Derived from `unit` (not `u`) because the early returns below sit between here and
  // where `activeLease` is computed — hooks cannot live after a conditional return.
  const activeLeaseId = (unit as any)?.leases?.find(
    (l: any) => !['EXPIRED', 'TERMINATED'].includes(l.status),
  )?.id as string | undefined;
  const { data: rentPeriods = [] } = useLeaseRentPeriods(canViewLeases ? activeLeaseId : undefined);
  const { data: obligationSummary } = useUnitObligationSummary(canViewLeases ? unitId : undefined);
  const [editingNotes, setEditingNotes] = useState(false);
  const [notesDraft, setNotesDraft] = useState('');
  const [leaseModalOpen, setLeaseModalOpen] = useState(false);
  const [leaseIsNew, setLeaseIsNew] = useState(false);
  // Paperwork picked in Add Lease / Add Sale here, uploaded once the deal exists.
  const [dealDocs, setDealDocs] = useState<PendingDealDoc[]>([]);
  const [uploadingDealDocs, setUploadingDealDocs] = useState(false);
  const canUploadDocs = hasPermission('document:upload');
  /** Upload the held files against the saved deal; returns the names that failed. */
  const uploadHeldDocs = async (target: Parameters<typeof uploadDealDocuments>[1]) => {
    if (!dealDocs.length) return [] as string[];
    setUploadingDealDocs(true);
    try { return await uploadDealDocuments(dealDocs, target); }
    finally { setUploadingDealDocs(false); setDealDocs([]); }
  };
  const [leaseEditId, setLeaseEditId] = useState<string | null>(null);
  // Shared shape — this page used to keep its own six-field copy, so deposit,
  // escalation and rent-per-sqft were shown on the card but not editable here.
  const [leaseForm, setLeaseForm] = useState<Record<string, string>>(EMPTY_LEASE);
  const [leaseErrors, setLeaseErrors] = useState<Record<string, string>>({});
  const createLease = useCreateLease();
  const updateLease = useUpdateLease();
  const backfillTenancy = useBackfillTenancy();

  // "Save as rental history" — lets the Add Lease dialog write a settled, already-ended
  // tenancy (same backend call, and the same TenancyBackfillFields, as the separate
  // "+ Record a past tenancy" flow) instead of a live one. Only offered for a brand-new
  // lease: backfillTenancy composes create(), it does not edit an existing lease into a
  // historical record.
  const [isHistorical, setIsHistorical] = useState(false);
  const historical = useTenancyBackfillState(leaseForm.leaseStart ?? '', leaseForm.monthlyRent ?? '');

  const resetHistoricalFields = () => {
    setIsHistorical(false);
    historical.reset();
  };

  const closeLeaseModal = () => {
    setLeaseModalOpen(false);
    resetHistoricalFields();
  };

  const openAddLease = (leaseStatus: string = 'ACTIVE', brokerId = '') => {
    setLeaseIsNew(true);
    setDealDocs([]);
    setLeaseEditId(null);
    setLeaseForm({ ...EMPTY_LEASE, unitId: unitId || '', status: leaseStatus, brokerId });
    setLeaseErrors({});
    resetHistoricalFields();
    setLeaseModalOpen(true);
  };

  // The two tenancy transitions. Held as the lease itself rather than a boolean so
  // the dialog always has the row it is acting on, even mid-close animation.
  const [endLease, setEndLease] = useState<any>(null);
  /** A sale being corrected from the History timeline. SoldUnitPanel owns its own copy. */
  const [editSale, setEditSale] = useState<any>(null);
  const [assignLease, setAssignLease] = useState<any>(null);
  const [backfilling, setBackfilling] = useState(false);

  const openEditLease = (lease: any) => {
    setLeaseIsNew(false);
    setLeaseEditId(lease.id);
    setLeaseForm(leaseToForm(lease, unitId || ''));
    setLeaseErrors({});
    resetHistoricalFields();
    setLeaseModalOpen(true);
  };

  const saveHistoricalLease = async () => {
    // Same field set the normal path checks (rentStartDate vs leaseStart, rentDueDay
    // range) — the backfill DTO enforces both server-side, so skipping this client-side
    // would just trade an inline field error for a generic toast after a round-trip.
    // isHistorical: true skips the NNN-required check — those fields are hidden here
    // and the backfill endpoint has nowhere to put them.
    const errs = validateLeaseForm(leaseForm, { isHistorical: true });
    if (Object.keys(errs).length > 0) {
      setLeaseErrors(errs);
      return addToast({ title: 'Please fix the highlighted fields', color: 'warning' });
    }
    const requiredError = requiredBackfillFieldError({
      tenantName: leaseForm.tenantName, leaseStart: leaseForm.leaseStart,
      leaseEnd: leaseForm.leaseEnd, terminationDate: historical.terminationDate,
      monthlyRent: leaseForm.monthlyRent,
    });
    if (requiredError) return addToast({ title: requiredError, color: 'warning' });
    if (historical.endsInFuture) {
      return addToast({ title: 'That move-out date is in the future — use a normal lease instead', color: 'warning' });
    }

    const overrides = buildCollectionOverrides(historical.collections, historical.rent);

    try {
      const res = await backfillTenancy.mutateAsync({
        unitId: unitId!,
        tenantName: leaseForm.tenantName.trim(),
        tenantLegalName: leaseForm.tenantLegalName || undefined,
        tenantBrand: leaseForm.tenantBrand || undefined,
        leaseStart: leaseForm.leaseStart,
        leaseEnd: leaseForm.leaseEnd,
        terminationDate: historical.terminationDate,
        terminationReason: historical.terminationReason || undefined,
        monthlyRent: Number(leaseForm.monthlyRent),
        rentStartDate: leaseForm.rentStartDate || undefined,
        securityDeposit: leaseForm.securityDeposit ? Number(leaseForm.securityDeposit) : undefined,
        rentDueDay: leaseForm.rentDueDay ? Number(leaseForm.rentDueDay) : undefined,
        notes: leaseForm.notes || undefined,
        collections: Object.keys(overrides).length ? overrides : undefined,
      });
      backfillSuccessToast(res);
      await refreshUnit();
      closeLeaseModal();
    } catch (e) {
      addToast({ title: errMsg(e, 'Could not record the tenancy'), color: 'danger' });
    }
  };

  const handleSaveLease = async () => {
    if (leaseIsNew && isHistorical) return saveHistoricalLease();

    const errs = validateLeaseForm(leaseForm);
    if (Object.keys(errs).length > 0) {
      setLeaseErrors(errs);
      return addToast({ title: 'Please fix the highlighted fields', color: 'warning' });
    }
    const payload = buildLeasePayload(leaseForm);
    try {
      if (leaseIsNew) {
        const docCount = dealDocs.length;
        await createLease.mutateAsync({ ...payload, unitId: unitId! });
        const failed = await uploadHeldDocs({ projectId, unitId });
        if (failed.length) addToast({ title: failedUploadsMessage('lease', failed), color: 'warning' });
        else addToast({ title: docCount ? `Lease created with ${docCount} document${docCount === 1 ? '' : 's'}` : 'Lease created', color: 'success' });
      } else {
        await updateLease.mutateAsync({ id: leaseEditId!, data: payload });
        addToast({ title: 'Lease updated', color: 'success' });
      }
      await refreshUnit();
      closeLeaseModal();
    } catch (e) {
      addToast({ title: errMsg(e, 'Failed to save lease'), color: 'danger' });
    }
  };

  // Quick-add for a SOLD unit with no sale record yet. Editing an EXISTING closed
  // sale (buyer, price, dates, broker) happens inside SoldUnitPanel — this only
  // covers the case where the unit's status was flipped to SOLD but nobody has
  // recorded the deal yet, mirroring the "+ Add Lease" fallback above.
  const [saleModalOpen, setSaleModalOpen] = useState(false);
  /**
   * The same field set as the historical-sales import template, so a deal typed in by hand
   * and one loaded from a sheet record the same facts. It used to capture five of them —
   * buyer, price, deposit, a closing date and notes — which meant every manually entered
   * sale was missing the seller, the broker, the agreement date and when the money actually
   * arrived, and nobody could tell whether those were unknown or never asked for.
   *
   * Unit / Building / Sqft are shown but not editable: the modal is opened from the unit,
   * so they are context, not input. Price PSF is derived from price ÷ sqft rather than
   * typed — it is a quotient, and two people can only disagree about it.
   */
  const [saleForm, setSaleForm] = useState<Record<string, string>>({
    seller: '', buyer: '', salePrice: '', depositAmt: '', depositDate: '',
    secondPaymentAmt: '', secondPaymentDate: '', contractDate: '', closingDate: '',
    brokerId: '', campaignId: '', notes: '',
  });
  const createSale = useCreateSale();
  const addSalePayment = useAddSalePayment();
  const { data: brokerList } = useBrokers();
  const brokers: any[] = Array.isArray(brokerList) ? brokerList : [];

  // Takes a broker only from the ?record=…&broker= link; a button press passes an event,
  // so anything that is not a string is ignored.
  const openAddSale = (brokerId?: unknown) => {
    setDealDocs([]);
    setSaleForm({
      seller: '', buyer: '', salePrice: '', depositAmt: '', depositDate: '',
      secondPaymentAmt: '', secondPaymentDate: '', contractDate: '', closingDate: '',
      brokerId: typeof brokerId === 'string' ? brokerId : '', campaignId: '', notes: '',
    });
    setSaleModalOpen(true);
  };

  const handleSaveSale = async () => {
    if (!saleForm.buyer.trim()) {
      return addToast({ title: 'Buyer is required', color: 'warning' });
    }
    if (!saleForm.salePrice) {
      return addToast({ title: 'Sale price is required', color: 'warning' });
    }
    const toDate = (d: string) => (d ? new Date(`${d}T12:00:00.000Z`).toISOString() : undefined);
    try {
      const sale: any = await createSale.mutateAsync({
        projectId: projectId!,
        unitId: unitId!,
        // Recorded as UNDER_CONTRACT, not CLOSED. Closing is gated on the Deed, NOC and
        // Possession Certificate being attached to the sale (S6/D1), and documents attach
        // to a sale that exists — so a sale cannot be born closed. This records the deal;
        // closing it is the second step, once the paperwork is on file.
        status: 'UNDER_CONTRACT',
        seller: saleForm.seller.trim() || undefined,
        buyer: saleForm.buyer.trim() || undefined,
        salePrice: parseFloat(saleForm.salePrice),
        depositAmt: saleForm.depositAmt ? parseFloat(saleForm.depositAmt) : undefined,
        contractDate: toDate(saleForm.contractDate),
        closingDate: toDate(saleForm.closingDate),
        brokerId: saleForm.brokerId || undefined,
        campaignId: saleForm.campaignId || undefined,
        notes: saleForm.notes.trim() || undefined,
      });

      // Deposit and second payment become real installments on the sale's schedule rather
      // than two more columns on Sale — that schedule already exists, already reports what
      // is owed, and is where the import puts the same two figures.
      //
      // They are created DUE, not paid. The form asks when a payment is dated; it does not
      // ask whether the money arrived, and recording cash as received on that basis is a
      // claim the person filling this in never made. Marking it paid is one click on the
      // schedule.
      const installments = [
        { label: 'Deposit', amount: saleForm.depositAmt, date: saleForm.depositDate },
        { label: 'Second Payment', amount: saleForm.secondPaymentAmt, date: saleForm.secondPaymentDate },
      ].filter((p) => p.amount);

      for (const [i, p] of installments.entries()) {
        try {
          await addSalePayment.mutateAsync({
            saleId: sale.id,
            data: {
              label: p.label,
              amount: parseFloat(p.amount),
              trigger: 'FIXED_DATE',
              dueDate: toDate(p.date),
              sequence: i + 1,
            },
          });
        } catch (e) {
          // The sale is already saved; losing an installment must not read as losing the
          // deal. Name which one so it can be re-added rather than hunted for.
          addToast({ title: errMsg(e, `Sale saved, but the ${p.label} installment did not`), color: 'warning' });
        }
      }
      const docCount = dealDocs.length;
      const failedDocs = sale?.id ? await uploadHeldDocs({ saleId: sale.id }) : [];
      if (failedDocs.length) addToast({ title: failedUploadsMessage('sale', failedDocs), color: 'warning' });
      addToast({
        title: docCount && !failedDocs.length
          ? `Sale recorded as Under Contract with ${docCount} document${docCount === 1 ? '' : 's'}`
          : 'Sale recorded as Under Contract',
        description: 'Attach the Deed, NOC and Possession Certificate to this sale in the project\'s '
          + 'Revenue tab, then move it to Closed — that is what marks the unit sold.',
        color: 'success',
        timeout: 8000,
      });
      await refreshUnit();
      setSaleModalOpen(false);
    } catch (e) {
      addToast({ title: errMsg(e, 'Failed to save sale'), color: 'danger' });
    }
  };

  const setSale = (field: string) => (e: React.ChangeEvent<HTMLInputElement>) =>
    setSaleForm((f) => ({ ...f, [field]: e.target.value }));

  const setLease = (field: string) => (e: React.ChangeEvent<HTMLInputElement>) =>
    setLeaseForm((f) => ({ ...f, [field]: e.target.value }));

  const saveNotes = async () => {
    try {
      await updateUnit.mutateAsync({ id: unitId!, data: { notes: notesDraft || null } });
      await refreshUnit();
      addToast({ title: 'Notes saved', color: 'success' });
      setEditingNotes(false);
    } catch (e) {
      addToast({ title: errMsg(e, 'Failed to save notes'), color: 'danger' });
    }
  };

  /**
   * Same query key as UnitConstructionPanel's, so TanStack serves both from one cache
   * entry and this costs nothing. The parent needs the count to decide whether the card
   * collapses — a child cannot collapse the shell it is rendered inside.
   */
  const constructionItems: any[] = (useTasks({ unitId, kind: 'CONSTRUCTION' }).data as any[]) ?? [];
  /**
   * The ledger of the lease currently open in the edit dialog, so the form can warn
   * before a date change silently diverges from months already billed. Enabled only
   * while editing, so it costs nothing the rest of the time.
   */
  const editedLeaseLedger: any[] =
    (useLeaseRentInvoices(canViewLeases ? (leaseEditId ?? undefined) : undefined).data as any[]) ?? [];
  /** "covering Jan 2025 – Aug 2026" — the range, so the warning is specific. */
  const ledgerSpan = useMemo(() => {
    if (editedLeaseLedger.length === 0) return null;
    const months = editedLeaseLedger
      .map((i) => i.periodMonth)
      .filter(Boolean)
      .sort();
    if (months.length === 0) return null;
    const fmtMonth = (m: string) =>
      new Date(m).toLocaleDateString(undefined, { month: 'short', year: 'numeric' });
    return months.length === 1
      ? `covering ${fmtMonth(months[0])}`
      : `covering ${fmtMonth(months[0])} – ${fmtMonth(months[months.length - 1])}`;
  }, [editedLeaseLedger]);

  // Deals & Collections links a unit whose status says sold or leased, with no deal behind
  // it, here with ?record=sale|lease (December plan, phase 5): open that form straight away,
  // once, then drop the parameter so a reload or the back button does not open it again.
  // Deals & Collections' "Record the sale" and the broker page's "Tag a deal" link here; the
  // broker one names the broker so the form starts with them picked.
  const recordParam = searchParams.get('record');
  const recordBroker = searchParams.get('broker') ?? '';
  useEffect(() => {
    if (!unit || !recordParam) return;
    if (recordParam === 'sale' && canEditSale) openAddSale(recordBroker);
    if (recordParam === 'lease' && canEditLease) openAddLease('ACTIVE', recordBroker);
    setSearchParams((sp) => { sp.delete('record'); sp.delete('broker'); return sp; }, { replace: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [unit, recordParam]);

  if (isLoading) return <LoadingState />;
  if (error || !unit) return <ErrorState />;

  const u = unit as any;
  const activeLease = u.leases?.find((l: any) => !['EXPIRED', 'TERMINATED'].includes(l.status));
  /**
   * The campaign the unit's live deal is credited to (December plan, phase 2): the
   * sale if one is still standing, otherwise the current lease. Shown in the header so
   * "where did this buyer come from?" is answered on the unit itself.
   */
  const wonVia: { name: string; kind: 'sale' | 'lease' } | null = (() => {
    const sale = (u.sales ?? []).find((s: any) => s.status !== 'CANCELLED');
    if (sale?.campaign) return { name: sale.campaign.name, kind: 'sale' };
    if (!sale && activeLease?.campaign) return { name: activeLease.campaign.name, kind: 'lease' };
    return null;
  })();
  /**
   * The most recent tenancy that HAS ended. Shown, greyed out, when there is no live
   * lease — "no active lease" on a unit that had a tenant last month is technically
   * true and practically useless, and it is what sent people back to spreadsheets to
   * find out who was in there.
   */
  const lastEndedLease = !activeLease
    ? (u.leases ?? [])
        .filter((l: any) => l.terminationDate || ['EXPIRED', 'TERMINATED'].includes(l.status))
        .sort((a: any, b: any) =>
          new Date(b.terminationDate ?? b.leaseEnd).getTime() -
          new Date(a.terminationDate ?? a.leaseEnd).getTime())[0]
    : null;
  const shownLease = activeLease ?? lastEndedLease;
  const tenancy = shownLease ? tenancyState(shownLease) : null;
  /**
   * The unit's status and its lease disagree. Neither field can be trusted over the
   * other from here — the unit status is hand-set and the lease is hand-closed — so
   * this says what each one claims and lets a human decide, rather than silently
   * picking a winner.
   */
  const statusConflict =
    activeLease && !tenancy?.isPast && !TENANTED_STATUSES.includes(u.status) && u.status !== 'SOLD'
      ? `This unit is marked ${String(u.status).replace(/_/g, ' ').toLowerCase()}, but ${
          activeLease.tenantBrand || activeLease.tenantName
        } holds a lease on it${activeLease.leaseEnd ? ` until ${fmtDate(activeLease.leaseEnd)}` : ''}.`
      : null;
  // Money arrives as Prisma Decimal, which JSON-serializes to a STRING — always num() it
  // before arithmetic, or `0 + "500"` becomes `"0500"`.
  const num = (v: unknown) => Number(v ?? 0) || 0;
  const today = new Date();
  // Periods can overlap (a MANUAL period supersedes the generated one it sits inside),
  // so "the period covering today" is the LATEST-starting match, not the first in the
  // array — taking the first showed the superseded row and hid the NNN split entirely.
  const currentPeriod = (rentPeriods as any[])
    .filter((p) => {
      const start = new Date(p.startDate);
      const end = p.endDate ? new Date(p.endDate) : null;
      return start <= today && (!end || end >= today);
    })
    .sort((a, b) => {
      const d = new Date(b.startDate).getTime() - new Date(a.startDate).getTime();
      return d !== 0 ? d : (b.sequence ?? 0) - (a.sequence ?? 0);
    })[0] ?? (rentPeriods as any[])[0];
  const baseRent = num(currentPeriod?.baseRent);
  const kindRow = (k: string) => (obligationSummary as any)?.byKind?.find((b: any) => b.kind === k);
  const depositAgreed = num(kindRow('SECURITY_DEPOSIT')?.totalAgreed);
  const depositPending = num(kindRow('SECURITY_DEPOSIT')?.totalPending);
  const tiAgreed = num(kindRow('TI_ALLOWANCE')?.totalAgreed);
  const tiPending = num(kindRow('TI_ALLOWANCE')?.totalPending);
  const psf = u.askingPrice && u.sqft ? (Number(u.askingPrice) / u.sqft).toFixed(2) : null;
  const rentPsf = u.askingRent && u.sqft ? ((Number(u.askingRent) * 12) / u.sqft).toFixed(2) : null;

  const set = (field: string) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>) =>
    setForm((f) => ({ ...f, [field]: e.target.value }));

  const openEdit = () => {
    setForm({
      unitNumber: u.unitNumber ?? '',
      unitType: u.unitType ?? 'RETAIL',
      status: u.status ?? 'AVAILABLE',
      sqft: u.sqft != null ? String(u.sqft) : '',
      askingPrice: u.askingPrice != null ? String(u.askingPrice) : '',
      askingRent: u.askingRent != null ? String(u.askingRent) : '',
      notes: u.notes ?? '',
    });
    setPrimeOwned(u.primeOwned ?? false);
    onOpen();
  };

  const handleSave = async () => {
    // An empty unit number used to be sent as `undefined` — a silent no-op that left the
    // old number in place with no indication anything was wrong, instead of erroring.
    if (!form.unitNumber.trim()) {
      return addToast({ title: 'A unit needs a number.', color: 'warning' });
    }
    for (const [field, label] of [['sqft', 'Size'], ['askingPrice', 'Asking price'], ['askingRent', 'Asking rent']] as const) {
      const v = form[field];
      if (v && Number(v) <= 0) {
        return addToast({ title: `${label} must be greater than zero.`, color: 'warning' });
      }
    }
    try {
      await updateUnit.mutateAsync({
        id: unitId!,
        data: {
          unitNumber: form.unitNumber.trim(),
          unitType: form.unitType || undefined,
          sqft: form.sqft ? parseInt(form.sqft, 10) : null,
          // Status, the commercial terms and ownership all need `unit:edit`; the route
          // itself only needs `unit:editBuild`. Omitted rather than sent as null,
          // because the API refuses the whole request if a field it disallows is present
          // — so sending them would fail the save instead of just ignoring them.
          ...(canEditCommercial ? {
            status: form.status || undefined,
            askingPrice: form.askingPrice ? parseFloat(form.askingPrice) : null,
            askingRent: form.askingRent ? parseFloat(form.askingRent) : null,
            primeOwned,
          } : {}),
          notes: form.notes || null,
        },
      });
      await refreshUnit();
      addToast({ title: 'Unit updated', color: 'success' });
      onClose();

      // A unit marked leased with no lease on file is a dead end: the rent roll, the
      // revenue reports and the unit's own history all read from the LEASE, not the
      // status, so the flag on its own records nothing. Rather than block the status
      // change — data gets entered in whatever order suits the person entering it —
      // offer the lease form immediately, seeded to match the status they just chose.
      const nowTenanted = TENANTED_STATUSES.includes(form.status);
      const wasTenanted = TENANTED_STATUSES.includes(u.status);
      if (nowTenanted && !wasTenanted && !activeLease && canEditLease) {
        openAddLease(form.status === 'LEASE_PENDING' ? 'DRAFT' : 'ACTIVE');
      }
    } catch (e) {
      addToast({ title: errMsg(e, 'Failed to update unit'), color: 'danger' });
    }
  };


  // Defined once and placed by `constructionFirst` above, so the two orderings cannot drift
  // apart into two copies of the same JSX.
  const checklistSection = (
    <Section
      id="construction-checklist"
      icon={<FiCheckSquare className="w-4 h-4" />}
      title="Build checklist"
      subtitle="The unit's build stages"
    >
      {/* One job across several units (Site Tracker): a MEMBER has no checklist of its own
          — the job's lives on the lead unit, and the API refuses stages added here. Point
          there instead of showing an empty checklist with an "Add stage" that would fail. */}
      {u.trackedWith ? (
        <p className="rounded-md border border-blue-200 bg-blue-50 px-3 py-2.5 text-sm text-gray-700">
          This unit is part of one job with{' '}
          <Link
            to={`/projects/${u.building?.project?.id}/units/${u.trackedWith.id}`}
            className="font-medium text-blue-700 hover:underline"
          >
            Unit {u.trackedWith.unitNumber}
          </Link>
          . Its checklist, owners and site updates live on that unit.
        </p>
      ) : (
        <>
          {u.trackedUnits?.length > 0 && (
            <p className="mb-3 text-xs text-gray-600">
              One job with{' '}
              {u.trackedUnits.map((m: any, i: number) => (
                <span key={m.id}>
                  {i > 0 && ', '}
                  <Link to={`/projects/${u.building?.project?.id}/units/${m.id}`} className="text-blue-700 hover:underline">
                    Unit {m.unitNumber}
                  </Link>
                </span>
              ))}
              {' '}— this checklist covers all of them.
            </p>
          )}
          <UnitConstructionChecklist
            unitId={unitId!} buildingId={u.building?.id}
            projectId={u.building?.project?.id} canEdit={canEditChecklist}
          />
        </>
      )}
    </Section>
  );

  const timelineSection = (
    <div id="section-timeline" className="mb-5 sm:mb-6">
      <Section
        icon={<FiClipboard className="w-4 h-4" />}
        title="Timeline"
        subtitle="Leads, deal steps, payments, site updates, notes and files, newest first"
      >
        <UnitTimeline unitId={unitId!} projectId={u.building?.project?.id} />
      </Section>
    </div>
  );
  // What the overview has nothing for, said once on one line instead of as a card each.
  const unitBudgetRecorded = canViewBudget && ['budgetTotal', 'committedTotal', 'actualTotal']
    .some((k) => Number((budgetSummary as any)?.[k] ?? 0) !== 0);
  const unitLoansRecorded = (u.loans?.length ?? 0) > 0;
  const notRecorded: { label: string; addLabel?: string; onAdd?: () => void }[] = [
    ...(!shownLease ? [{
      label: 'Tenant',
      ...(canEditLease ? {
        addLabel: 'Add lease',
        onAdd: () => openAddLease(u.status === 'LEASE_PENDING' ? 'DRAFT' : 'ACTIVE'),
      } : {}),
    }] : []),
    ...(canViewBudget && !unitBudgetRecorded && !unitLoansRecorded && !addingUnitLoan ? [{
      label: 'Financing',
      ...(canAddUnitLoan ? { addLabel: 'Add loan', onAdd: () => setAddingUnitLoan(true) } : {}),
    }] : []),
    ...(!u.notes && !editingNotes && canEditUnit ? [{
      label: 'Notes', addLabel: 'Add note',
      onAdd: () => { setNotesDraft(''); setEditingNotes(true); },
    }] : []),
  ];

  return (
    <div className="max-w-[1200px] mx-auto">
      <div className="flex items-center gap-4 mb-4">
        <button
          className="inline-flex items-center gap-1.5 text-gray-500 text-sm font-medium cursor-pointer hover:text-blue-600 transition-colors"
          onClick={() => navigate(`/projects/${projectId}/units`)}
        >
          <FiArrowLeft className="w-4 h-4" />
          Back to Units
        </button>
        {/* Site Tracker links here (row → unit) but had no way back — the only route was
            re-navigating through the project. Project-filtered rather than unit-filtered:
            the board has no single-unit view to land on. */}
        {canViewSiteTracker && (
          <Link
            to={`/site-tracker?projectId=${projectId}`}
            className="inline-flex items-center gap-1.5 text-gray-500 text-sm font-medium hover:text-blue-600 transition-colors"
          >
            <FiTarget className="w-4 h-4" />
            View in Site Tracker
          </Link>
        )}
      </div>

      {/* Header */}
      <div className="relative overflow-hidden rounded-2xl border border-gray-200 bg-white mb-5 sm:mb-6">
        <div className="absolute inset-y-0 left-0 w-1 bg-blue-500" />
        {/* One row at every width: on a phone, stacking let Edit stretch into a full-width
            filled bar — the heaviest thing on the screen, for a secondary action. */}
        <div className="flex flex-row justify-between items-start gap-3 p-5 sm:p-6 pl-6 sm:pl-7">
          <div className="min-w-0 flex-1">
            <h1 className="text-2xl sm:text-3xl font-bold tracking-tight text-gray-900">Unit {u.unitNumber}</h1>
            <p className="text-sm text-gray-500 mt-1.5 break-words">
              {u.building?.name}
              {u.building?.project?.name && <> &middot; {u.building.project.name}</>}
            </p>
            <div className="flex items-center gap-2 flex-wrap mt-3">
              <StatusBadge status={u.unitType} />
              <StatusBadge status={u.status} />
              {/* "Leased" alone, on a unit whose lease ran out months ago and was never
                  closed, read as a live tenancy until you reached the tenant card (audit,
                  9 Dec 2026). Same rule as that card's "Term ended" chip. */}
              {tenancy?.key === 'OVERDUE_TO_CLOSE' && (
                <Tooltip size="sm" content={tenancy.note}>
                  <span>
                    <Chip size="sm" variant="flat" color="danger">Term ended {fmtDate(shownLease.leaseEnd)}</Chip>
                  </span>
                </Tooltip>
              )}
              {/* Site Tracker state, surfaced here too. It used to live ONLY on the Site
                  Tracker grid, so opening a unit gave no hint that it was blocked — the one
                  fact anyone arriving at this page most needs to know. */}
              {u.blockerStatus === 'YES' && (
                <Tooltip size="sm" content={u.blockerReason ?? 'Blocked'}>
                  <span>
                    <Chip
                      size="sm" color="danger" variant="flat"
                      startContent={<FiAlertTriangle className="w-3 h-3" />}
                    >
                      Blocked{blockerDays(u.blockerSince) !== null && ` · ${blockerDays(u.blockerSince)}d`}
                    </Chip>
                  </span>
                </Tooltip>
              )}
              {u.sitePriority && (
                <Chip
                  size="sm" variant="flat"
                  // HIGH must read as more urgent than MEDIUM — danger (red) over warning
                  // (amber) — not the other way around, which purple/secondary did.
                  color={u.sitePriority === 'HIGH' ? 'danger' : u.sitePriority === 'MEDIUM' ? 'warning' : 'primary'}
                >
                  {u.sitePriority.charAt(0) + u.sitePriority.slice(1).toLowerCase()} priority
                </Chip>
              )}
              {/* Slice 4: time-on-market shown only for AVAILABLE units */}
              {u.status === 'AVAILABLE' && u.availableSince && (
                <TimeOnMarketBar availableSince={u.availableSince} />
              )}
              {u.primeOwned && <Chip size="sm" color="success" variant="flat">Prime Owned</Chip>}
              {wonVia && hasPermission('campaign:view') && (
                <Tooltip size="sm" content={`The campaign this ${wonVia.kind} is credited to in Campaign ROI`}>
                  <span>
                    <Chip
                      size="sm" color="secondary" variant="flat"
                      startContent={<FiTarget className="w-3 h-3" />}
                      classNames={{ content: 'max-w-[14rem] truncate' }}
                    >
                      Won via {wonVia.name}
                    </Chip>
                  </span>
                </Tooltip>
              )}
            </div>
            {/* Site owners — the Site Tracker board has held this since it shipped, but
                this page never rendered it (a leftover `useAssignableUsers` import was the
                only trace anything had been planned here). Read-only: assignment stays a
                Site Tracker action, this just answers "who's on this" while looking at the
                unit itself. */}
            {(u.siteAssignees?.length ?? 0) > 0 && (
              <div className="flex items-center gap-1.5 mt-2">
                <FiUsers className="w-3.5 h-3.5 text-gray-400 shrink-0" />
                {/* Side by side, not overlapped: at 24px an overlap cut two-letter initials
                    in half ("D/"). Each face is named by its tooltip and aria-label. */}
                <div className="flex flex-wrap gap-1">
                  {u.siteAssignees.map((a: any) => (
                    <Tooltip key={a.user.id} size="sm" content={a.user.name ?? a.user.email}>
                      <span aria-label={a.user.name ?? a.user.email}>
                        <Avatar size="sm" name={a.user.name ?? a.user.email} className="w-7 h-7 text-[11px]" />
                      </span>
                    </Tooltip>
                  ))}
                </div>
              </div>
            )}
            {/* The Site Tracker's typed "Next action" — set on the board, read here too. */}
            {u.siteNextAction && (
              <p className="mt-2 flex items-start gap-1.5 text-sm text-gray-700">
                <FiClipboard className="mt-0.5 h-3.5 w-3.5 shrink-0 text-gray-500" />
                <span className="min-w-0 break-words">
                  <span className="font-medium text-gray-900">Next: </span>{u.siteNextAction}
                  {u.siteNextActionAt && <span className="ml-1.5 text-xs text-gray-500">{fmtDate(u.siteNextActionAt)}</span>}
                </span>
              </p>
            )}
          </div>
          {/* `canEditUnit` was computed and used in four other places on this page but not
              here, so Construction, Viewer, Legal and Finance — none of whom hold unit:edit —
              were offered an Edit button that the API refuses. Offering an action the server
              will reject is a bug on its own terms. */}
          {canEditUnit && (
            <Button size="sm" variant="flat" color="primary" startContent={<FiEdit2 />} onPress={openEdit} className="shrink-0 font-medium">
              Edit
            </Button>
          )}
        </div>
      </div>

      {/* Edit Modal */}
      <Modal isOpen={isOpen} onClose={onClose} scrollBehavior="inside" size="lg">
        <ModalContent>
          <ModalHeader>Edit Unit {u.unitNumber}</ModalHeader>
          <ModalBody>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <Input
                label="Unit Number"
                value={form.unitNumber ?? ''}
                onChange={set('unitNumber')}
                size="sm"
              />
              <Select
                label="Unit Type"
                size="sm"
                selectedKeys={form.unitType ? [form.unitType] : []}
                onSelectionChange={(keys) => {
                  const v = Array.from(keys)[0] as string;
                  if (v) setForm((f) => ({ ...f, unitType: v }));
                }}
              >
                {(unitTypeOpts as any[]).map((opt: any) => (
                  <SelectItem key={opt.value} textValue={opt.label}>{opt.label}</SelectItem>
                ))}
              </Select>
              {canEditCommercial && (
                <Select
                  label="Status"
                  size="sm"
                  selectedKeys={form.status ? [form.status] : []}
                  onSelectionChange={(keys) => {
                    const v = Array.from(keys)[0] as string;
                    if (v) setForm((f) => ({ ...f, status: v }));
                  }}
                >
                  {UNIT_STATUSES.map((s) => <SelectItem key={s}>{s.replace(/_/g, ' ')}</SelectItem>)}
                </Select>
              )}
              <Input
                label="Size (sqft)"
                type="number"
                value={form.sqft ?? ''}
                onChange={set('sqft')}
                size="sm"
              />
              {canEditCommercial && (
                <>
                  <Input
                    label="Asking Price ($)"
                    type="number"
                    value={form.askingPrice ?? ''}
                    onChange={set('askingPrice')}
                    size="sm"
                  />
                  <Input
                    label="Asking Rent ($/mo)"
                    type="number"
                    value={form.askingRent ?? ''}
                    onChange={set('askingRent')}
                    size="sm"
                  />
                </>
              )}
            </div>
            <div className="mt-4">
              <Textarea
                label="Notes"
                value={form.notes ?? ''}
                onChange={set('notes')}
                size="sm"
                minRows={2}
                maxRows={5}
                maxLength={2000}
              />
              <p className={`mt-1 text-right text-[11px] ${(form.notes ?? '').length > 1900 ? 'text-red-700' : 'text-gray-500'}`}>
                {(form.notes ?? '').length}/2000
              </p>
            </div>
            {canEditCommercial && (
              <div className="mt-3">
                <Switch isSelected={primeOwned} onValueChange={setPrimeOwned} size="sm">
                  Prime Owned
                </Switch>
              </div>
            )}
          </ModalBody>
          <ModalFooter>
            <Button variant="flat" onPress={onClose}>Cancel</Button>
            <Button color="primary" onPress={handleSave} isLoading={updateUnit.isPending}>Save</Button>
          </ModalFooter>
        </ModalContent>
      </Modal>

      {/* Lease Modal */}
      <Modal isOpen={leaseModalOpen} onClose={closeLeaseModal} size="2xl" scrollBehavior="inside">
        <ModalContent className={isHistorical ? 'border-2 border-amber-400' : undefined}>
          <ModalHeader>
            {isHistorical ? 'Record a Past Tenancy' : leaseIsNew ? 'Add Lease' : 'Edit Lease'}
          </ModalHeader>
          <ModalBody>
            {/* Only offered for a brand-new lease — backfillTenancy composes create(),
                it cannot turn an existing lease into a historical record. The banner
                stays visible for the whole dialog (not just at the top) so the mode is
                never ambiguous, even scrolled past the fields below. */}
            {leaseIsNew && (
              <div className="rounded-md bg-amber-50 border border-amber-200 p-3">
                <div className="flex items-center justify-between gap-3">
                  <div>
                    <p className="text-sm font-medium text-amber-900">
                      This is a past tenancy that already ended
                    </p>
                    <p className="text-xs text-amber-700 mt-0.5">
                      Historical entry — the unit's current status will not change, and
                      months default to paid in full.
                    </p>
                  </div>
                  <Switch
                    size="sm"
                    color="warning"
                    isSelected={isHistorical}
                    onValueChange={(on) => {
                      setIsHistorical(on);
                      if (!on) historical.reset();
                    }}
                  />
                </div>
              </div>
            )}

            {/* Editing a lease that already has a ledger does NOT revisit the invoices.
                Periods that have started are frozen, and generation is idempotent on
                (leaseId, periodMonth) — so months billed under the old dates stay billed
                and re-generating will not correct them. Said before the save, because
                afterwards there is nothing that tells you. */}
            {!leaseIsNew && editedLeaseLedger.length > 0 && (
              <div className="mb-3 flex items-start gap-2 rounded-md bg-amber-50 border border-amber-200 p-3 text-sm text-amber-900">
                <FiAlertTriangle className="mt-0.5 shrink-0" />
                <div>
                  <p className="font-medium">
                    {editedLeaseLedger.length} invoice(s) already exist for this lease
                    {ledgerSpan && <> — {ledgerSpan}</>}.
                  </p>
                  <p className="mt-0.5">
                    Changing the rent or the dates re-derives future months only. Months
                    already billed are not revisited, and re-generating will not correct
                    them — void or edit them individually if they are wrong.
                  </p>
                </div>
              </div>
            )}
            <LeaseFormFields
              form={leaseForm}
              setForm={setLeaseForm}
              errors={leaseErrors}
              clearError={(f) => setLeaseErrors((p) => { const n = { ...p }; delete n[f]; return n; })}
              unitOptions={u ? [{ id: u.id, unitNumber: u.unitNumber, sqft: u.sqft }] : []}
              lockUnit
              isHistorical={isHistorical}
            />

            {/* Historical-only fields, inserted inline rather than a second modal — the
                same component BackfillTenancyDialog renders, so the two entry points
                can't drift on validation, copy, or the collections grid. */}
            {isHistorical && (
              <div className="mt-4 rounded-md border border-amber-200 p-3 space-y-3">
                <TenancyBackfillFields state={historical} />
              </div>
            )}
            {leaseIsNew && !isHistorical && canUploadDocs && (
              <DealDocumentsPicker
                value={dealDocs}
                onChange={setDealDocs}
                categories={LEASE_DOC_CATEGORIES}
                defaultCategory="CONTRACT"
                isDisabled={createLease.isPending || uploadingDealDocs}
              />
            )}
          </ModalBody>
          <ModalFooter>
            <Button variant="flat" onPress={closeLeaseModal}>Cancel</Button>
            <Button
              color={isHistorical ? 'warning' : 'primary'}
              onPress={handleSaveLease}
              isLoading={createLease.isPending || updateLease.isPending || backfillTenancy.isPending || uploadingDealDocs}
              isDisabled={isHistorical && historical.endsInFuture}
            >
              {isHistorical ? 'Save Rental History' : leaseIsNew ? 'Add Lease' : 'Save Changes'}
            </Button>
          </ModalFooter>
        </ModalContent>
      </Modal>

      {/* Correcting a sale from the History timeline. SoldUnitPanel renders its own for
          the closed sale it displays; this one covers every other entry on the timeline —
          a cancelled deal, an earlier sale, one still in progress. */}
      {editSale && (
        <EditSaleDetailsModal sale={editSale} isOpen onClose={() => setEditSale(null)} />
      )}

      {/* Add Sale Modal — quick-add for a SOLD unit with no sale record yet.
          Broker attribution and further edits happen inside SoldUnitPanel once
          this exists. */}
      <Modal
        isOpen={saleModalOpen} onClose={() => setSaleModalOpen(false)}
        size="2xl" scrollBehavior="inside"
      >
        <ModalContent>
          <ModalHeader>Add Sale</ModalHeader>
          <ModalBody>
            <p className="text-xs text-gray-500 mb-1">
              This records the deal as <span className="font-medium text-gray-700">Under Contract</span>. The unit
              is marked sold when the sale moves to Closed, which needs its Deed, NOC and Possession Certificate
              attached first.
            </p>
            {/* Context, not input — the modal was opened from this unit, so asking which
                unit it is would be asking a question we already answered. */}
            <div className="rounded-lg border border-gray-200 bg-gray-50/60 px-3 py-2 grid grid-cols-3 gap-2">
              {[
                { label: 'Unit', value: u.unitNumber },
                { label: 'Building', value: u.building?.name ?? '—' },
                { label: 'Sqft', value: u.sqft ? u.sqft.toLocaleString() : '—' },
              ].map((f) => (
                <div key={f.label}>
                  <p className="text-[11px] font-semibold uppercase tracking-wide text-gray-500">{f.label}</p>
                  <p className="text-xs text-gray-800 truncate">{f.value}</p>
                </div>
              ))}
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <Input label="Seller" size="sm" value={saleForm.seller} onChange={setSale('seller')} />
              <Input label="Buyer" size="sm" isRequired value={saleForm.buyer} onChange={setSale('buyer')} />

              <Input
                label="Purchase Price ($)" size="sm" type="number" isRequired
                value={saleForm.salePrice} onChange={setSale('salePrice')}
              />
              {/* Derived, never typed: price ÷ sqft is a quotient, and a field for it is
                  only a way for the two to disagree. Matches the import, which treats PSF
                  as informational and does not store it either. */}
              <Input
                label="Price PSF ($)" size="sm" isReadOnly
                value={
                  saleForm.salePrice && u.sqft
                    ? (parseFloat(saleForm.salePrice) / u.sqft).toFixed(2)
                    : ''
                }
                description={u.sqft ? 'From price ÷ sqft' : 'This unit has no sqft recorded'}
              />

              <Input label="Deposit Amount ($)" size="sm" type="number" value={saleForm.depositAmt} onChange={setSale('depositAmt')} />
              <Input label="Deposit Date" size="sm" type="date" value={saleForm.depositDate} onChange={setSale('depositDate')} />

              <Input label="Second Payment Amount ($)" size="sm" type="number" value={saleForm.secondPaymentAmt} onChange={setSale('secondPaymentAmt')} />
              <Input label="Second Payment Date" size="sm" type="date" value={saleForm.secondPaymentDate} onChange={setSale('secondPaymentDate')} />

              <Input label="Sale Agreement / Executed Date" size="sm" type="date" value={saleForm.contractDate} onChange={setSale('contractDate')} />
              <Input label="Expected Closing Date" size="sm" type="date" value={saleForm.closingDate} onChange={setSale('closingDate')} />

              {/* A picker, not a name: the import matches broker names as text because a
                  spreadsheet has no ids, but here the real broker is one click away and a
                  typo would create no attribution at all. */}
              <Select
                label="Broker" size="sm" className="sm:col-span-2"
                selectedKeys={saleForm.brokerId ? [saleForm.brokerId] : []}
                onChange={(e) => setSaleForm((f) => ({ ...f, brokerId: e.target.value }))}
                description="Commission is computed when the sale closes."
              >
                {brokers.map((b: any) => (
                  <SelectItem key={b.id} textValue={b.name}>{b.name}</SelectItem>
                ))}
              </Select>
              <DealCampaignSelect
                className="sm:col-span-2"
                value={saleForm.campaignId}
                onChange={(campaignId) => setSaleForm((f) => ({ ...f, campaignId }))}
              />

              <Input label="Notes" size="sm" value={saleForm.notes} onChange={setSale('notes')} className="sm:col-span-2" />
            </div>

            {(saleForm.depositAmt || saleForm.secondPaymentAmt) && (
              <p className="text-[11px] text-gray-500">
                The deposit and second payment are added to this sale's payment schedule as
                due on the dates given. Mark them received there once the money is in.
              </p>
            )}
            {canUploadDocs && (
              <DealDocumentsPicker
                value={dealDocs}
                onChange={setDealDocs}
                categories={SALE_DOC_CATEGORIES}
                defaultCategory="BOOKING_AGREEMENT"
                isDisabled={createSale.isPending || uploadingDealDocs}
              />
            )}
          </ModalBody>
          <ModalFooter>
            <Button variant="flat" onPress={() => setSaleModalOpen(false)}>Cancel</Button>
            <Button color="primary" onPress={handleSaveSale} isLoading={createSale.isPending || uploadingDealDocs}>Add Sale</Button>
          </ModalFooter>
        </ModalContent>
      </Modal>
      <EndTenancyDialog
        lease={endLease}
        isOpen={!!endLease}
        onClose={() => setEndLease(null)}
        // The route param, NOT u.building.projectId — the unit payload nests the
        // project as `building.project.id` and has no `projectId` field, so the old
        // expression was always undefined and the successor dropdown never loaded.
        projectId={projectId}
      />
      <AssignTenantDialog
        lease={assignLease}
        isOpen={!!assignLease}
        onClose={() => setAssignLease(null)}
      />
      <BackfillTenancyDialog
        unitId={unitId!}
        unitNumber={u.unitNumber}
        isOpen={backfilling}
        onClose={() => setBackfilling(false)}
      />

      {(() => {
        const visible: UnitTab[] = UNIT_TABS.filter((t) => {
          if (t === 'construction') return canViewChecklist || hasPermission('task:view');
          if (t === 'leads') return hasPermission('lead:view');
          if (t === 'fitout') return hasPermission('interior:view');
          if (t === 'documents') return hasPermission('document:view');
          return true;
        });
        // Construction and PMs open on the build; everyone else on the overview.
        const fallback: UnitTab = constructionFirst && visible.includes('construction') ? 'construction' : 'overview';
        // ?tab=activity and ?tab=history are links from before the two became the Timeline.
        const rawTab = searchParams.get('tab');
        const fromUrl = (rawTab === 'activity' || rawTab === 'history' ? 'timeline' : rawTab ?? HASH_TO_TAB[location.hash.slice(1)]) as UnitTab | undefined;
        const tab: UnitTab = fromUrl && visible.includes(fromUrl) ? fromUrl : fallback;
        const TITLES: Record<UnitTab, string> = {
          overview: 'Overview', construction: 'Construction', timeline: 'Timeline',
          leads: 'Leads', fitout: 'Fit-out', documents: 'Documents',
        };
        return (
          <Tabs
            aria-label="Unit sections" color="primary" variant="underlined"
            selectedKey={tab}
            onSelectionChange={(k) => setSearchParams((sp) => { sp.set('tab', String(k)); return sp; }, { replace: true })}
            classNames={{ base: 'w-full mb-1', tabList: 'overflow-x-auto scrollbar-none flex-nowrap', panel: 'px-0 pt-4' }}
          >
            {visible.map((t) => (
              <Tab key={t} title={TITLES[t]}>
                {t === 'overview' && (
                  <>
                    {/* Key metrics */}
                    <div className="grid grid-cols-2 md:grid-cols-4 rounded-2xl border border-gray-200 bg-white overflow-hidden mb-5 sm:mb-6 divide-x divide-y md:divide-y-0 divide-gray-100">
                      <Metric label="Size" value={u.sqft ? `${u.sqft.toLocaleString()}` : '\u2014'} unit={u.sqft ? 'sqft' : undefined} />
                      {u.status === 'SOLD' ? (() => {
                        const closedSale = u.sales?.find((s: any) => s.status === 'CLOSED');
                        const sp = closedSale?.salePrice != null ? Number(closedSale.salePrice) : null;
                        const soldPsf = sp && u.sqft ? (sp / u.sqft).toFixed(2) : null;
                        // Who bought it, not price-per-SF a second time: the Sale Details card
                        // below carries the deal's figures, and the strip says the four facts
                        // anyone opening a sold unit asks first. PSF rides under the price.
                        return (
                          <>
                            <Metric label="Sale Price" value={sp != null ? fmt(sp) : null} accent="text-emerald-700" sub={soldPsf ? `$${soldPsf}/sqft` : undefined} />
                            <Metric label="Buyer" value={closedSale?.buyer || null} text />
                            <Metric label="Closed" value={closedSale?.closingDate ? fmtDate(closedSale.closingDate) : null} />
                          </>
                        );
                      })() : TENANTED_STATUSES.includes(u.status) && activeLease ? (() => {
                        // "Asking Price / Asking Rent" describe a unit still on the market \u2014 showing
                        // them here for a unit that already HAS a tenant is why this strip read as
                        // four dashes on a space earning real rent. Report what's actually true of a
                        // leased unit instead: what it's collecting, and for how much longer.
                        const rentPsfMo = activeLease.rentPerSqft != null ? Number(activeLease.rentPerSqft) : null;
                        return (
                          <>
                            <Metric
                              label="Monthly Rent"
                              value={fmt(activeLease.monthlyRent)}
                              accent="text-emerald-700"
                              sub={rentPsfMo ? `$${rentPsfMo.toFixed(2)}/sqft/mo` : undefined}
                            />
                            <Metric
                              label="Lease End"
                              value={fmtDate(activeLease.leaseEnd)}
                              accent={tenancy?.key === 'OVERDUE_TO_CLOSE' ? 'text-red-700' : undefined}
                            />
                            <Metric label="Occupied Since" value={fmtDate(activeLease.leaseStart)} />
                          </>
                        );
                      })() : (
                        <>
                          {/* Asking price and rent are what the unit is being marketed at, not facts
                              about the building, so they follow the sales/leasing permissions rather
                              than unit:view. CONSTRUCTION holds neither and was seeing both. */}
                          {canViewSales && (
                            <>
                              <Metric label="Asking Price" value={u.askingPrice ? fmt(u.askingPrice) : '\u2014'} accent="text-emerald-700" />
                              <Metric label="Price PSF" value={psf ? `$${psf}` : '\u2014'} />
                            </>
                          )}
                          {canViewLeases && (
                            <Metric label="Asking Rent" value={u.askingRent ? fmt(u.askingRent) : '\u2014'} unit={u.askingRent ? '/mo' : undefined} accent="text-emerald-700" sub={rentPsf ? `$${rentPsf}/sqft/yr` : undefined} />
                          )}
                        </>
                      )}
                    </div>

                    {/* Sold unit details — the unit's status is SOLD but nobody has recorded the
                        deal yet. Previously this rendered nothing at all, which read as "there is
                        no way to enter a sale" rather than "nothing has been entered yet". */}
                    {u.status === 'SOLD' && (() => {
                      const closedSale = u.sales?.find((s: any) => s.status === 'CLOSED');
                      if (closedSale) return <SoldUnitPanel sale={closedSale} />;
                      // u.sales comes back as [] both when nothing has actually been recorded AND when
                      // the API redacted it for a role without sales:view (units.service.ts findOne) —
                      // the two look identical here, but only one of them is true. CONSTRUCTION reading
                      // "no sale has been recorded yet" on a unit that in fact has a closed sale on file
                      // was told the wrong fact about the unit, not just denied a detail.
                      if (!canViewSales) {
                        return (
                          <div className="mb-5 sm:mb-6 rounded-2xl border border-dashed border-gray-200 bg-white p-5 flex items-center gap-2.5 text-gray-500">
                            <FiDollarSign className="w-4 h-4" />
                            <p className="text-sm">This unit is marked SOLD. Sale details are restricted for your role.</p>
                          </div>
                        );
                      }
                      return (
                        <div className="mb-5 sm:mb-6 rounded-2xl border border-dashed border-gray-200 bg-white p-5 flex items-center justify-between gap-3">
                          <div className="flex items-center gap-2.5 text-gray-500">
                            <FiDollarSign className="w-4 h-4" />
                            <p className="text-sm">This unit is marked SOLD, but no sale has been recorded yet.</p>
                          </div>
                          {canEditSale ? (
                            <AddButton className="shrink-0" onPress={openAddSale}>Add sale</AddButton>
                          ) : (
                            <span className="text-xs text-gray-500 shrink-0">Ask someone with sales access to record it.</span>
                          )}
                        </div>
                      );
                    })()}

                    {/* A deal in flight — under contract, not yet closed. SoldUnitPanel only renders for
                        a CLOSED sale, so until now the unit page showed nothing about the sale that is
                        actually running on it, and the paperwork it owes lived only in the project's
                        Sales tab. That is the "Paperwork for under contract" half: the Booking Agreement
                        arrives while the unit is in exactly this state. Skipped when SoldUnitPanel is
                        already on screen so the same block never appears twice. */}
                    {u.status !== 'SOLD' && (() => {
                      const liveSale = u.sales?.find((s: any) => s.status === 'UNDER_CONTRACT' || s.status === 'LOI_SIGNED');
                      if (!liveSale) return null;
                      return (
                        <div className="mb-5 sm:mb-6 rounded-2xl border border-gray-200 bg-white p-5">
                          <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
                            <div className="flex items-center gap-2.5">
                              <FiDollarSign className="w-4 h-4 text-gray-500" />
                              <h2 className="font-semibold text-sm text-gray-800">Sale in Progress</h2>
                            </div>
                            <Chip size="sm" color="primary" variant="flat" className="font-medium">
                              {String(liveSale.status).replace(/_/g, ' ')}
                            </Chip>
                          </div>
                          <DealStages scope="sale" id={liveSale.id} canEdit={canEditSale} />
                          <div className="mt-4 border-t border-gray-100 pt-4">
                            <SaleGateDocuments saleId={liveSale.id} />
                          </div>
                        </div>
                      );
                    })()}

                    {/* Leased with nobody in it. The same shape as the SOLD panel above, and for the
                        same reason: without it the page reads as "there is no way to enter a tenant"
                        rather than "nobody has entered one yet". Reachable however the status was
                        set — the edit form, the units grid, or a script. */}
                    {TENANTED_STATUSES.includes(u.status) && !activeLease && (
                      <div className="mb-5 sm:mb-6 rounded-2xl border border-dashed border-amber-200 bg-amber-50/40 p-5 flex items-center justify-between gap-3">
                        <div className="flex items-center gap-2.5 text-amber-800">
                          <FiAlertTriangle className="w-4 h-4 shrink-0" />
                          <p className="text-sm">
                            This unit is marked <strong>{String(u.status).replace('_', ' ').toLowerCase()}</strong>, but
                            no tenant or lease has been recorded. Rent, the rent roll and this unit's
                            history all read from the lease, so nothing is being tracked yet.
                          </p>
                        </div>
                        {canEditLease ? (
                          <AddButton
                            className="shrink-0"
                            onPress={() => openAddLease(u.status === 'LEASE_PENDING' ? 'DRAFT' : 'ACTIVE')}
                          >
                            Add tenant
                          </AddButton>
                        ) : (
                          <span className="text-xs text-amber-700 shrink-0">Ask someone with lease access to record it.</span>
                        )}
                      </div>
                    )}

                    {/* The unit and its lease contradict each other. The mirror image of the banner
                        above, and on live data the commoner of the two — 91 units are marked tenanted
                        with no lease, and 2 are marked available while a tenant holds a lease. */}
                    {statusConflict && (
                      <div className="mb-5 sm:mb-6 rounded-2xl border border-dashed border-red-200 bg-red-50/40 p-5 flex items-center justify-between gap-3">
                        <div className="flex items-center gap-2.5 text-red-800">
                          <FiAlertTriangle className="w-4 h-4 shrink-0" />
                          <p className="text-sm">
                            {statusConflict} One of the two is wrong — correct the unit status, or end
                            the tenancy if the tenant has left.
                          </p>
                        </div>
                        {/* This button's only purpose is to open the Status field — which the modal
                            gates on canEditCommercial, not canEditUnit. Construction holds canEditUnit
                            without canEditCommercial, so gating on canEditUnit offered a "fix" that
                            opened the modal with no Status field in it: a dead-end click. */}
                        {canEditCommercial && (
                          <Button size="sm" color="danger" variant="flat" className="shrink-0" onPress={openEdit}>
                            Fix unit status
                          </Button>
                        )}
                      </div>
                    )}

                    {/* Masonry via CSS columns, not grid.
                        A grid row is only as short as its TALLEST card, so the tall Tenant card left a
                        void beside every short one — first by stretching them (fixed with items-start),
                        then as ragged empty space below them. Columns let each card take its own height
                        AND let the next card flow up into the gap, so there is none.
                        The trade-off, accepted deliberately: reading order becomes column-major — the
                        whole left column, then the right — rather than left-to-right in pairs.
                        `break-inside-avoid` is what stops a card being split across the column boundary. */}
                    <div id="section-overview" className="columns-1 lg:columns-2 gap-5 sm:gap-6 mb-5 sm:mb-6 [&>*]:break-inside-avoid [&>*]:mb-5 sm:[&>*]:mb-6">
                      {/* Active Lease / Tenant Profile.
                          Shown for SOLD units too, since 2026-09-01. Hiding it did not prevent a
                          sold-and-tenanted unit — the API never blocked one, and units reached that
                          state anyway (a hand-flipped status, a tenancy that outlived the sale, a
                          backfill entered out of order). It only removed every means of looking at or
                          correcting the tenancy, while the history timeline went on warning about it
                          and pointing at controls that were not on the page. The billing rules are
                          unchanged: a lease on a SOLD unit stays out of the rent roll, invoicing,
                          cash flow and dunning. What changes is that it can now be seen and edited. */}
                      {shownLease && (
                      <Section
                        icon={<FiHome className="w-4 h-4" />}
                        title="Tenant"
                        // Rendered only when there is a tenancy to show, current or past. A unit with
                        // none is named in the "Not recorded yet" strip, with its Add lease action.
                        action={canEditLease ? (
                          activeLease ? (
                            <div className="flex items-center gap-1">
                              {/* Ending a tenancy and assigning a lease are not edits — they are the
                                  two transitions, and burying them inside the edit form is how a user
                                  ends up hand-typing a termination the server should be deriving. */}
                              <button
                                onClick={() => setAssignLease(activeLease)}
                                className="text-gray-500 hover:text-violet-600 transition-colors p-1.5 rounded"
                                title="Assign lease to a new tenant (the lease itself continues)"
                              >
                                <FiRepeat className="w-3.5 h-3.5" />
                              </button>
                              <button
                                onClick={() => setEndLease(activeLease)}
                                className="text-gray-500 hover:text-rose-700 transition-colors p-1.5 rounded"
                                title="End tenancy — records the move-out and releases the unit"
                              >
                                <FiLogOut className="w-3.5 h-3.5" />
                              </button>
                              <button
                                onClick={() => openEditLease(activeLease)}
                                className="text-gray-500 hover:text-blue-600 transition-colors p-1.5 rounded"
                                title="Edit lease"
                              >
                                <FiEdit2 className="w-3.5 h-3.5" />
                              </button>
                            </div>
                          ) : (
                            <div className="flex items-center gap-2">
                              {/* A PAST tenancy is still editable. The card shows the last tenant's
                                  rent, dates, deposit and term in full, and until now the only action
                                  beside it was "+ Add Lease" — so a wrong move-out date or a
                                  mistyped deposit on the tenancy just ended could be read and not
                                  corrected. openEditLease is not active-lease-specific; it was simply
                                  never wired up on this branch. */}
                              {shownLease && (
                                <button
                                  onClick={() => openEditLease(shownLease)}
                                  className="text-gray-500 hover:text-blue-600 transition-colors p-1.5 rounded"
                                  title="Edit the last tenancy's details"
                                  aria-label="Edit the last tenancy's details"
                                >
                                  <FiEdit2 className="w-3.5 h-3.5" />
                                </button>
                              )}
                              <AddButton
                                // Wrapped, not passed bare: openAddLease takes the lease status to seed,
                                // and a bare handler would hand it the press event.
                                onPress={() => openAddLease(u.status === 'LEASE_PENDING' ? 'DRAFT' : 'ACTIVE')}
                              >
                                Add lease
                              </AddButton>
                            </div>
                          )
                        ) : undefined}
                      >
                        {shownLease ? (
                          /* A past tenancy reads as archived through muted, desaturated colors on
                             every element — NOT blanket opacity. Opacity dims a saturated box (like
                             the emerald rent figure below) below safe text contrast, and a washed-out
                             green still reads as "active but faded" rather than clearly historical. */
                          <div className={`space-y-4 ${tenancy!.isPast ? 'border-l-2 border-gray-200 pl-3 -ml-3' : ''}`}>
                            {tenancy!.isPast && (
                              <p className="text-xs text-gray-500 -mb-1">
                                Nobody is in this unit now. Showing the last tenancy.
                              </p>
                            )}
                            {/* Tenant identity block */}
                            <div className="pb-4 border-b border-gray-100">
                            <div className="flex items-start gap-3">
                              <div className={`w-10 h-10 rounded-xl flex items-center justify-center flex-shrink-0 ${
                                tenancy!.isPast ? 'bg-gray-400' : 'bg-blue-600'
                              }`}>
                                <span className="text-white text-sm font-bold">
                                  {(shownLease.tenantBrand || shownLease.tenantName || '?').charAt(0).toUpperCase()}
                                </span>
                              </div>
                              <div className="min-w-0 flex-1">
                                <p className="font-semibold text-gray-900 text-sm leading-tight truncate">
                                  {shownLease.tenantBrand || shownLease.tenantName}
                                </p>
                                {shownLease.tenantBrand && shownLease.tenantBrand !== shownLease.tenantName && (
                                  <p className="text-xs text-gray-500 truncate">{shownLease.tenantName}</p>
                                )}
                                {shownLease.tenantLegalName && shownLease.tenantLegalName !== shownLease.tenantName && (
                                  <p className="text-[11px] text-gray-500 italic truncate">{shownLease.tenantLegalName}</p>
                                )}
                                {shownLease.tenantContact && (
                                  <p className="text-xs text-blue-600 mt-0.5 truncate">{shownLease.tenantContact}</p>
                                )}
                              </div>
                              <div className="shrink-0">
                                {/* Derived, not `status`. A lease whose term ran out last month must
                                    not wear a green "Active" chip just because nobody closed it. */}
                                <span className={`text-[11px] font-semibold uppercase px-2 py-0.5 rounded-full ${tenancy!.chip}`}>
                                  {tenancy!.label}
                                </span>
                              </div>
                            </div>
                            {/* Full width, BELOW the identity row. Sitting it beside the chip squeezed
                                a sentence into a shrink-0 column and pushed it off the card. */}
                            {tenancy!.note && (
                              <p className="text-[11px] text-gray-500 mt-2 leading-snug">{tenancy!.note}</p>
                            )}
                            </div>

                            {/* Financial highlight. Emerald means "collecting this now" elsewhere in
                                the app (the Active chip above uses the same color) — a past tenancy
                                keeps the figure legible but in neutral slate, so it never reads as a
                                live, currently-billing rent. */}
                            <div className="grid grid-cols-2 gap-3">
                              <div className={`rounded-xl px-3 py-2.5 ${tenancy!.isPast ? 'bg-gray-50' : 'bg-emerald-50'}`}>
                                <p className={`text-[11px] uppercase tracking-wide font-semibold ${
                                  tenancy!.isPast ? 'text-gray-500' : 'text-emerald-700'
                                }`}>
                                  Monthly Rent
                                </p>
                                <p className={`text-lg font-bold tabular-nums mt-0.5 ${
                                  tenancy!.isPast ? 'text-gray-700' : 'text-emerald-700'
                                }`}>
                                  {fmt(shownLease.monthlyRent)}
                                </p>
                                {shownLease.rentPerSqft && (
                                  <p className={`text-[11px] ${tenancy!.isPast ? 'text-gray-500' : 'text-emerald-700'}`}>
                                    ${Number(shownLease.rentPerSqft).toFixed(2)}/sqft/mo
                                  </p>
                                )}
                              </div>
                              {shownLease.securityDeposit && (
                                <div className="rounded-xl bg-gray-50 px-3 py-2.5">
                                  <p className="text-[11px] uppercase tracking-wide text-gray-500 font-semibold">Deposit</p>
                                  <p className="text-lg font-bold text-gray-700 tabular-nums mt-0.5">{fmt(shownLease.securityDeposit)}</p>
                                  {depositAgreed > 0 && (
                                    <p className="text-[11px] text-gray-500">
                                      {depositPending > 0
                                        ? `${fmt(depositPending)} outstanding`
                                        : depositPending < 0 ? 'Overpaid — refund due' : 'Collected in full'}
                                    </p>
                                  )}
                                </div>
                              )}
                            </div>


                            {/* Lease timeline */}
                            <dl className="text-sm divide-y divide-gray-100">
                              <Row label="Start"><span className="text-gray-700">{fmtDate(shownLease.leaseStart)}</span></Row>
                              <Row label="End">
                                <span className={`${new Date(shownLease.leaseEnd) < new Date() ? 'text-red-700' : 'text-gray-700'}`}>
                                  {fmtDate(shownLease.leaseEnd)}
                                </span>
                              </Row>
                              {shownLease.termMonths && (
                                <Row label="Term"><span className="text-gray-700">{shownLease.termMonths} months</span></Row>
                              )}
                              {shownLease.escalationPct && (
                                <Row label="Escalation">
                                  <span className="text-gray-700">{Number(shownLease.escalationPct).toFixed(1)}% every {shownLease.escalationFreq || 12} mo</span>
                                </Row>
                              )}
                              {shownLease.rentDueDay && (
                                <Row label="Rent due"><span className="text-gray-700">Day {shownLease.rentDueDay}</span></Row>
                              )}
                              {/* Abatement sits inside the term — leaseEnd is unchanged. */}
                              <Row label="Free rent">
                                {Number(shownLease.freeRentMonths) > 0 ? (
                                  <span className="text-emerald-700 font-medium">
                                    {shownLease.freeRentMonths} mo
                                    {shownLease.freeRentStartDate ? ` from ${fmtDate(shownLease.freeRentStartDate)}` : ''}
                                  </span>
                                ) : (
                                  <span className="text-gray-500">None</span>
                                )}
                              </Row>
                              {/* TI flows Prime -> tenant, the opposite direction to the deposit, so it
                                  is never summed with it. Sourced from the lease obligation ledger. */}
                              <Row label="TI allowance">
                                {tiAgreed > 0 ? (
                                  <span className="text-gray-700">
                                    {fmt(tiAgreed)}
                                    <span className="text-gray-500">
                                      {tiPending > 0 ? ` · ${fmt(tiPending)} left to fund` : ' · fully funded'}
                                    </span>
                                  </span>
                                ) : (
                                  <span className="text-gray-500">None</span>
                                )}
                              </Row>
                            </dl>
                          </div>
                        ) : null}

                        {/* Said once, at the bottom, rather than as a banner over the card: on a sold
                            unit this is a standing condition of the record, not a problem to act on.
                            It is here so nobody reads a rent figure above and expects an invoice. */}
                        {u.status === 'SOLD' && (
                          <p className="mt-4 pt-3 border-t border-gray-100 text-[11px] text-gray-500 leading-snug">
                            This unit is sold. A tenancy recorded here is kept for the record — it stays out
                            of the rent roll, invoicing, cash flow and reminders, whatever its status says.
                          </p>
                        )}
                      </Section>
                      )}




                      {/* Financing — loans and budget scoped to this unit, combined into one card so
                          the two money sections stay together regardless of where the masonry's
                          column break falls (previously two separate cards could land in different
                          columns purely as a function of how tall the Tenant card rendered). */}
                      {(() => {
                        const budgetTotal = Number((budgetSummary as any)?.budgetTotal ?? 0);
                        const committedTotal = Number((budgetSummary as any)?.committedTotal ?? 0);
                        const actualTotal = Number((budgetSummary as any)?.actualTotal ?? 0);
                        const variance = Number((budgetSummary as any)?.variance ?? 0);
                        const hasBudget = canViewBudget && (budgetTotal !== 0 || committedTotal !== 0 || actualTotal !== 0);
                        // A loan being added from the "Not recorded yet" strip opens this card
                        // with the new-loan form, before the unit has any loan.
                        const hasLoans = u.loans?.length > 0 || addingUnitLoan;
                        // Nothing to show is said once, in the "Not recorded yet" strip below.
                        if (!hasLoans && !hasBudget) return null;
                        return (
                          <Section
                            icon={<FiDollarSign className="w-4 h-4" />}
                            title="Financing" subtitle="Loans, draws & budget"
                          >
                            {hasLoans && (
                              <div className={`space-y-4 ${hasBudget ? 'mb-4 pb-4 border-b border-gray-100' : ''}`}>
                                <UnitFinancingPanel
                                  unitId={unitId!}
                                  unitNumber={u.unitNumber}
                                  buildingId={u.building?.id}
                                  projectId={u.building?.project?.id}
                                  projectName={u.building?.project?.name}
                                  loans={u.loans ?? []}
                                  startWithAddLoan={addingUnitLoan}
                                  onAddLoanClosed={() => setAddingUnitLoan(false)}
                                />
                              </div>
                            )}
                            {hasBudget && (
                              <dl className="text-sm divide-y divide-gray-100">
                                <Row label="Budget"><span className="text-gray-700 tabular-nums">{fmt(budgetTotal)}</span></Row>
                                <Row label="Committed"><span className="text-gray-700 tabular-nums">{fmt(committedTotal)}</span></Row>
                                <Row label="Actual"><span className="text-gray-700 tabular-nums">{fmt(actualTotal)}</span></Row>
                                <Row label="Remaining">
                                  <span className={`tabular-nums font-medium ${variance >= 0 ? 'text-emerald-700' : 'text-red-700'}`}>
                                    {fmt(variance)}
                                  </span>
                                </Row>
                              </dl>
                            )}
                            {hasBudget && unitBudgetLines.length > 0 && (
                              <div className="mt-3">
                                <p className="mb-1.5 text-[11px] font-semibold uppercase tracking-wide text-gray-500">
                                  Budget lines
                                </p>
                                <dl className="text-sm divide-y divide-gray-100 rounded-xl border border-gray-100 px-3">
                                  {unitBudgetLines.map((b: any) => (
                                    <Row key={b.id} label={b.description || b.category?.replace(/_/g, ' ') || 'Line'}>
                                      <span className="tabular-nums text-gray-700">
                                        {fmt(b.revisedAmt ?? b.budgetAmt)}
                                      </span>
                                    </Row>
                                  ))}
                                </dl>
                              </div>
                            )}
                          </Section>
                        );
                      })()}
                      {/* Notes — rendered with content or while being written; an empty one is offered
                          from the "Not recorded yet" strip instead of as an empty card. */}
                      {(u.notes || editingNotes) && (
                        <div id="section-notes" className="mb-5 sm:mb-6">
                          <Section
                            icon={<FiAlignLeft className="w-4 h-4" />}
                            title="Notes"
                            action={canEditUnit && !editingNotes ? (
                              <button
                                onClick={() => { setNotesDraft(u.notes ?? ''); setEditingNotes(true); }}
                                className="text-gray-500 hover:text-blue-600 transition-colors p-1.5 rounded"
                                title="Edit notes"
                              >
                                <FiEdit2 className="w-3.5 h-3.5" />
                              </button>
                            ) : undefined}
                          >
                            {editingNotes ? (
                              <div className="space-y-2">
                                <Textarea
                                  autoFocus
                                  size="sm"
                                  minRows={3}
                                  maxLength={2000}
                                  value={notesDraft}
                                  onValueChange={setNotesDraft}
                                  placeholder="Add notes about this unit…"
                                />
                                <p className={`text-right text-[11px] ${notesDraft.length > 1900 ? 'text-red-700' : 'text-gray-500'}`}>
                                  {notesDraft.length}/2000
                                </p>
                                <div className="flex gap-2">
                                  <Button size="sm" color="primary" startContent={<FiCheck />} onPress={saveNotes} isLoading={updateUnit.isPending}>
                                    Save
                                  </Button>
                                  <Button size="sm" variant="flat" startContent={<FiX />} onPress={() => setEditingNotes(false)}>
                                    Cancel
                                  </Button>
                                </div>
                              </div>
                            ) : (
                              <p className="text-sm text-gray-700 whitespace-pre-wrap leading-relaxed">
                                {u.notes || <span className="text-gray-500 italic">No notes yet{canEditUnit ? ' — click edit to add' : ''}</span>}
                              </p>
                            )}
                          </Section>
                        </div>
                      )}

                    </div>

                    {notRecorded.length > 0 && (
                      <div className="mb-5 sm:mb-6 flex flex-wrap items-center gap-x-5 gap-y-2 rounded-2xl border border-dashed border-gray-200 bg-white px-5 py-3.5">
                        <span className="text-xs font-medium text-gray-500">Not recorded yet</span>
                        {notRecorded.map((n) => (
                          <span key={n.label} className="inline-flex items-center gap-2 text-sm text-gray-700">
                            {n.label}
                            {n.onAdd && (
                              <AddButton onPress={n.onAdd}>{n.addLabel}</AddButton>
                            )}
                          </span>
                        ))}
                      </div>
                    )}
                  </>
                )}
                {t === 'construction' && (
                  <>
                    {canViewChecklist && <div className="mb-5 sm:mb-6">{checklistSection}</div>}
                    <div className="mb-5 sm:mb-6">
                      {/* Construction — the site work covering this unit. Sits beside the tenant and
                          rent history on purpose: "is anything happening to this unit" and "who is in
                          it" are the two questions this page exists to answer, and until now the first
                          one lived in Monday. */}
                      <Section
                        icon={<FiLayers className="w-4 h-4" />}
                        title="Work items"
                        subtitle="Tasks outside the checklist, with day-by-day updates"
                        count={constructionItems.length}
                        empty={constructionItems.length ? null : 'None'}
                      >
                        <UnitConstructionPanel unitId={unitId!} canEdit={hasPermission('task:edit')} />
                      </Section>

                    </div>
                  </>
                )}
                {t === 'timeline' && (
                  <>
                    {timelineSection}
                    {/* History — full lease + sale timeline, survives the unit changing status
                        (e.g. a past tenant stays visible after the unit is later sold) — with each
                        lease's rent and deposits inside the same card. */}
                    <div id="section-history" className="mb-5 sm:mb-6">
                      <UnitHistoryCard
                        unitId={unitId}
                        leases={u.leases || []}
                        buildingId={u.building?.id}
                        // Gated on lease:view like BuildingDetailPage does: every endpoint behind the
                        // rent block (obligation summary, rent periods, rent invoices) requires it,
                        // and this route is not permission-guarded in App.tsx.
                        canViewLeases={canViewLeases}
                        canEditLease={canEditLease}
                        canCollect={canCollectRent}
                        onBackfill={canViewLeases && hasPermission('unit:history:backfill') ? () => setBackfilling(true) : undefined}
                        // Resolved from the unit's own arrays, so the form opens on the full record
                        // rather than the timeline's flattened copy of it.
                        onEditLease={canEditLease ? (leaseId: string) => {
                          const lease = (u.leases ?? []).find((l: any) => l.id === leaseId);
                          if (lease) openEditLease(lease);
                        } : undefined}
                        onEditSale={canEditSale ? (saleId: string) => {
                          const sale = (u.sales ?? []).find((sl: any) => sl.id === saleId);
                          if (sale) setEditSale(sale);
                        } : undefined}
                        onLeaseDeleted={refreshUnit}
                      />
                    </div>

                  </>
                )}
                {t === 'leads' && (
                  <>
                    {/* Leads & Activity — both panels hit /leads endpoints (lead:view) */}
                    <PermissionGate permission="lead:view">
                      <div id="section-leads" className="mb-5 sm:mb-6">
                        <UnitLeadsPanel unitId={unitId!} projectId={projectId!} />
                      </div>

                      {/* Waitlist — demand signal */}
                      <UnitWaitlistPanel unitId={unitId!} />
                    </PermissionGate>

                  </>
                )}
                {t === 'fitout' && (
                  <>
                    {/* Interior / Fit-Out */}
                    <PermissionGate permission="interior:view">
                      <div id="section-interior" className="mb-5 sm:mb-6">
                        <InteriorPanel
                          unitId={unitId!}
                          unitNumber={(unit as any)?.unitNumber}
                          unitSqft={(unit as any)?.sqft != null ? Number((unit as any).sqft) : undefined}
                        />
                      </div>
                    </PermissionGate>

                  </>
                )}
                {t === 'documents' && (
                  <>
                    {/* Documents scoped to this unit. UnitDocumentsPanel already self-gates on
                        document:view via useDocuments, so this wrapper isn't a real leak — it's here
                        for consistency with the Leads/Interior sections above, which both wrap. */}
                    <PermissionGate permission="document:view">
                      <div id="section-documents" className="mb-5 sm:mb-6">
                        <UnitDocumentsPanel unitId={unitId!} />
                      </div>
                    </PermissionGate>

                  </>
                )}
              </Tab>
            ))}
          </Tabs>
        );
      })()}

    </div>
  );
}

const LEAD_STATUS_COLORS: Record<string, 'default' | 'primary' | 'secondary' | 'success' | 'warning' | 'danger'> = {
  NEW: 'default',
  CONTACTED: 'primary',
  POTENTIAL: 'primary',
  QUALIFIED: 'secondary',
  SITE_VISIT: 'secondary',
  PROPOSAL_SENT: 'warning',
  NEGOTIATING: 'warning',
  CONVERTED: 'success',
  LOST: 'danger',
  DEAD: 'danger',
};

const ACTIVITY_TYPE_LABELS: Record<string, string> = {
  CALL: 'Call',
  EMAIL: 'Email',
  MEETING: 'Meeting',
  SITE_VISIT: 'Site visit',
  FOLLOW_UP: 'Follow-up',
  NOTE: 'Note',
  STATUS_CHANGE: 'Status change',
};

const DOC_CATEGORY_COLORS: Record<string, { bg: string; text: string }> = {
  BROCHURE:               { bg: 'bg-blue-50',     text: 'text-blue-700' },
  LOI:                    { bg: 'bg-indigo-50',   text: 'text-indigo-700' },
  BOOKING_AGREEMENT:      { bg: 'bg-violet-50',   text: 'text-violet-700' },
  DEED:                   { bg: 'bg-amber-50',    text: 'text-amber-700' },
  RECEIPT:                { bg: 'bg-emerald-50',  text: 'text-emerald-700' },
  NOC:                    { bg: 'bg-rose-50',     text: 'text-rose-700' },
  POSSESSION_CERTIFICATE: { bg: 'bg-cyan-50',     text: 'text-cyan-700' },
  LEASE_DOCS:             { bg: 'bg-sky-50',      text: 'text-sky-700' },
  LOAN_DOCS:              { bg: 'bg-gray-100',    text: 'text-gray-700' },
  FINANCIAL:              { bg: 'bg-emerald-50',  text: 'text-emerald-700' },
  ARCHITECTURAL:          { bg: 'bg-purple-50',   text: 'text-purple-700' },
  CONSTRUCTION_DOCS:      { bg: 'bg-orange-50',   text: 'text-orange-700' },
  PERMITS:                { bg: 'bg-yellow-50',   text: 'text-yellow-700' },
  INSURANCE:              { bg: 'bg-teal-50',     text: 'text-teal-700' },
  OTHER:                  { bg: 'bg-gray-100',    text: 'text-gray-700' },
  GENERAL:                { bg: 'bg-gray-50',     text: 'text-gray-600' },
};

// Categories relevant at the unit level (excludes project-wide types like PERMIT, DRAWING, CONTRACT).
/**
 * Every value here must be a real `DocCategory` (see schema.prisma) — the upload DTO
 * validates with @IsEnum and 400s anything else.
 *
 * LEASE_DOCS and OTHER used to be on this list and are not in the enum, so picking either
 * failed the upload outright with "category must be one of the following values…". They
 * are replaced by the enum members that carry the same meaning: a lease is a CONTRACT (or
 * LEGAL), and OTHER is what GENERAL already is.
 */
const UNIT_DOC_CATEGORIES = [
  'LOI', 'BOOKING_AGREEMENT', 'DEED', 'RECEIPT',
  'NOC', 'POSSESSION_CERTIFICATE', 'CONTRACT', 'LEGAL',
  'BROCHURE', 'FINANCIAL', 'PHOTO', 'GENERAL',
] as const;

type PreviewDoc = { url: string; name: string; kind: 'image' | 'pdf' | 'other' };

function docPreviewKind(url: string): PreviewDoc['kind'] {
  const ext = url.split('?')[0].split('.').pop()?.toLowerCase() ?? '';
  if (['jpg', 'jpeg', 'png', 'gif', 'webp'].includes(ext)) return 'image';
  if (ext === 'pdf') return 'pdf';
  return 'other';
}

function UnitDocumentsPanel({ unitId }: { unitId: string }) {
  const { data, isLoading } = useDocuments({ unitId });
  const docs: any[] = Array.isArray(data) ? data : [];
  const upload = useUploadDocument();
  const deleteDoc = useDeleteDocument();
  const renameDoc = useRenameDocument();
  const replaceDoc = useReplaceDocument();
  const { hasPermission } = useAuthStore();
  const canUpload = hasPermission('document:upload');
  // Separate from upload: DELETE /documents/:id enforces 'document:delete'.
  const canDelete = hasPermission('document:delete');
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [category, setCategory] = useState('GENERAL');
  const [displayName, setDisplayName] = useState('');
  const [showUploadForm, setShowUploadForm] = useState(false);
  const [pendingFile, setPendingFile] = useState<File | null>(null);
  const [preview, setPreview] = useState<PreviewDoc | null>(null);
  const [historyDoc, setHistoryDoc] = useState<{ id: string; name: string } | null>(null);
  // edit state
  const editFileRef = useRef<HTMLInputElement>(null);
  const [editId, setEditId] = useState<string | null>(null);
  const [editName, setEditName] = useState('');
  const [editFile, setEditFile] = useState<File | null>(null);
  const [editErr, setEditErr] = useState<string | null>(null);

  const openEdit = (d: any) => {
    setEditId(d.id);
    setEditName(d.fileName || d.name || '');
    setEditFile(null);
    setEditErr(null);
  };
  const cancelEdit = () => { setEditId(null); setEditFile(null); setEditErr(null); };

  const handleSaveEdit = async () => {
    if (!editName.trim()) { setEditErr('Name is required'); return; }
    setEditErr(null);
    try {
      if (editFile) {
        await replaceDoc.mutateAsync({ id: editId!, file: editFile, fileName: editName.trim() });
        addToast({ title: 'Document replaced', color: 'success' });
      } else {
        await renameDoc.mutateAsync({ id: editId!, fileName: editName.trim() });
        addToast({ title: 'Document renamed', color: 'success' });
      }
      cancelEdit();
    } catch (e) {
      setEditErr(errMsg(e, 'Failed to save'));
    }
  };

  const onFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const f = e.target.files?.[0];
    if (!f) return;
    setPendingFile(f);
    setDisplayName(f.name.replace(/\.[^.]+$/, ''));
    setShowUploadForm(true);
    // Reset so same file can be re-selected after cancel
    e.target.value = '';
  };

  const handleUpload = async () => {
    if (!pendingFile) return;
    const fd = new FormData();
    fd.append('file', pendingFile);
    fd.append('unitId', unitId);
    fd.append('category', category);
    if (displayName.trim()) fd.append('displayName', displayName.trim());
    try {
      await upload.mutateAsync(fd);
      addToast({ title: 'Document uploaded', color: 'success' });
      setPendingFile(null);
      setDisplayName('');
      setCategory('GENERAL');
      setShowUploadForm(false);
    } catch (e) {
      addToast({ title: errMsg(e, 'Upload failed'), color: 'danger' });
    }
  };

  const handleDelete = async (id: string, name: string) => {
    if (!confirm(`Delete "${name}"?`)) return;
    try {
      await deleteDoc.mutateAsync(id);
      addToast({ title: 'Document deleted', color: 'success' });
    } catch (e) {
      addToast({ title: errMsg(e, 'Delete failed'), color: 'danger' });
    }
  };

  // "Nothing has been filed against this unit" is said once, in the header, where a sold
  // unit with no Deed on it is visible at a glance. It used to be said twice — a warning
  // chip AND a centred "No documents yet" underneath. Held back while the list is still
  // loading so it never claims "none" about an answer that has not arrived.
  const empty = !isLoading && docs.length === 0 && !showUploadForm;

  return (
    <>
    {/* Outside the Section: an empty one collapses to its header and renders no body, and
        the Upload button still has to reach this input. */}
    {canUpload && (
      <input
        ref={fileInputRef}
        type="file"
        className="hidden"
        accept=".pdf,.doc,.docx,.xls,.xlsx,.png,.jpg,.jpeg,.gif,.webp"
        onChange={onFileChange}
      />
    )}
    <Section
      icon={<FiFileText className="w-4 h-4" />}
      title="Documents"
      count={docs.length || undefined}
      empty={empty ? 'None yet' : null}
      action={canUpload ? (
        <AddButton onPress={() => fileInputRef.current?.click()} isLoading={upload.isPending}>
          Upload
        </AddButton>
      ) : undefined}
    >

      {/* Upload form — shown after file is picked */}
      {showUploadForm && pendingFile && (
        <div className="mb-4 p-3 rounded-xl border border-violet-100 bg-violet-50 space-y-2">
          <p className="text-xs font-medium text-violet-700 truncate">
            <FiFileText className="inline w-3 h-3 mr-1" />{pendingFile.name}
            <span className="text-violet-400 ml-1">({Math.round(pendingFile.size / 1024)} KB)</span>
          </p>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
            <Input
              size="sm" label="Display name" value={displayName}
              onChange={(e) => setDisplayName(e.target.value)}
              placeholder={pendingFile.name}
            />
            <Select
              size="sm" label="Category"
              selectedKeys={[category]}
              onSelectionChange={(k) => { const v = Array.from(k)[0] as string; if (v) setCategory(v); }}
            >
              {UNIT_DOC_CATEGORIES.map((c) => (
                <SelectItem key={c} textValue={c.replace(/_/g, ' ')}>{c.replace(/_/g, ' ')}</SelectItem>
              ))}
            </Select>
          </div>
          <div className="flex gap-2 pt-1">
            <Button size="sm" color="primary" startContent={<FiUpload />} onPress={handleUpload} isLoading={upload.isPending}>
              Upload
            </Button>
            <Button size="sm" variant="flat" onPress={() => { setPendingFile(null); setShowUploadForm(false); }}>
              Cancel
            </Button>
          </div>
        </div>
      )}

      {isLoading && <div className="text-sm text-gray-500 py-4 text-center">Loading…</div>}

      {/* Document preview modal */}
      {preview && (
        <Modal isOpen onClose={() => setPreview(null)} size="3xl" scrollBehavior="inside">
          <ModalContent>
            <ModalHeader className="flex items-center justify-between gap-2 pr-10">
              <span className="text-sm font-semibold truncate">{preview.name}</span>
              <a
                href={preview.url} target="_blank" rel="noreferrer"
                className="inline-flex items-center gap-1.5 text-xs text-blue-600 hover:text-blue-700 font-medium bg-blue-50 hover:bg-blue-100 px-2.5 py-1.5 rounded-lg transition-colors shrink-0"
              >
                <FiExternalLink className="w-3.5 h-3.5" /> Open in new tab
              </a>
            </ModalHeader>
            <ModalBody className="pb-6">
              {preview.kind === 'image' ? (
                <img
                  src={preview.url} alt={preview.name}
                  className="w-full rounded-lg object-contain max-h-[70vh]"
                />
              ) : (
                <iframe
                  src={preview.url} title={preview.name}
                  className="w-full rounded-lg border border-gray-100"
                  style={{ height: '70vh' }}
                />
              )}
            </ModalBody>
          </ModalContent>
        </Modal>
      )}

      {historyDoc && <DocumentHistoryModal doc={historyDoc} onClose={() => setHistoryDoc(null)} />}

      {/* hidden file input for replace */}
      <input ref={editFileRef} type="file" className="hidden" onChange={(e) => {
        const f = e.target.files?.[0];
        if (f) setEditFile(f);
        e.target.value = '';
      }} />

      {!isLoading && docs.length > 0 && (
        <div className="space-y-0.5">
          {docs.map((d: any) => {
            const cat = d.category || 'OTHER';
            const color = DOC_CATEGORY_COLORS[cat] ?? DOC_CATEGORY_COLORS.OTHER;
            const sizeKb = d.fileSize ? Math.round(d.fileSize / 1024) : null;
            const isEditing = editId === d.id;

            if (isEditing) {
              const saving = renameDoc.isPending || replaceDoc.isPending;
              return (
                <div key={d.id} className="rounded-lg border border-blue-100 bg-blue-50/40 p-3 space-y-2.5">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-semibold text-blue-700 uppercase tracking-wide">Edit document</span>
                    <div className="flex gap-1">
                      <Button size="sm" isIconOnly variant="light" onPress={cancelEdit} aria-label="Cancel"><FiX className="w-3.5 h-3.5 text-gray-400" /></Button>
                      <Button size="sm" isIconOnly color="primary" onPress={handleSaveEdit} isLoading={saving} aria-label="Save"><FiCheck className="w-3.5 h-3.5" /></Button>
                    </div>
                  </div>
                  {editErr && <p className="text-xs text-red-700">{editErr}</p>}
                  <Input
                    size="sm" label="File name" value={editName}
                    onChange={(e) => { setEditName(e.target.value); setEditErr(null); }}
                    isInvalid={!!editErr}
                  />
                  <div className="flex items-center gap-2">
                    <Button
                      size="sm" variant="flat" color="default"
                      onPress={() => editFileRef.current?.click()}
                      startContent={<FiUpload className="w-3.5 h-3.5" />}
                    >
                      {editFile ? 'Change file' : 'Replace file'}
                    </Button>
                    {editFile
                      ? <span className="text-xs text-gray-600 truncate max-w-[160px]">{editFile.name}</span>
                      : <span className="text-xs text-gray-500">Current: {d.fileName}</span>
                    }
                  </div>
                  <div className="flex justify-end gap-2 pt-1">
                    <Button size="sm" variant="light" onPress={cancelEdit}>Cancel</Button>
                    <Button size="sm" color="primary" onPress={handleSaveEdit} isLoading={saving}>
                      {editFile ? 'Replace & save' : 'Save name'}
                    </Button>
                  </div>
                </div>
              );
            }

            return (
              <div key={d.id} className="flex flex-wrap items-center gap-x-3 gap-y-1.5 py-2.5 border-b border-gray-50 last:border-b-0 group">
                <div className="w-8 h-8 rounded-lg bg-violet-50 flex items-center justify-center shrink-0">
                  <FiFileText className="text-violet-500 w-3.5 h-3.5" />
                </div>
                <div className="min-w-0 flex-1 basis-40">
                  <div className="flex items-center gap-2 flex-wrap">
                    <p className="text-sm font-medium text-gray-800 truncate">{d.fileName || d.name}</p>
                    <span className={`inline-flex items-center px-1.5 py-0.5 rounded-md text-[11px] font-medium ${color.bg} ${color.text}`}>
                      {String(cat).replace(/_/g, ' ')}
                    </span>
                    {d.versionNumber > 1 && (
                      // GET /documents/:id/versions has existed since the archive was
                      // added — this button was the missing other half, the only way to
                      // actually reach what it had been archiving.
                      <button
                        onClick={() => setHistoryDoc({ id: d.id, name: d.fileName || d.name })}
                        className="text-[11px] text-gray-500 bg-gray-100 hover:bg-gray-200 px-1.5 py-0.5 rounded transition-colors"
                        title="View version history"
                      >
                        v{d.versionNumber}
                      </button>
                    )}
                  </div>
                  <p className="text-xs text-gray-500 mt-0.5">
                    {d.uploadedBy?.name && <>by {d.uploadedBy.name} · </>}
                    {fmtDate(d.createdAt)}
                    {sizeKb && <> · {sizeKb < 1024 ? `${sizeKb} KB` : `${(sizeKb / 1024).toFixed(1)} MB`}</>}
                  </p>
                </div>
                {/* On a phone the actions wrap onto their own line instead of squeezing the name to
                    "Scre…" — they are always visible there (no hover), so they take real room. */}
                <div className="ml-auto flex items-center gap-1 shrink-0">
                  {d.fileUrl && (() => {
                    const kind = docPreviewKind(d.fileUrl);
                    return kind !== 'other' ? (
                      <button
                        onClick={() => setPreview({ url: d.fileUrl, name: d.fileName || d.name, kind })}
                        className="inline-flex items-center gap-1.5 text-xs text-violet-600 hover:text-violet-700 font-medium bg-violet-50 hover:bg-violet-100 px-2.5 py-1.5 rounded-lg transition-colors"
                        aria-label={`Preview ${d.fileName || d.name}`}
                      >
                        <FiEye className="w-3.5 h-3.5" />
                        View
                      </button>
                    ) : null;
                  })()}
                  {d.fileUrl && (
                    <a
                      href={d.fileUrl}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex items-center gap-1.5 text-xs text-blue-600 hover:text-blue-700 font-medium bg-blue-50 hover:bg-blue-100 px-2.5 py-1.5 rounded-lg transition-colors"
                      aria-label={`Open ${d.fileName || d.name}`}
                    >
                      <FiExternalLink className="w-3.5 h-3.5" />
                      Open
                    </a>
                  )}
                  {canUpload && (
                    <>
                      <button
                        onClick={() => openEdit(d)}
                        className="p-1.5 text-gray-500 hover:text-blue-600 transition-colors rounded can-hover:opacity-0 group-hover:opacity-100 group-focus-within:opacity-100"
                        aria-label={`Edit ${d.fileName || d.name}`}
                        title="Edit"
                      >
                        <FiEdit2 className="w-3.5 h-3.5" />
                      </button>
                      {canDelete && (
                      <button
                        onClick={() => handleDelete(d.id, d.fileName || d.name)}
                        className="p-1.5 text-gray-500 hover:text-red-700 transition-colors rounded can-hover:opacity-0 group-hover:opacity-100 group-focus-within:opacity-100"
                        aria-label={`Delete ${d.fileName || d.name}`}
                        title="Delete"
                      >
                        <FiTrash2 className="w-3.5 h-3.5" />
                      </button>
                      )}
                    </>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </Section>
    </>
  );
}

function DocumentHistoryModal({ doc, onClose }: { doc: { id: string; name: string }; onClose: () => void }) {
  const { data, isLoading } = useDocumentVersions(doc.id, true);
  const versions: any[] = Array.isArray(data) ? data : [];

  return (
    <Modal isOpen onClose={onClose} size="lg" scrollBehavior="inside">
      <ModalContent>
        <ModalHeader className="flex flex-col gap-0.5">
          <span className="text-sm font-semibold">Version history</span>
          <span className="text-[11px] font-normal text-gray-500 truncate">{doc.name}</span>
        </ModalHeader>
        <ModalBody className="pb-6">
          {isLoading && <div className="text-sm text-gray-500 py-4 text-center">Loading…</div>}
          {!isLoading && versions.length === 0 && (
            <p className="text-sm text-gray-500 py-4 text-center">No prior versions on file.</p>
          )}
          {!isLoading && versions.length > 0 && (
            <ol className="space-y-2">
              {versions.map((v: any) => (
                <li key={v.id} className="flex items-center gap-3 rounded-lg border border-gray-100 p-3">
                  <div className="w-8 h-8 rounded-lg bg-gray-100 flex items-center justify-center shrink-0">
                    <FiClock className="text-gray-500 w-3.5 h-3.5" />
                  </div>
                  <div className="flex-1 min-w-0">
                    <p className="text-sm font-medium text-gray-800 truncate">
                      v{v.versionNumber} · {v.fileName}
                    </p>
                    <p className="text-xs text-gray-500 mt-0.5">
                      {v.uploadedBy?.name && <>by {v.uploadedBy.name} · </>}
                      {fmtDate(v.createdAt)}
                    </p>
                  </div>
                  {v.available && v.fileUrl ? (
                    <a
                      href={v.fileUrl} target="_blank" rel="noreferrer"
                      className="inline-flex items-center gap-1.5 text-xs text-blue-600 hover:text-blue-700 font-medium bg-blue-50 hover:bg-blue-100 px-2.5 py-1.5 rounded-lg transition-colors shrink-0"
                    >
                      <FiExternalLink className="w-3.5 h-3.5" /> Open
                    </a>
                  ) : (
                    <span className="text-[11px] text-gray-500 shrink-0">No longer available</span>
                  )}
                </li>
              ))}
            </ol>
          )}
        </ModalBody>
      </ModalContent>
    </Modal>
  );
}

// Per-unit waitlist: leads that expressed interest in this unit (via LeadUnitInterest),
// oldest first. A demand signal independent of the single primary-unit link.
function UnitWaitlistPanel({ unitId }: { unitId: string }) {
  const { data, isLoading } = useUnitWaitlist(unitId);
  const rows: any[] = Array.isArray(data) ? data : [];
  if (!isLoading && rows.length === 0) return null;
  return (
    <div className="mb-5 sm:mb-6">
      <Section
        icon={<FiUsers className="w-4 h-4" />}
        title="Waitlist"
        count={rows.length || undefined}
      >
        <div className="space-y-1">
          {rows.map((r) => (
            <div key={r.interestId} className="flex items-center justify-between py-2 border-b border-gray-50 last:border-0">
              <div className="flex items-center gap-2.5 min-w-0">
                <span className="text-[11px] font-medium text-gray-500 w-5 tabular-nums text-center">#{r.position}</span>
                <Avatar size="sm" name={r.lead?.name || 'Lead'} className="w-6 h-6 text-[11px] shrink-0" />
                <span className="text-sm font-medium text-gray-800 truncate">{r.lead?.name || 'Unnamed lead'}</span>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                {r.lead?.budget != null && (
                  <span className="text-xs text-gray-500 tabular-nums">${Number(r.lead.budget).toLocaleString()}</span>
                )}
                <Chip size="sm" color={LEAD_STATUS_COLORS[r.lead?.status] || 'default'} variant="flat" className="text-[11px]">
                  {(r.lead?.status || '').replace('_', ' ')}
                </Chip>
              </div>
            </div>
          ))}
        </div>
      </Section>
    </div>
  );
}


function UnitLeadsPanel({ unitId, projectId }: { unitId: string; projectId: string }) {
  const { data: leads, isLoading } = useLeads({ unitId });
  const leadsArr: any[] = Array.isArray(leads) ? leads : [];
  const [tab, setTab] = useState<'leads' | 'activity'>('leads');
  const [addLeadOpen, setAddLeadOpen] = useState(false);
  const EMPTY_LEAD = { name: '', email: '', phone: '', source: 'WEBSITE', sourceOther: '', status: 'NEW', budget: '' };
  const [leadForm, setLeadForm] = useState<Record<string, string> & typeof EMPTY_LEAD>(EMPTY_LEAD);
  const createLead = useCreateLead();
  const { hasPermission } = useAuthStore();
  const canAddLead = hasPermission('lead:create');

  const setLF = (field: string) => (e: React.ChangeEvent<HTMLInputElement>) =>
    setLeadForm((f) => ({ ...f, [field]: e.target.value }));

  const submitLead = async () => {
    if (!leadForm.name.trim()) return addToast({ title: 'Name is required', color: 'warning' });
    const sourceIssue = sourceProblem(leadForm);
    if (sourceIssue) return addToast({ title: sourceIssue, color: 'warning' });
    try {
      await createLead.mutateAsync({
        projectId,
        unitId,
        name: leadForm.name.trim(),
        email: leadForm.email || undefined,
        phone: leadForm.phone || undefined,
        ...sourcePayload(leadForm, false),
        status: leadForm.status || 'NEW',
        budget: leadForm.budget ? parseFloat(leadForm.budget) : undefined,
      });
      addToast({ title: 'Lead added', color: 'success' });
      setLeadForm(EMPTY_LEAD);
      setAddLeadOpen(false);
    } catch (e) {
      addToast({ title: errMsg(e, 'Failed to add lead'), color: 'danger' });
    }
  };

  const activity = leadsArr
    .flatMap((l) =>
      (l.activities || []).map((a: any) => ({ ...a, leadName: l.name || 'Unnamed', leadStatus: l.status })),
    )
    .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());

  const tabToggle = (
    <div className="flex flex-wrap items-center justify-end gap-2">
      {canAddLead && <AddButton onPress={() => setAddLeadOpen(true)}>Add lead</AddButton>}
      {/* Leads / Activity only means something once there is a lead to have activity. */}
      {leadsArr.length > 0 && <div className="flex gap-1 bg-gray-100 rounded-lg p-0.5">
        {(['leads', 'activity'] as const).map((t) => (
          <button
            key={t}
            onClick={() => setTab(t)}
            className={`px-3 py-1 rounded-md text-xs font-medium transition-colors ${
              tab === t ? 'bg-white text-gray-900 shadow-sm' : 'text-gray-600 hover:text-gray-900'
            }`}
          >
            {t === 'leads' ? `Leads${leadsArr.length > 0 ? ` (${leadsArr.length})` : ''}` : 'Activity'}
          </button>
        ))}
      </div>}
    </div>
  );

  return (
    <>
      <Modal isOpen={addLeadOpen} onClose={() => setAddLeadOpen(false)} size="md">
        <ModalContent>
          <ModalHeader>Add Lead to Unit</ModalHeader>
          <ModalBody>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <Input label="Name" size="sm" value={leadForm.name} onChange={setLF('name')} className="sm:col-span-2" />
              <Input label="Email" size="sm" type="email" value={leadForm.email} onChange={setLF('email')} />
              <Input label="Phone" size="sm" value={leadForm.phone} onChange={setLF('phone')} />
              <LeadSourceSelect value={leadForm} onChange={(v) => setLeadForm((f) => ({ ...f, ...v }))} />
              <Select label="Status" size="sm" selectedKeys={[leadForm.status]}
                onSelectionChange={(k) => { const v = Array.from(k)[0] as string; if (v) setLeadForm((f) => ({ ...f, status: v })); }}>
                {['NEW', 'CONTACTED', 'QUALIFIED', 'PROPOSAL_SENT', 'NEGOTIATING'].map((s) => (
                  <SelectItem key={s} textValue={s.replace(/_/g, ' ')}>{s.replace(/_/g, ' ')}</SelectItem>
                ))}
              </Select>
              <Input label="Budget ($)" size="sm" type="number" value={leadForm.budget} onChange={setLF('budget')} />
            </div>
          </ModalBody>
          <ModalFooter>
            <Button variant="flat" onPress={() => setAddLeadOpen(false)}>Cancel</Button>
            <Button color="primary" onPress={submitLead} isLoading={createLead.isPending}>Add Lead</Button>
          </ModalFooter>
        </ModalContent>
      </Modal>
    <Section
      icon={<FiTarget className="w-4 h-4" />}
      title="Leads"
      empty={!isLoading && leadsArr.length === 0 ? 'None yet' : null}
      action={tabToggle}
    >
      {isLoading && <div className="text-sm text-gray-500 py-6 text-center">Loading…</div>}

      {!isLoading && leadsArr.length > 0 && tab === 'leads' && (
        <div className="space-y-0.5">
          {leadsArr.map((lead) => (
            <div key={lead.id} className="flex items-start gap-3 py-3 border-b border-gray-50 last:border-0">
              <Avatar size="sm" name={lead.name || '?'} className="w-8 h-8 text-xs shrink-0 mt-0.5" />
              <div className="flex-1 min-w-0">
                <div className="flex items-center gap-2 flex-wrap">
                  <p className="text-sm font-semibold text-gray-900 truncate">
                    {lead.name || <span className="text-gray-500 italic font-normal">Unnamed</span>}
                  </p>
                  <Chip size="sm" color={LEAD_STATUS_COLORS[lead.status] || 'default'} variant="flat" className="text-[11px] h-5">
                    {String(lead.status).replace(/_/g, ' ')}
                  </Chip>
                  {lead.source && (
                    <span className="text-[11px] text-gray-500 bg-gray-100 px-1.5 py-0.5 rounded">
                      {channelLabel(lead.source, lead.sourceOther, true)}
                    </span>
                  )}
                </div>
                <div className="flex gap-3 mt-1 text-xs text-gray-500 flex-wrap">
                  {lead.email && <span className="flex items-center gap-1"><FiMail className="w-3 h-3" />{lead.email}</span>}
                  {lead.phone && <span className="flex items-center gap-1"><FiPhone className="w-3 h-3" />{lead.phone}</span>}
                  {lead.budget && <span className="text-gray-500 font-medium">${Number(lead.budget).toLocaleString()}</span>}
                  {lead._count?.activities ? (
                    <span className="flex items-center gap-1"><FiMessageSquare className="w-3 h-3" />{lead._count.activities} activities</span>
                  ) : null}
                </div>
              </div>
              <div className="text-[11px] text-gray-500 shrink-0 flex items-center gap-1 mt-0.5">
                <FiClock className="w-3 h-3" />{fmtDate(lead.updatedAt)}
              </div>
            </div>
          ))}
        </div>
      )}

      {!isLoading && leadsArr.length > 0 && tab === 'activity' && (
        activity.length === 0 ? (
          <div className="text-sm text-gray-500 py-6 text-center">No activity logged yet across leads on this unit.</div>
        ) : (
          <div className="space-y-0.5">
            {activity.map((a: any) => (
              <div key={a.id} className="flex items-start gap-3 py-3 border-b border-gray-50 last:border-0">
                <span className={`inline-flex items-center px-2 py-0.5 rounded-md text-[11px] font-medium shrink-0 mt-0.5 bg-gray-100 text-gray-600`}>
                  {ACTIVITY_TYPE_LABELS[a.type] || a.type}
                </span>
                <div className="flex-1 min-w-0">
                  <p className="text-sm text-gray-800 whitespace-pre-wrap break-words">{a.note}</p>
                  <p className="text-xs text-gray-500 mt-0.5">
                    <span className="font-medium text-gray-600">{a.leadName}</span>
                    {a.createdByUser?.name && <> · by {a.createdByUser.name}</>}
                    <> · {fmtDate(a.createdAt)}</>
                  </p>
                </div>
              </div>
            ))}
          </div>
        )
      )}
    </Section>
    </>
  );
}

