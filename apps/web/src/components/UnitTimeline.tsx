/**
 * The unit timeline (December plan, phase 4): one thread per unit, from the first enquiry
 * to the last rent payment.
 *
 * The client asked for "a single thread" in which a lead, its site visits, the LOI, the
 * contract, the closing, every payment, the site updates and the team's notes on a unit
 * all read in order. Those live in about a dozen tables; the server merges them
 * (GET /units/:id/timeline) and filters them to what the viewer may see, so this component
 * only draws the feed and offers a way to add to it.
 *
 * Adding goes through the same records and the same checks as everywhere else: a note is a
 * unit comment, a site update is a daily log, a payment is a receipt on the sale's
 * installment, a deal step is the sale's own status change (with its paperwork gates), and
 * a file is a unit document. Nothing here is a second copy of anything.
 *
 * Used on the unit page (full) and in the Updates side panel and the lead panel (compact).
 */
import { useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { Button, Chip, Input, Select, SelectItem, Textarea, addToast } from '@heroui/react';
import {
  FiCamera, FiClipboard, FiDollarSign, FiEdit3, FiFileText, FiFlag, FiKey, FiLogOut, FiMapPin,
  FiMessageCircle, FiMessageSquare, FiPhone, FiSmartphone, FiUpload, FiUserPlus,
} from 'react-icons/fi';
import type { IconType } from 'react-icons';
import {
  useAddLeaseEvent, useCreateComment, useCustomOptions, useSalePayments, useUnit, useUnitTimeline,
  useUpdateSale, useUploadDocument, type TimelineCategory, type TimelineEntry,
} from '../hooks/useApi';
import { DailyLogFeed } from './DailyLogFeed';
import { SiteOutboxNotice } from './SiteOutbox';
import { SaleGateDocuments } from './SaleGateDocuments';
import { LogPaymentModal, type PaymentTarget } from './LogPaymentModal';
import { FormError } from './FormError';
import { LoadingState } from './ui';
import { useAuthStore } from '../store/authStore';
import { errMsg, fmt, fmtDate, localToday } from '../utils/fmt';

// ---------------------------------------------------------------------------------------
// Feed
// ---------------------------------------------------------------------------------------

const FILTERS: { key: TimelineCategory; label: string }[] = [
  { key: 'LEADS', label: 'Leads' },
  { key: 'DEAL', label: 'Deal' },
  { key: 'PAYMENTS', label: 'Payments' },
  { key: 'SITE', label: 'Site' },
  { key: 'NOTES', label: 'Notes' },
  { key: 'FILES', label: 'Files' },
];

const ICON: Record<string, IconType> = {
  lead: FiUserPlus,
  lead_activity: FiPhone,
  lead_comment: FiMessageSquare,
  site_visit: FiMapPin,
  deal_stage: FiFlag,
  lease_started: FiKey,
  lease_ended: FiLogOut,
  sale_receipt: FiDollarSign,
  rent_payment: FiDollarSign,
  obligation_payment: FiDollarSign,
  commission_payment: FiDollarSign,
  site_update: FiClipboard,
  comment: FiMessageSquare,
  update_post: FiMessageCircle,
  document: FiFileText,
};

/** The icon's disc, by kind of entry. Colour sorts the feed at a glance; the icon says what it is. */
const DISC: Record<TimelineCategory, string> = {
  LEADS: 'bg-purple-50 text-purple-700',
  DEAL: 'bg-blue-50 text-blue-700',
  PAYMENTS: 'bg-green-50 text-green-700',
  SITE: 'bg-amber-50 text-amber-700',
  NOTES: 'bg-gray-100 text-gray-600',
  FILES: 'bg-indigo-50 text-indigo-700',
};

const POST_STATUS: Record<string, { label: string; color: 'default' | 'primary' | 'warning' | 'success' | 'danger' }> = {
  TODO: { label: 'To do', color: 'default' },
  IN_PROGRESS: { label: 'In progress', color: 'primary' },
  BLOCKED: { label: 'Blocked', color: 'danger' },
  DONE: { label: 'Done', color: 'success' },
  CANCELLED: { label: 'Cancelled', color: 'default' },
};

/**
 * The feed mixes two kinds of time. A day someone entered (a payment received on, a stage
 * dated, a lease start) is stored at midnight or noon UTC and must be read in UTC, or it
 * shifts a day west of Greenwich. A moment something was written (a note, a file, a post)
 * is a real timestamp and belongs to the reader's own calendar: a note written at 00:20 in
 * India is dated that day, not the UTC day before.
 */
const isDayOnly = (iso: string) => /T(?:00|12):00:00(?:\.000)?Z$/.test(iso);
const dayOf = (iso: string, opts: Intl.DateTimeFormatOptions) =>
  new Date(iso).toLocaleDateString('en-US', { ...opts, ...(isDayOnly(iso) ? { timeZone: 'UTC' } : {}) });
const entryDate = (iso: string) => dayOf(iso, { month: 'short', day: 'numeric', year: 'numeric' });
const monthOf = (iso: string) => dayOf(iso, { month: 'long', year: 'numeric' });

export type ComposerMode = 'note' | 'site' | 'payment' | 'deal' | 'file';
// Site update first: whoever can post one is on site, and that is what they came to do.
// Everyone else opens on a note.
const ALL_MODES: ComposerMode[] = ['site', 'note', 'payment', 'deal', 'file'];

export function UnitTimeline({
  unitId, projectId, compact = false, limit, modes = ALL_MODES, hideEntryId,
}: {
  unitId: string;
  projectId?: string;
  /** Side-panel size: no month headings, shorter details, a link to the full timeline. */
  compact?: boolean;
  /** Show at most this many entries (after filtering). */
  limit?: number;
  /** What the composer may add here. The Updates panel leaves out site updates and files. */
  modes?: ComposerMode[];
  /** An entry not to repeat: the Updates post whose panel this sits in. */
  hideEntryId?: string;
}) {
  const { data, isLoading, isError } = useUnitTimeline(unitId);
  const [filter, setFilter] = useState<TimelineCategory | 'ALL'>('ALL');

  const all = useMemo(
    () => (data?.entries ?? []).filter((e) => e.id !== hideEntryId),
    [data, hideEntryId],
  );
  const counts = useMemo(() => {
    const c: Partial<Record<TimelineCategory, number>> = {};
    for (const e of all) c[e.category] = (c[e.category] ?? 0) + 1;
    return c;
  }, [all]);
  const shown = useMemo(() => (filter === 'ALL' ? all : all.filter((e) => e.category === filter)), [all, filter]);
  const visible = limit ? shown.slice(0, limit) : shown;
  const unitHref = projectId ? `/projects/${projectId}/units/${unitId}?tab=timeline` : null;

  return (
    <div className="space-y-3">
      {modes.length > 0 && <TimelineComposer unitId={unitId} projectId={projectId} modes={modes} compact={compact} />}

      {all.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="Show">
          <FilterChip active={filter === 'ALL'} onPress={() => setFilter('ALL')} label="All" count={all.length} />
          {FILTERS.filter((f) => (counts[f.key] ?? 0) > 0).map((f) => (
            <FilterChip
              key={f.key} active={filter === f.key} onPress={() => setFilter(f.key)}
              label={f.label} count={counts[f.key] ?? 0}
            />
          ))}
        </div>
      )}

      {data?.partial && (
        <p className="rounded-md bg-amber-50 px-3 py-2 text-xs text-amber-700">
          Part of this unit's history could not be loaded just now, so some entries may be missing. Reload to try again.
        </p>
      )}

      {isLoading ? <LoadingState message="Loading timeline…" /> : isError ? (
        <p className="text-sm text-gray-500">The timeline could not be loaded.</p>
      ) : all.length === 0 ? (
        <p className="text-sm text-gray-500">Nothing recorded on this unit yet.</p>
      ) : (
        <ol className="space-y-0.5">
          {visible.map((e, i) => {
            const month = monthOf(e.at);
            const newMonth = !compact && (i === 0 || monthOf(visible[i - 1].at) !== month);
            return (
              <li key={e.id}>
                {newMonth && (
                  <p className={`${i === 0 ? '' : 'pt-3'} pb-1.5 text-[11px] font-semibold uppercase tracking-wide text-gray-500`}>
                    {month}
                  </p>
                )}
                <EntryRow entry={e} unitId={unitId} projectId={projectId} compact={compact} />
              </li>
            );
          })}
        </ol>
      )}

      {limit && shown.length > visible.length && (
        unitHref ? (
          <Link to={unitHref} className="inline-block text-xs font-medium text-blue-600 hover:underline">
            Show all {shown.length} on the unit page
          </Link>
        ) : (
          <p className="text-xs text-gray-500">{shown.length - visible.length} older entries on the unit page.</p>
        )
      )}
    </div>
  );
}

function FilterChip({ active, onPress, label, count }: { active: boolean; onPress: () => void; label: string; count: number }) {
  return (
    <button
      type="button" onClick={onPress} aria-pressed={active}
      className={`rounded-full border px-2.5 py-0.5 text-xs font-medium transition-colors ${
        active ? 'border-blue-600 bg-blue-50 text-blue-700' : 'border-gray-200 bg-white text-gray-600 hover:border-gray-300 hover:text-gray-900'
      }`}
    >
      {label} <span className={active ? 'text-blue-700' : 'text-gray-500'}>{count}</span>
    </button>
  );
}

function entryLink(e: TimelineEntry, unitId: string, projectId?: string): { to: string; label: string } | null {
  if (!e.ref) return null;
  switch (e.ref.kind) {
    case 'lead': return { to: `/leads?lead=${e.ref.id}`, label: 'Open lead' };
    case 'update': return { to: `/updates?post=${e.ref.id}`, label: 'Open in Updates' };
    case 'broker': return { to: '/brokers', label: 'Brokers' };
    case 'document': return projectId ? { to: `/projects/${projectId}/units/${unitId}?tab=documents`, label: 'Open in Documents' } : null;
    default: return null;
  }
}

function EntryRow({ entry: e, unitId, projectId, compact }: {
  entry: TimelineEntry; unitId: string; projectId?: string; compact: boolean;
}) {
  const Icon = ICON[e.type] ?? FiFlag;
  const link = entryLink(e, unitId, projectId);
  const x = e.extra ?? {};
  const photos: any[] = Array.isArray(x.photos) ? x.photos : [];
  const status = e.type === 'update_post' ? POST_STATUS[x.status] : null;

  return (
    <div className="flex gap-3 rounded-lg px-1 py-2">
      <span className={`mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-full ${DISC[e.category]}`} aria-hidden="true">
        <Icon className="h-3.5 w-3.5" />
      </span>
      <div className="min-w-0 flex-1">
        <p className="text-sm font-medium text-gray-900 break-words">{e.title}</p>
        <p className="text-xs text-gray-500">
          {entryDate(e.at)}
          {e.actor?.name && <> · {e.actor.name}</>}
          {link && (
            <> · <Link to={link.to} className="font-medium text-blue-600 hover:underline">{link.label}</Link></>
          )}
        </p>
        {e.detail && (
          <p className={`mt-1 whitespace-pre-wrap break-words text-sm text-gray-700 ${compact ? 'line-clamp-2' : 'line-clamp-6'}`}>
            {e.detail}
          </p>
        )}

        {(status || x.restricted || x.filedToUnit || x.fromSite || (x.photoCount ?? 0) > photos.length || (x.replyCount ?? 0) > 0) && (
          <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
            {status && <Chip size="sm" variant="flat" color={status.color} className="text-[11px]">{status.label}</Chip>}
            {x.restricted && <Chip size="sm" variant="flat" className="text-[11px]">Leadership only</Chip>}
            {x.filedToUnit && <Chip size="sm" variant="flat" className="text-[11px]">Filed on unit</Chip>}
            {x.fromSite && (
              <Chip size="sm" variant="flat" className="text-[11px]" startContent={<FiSmartphone className="text-xs" />}>From site</Chip>
            )}
            {(x.photoCount ?? 0) > photos.length && (
              <Chip size="sm" variant="flat" className="text-[11px]" startContent={<FiCamera className="text-xs" />}>
                {x.photoCount} photos
              </Chip>
            )}
            {(x.replyCount ?? 0) > 0 && (
              <span className="text-xs text-gray-500">{x.replyCount} repl{x.replyCount === 1 ? 'y' : 'ies'}</span>
            )}
          </div>
        )}

        {x.lastReply?.text && !compact && (
          <p className="mt-1.5 border-l-2 border-gray-200 pl-2.5 text-xs text-gray-600 line-clamp-2">
            <span className="font-medium text-gray-700">{x.lastReply.by ?? 'Someone'}</span> {x.lastReply.text}
          </p>
        )}

        {photos.length > 0 && (
          <div className="mt-2 flex flex-wrap gap-2">
            {photos.filter((p) => p.url).map((p) => (
              <a key={p.id} href={p.url} target="_blank" rel="noreferrer">
                <img
                  src={p.url} alt={p.caption || 'Site photo'}
                  className={`${compact ? 'h-12 w-12' : 'h-16 w-16'} rounded border border-gray-200 object-cover`}
                />
              </a>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------------------
// Composer
// ---------------------------------------------------------------------------------------

const MODE_LABEL: Record<ComposerMode, string> = {
  note: 'Note', site: 'Site update', payment: 'Payment', deal: 'Deal step', file: 'File',
};
const MODE_ICON: Record<ComposerMode, IconType> = {
  note: FiMessageSquare, site: FiClipboard, payment: FiDollarSign, deal: FiFlag, file: FiUpload,
};

const SALE_STAGES = ['PROSPECT', 'LOI_SIGNED', 'UNDER_CONTRACT', 'CLOSED'];
const STAGE_LABEL: Record<string, string> = {
  PROSPECT: 'Prospect', LOI_SIGNED: 'LOI signed', UNDER_CONTRACT: 'Under contract', CLOSED: 'Closed', CANCELLED: 'Cancelled',
};
/** The sale's own date column for each stage, written with the move. */
const STAGE_DATE_FIELD: Record<string, string> = {
  LOI_SIGNED: 'loiDate', UNDER_CONTRACT: 'contractDate', CLOSED: 'closingDate',
};

/** A sale still being worked: neither cancelled nor deleted. Newest first, as the unit returns them. */
const liveSales = (u: any): any[] => (Array.isArray(u?.sales) ? u.sales : []).filter((s: any) => s.status !== 'CANCELLED');
/** A lease that can still gain a step: not ended. */
const openLeases = (u: any): any[] => (Array.isArray(u?.leases) ? u.leases : [])
  .filter((l: any) => !['TERMINATED', 'EXPIRED'].includes(l.status));

export function TimelineComposer({
  unitId, projectId, modes = ALL_MODES, compact = false,
}: { unitId: string; projectId?: string; modes?: ComposerMode[]; compact?: boolean }) {
  const { hasPermission } = useAuthStore();
  const { data: unit } = useUnit(unitId);
  const sales = liveSales(unit);
  const leases = openLeases(unit);

  const canSaleStep = hasPermission('sales:edit') && sales.some((s) => s.status !== 'CLOSED');
  const canLeaseStep = hasPermission('lease:edit') && leases.length > 0;
  const allowed: Record<ComposerMode, boolean> = {
    // Each is the permission the endpoint behind it checks, so a role is never offered a
    // control that would be refused on submit.
    note: hasPermission('comment:edit'),
    site: hasPermission('dailylog:edit') && !!projectId,
    payment: hasPermission('payment:log') && sales.length > 0,
    deal: canSaleStep || canLeaseStep,
    file: hasPermission('document:upload'),
  };
  const available = modes.filter((m) => allowed[m]);

  const [mode, setMode] = useState<ComposerMode | null>(null);
  const current = mode && available.includes(mode) ? mode : available[0];
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const openComposer = () => {
    setOpen(true);
    // After the box is shown: focus is what makes the tap feel like it opened a text box.
    requestAnimationFrame(() => ref.current?.querySelector<HTMLElement>('textarea, input:not([type=hidden])')?.focus());
  };
  const close = () => setOpen(false);

  if (available.length === 0) return null;

  const prompt = compact ? 'Add to unit timeline…' : "Add to this unit's timeline…";

  return (
    <div className="space-y-2">
      {!open && (
        <>
          {/* Collapsed, the site composer's own notice is hidden with it — an update waiting
              for signal must still be visible on the unit it was written about. */}
          {allowed.site && modes.includes('site') && projectId && <SiteOutboxNotice projectId={projectId} unitId={unitId} />}
          <button
            type="button" onClick={openComposer}
            className="flex w-full items-center gap-2.5 rounded-lg border border-gray-200 bg-white px-3 py-2.5 text-left text-sm text-gray-500 transition-colors hover:border-gray-300 hover:text-gray-700"
          >
            <FiEdit3 className="h-4 w-4 shrink-0" />
            <span className="flex-1">{prompt}</span>
            {/* What can be added, so the one line says more than "type here". */}
            {!compact && (
              <span className="hidden text-xs text-gray-500 sm:inline" aria-hidden="true">
                {available.map((m) => MODE_LABEL[m]).join(' · ')}
              </span>
            )}
          </button>
        </>
      )}
      {/* Hidden, not unmounted, when closed: a half-written update survives closing it. */}
      <div ref={ref} hidden={!open} className="rounded-lg border border-gray-100 bg-gray-50 p-3">
        <div className="mb-2 flex flex-wrap items-center gap-1" role="tablist" aria-label="Add">
          {available.length > 1 && available.map((m) => {
            const Icon = MODE_ICON[m];
            return (
              <button
                key={m} type="button" role="tab" aria-selected={current === m} onClick={() => setMode(m)}
                className={`flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-medium transition-colors ${
                  current === m ? 'bg-white text-gray-900 shadow-sm' : 'text-gray-600 hover:text-gray-900'
                }`}
              >
                <Icon size={12} />
                {MODE_LABEL[m]}
              </button>
            );
          })}
          <button
            type="button" onClick={close}
            className="ml-auto rounded-md px-2 py-1 text-xs text-gray-500 transition-colors hover:text-gray-800"
          >
            Close
          </button>
        </div>
        {/* Every mode stays mounted while the composer is, for the same reason. */}
        {available.includes('note') && (
          <div hidden={current !== 'note'}><NoteComposer unitId={unitId} onDone={close} /></div>
        )}
        {available.includes('site') && projectId && (
          <div hidden={current !== 'site'}>
            <DailyLogFeed projectId={projectId} unitId={unitId} showList={false} bare onPosted={close} />
          </div>
        )}
        {available.includes('payment') && (
          <div hidden={current !== 'payment'}><PaymentComposer sales={sales} /></div>
        )}
        {available.includes('deal') && (
          <div hidden={current !== 'deal'}>
            <DealStepComposer
              sales={canSaleStep ? sales.filter((s) => s.status !== 'CLOSED') : []}
              leases={canLeaseStep ? leases : []}
              onDone={close}
            />
          </div>
        )}
        {available.includes('file') && (
          <div hidden={current !== 'file'}><FileComposer unitId={unitId} onDone={close} /></div>
        )}
      </div>
    </div>
  );
}

function NoteComposer({ unitId, onDone }: { unitId: string; onDone: () => void }) {
  const create = useCreateComment();
  const { data: typeOpts } = useCustomOptions('comment_type');
  const types: any[] = Array.isArray(typeOpts) && typeOpts.length
    ? typeOpts
    : [{ value: 'MARKETING', label: 'Marketing' }, { value: 'SALES', label: 'Sales' }, { value: 'FINANCIAL', label: 'Financial' }];
  const [text, setText] = useState('');
  const [commentType, setCommentType] = useState('SALES');

  const post = async () => {
    try {
      await create.mutateAsync({ unitId, content: text.trim(), commentType });
      setText('');
      addToast({ title: 'Note added', color: 'success' });
      onDone();
    } catch (e) {
      addToast({ title: errMsg(e, 'Could not add the note'), color: 'danger' });
    }
  };

  return (
    <div className="space-y-2">
      <Textarea
        size="sm" minRows={2} value={text} onValueChange={setText} maxLength={4000}
        label="A note for the team" placeholder="Buyer asked for the parking plan…"
      />
      <div className="flex gap-2">
        <Select
          size="sm" className="max-w-[160px]" aria-label="Note type"
          selectedKeys={new Set([commentType])}
          onSelectionChange={(k) => setCommentType((Array.from(k)[0] as string) ?? 'SALES')}
        >
          {types.map((t) => <SelectItem key={t.value} textValue={t.label}>{t.label}</SelectItem>)}
        </Select>
        <Button size="sm" color="primary" className="flex-1" isLoading={create.isPending} isDisabled={!text.trim()} onPress={post}>
          Add note
        </Button>
      </div>
    </div>
  );
}

/** Pick an installment still owed on the unit's sale, then log what came in against it. */
function PaymentComposer({ sales }: { sales: any[] }) {
  const [saleId, setSaleId] = useState<string>(sales[0]?.id ?? '');
  const sale = sales.find((s) => s.id === saleId) ?? sales[0];
  const { data, isLoading } = useSalePayments(sale?.id);
  const [target, setTarget] = useState<PaymentTarget | null>(null);
  const owed = (Array.isArray(data) ? data : [])
    .filter((p: any) => p.status !== 'WAIVED' && Number(p.amount) - Number(p.paidAmount) > 0.005);

  if (!sale) return null;
  return (
    <div className="space-y-2">
      {sales.length > 1 && (
        <Select
          size="sm" aria-label="Sale" className="max-w-xs"
          selectedKeys={[sale.id]}
          onSelectionChange={(k) => setSaleId((Array.from(k)[0] as string) || sale.id)}
        >
          {sales.map((s) => (
            <SelectItem key={s.id} textValue={s.buyer ?? 'Sale'}>
              {s.buyer ?? 'Unnamed buyer'} · {STAGE_LABEL[s.status] ?? s.status}
            </SelectItem>
          ))}
        </Select>
      )}
      {isLoading ? <p className="text-sm text-gray-500">Loading the payment schedule…</p> : owed.length === 0 ? (
        <p className="text-sm text-gray-600">
          {(data ?? []).length === 0
            ? `The sale to ${sale.buyer ?? 'this buyer'} has no payment schedule yet. Set one up in the sale's panel on the Overview tab.`
            : `Nothing is left to collect on the sale to ${sale.buyer ?? 'this buyer'}.`}
        </p>
      ) : (
        <>
          <p className="text-xs text-gray-500">Which installment did {sale.buyer ?? 'the buyer'} pay?</p>
          <ul className="space-y-1.5">
            {owed.map((p: any) => {
              const left = Number(p.amount) - Number(p.paidAmount);
              const due = p.effectiveDueDate ?? p.dueDate;
              return (
                <li key={p.id}>
                  <button
                    type="button" onClick={() => setTarget(p)}
                    className="flex w-full items-center justify-between gap-3 rounded-lg border border-gray-200 bg-white px-3 py-2 text-left transition-colors hover:border-blue-300"
                  >
                    <span className="min-w-0">
                      <span className="block truncate text-sm font-medium text-gray-900">{p.label}</span>
                      <span className="block text-xs text-gray-500">
                        {due ? `Due ${fmtDate(due)}` : 'No due date'}
                        {Number(p.paidAmount) > 0 && ` · ${fmt(Number(p.paidAmount))} paid so far`}
                      </span>
                    </span>
                    <span className="shrink-0 text-sm font-semibold text-gray-900">{fmt(left)} left</span>
                  </button>
                </li>
              );
            })}
          </ul>
        </>
      )}
      <LogPaymentModal saleId={sale.id} target={target} onClose={() => setTarget(null)} />
    </div>
  );
}

/**
 * Move the sale on (LOI signed, under contract, closed) or record a lease step, dated the
 * day it happened. A sale's move is its ordinary status change, so its paperwork gates
 * apply here exactly as they do on the sale's own form, and the stage history follows.
 */
function DealStepComposer({ sales, leases, onDone }: { sales: any[]; leases: any[]; onDone: () => void }) {
  const [kind, setKind] = useState<'sale' | 'lease'>(sales.length > 0 ? 'sale' : 'lease');
  const which = kind === 'sale' && sales.length === 0 ? 'lease' : kind === 'lease' && leases.length === 0 ? 'sale' : kind;

  return (
    <div className="space-y-2">
      {sales.length > 0 && leases.length > 0 && (
        <div className="flex gap-1" role="radiogroup" aria-label="Deal">
          {(['sale', 'lease'] as const).map((k) => (
            <button
              key={k} type="button" role="radio" aria-checked={which === k} onClick={() => setKind(k)}
              className={`rounded-md border px-2.5 py-1 text-xs font-medium ${
                which === k ? 'border-blue-600 bg-blue-50 text-blue-700' : 'border-gray-200 bg-white text-gray-600'
              }`}
            >
              {k === 'sale' ? 'Sale' : 'Lease'}
            </button>
          ))}
        </div>
      )}
      {which === 'sale' ? <SaleStep sales={sales} onDone={onDone} /> : <LeaseStep leases={leases} onDone={onDone} />}
    </div>
  );
}

function SaleStep({ sales, onDone }: { sales: any[]; onDone: () => void }) {
  const update = useUpdateSale();
  const [saleId, setSaleId] = useState<string>(sales[0]?.id ?? '');
  const sale = sales.find((s) => s.id === saleId) ?? sales[0];
  const from = sale?.status ?? 'PROSPECT';
  const ahead = SALE_STAGES.slice(SALE_STAGES.indexOf(from) + 1);
  const [to, setTo] = useState<string>('');
  const target = ahead.includes(to) ? to : ahead[0];
  const [date, setDate] = useState(localToday());
  const [err, setErr] = useState<string | null>(null);

  if (!sale || !target) return null;

  const save = async () => {
    if (!date) { setErr('Enter the day it happened'); return; }
    if (date > localToday()) { setErr('A step that has happened cannot be dated in the future'); return; }
    setErr(null);
    try {
      await update.mutateAsync({ id: sale.id, data: { status: target, [STAGE_DATE_FIELD[target]]: date } });
      addToast({ title: `Sale marked ${STAGE_LABEL[target]}`, color: 'success' });
      onDone();
    } catch (e) {
      setErr(errMsg(e, 'Could not move the sale'));
    }
  };

  return (
    <div className="space-y-2">
      <FormError message={err} />
      {sales.length > 1 && (
        <Select
          size="sm" aria-label="Sale" className="max-w-xs" selectedKeys={[sale.id]}
          onSelectionChange={(k) => { setSaleId((Array.from(k)[0] as string) || sale.id); setTo(''); }}
        >
          {sales.map((s) => (
            <SelectItem key={s.id} textValue={s.buyer ?? 'Sale'}>
              {s.buyer ?? 'Unnamed buyer'} · {STAGE_LABEL[s.status] ?? s.status}
            </SelectItem>
          ))}
        </Select>
      )}
      <p className="text-xs text-gray-500">
        Sale to {sale.buyer ?? 'an unnamed buyer'}, now {STAGE_LABEL[from]?.toLowerCase().replace(/^loi/, 'LOI') ?? from}.
      </p>
      <div className="flex flex-wrap items-center gap-2">
        <Select
          size="sm" aria-label="Move to" className="max-w-[180px]" selectedKeys={[target]}
          onSelectionChange={(k) => { setTo((Array.from(k)[0] as string) || target); setErr(null); }}
        >
          {ahead.map((s) => <SelectItem key={s}>{STAGE_LABEL[s]}</SelectItem>)}
        </Select>
        <Input
          size="sm" type="date" aria-label="On" className="max-w-[170px]" max={localToday()}
          value={date} onValueChange={(v) => { setDate(v); setErr(null); }}
        />
        <Button size="sm" color="primary" isLoading={update.isPending} onPress={save}>
          Mark {STAGE_LABEL[target]}
        </Button>
      </div>
      <SaleGateDocuments saleId={sale.id} currentStatus={from} targetStatus={target} />
    </div>
  );
}

const LEASE_STEP_OPTIONS = [
  { key: 'LOI_SIGNED', label: 'LOI signed' },
  { key: 'LEASE_SIGNED', label: 'Lease signed' },
];

function LeaseStep({ leases, onDone }: { leases: any[]; onDone: () => void }) {
  const add = useAddLeaseEvent();
  const [leaseId, setLeaseId] = useState<string>(leases[0]?.id ?? '');
  const lease = leases.find((l) => l.id === leaseId) ?? leases[0];
  const [stepKind, setStepKind] = useState('LOI_SIGNED');
  const [date, setDate] = useState(localToday());
  const [note, setNote] = useState('');
  const [err, setErr] = useState<string | null>(null);

  if (!lease) return null;

  const save = async () => {
    if (!date) { setErr('Enter the day it happened'); return; }
    if (date > localToday()) { setErr('A step that has happened cannot be dated in the future'); return; }
    setErr(null);
    try {
      await add.mutateAsync({
        leaseId: lease.id,
        data: { kind: stepKind, occurredAt: date, ...(note.trim() ? { note: note.trim() } : {}) },
      });
      setNote('');
      addToast({ title: 'Step added', color: 'success' });
      onDone();
    } catch (e) {
      setErr(errMsg(e, 'Could not add this step'));
    }
  };

  return (
    <div className="space-y-2">
      <FormError message={err} />
      {leases.length > 1 ? (
        <Select
          size="sm" aria-label="Lease" className="max-w-xs" selectedKeys={[lease.id]}
          onSelectionChange={(k) => setLeaseId((Array.from(k)[0] as string) || lease.id)}
        >
          {leases.map((l) => <SelectItem key={l.id} textValue={l.tenantName ?? 'Lease'}>{l.tenantName ?? 'Unnamed tenant'}</SelectItem>)}
        </Select>
      ) : (
        <p className="text-xs text-gray-500">Lease to {lease.tenantName ?? 'an unnamed tenant'}.</p>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <Select
          size="sm" aria-label="Step" className="max-w-[160px]" selectedKeys={[stepKind]}
          onSelectionChange={(k) => setStepKind((Array.from(k)[0] as string) || stepKind)}
        >
          {LEASE_STEP_OPTIONS.map((s) => <SelectItem key={s.key}>{s.label}</SelectItem>)}
        </Select>
        <Input
          size="sm" type="date" aria-label="On" className="max-w-[170px]" max={localToday()}
          value={date} onValueChange={(v) => { setDate(v); setErr(null); }}
        />
      </div>
      <Input size="sm" aria-label="Note" placeholder="Note (optional)" maxLength={500} value={note} onValueChange={setNote} />
      <Button size="sm" color="primary" isLoading={add.isPending} onPress={save}>Add step</Button>
    </div>
  );
}

const FILE_CATEGORIES: { value: string; label: string }[] = [
  { value: 'GENERAL', label: 'Other' },
  { value: 'LOI', label: 'LOI' },
  { value: 'BOOKING_AGREEMENT', label: 'Booking agreement' },
  { value: 'CONTRACT', label: 'Contract' },
  { value: 'RECEIPT', label: 'Receipt' },
  { value: 'DEED', label: 'Deed' },
  { value: 'NOC', label: 'NOC' },
  { value: 'POSSESSION_CERTIFICATE', label: 'Possession certificate' },
  { value: 'LEGAL', label: 'Legal' },
  { value: 'FINANCIAL', label: 'Financial' },
  { value: 'PHOTO', label: 'Photo' },
  { value: 'BROCHURE', label: 'Brochure' },
];

function FileComposer({ unitId, onDone }: { unitId: string; onDone: () => void }) {
  const upload = useUploadDocument();
  const inputRef = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<File | null>(null);
  const [category, setCategory] = useState('GENERAL');

  const save = async () => {
    if (!file) return;
    const fd = new FormData();
    fd.append('file', file);
    fd.append('unitId', unitId);
    fd.append('category', category);
    try {
      await upload.mutateAsync(fd);
      addToast({ title: 'File uploaded', color: 'success' });
      setFile(null);
      if (inputRef.current) inputRef.current.value = '';
      onDone();
    } catch (e) {
      addToast({ title: errMsg(e, 'Could not upload the file'), color: 'danger' });
    }
  };

  return (
    <div className="space-y-2">
      <input
        ref={inputRef} type="file" className="hidden" aria-label="File to upload"
        onChange={(e) => setFile(e.target.files?.[0] ?? null)}
      />
      <div className="flex flex-wrap items-center gap-2">
        <Button size="sm" variant="bordered" startContent={<FiUpload className="h-3.5 w-3.5" />} onPress={() => inputRef.current?.click()}>
          {file ? 'Choose another' : 'Choose file'}
        </Button>
        {file && <span className="min-w-0 truncate text-sm text-gray-700">{file.name}</span>}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <Select
          size="sm" aria-label="Kind of file" className="max-w-[220px]" selectedKeys={[category]}
          onSelectionChange={(k) => setCategory((Array.from(k)[0] as string) || category)}
        >
          {FILE_CATEGORIES.map((c) => <SelectItem key={c.value}>{c.label}</SelectItem>)}
        </Select>
        <Button size="sm" color="primary" isDisabled={!file} isLoading={upload.isPending} onPress={save}>Upload</Button>
      </div>
      <p className="text-xs text-gray-500">The file is kept with the unit's documents.</p>
    </div>
  );
}
