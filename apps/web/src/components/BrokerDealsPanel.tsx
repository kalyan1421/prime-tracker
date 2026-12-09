import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  Button, Chip, Input, Select, SelectItem, Textarea, Checkbox, Spinner,
  ModalContent, ModalHeader, ModalBody, ModalFooter, addToast,
} from '@heroui/react';
import { FiTag, FiPercent, FiAlertTriangle, FiArrowRight } from 'react-icons/fi';
import {
  useBrokerDeals, useSetBrokerRate, useRemoveBrokerRate, useTagBrokerDeals, useSetBrokerDealCommission,
  useAddCommissionInstallment, useMarkCommissionInstallmentPaid, useProjects, useBuildings, useUnits,
  type BrokerDeal, type BrokerDealsData, type BrokerTagResult,
} from '../hooks/useApi';
import { useAuthStore } from '../store/authStore';
import { useMediaQuery } from '../hooks/useMediaQuery';
import { Modal } from './AppModal';
import { FormError } from './FormError';
import { errMsg, fmt, localToday } from '../utils/fmt';

/**
 * What a broker row opens into (December plan, phase 6).
 *
 * From the 8 Dec meeting: each broker should show the property, building and unit of every
 * deal they brought, the commission on it, and what has been paid, and the same broker can
 * earn 3% at one property and 5% at another. Everything written here goes through the deal
 * itself on the server, so the sale or lease shows the same broker and commission.
 */

const STATUS: Record<string, string> = {
  LOI_SIGNED: 'LOI signed', UNDER_CONTRACT: 'Under contract', CLOSED: 'Closed', CANCELLED: 'Cancelled',
  ACTIVE: 'Active', DRAFT: 'Draft', EXPIRED: 'Expired', TERMINATED: 'Ended early',
};
const SOURCE: Record<string, string> = { DEAL: 'set on the deal', PROPERTY: 'property rate', BROKER: 'broker default' };
const BASIS: Record<string, string> = { FIRST_MONTH_RENT: "of the first month's rent", TOTAL_TERM_RENT: "of the whole term's rent", FLAT: 'flat fee' };

/** A day typed as a day is read in UTC; a timestamp in local time. */
const isDayOnly = (iso: string) => /T(?:00|12):00:00(?:\.000)?Z$/.test(iso);
export function day(iso: string | null | undefined): string {
  if (!iso) return '';
  return new Date(iso).toLocaleDateString('en-US', {
    month: 'short', day: 'numeric', year: 'numeric', ...(isDayOnly(iso) ? { timeZone: 'UTC' } : {}),
  });
}
export function ordinal(n: number): string {
  const teen = n % 100 >= 11 && n % 100 <= 13;
  const end = teen ? 'th' : ({ 1: 'st', 2: 'nd', 3: 'rd' } as Record<number, string>)[n % 10] ?? 'th';
  return `${n}${end}`;
}
/** A date input's day, sent at noon UTC so it reads as the same day everywhere. */
const asDay = (d: string) => `${d}T12:00:00.000Z`;

export function placeText(d: Pick<BrokerDeal, 'building' | 'unit'>): string {
  if (!d.unit) return `${d.building?.name ?? ''} (whole building)`;
  return `${d.building?.name ?? ''} · Unit ${d.unit.unitNumber}`;
}

/** One line on what the commission is and where its % comes from. */
export function commissionLine(d: BrokerDeal): string {
  const pct = d.pct != null ? `${d.pct}%${d.basis && d.basis !== 'FLAT' ? ` ${BASIS[d.basis]}` : ''}` : null;
  const from = d.pctSource ? SOURCE[d.pctSource] : null;
  if (d.commission != null) return pct ? `${pct} · ${from}` : 'Entered by hand';
  if (d.estimate != null) return `About ${fmt(d.estimate)} at ${pct} (${from})`;
  if (d.kind === 'LEASE' && !d.basis) return "No basis recorded: first month's rent or whole term";
  return 'No rate set';
}

/** The broker's default, worded for whether any property has its own rate. */
export function rateSummary(data: Pick<BrokerDealsData, 'rates' | 'broker'>): string {
  const b = data.broker;
  const def = b.commissionRate != null ? `${b.commissionRate}%` : b.commissionFlat != null ? `${fmt(b.commissionFlat)} flat` : null;
  if (data.rates.length) return def ? `Elsewhere: ${def} (default)` : 'Elsewhere: no default rate';
  return def ? `${def} at every property (default)` : 'No rate set yet, for any property or as a default';
}

type Dialog =
  | { kind: 'rate'; projectId?: string; ratePct?: number; notes?: string | null }
  | { kind: 'tag' }
  | { kind: 'pct'; deal: BrokerDeal }
  | { kind: 'payment'; deal: BrokerDeal }
  | { kind: 'paid'; deal: BrokerDeal; installmentId: string; label: string }
  | null;

export function BrokerDealsPanel({ brokerId, brokerName }: { brokerId: string; brokerName: string }) {
  const q = useBrokerDeals(brokerId);
  const { hasPermission } = useAuthStore();
  const canEdit = hasPermission('broker:edit');
  const [dialog, setDialog] = useState<Dialog>(null);
  const narrow = useMediaQuery('(max-width: 767px)');

  if (q.isLoading) return <div className="py-6 flex justify-center"><Spinner size="sm" aria-label="Loading deals" /></div>;
  if (q.isError || !q.data) return <p className="py-4 text-sm text-rose-700">{errMsg(q.error, 'Could not load this broker’s deals')}</p>;
  const data = q.data;
  const t = data.totals;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <dl className="flex flex-wrap gap-x-6 gap-y-2 text-sm">
          <Figure label="Deals" value={String(t.deals)} />
          <Figure label="Closed sale value" value={fmt(t.closedValue)} />
          <Figure label="Commission earned" value={fmt(t.earned)} />
          <Figure label="Paid" value={fmt(t.paid)} />
          <Figure label="Still owed" value={fmt(t.owed)} tone={t.owed > 0 ? 'text-rose-700' : undefined} />
          <Figure label="Leads brought" value={String(t.leads)} />
        </dl>
        {canEdit ? (
          <div className="flex flex-wrap gap-2">
            <Button size="sm" color="primary" variant="flat" startContent={<FiTag />} onPress={() => setDialog({ kind: 'tag' })}>
              Tag a deal
            </Button>
            <Button size="sm" variant="flat" startContent={<FiPercent />} onPress={() => setDialog({ kind: 'rate' })}>
              Rate for a property
            </Button>
          </div>
        ) : null}
      </div>

      {t.missingCommission > 0 ? (
        <p className="flex items-start gap-2 rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-700">
          <FiAlertTriangle className="mt-0.5 shrink-0" />
          <span>
            {t.missingCommission} closed or live {t.missingCommission === 1 ? 'deal has' : 'deals have'} no commission recorded,
            so {t.missingCommission === 1 ? 'it is' : 'they are'} not in earned or owed. Set a % on the deal, or a rate for its property.
          </span>
        </p>
      ) : null}

      <div className="flex flex-wrap items-center gap-2 text-sm">
        {data.rates.length ? <span className="text-gray-600">Rate by property:</span> : null}
        {data.rates.map((r) => (
          <Chip key={r.projectId} variant="flat" color="primary">
            {canEdit ? (
              <button type="button" className="font-medium" aria-label={`Change or remove the rate at ${r.projectName}`}
                onClick={() => setDialog({ kind: 'rate', projectId: r.projectId, ratePct: r.ratePct, notes: r.notes })}>
                {r.projectName} {r.ratePct}%
              </button>
            ) : <span className="font-medium">{r.projectName} {r.ratePct}%</span>}
          </Chip>
        ))}
        <span className="text-gray-600">{rateSummary(data)}</span>
      </div>

      {data.deals.length === 0 ? null : narrow ? (
        <ul className="space-y-2" aria-label={`${brokerName}'s deals`}>
          {data.deals.map((d) => <DealCard key={d.key} deal={d} canEdit={canEdit} onDialog={setDialog} />)}
        </ul>
      ) : null}
      {data.deals.length === 0 ? (
        <p className="text-sm text-gray-600 py-2">
          No sales or leases are credited to {brokerName} yet.{canEdit ? ' "Tag a deal" credits them with the deal on a unit or a building.' : ''}
        </p>
      ) : narrow ? null : (
        <div className="overflow-x-auto rounded-md border border-gray-200 bg-white">
          <table className="w-full text-sm">
            <thead>
              <tr className="text-left text-[11px] uppercase tracking-wide text-gray-500 bg-gray-50">
                <th scope="col" className="px-3 py-2">Property</th>
                <th scope="col" className="px-3 py-2">Deal</th>
                <th scope="col" className="px-3 py-2 text-right">Value</th>
                <th scope="col" className="px-3 py-2">Commission</th>
                <th scope="col" className="px-3 py-2 text-right">Paid / owed</th>
                {canEdit ? <th scope="col" className="px-3 py-2"><span className="sr-only">Actions</span></th> : null}
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-100">
              {data.deals.map((d) => (
                <DealRow key={d.key} deal={d} canEdit={canEdit} onDialog={setDialog} />
              ))}
            </tbody>
          </table>
        </div>
      )}

      {data.leads.length > 0 ? (
        <div>
          <h4 className="text-xs font-semibold uppercase tracking-wide text-gray-600 mb-1">
            Leads brought{t.leads > data.leads.length ? ` (latest ${data.leads.length} of ${t.leads})` : ''}
          </h4>
          <ul className="flex flex-wrap gap-2">
            {data.leads.map((l) => (
              <li key={l.id}>
                <Link to={`/leads?lead=${l.id}`} className="inline-flex items-center gap-1.5 rounded-md border border-gray-200 bg-white px-2 py-1 text-xs text-gray-800 hover:border-gray-300">
                  <span className="font-medium">{l.name}</span>
                  <span className="text-gray-600">{l.project.name}{l.unit ? ` · Unit ${l.unit.unitNumber}` : ''} · {l.status.toLowerCase().replace(/_/g, ' ')}</span>
                </Link>
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      <RateModal brokerId={brokerId} data={data} dialog={dialog?.kind === 'rate' ? dialog : null} onClose={() => setDialog(null)} />
      <TagModal brokerId={brokerId} brokerName={brokerName} open={dialog?.kind === 'tag'} onClose={() => setDialog(null)} />
      <PctModal brokerId={brokerId} deal={dialog?.kind === 'pct' ? dialog.deal : null} onClose={() => setDialog(null)} />
      <PaymentModal deal={dialog?.kind === 'payment' ? dialog.deal : null} onClose={() => setDialog(null)} />
      <PaidModal target={dialog?.kind === 'paid' ? dialog : null} onClose={() => setDialog(null)} />
    </div>
  );
}

function Figure({ label, value, tone }: { label: string; value: string; tone?: string }) {
  return (
    <div>
      <dt className="text-[11px] uppercase tracking-wide text-gray-500">{label}</dt>
      <dd className={`font-semibold ${tone ?? 'text-gray-900'}`}>{value}</dd>
    </div>
  );
}

type DealProps = { deal: BrokerDeal; canEdit: boolean; onDialog: (d: Dialog) => void };

function Place({ deal: d }: { deal: BrokerDeal }) {
  const href = d.unit ? `/projects/${d.project.id}/units/${d.unit.id}` : d.building ? `/projects/${d.project.id}/buildings/${d.building.id}` : null;
  return (
    <>
      <span className="block font-medium text-gray-900">{d.project.name}</span>
      {href ? (
        <Link to={href} className="text-xs text-blue-700 hover:underline">{placeText(d)}</Link>
      ) : <span className="text-xs text-gray-600">{placeText(d)}</span>}
    </>
  );
}

function Party({ deal: d }: { deal: BrokerDeal }) {
  return (
    <>
      <span className="flex flex-wrap items-center gap-1.5">
        <Chip size="sm" variant="flat" color={d.kind === 'SALE' ? 'secondary' : 'primary'} className="h-5 text-[11px]">
          {d.kind === 'SALE' ? 'Sale' : 'Lease'}
        </Chip>
        <span className="text-gray-900">{d.party}</span>
      </span>
      <span className="block text-xs text-gray-600">{STATUS[d.status] ?? d.status}{d.date ? ` · ${day(d.date)}` : ''}</span>
    </>
  );
}

function Value({ deal: d }: { deal: BrokerDeal }) {
  if (d.value == null) return <span className="text-gray-600">—</span>;
  if (d.kind === 'SALE') return <span className="text-gray-900">{fmt(d.value)}</span>;
  return (
    <>
      <span className="block text-gray-900">{fmt(d.value)}<span className="text-xs text-gray-500">/mo</span></span>
      {d.termMonths ? <span className="block text-xs text-gray-600">{d.termMonths} months</span> : null}
    </>
  );
}

function Commission({ deal: d, canEdit, onDialog }: DealProps) {
  return (
    <>
      <span className={`block font-medium ${d.commission == null ? 'text-gray-600' : 'text-gray-900'}`}>
        {d.commission == null ? 'Not recorded' : fmt(d.commission)}
      </span>
      <span className="block text-xs text-gray-600">{commissionLine(d)}</span>
      {d.installments.length ? (
        <ul className="mt-1 space-y-0.5">
          {d.installments.map((i, n) => (
            <li key={i.id} className="flex flex-wrap items-center gap-x-2 text-xs">
              <span className="text-gray-700">{ordinal(n + 1)} payment {fmt(i.amount)}</span>
              {i.paidAt ? (
                <span className="text-emerald-700">paid {day(i.paidAt)}</span>
              ) : canEdit ? (
                <Button size="sm" variant="light" color="primary" className="h-6 min-w-0 px-1.5"
                  onPress={() => onDialog({ kind: 'paid', deal: d, installmentId: i.id, label: `${ordinal(n + 1)} payment, ${fmt(i.amount)}` })}>
                  Mark paid
                </Button>
              ) : <span className="text-gray-600">not paid</span>}
            </li>
          ))}
        </ul>
      ) : null}
    </>
  );
}

function PaidOwed({ deal: d }: { deal: BrokerDeal }) {
  if (!d.earned) {
    const why = d.status === 'CANCELLED' ? 'Deal cancelled'
      : d.commission == null && (d.status === 'CLOSED' || d.status === 'ACTIVE') ? 'Not counted yet' : 'Not earned yet';
    return <span className="text-xs text-gray-600">{why}</span>;
  }
  const settled = d.commission != null && d.owed <= 0 && d.installments.length > 0;
  return (
    <>
      <span className="block text-gray-900">{fmt(d.paid)} paid</span>
      <span className={`block text-xs ${d.owed > 0 ? 'text-rose-700' : 'text-emerald-700'}`}>
        {d.owed > 0 ? `${fmt(d.owed)} owed` : settled ? 'Paid in full' : 'Nothing owed'}
      </span>
    </>
  );
}

function Actions({ deal: d, onDialog, align }: DealProps & { align: 'end' | 'start' }) {
  return (
    <div className={`flex gap-1 ${align === 'end' ? 'flex-col items-end' : 'flex-wrap items-center'}`}>
      {d.status !== 'CANCELLED' ? (
        <Button size="sm" variant={d.commission == null ? 'flat' : 'light'} color="primary" onPress={() => onDialog({ kind: 'pct', deal: d })}>
          {d.commission == null ? 'Set %' : 'Change %'}
        </Button>
      ) : null}
      {d.commission != null ? (
        <Button size="sm" variant="light" onPress={() => onDialog({ kind: 'payment', deal: d })}>Add payment</Button>
      ) : null}
    </div>
  );
}

function DealRow(props: DealProps) {
  const { deal: d, canEdit } = props;
  return (
    <tr className="align-top">
      <td className="px-3 py-2"><Place deal={d} /></td>
      <td className="px-3 py-2"><Party deal={d} /></td>
      <td className="px-3 py-2 text-right whitespace-nowrap"><Value deal={d} /></td>
      <td className="px-3 py-2"><Commission {...props} /></td>
      <td className="px-3 py-2 text-right whitespace-nowrap"><PaidOwed deal={d} /></td>
      {canEdit ? <td className="px-3 py-2 text-right whitespace-nowrap"><Actions {...props} align="end" /></td> : null}
    </tr>
  );
}

/** The same deal stacked for a phone, where six columns would scroll sideways. */
function DealCard(props: DealProps) {
  const { deal: d, canEdit } = props;
  return (
    <li className="rounded-md border border-gray-200 bg-white p-3 space-y-2 text-sm">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0"><Place deal={d} /></div>
        <div className="text-right shrink-0"><Value deal={d} /></div>
      </div>
      <div><Party deal={d} /></div>
      <div className="flex items-start justify-between gap-3 border-t border-gray-100 pt-2">
        <div className="min-w-0"><Commission {...props} /></div>
        <div className="text-right shrink-0"><PaidOwed deal={d} /></div>
      </div>
      {canEdit ? <Actions {...props} align="start" /> : null}
    </li>
  );
}

// ─────── Rate for a property ───────

function RateModal({ brokerId, data, dialog, onClose }: {
  brokerId: string; data: BrokerDealsData;
  dialog: { projectId?: string; ratePct?: number; notes?: string | null } | null; onClose: () => void;
}) {
  const setRate = useSetBrokerRate();
  const removeRate = useRemoveBrokerRate();
  const { data: projectsData } = useProjects();
  const projects: any[] = Array.isArray(projectsData) ? projectsData : (projectsData as any)?.data ?? [];
  const [form, setForm] = useState({ projectId: '', ratePct: '', notes: '' });
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (!dialog) return;
    setForm({ projectId: dialog.projectId ?? '', ratePct: dialog.ratePct != null ? String(dialog.ratePct) : '', notes: dialog.notes ?? '' });
    setError(null);
  }, [dialog]);

  const save = async () => {
    const pct = Number(form.ratePct);
    if (!form.projectId) return setError('Pick the property');
    if (form.ratePct === '' || !(pct >= 0 && pct <= 100)) return setError('Enter a rate between 0 and 100');
    try {
      await setRate.mutateAsync({ brokerId, projectId: form.projectId, ratePct: pct, notes: form.notes || undefined });
      addToast({ title: 'Rate saved', color: 'success' });
      onClose();
    } catch (e) {
      setError(errMsg(e, 'Could not save the rate'));
    }
  };

  const remove = async () => {
    if (!dialog?.projectId) return;
    try {
      await removeRate.mutateAsync({ brokerId, projectId: dialog.projectId });
      addToast({ title: 'Rate removed', color: 'success' });
      onClose();
    } catch (e) {
      setError(errMsg(e, 'Could not remove the rate'));
    }
  };

  const existing = data.rates.find((r) => r.projectId === form.projectId);
  return (
    <Modal isOpen={!!dialog} onClose={onClose} size="md">
      <ModalContent>
        <ModalHeader>{dialog?.projectId ? 'Change the rate at a property' : 'Rate for a property'}</ModalHeader>
        <ModalBody className="gap-3">
          <p className="text-sm text-gray-600">
            Used for this broker's deals at the property when the deal has no % of its own, in place of their default rate.
            Deals that already have a commission recorded keep it until their % is changed.
            {dialog?.projectId ? ' Removing it puts their deals here back on the default rate.' : ''}
          </p>
          <Select
            size="sm" label="Property" isDisabled={!!dialog?.projectId}
            selectedKeys={form.projectId ? [form.projectId] : []}
            onSelectionChange={(k) => setForm((f) => ({ ...f, projectId: (Array.from(k)[0] as string) || '' }))}
          >
            {projects.map((p) => <SelectItem key={p.id}>{p.name}</SelectItem>)}
          </Select>
          {existing && !dialog?.projectId ? (
            <p className="text-xs text-amber-700">This property already has a rate of {existing.ratePct}%; saving replaces it.</p>
          ) : null}
          <Input size="sm" type="number" min={0} max={100} step="0.01" label="Commission rate (%)"
            value={form.ratePct} onValueChange={(v) => setForm((f) => ({ ...f, ratePct: v }))} />
          <Textarea size="sm" label="Note" placeholder="Optional, for example where the rate was agreed"
            value={form.notes} onValueChange={(v) => setForm((f) => ({ ...f, notes: v }))} />
          <FormError message={error} />
        </ModalBody>
        <ModalFooter>
          {dialog?.projectId ? (
            <Button variant="light" color="danger" className="mr-auto" onPress={remove} isLoading={removeRate.isPending}>
              Remove rate
            </Button>
          ) : null}
          <Button variant="light" onPress={onClose}>Cancel</Button>
          <Button color="primary" onPress={save} isLoading={setRate.isPending}>Save rate</Button>
        </ModalFooter>
      </ModalContent>
    </Modal>
  );
}

// ─────── Tag a deal ───────

function TagModal({ brokerId, brokerName, open, onClose }: { brokerId: string; brokerName: string; open: boolean; onClose: () => void }) {
  const { hasPermission } = useAuthStore();
  const canSale = hasPermission('sales:edit');
  const canLease = hasPermission('lease:edit');
  const tag = useTagBrokerDeals();
  const { data: projectsData } = useProjects();
  const projects: any[] = Array.isArray(projectsData) ? projectsData : (projectsData as any)?.data ?? [];
  const [projectId, setProjectId] = useState('');
  const [kind, setKind] = useState<'SALE' | 'LEASE'>(canSale ? 'SALE' : 'LEASE');
  const [scope, setScope] = useState<'UNITS' | 'BUILDING'>('UNITS');
  const [buildingId, setBuildingId] = useState('');
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [search, setSearch] = useState('');
  const [result, setResult] = useState<BrokerTagResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const { data: buildingsData } = useBuildings(projectId);
  const buildings: any[] = Array.isArray(buildingsData) ? buildingsData : (buildingsData as any)?.data ?? [];
  const unitsQ = useUnits(projectId);
  const units: any[] = useMemo(() => {
    const all: any[] = Array.isArray(unitsQ.data) ? unitsQ.data : (unitsQ.data as any)?.data ?? [];
    const s = search.trim().toLowerCase();
    return all
      .filter((u) => !u.deletedAt && !u.mergedIntoId)
      .filter((u) => !s || `${u.unitNumber} ${u.building?.name ?? ''}`.toLowerCase().includes(s))
      .sort((a, b) => (a.building?.name ?? '').localeCompare(b.building?.name ?? '')
        || String(a.unitNumber).localeCompare(String(b.unitNumber), undefined, { numeric: true }));
  }, [unitsQ.data, search]);

  useEffect(() => {
    if (!open) return;
    setProjectId(''); setScope('UNITS'); setBuildingId(''); setPicked(new Set()); setSearch('');
    setResult(null); setError(null); setKind(canSale ? 'SALE' : 'LEASE');
  }, [open, canSale]);
  useEffect(() => { setPicked(new Set()); setBuildingId(''); setResult(null); }, [projectId]);

  const toggle = (id: string) => setPicked((p) => {
    const next = new Set(p);
    if (next.has(id)) next.delete(id); else next.add(id);
    return next;
  });

  const submit = async (replace = false, onlyUnits?: string[]) => {
    setError(null);
    if (!projectId) return setError('Pick the property');
    if (scope === 'UNITS' && picked.size === 0 && !onlyUnits) return setError('Pick at least one unit');
    if (scope === 'BUILDING' && !buildingId) return setError('Pick the building');
    try {
      const res = await tag.mutateAsync({
        brokerId, projectId, kind, replace,
        ...(scope === 'UNITS' ? { unitIds: onlyUnits ?? [...picked] } : { buildingId }),
      });
      setResult((prev) => (replace && prev
        ? { ...res, linked: [...prev.linked, ...res.linked], already: prev.already, missing: prev.missing }
        : res));
      if (res.linked.length) addToast({ title: `${brokerName} credited on ${res.linked.join(', ')}`, color: 'success' });
    } catch (e) {
      setError(errMsg(e, 'Could not tag the deal'));
    }
  };

  const labelToUnit = new Map(units.map((u) => [`Unit ${u.unitNumber}`, u.id]));
  const conflictUnits = result?.conflicts.map((c) => labelToUnit.get(c.label)).filter(Boolean) as string[] | undefined;
  const need = kind === 'SALE' ? 'sale' : 'lease';

  return (
    <Modal isOpen={open} onClose={onClose} size="2xl">
      <ModalContent>
        <ModalHeader className="flex flex-col gap-0.5">
          <span>Tag a deal to {brokerName}</span>
          <span className="text-sm font-normal text-gray-600">Credits the broker on the sale or lease already recorded on each unit.</span>
        </ModalHeader>
        <ModalBody className="gap-3">
          {result ? (
            <TagResult result={result} need={need} projectId={projectId} brokerId={brokerId}
              onReplace={conflictUnits?.length || (scope === 'BUILDING' && result.conflicts.length)
                ? () => submit(true, scope === 'UNITS' ? conflictUnits : undefined) : undefined}
              replacing={tag.isPending} />
          ) : (
            <>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <Select size="sm" label="Property" selectedKeys={projectId ? [projectId] : []}
                  onSelectionChange={(k) => setProjectId((Array.from(k)[0] as string) || '')}>
                  {projects.map((p) => <SelectItem key={p.id}>{p.name}</SelectItem>)}
                </Select>
                <Select size="sm" label="Deal" selectedKeys={[kind]} disallowEmptySelection
                  disabledKeys={[...(canSale ? [] : ['SALE']), ...(canLease ? [] : ['LEASE'])]}
                  onSelectionChange={(k) => setKind((Array.from(k)[0] as 'SALE' | 'LEASE') || 'SALE')}>
                  <SelectItem key="SALE">Sale</SelectItem>
                  <SelectItem key="LEASE">Lease</SelectItem>
                </Select>
              </div>
              <div className="flex flex-wrap gap-1.5" role="group" aria-label="Units or building">
                {(['UNITS', 'BUILDING'] as const).map((s) => (
                  <button key={s} type="button" aria-pressed={scope === s} onClick={() => setScope(s)}
                    className={`px-3 py-1 rounded-full text-xs font-medium border ${scope === s ? 'bg-primary text-white border-primary' : 'bg-white text-gray-700 border-gray-200'}`}>
                    {s === 'UNITS' ? 'One or more units' : 'A whole building'}
                  </button>
                ))}
              </div>
              {!projectId ? (
                <p className="text-sm text-gray-600">Pick the property first.</p>
              ) : scope === 'BUILDING' ? (
                <Select size="sm" label="Building" selectedKeys={buildingId ? [buildingId] : []}
                  description={`For a ${need} of the whole building, not of its units one by one.`}
                  onSelectionChange={(k) => setBuildingId((Array.from(k)[0] as string) || '')}>
                  {buildings.map((b) => <SelectItem key={b.id}>{b.name}</SelectItem>)}
                </Select>
              ) : (
                <div className="space-y-2">
                  <Input size="sm" aria-label="Find a unit" placeholder="Find a unit or building…" value={search} onValueChange={setSearch} />
                  {unitsQ.isLoading ? <Spinner size="sm" aria-label="Loading units" /> : units.length === 0 ? (
                    <p className="text-sm text-gray-600">No units match.</p>
                  ) : (
                    <ul className="max-h-64 overflow-y-auto rounded-md border border-gray-200 divide-y divide-gray-100">
                      {units.map((u) => (
                        <li key={u.id} className="px-3 py-1.5">
                          <Checkbox size="sm" isSelected={picked.has(u.id)} onValueChange={() => toggle(u.id)}>
                            <span className="text-sm text-gray-900">Unit {u.unitNumber}</span>
                            <span className="text-xs text-gray-600"> · {u.building?.name} · {String(u.status ?? '').toLowerCase().replace(/_/g, ' ')}</span>
                          </Checkbox>
                        </li>
                      ))}
                    </ul>
                  )}
                  {picked.size ? <p className="text-xs text-gray-600">{picked.size} {picked.size === 1 ? 'unit' : 'units'} picked</p> : null}
                </div>
              )}
            </>
          )}
          <FormError message={error} />
        </ModalBody>
        <ModalFooter>
          {result ? (
            <>
              <Button variant="light" onPress={() => setResult(null)}>Tag more</Button>
              <Button color="primary" onPress={onClose}>Done</Button>
            </>
          ) : (
            <>
              <Button variant="light" onPress={onClose}>Cancel</Button>
              <Button color="primary" onPress={() => submit(false)} isLoading={tag.isPending}>Tag</Button>
            </>
          )}
        </ModalFooter>
      </ModalContent>
    </Modal>
  );
}

export function TagResult({ result: r, need, projectId, brokerId, onReplace, replacing }: {
  result: BrokerTagResult; need: 'sale' | 'lease'; projectId: string; brokerId: string;
  onReplace?: () => void; replacing: boolean;
}) {
  return (
    <div className="space-y-3 text-sm">
      {r.linked.length ? <p className="text-emerald-700">Credited: {r.linked.join(', ')}.</p> : null}
      {r.already.length ? <p className="text-gray-700">Already credited to this broker: {r.already.join(', ')}.</p> : null}
      {r.conflicts.length ? (
        <div className="rounded-md border border-amber-200 bg-amber-50 px-3 py-2 space-y-2">
          <p className="text-amber-700">
            Credited to another broker, so left as they are:{' '}
            {r.conflicts.map((c) => `${c.label} (${c.broker})`).join(', ')}.
          </p>
          {onReplace ? (
            <Button size="sm" color="warning" variant="flat" onPress={onReplace} isLoading={replacing}>
              Move {r.conflicts.length === 1 ? 'it' : 'them'} to this broker
            </Button>
          ) : null}
        </div>
      ) : null}
      {r.missing.length ? (
        <div className="space-y-1">
          <p className="text-gray-700">No {need} is recorded on these yet. Record it with this broker picked:</p>
          <ul className="flex flex-wrap gap-2">
            {r.missing.map((m) => (
              <li key={m.label}>
                {m.unitId ? (
                  <Button as={Link} size="sm" variant="flat" color="primary" endContent={<FiArrowRight />}
                    to={`/projects/${projectId}/units/${m.unitId}?record=${need}&broker=${brokerId}`}>
                    Record the {need} on {m.label}
                  </Button>
                ) : (
                  <Button as={Link} size="sm" variant="flat" endContent={<FiArrowRight />}
                    to={`/projects/${projectId}/buildings/${m.buildingId}`}>
                    Open {m.label}
                  </Button>
                )}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      {!r.linked.length && !r.already.length && !r.conflicts.length && !r.missing.length ? (
        <p className="text-gray-700">Nothing to tag.</p>
      ) : null}
    </div>
  );
}

// ─────── The deal's own % ───────

function PctModal({ brokerId, deal, onClose }: { brokerId: string; deal: BrokerDeal | null; onClose: () => void }) {
  const save = useSetBrokerDealCommission();
  const [pct, setPct] = useState('');
  const [basis, setBasis] = useState('');
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (!deal) return;
    setPct(deal.pct != null ? String(deal.pct) : '');
    setBasis(deal.basis && deal.basis !== 'FLAT' ? deal.basis : '');
    setError(null);
  }, [deal]);

  const submit = async () => {
    if (!deal) return;
    const n = Number(pct);
    if (pct === '' || !(n >= 0 && n <= 100)) return setError('Enter a rate between 0 and 100');
    if (deal.kind === 'LEASE' && !basis) return setError("Say what the % is of");
    try {
      await save.mutateAsync({ brokerId, kind: deal.kind, dealId: deal.id, pct: n, basis: deal.kind === 'LEASE' ? basis : undefined });
      addToast({ title: 'Commission updated', color: 'success' });
      onClose();
    } catch (e) {
      setError(errMsg(e, 'Could not set the commission'));
    }
  };

  const willStamp = deal && (deal.kind === 'SALE' ? deal.status === 'CLOSED' : deal.status === 'ACTIVE');
  return (
    <Modal isOpen={!!deal} onClose={onClose} size="md">
      <ModalContent>
        <ModalHeader className="flex flex-col gap-0.5">
          <span>Commission on this {deal?.kind === 'SALE' ? 'sale' : 'lease'}</span>
          {deal ? <span className="text-sm font-normal text-gray-600">{deal.party} · {placeText(deal)}</span> : null}
        </ModalHeader>
        <ModalBody className="gap-3">
          <Input size="sm" type="number" min={0} max={100} step="0.01" label="Commission (%)"
            value={pct} onValueChange={setPct}
            description={deal?.kind === 'SALE' && deal.value != null && pct !== '' ? `${fmt((deal.value * Number(pct)) / 100)} on ${fmt(deal.value)}` : undefined} />
          {deal?.kind === 'LEASE' ? (
            <Select size="sm" label="% of" selectedKeys={basis ? [basis] : []}
              onSelectionChange={(k) => setBasis((Array.from(k)[0] as string) || '')}>
              <SelectItem key="FIRST_MONTH_RENT">The first month's rent</SelectItem>
              <SelectItem key="TOTAL_TERM_RENT">The whole term's rent</SelectItem>
            </Select>
          ) : null}
          <p className="text-xs text-gray-600">
            {willStamp
              ? 'The commission is worked out now and its unpaid payment is updated to match.'
              : deal?.kind === 'SALE'
                ? 'Saved on the sale; the commission is worked out when it closes.'
                : 'Saved on the lease; the commission is worked out when it goes live.'}
          </p>
          <FormError message={error} />
        </ModalBody>
        <ModalFooter>
          <Button variant="light" onPress={onClose}>Cancel</Button>
          <Button color="primary" onPress={submit} isLoading={save.isPending}>Save</Button>
        </ModalFooter>
      </ModalContent>
    </Modal>
  );
}

// ─────── Commission payments ───────

function PaymentModal({ deal, onClose }: { deal: BrokerDeal | null; onClose: () => void }) {
  const add = useAddCommissionInstallment();
  const [form, setForm] = useState({ amount: '', paidAt: '', notes: '' });
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (!deal) return;
    setForm({ amount: deal.owed > 0 ? String(deal.owed) : '', paidAt: '', notes: '' });
    setError(null);
  }, [deal]);

  const submit = async () => {
    if (!deal) return;
    const amount = Number(form.amount);
    if (!(amount > 0)) return setError('Enter the amount');
    if (form.paidAt && form.paidAt > localToday()) return setError('The day paid cannot be after today');
    try {
      await add.mutateAsync({ kind: deal.kind, dealId: deal.id, amount, paidAt: form.paidAt ? asDay(form.paidAt) : undefined, notes: form.notes || undefined });
      addToast({ title: form.paidAt ? 'Payment recorded' : 'Payment added, not paid yet', color: 'success' });
      onClose();
    } catch (e) {
      setError(errMsg(e, 'Could not add the payment'));
    }
  };

  return (
    <Modal isOpen={!!deal} onClose={onClose} size="md">
      <ModalContent>
        <ModalHeader className="flex flex-col gap-0.5">
          <span>Add a commission payment</span>
          {deal ? <span className="text-sm font-normal text-gray-600">{deal.party} · {placeText(deal)} · {fmt(deal.owed)} owed</span> : null}
        </ModalHeader>
        <ModalBody className="gap-3">
          <p className="text-sm text-gray-600">
            For a commission paid in parts. Leave the day blank for a payment agreed but not made yet.
          </p>
          <Input size="sm" type="number" min={0} step="0.01" label="Amount ($)" value={form.amount} onValueChange={(v) => setForm((f) => ({ ...f, amount: v }))} />
          <Input size="sm" type="date" label="Day paid" max={localToday()} value={form.paidAt} onValueChange={(v) => setForm((f) => ({ ...f, paidAt: v }))} />
          <Textarea size="sm" label="Note" value={form.notes} onValueChange={(v) => setForm((f) => ({ ...f, notes: v }))} />
          <FormError message={error} />
        </ModalBody>
        <ModalFooter>
          <Button variant="light" onPress={onClose}>Cancel</Button>
          <Button color="primary" onPress={submit} isLoading={add.isPending}>Add payment</Button>
        </ModalFooter>
      </ModalContent>
    </Modal>
  );
}

function PaidModal({ target, onClose }: { target: { deal: BrokerDeal; installmentId: string; label: string } | null; onClose: () => void }) {
  const mark = useMarkCommissionInstallmentPaid();
  const [paidAt, setPaidAt] = useState('');
  const [error, setError] = useState<string | null>(null);
  useEffect(() => { if (target) { setPaidAt(localToday()); setError(null); } }, [target]);

  const submit = async () => {
    if (!target) return;
    if (!paidAt) return setError('Enter the day it was paid');
    if (paidAt > localToday()) return setError('The day paid cannot be after today');
    try {
      await mark.mutateAsync({ installmentId: target.installmentId, paidAt: asDay(paidAt) });
      addToast({ title: 'Marked paid', color: 'success' });
      onClose();
    } catch (e) {
      setError(errMsg(e, 'Could not mark it paid'));
    }
  };

  return (
    <Modal isOpen={!!target} onClose={onClose} size="sm">
      <ModalContent>
        <ModalHeader className="flex flex-col gap-0.5">
          <span>Mark paid</span>
          {target ? <span className="text-sm font-normal text-gray-600">{target.label} · {target.deal.party}</span> : null}
        </ModalHeader>
        <ModalBody className="gap-3">
          <Input size="sm" type="date" label="Day paid" max={localToday()} value={paidAt} onValueChange={setPaidAt} />
          <FormError message={error} />
        </ModalBody>
        <ModalFooter>
          <Button variant="light" onPress={onClose}>Cancel</Button>
          <Button color="primary" onPress={submit} isLoading={mark.isPending}>Mark paid</Button>
        </ModalFooter>
      </ModalContent>
    </Modal>
  );
}

