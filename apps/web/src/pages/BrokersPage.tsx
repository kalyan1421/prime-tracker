import { Fragment, useMemo, useState } from 'react';
import {
  Card, CardBody, Button, Chip, Input, Textarea,
  ModalContent, ModalHeader, ModalBody, ModalFooter, useDisclosure, addToast,
} from '@heroui/react';
import { Modal } from '../components/AppModal';
import { FiBriefcase, FiPlus, FiEdit2, FiTrash2, FiChevronRight } from 'react-icons/fi';
import {
  useBrokers, useBrokerReport, useCreateBroker, useUpdateBroker, useDeleteBroker,
} from '../hooks/useApi';
import { fmt, errMsg } from '../utils/fmt';
import { StatCard, LoadingState, EmptyState, PermissionGate } from '../components/ui';
import { BrokerDealsPanel } from '../components/BrokerDealsPanel';
import { useMediaQuery } from '../hooks/useMediaQuery';


const EMPTY: Record<string, string> = { name: '', company: '', email: '', phone: '', commissionRate: '', commissionFlat: '', notes: '' };

export default function BrokersPage() {
  const { data: brokersData, isLoading } = useBrokers(true);
  const { data: reportData } = useBrokerReport();
  const create = useCreateBroker();
  const update = useUpdateBroker();
  const del = useDeleteBroker();
  const { isOpen, onOpen, onClose } = useDisclosure();

  const brokers: any[] = Array.isArray(brokersData) ? brokersData : [];
  const reportMap = useMemo(
    () => new Map((Array.isArray(reportData) ? reportData : []).map((r: any) => [r.brokerId, r])),
    [reportData],
  );

  const totals = useMemo(() => {
    const rows = Array.isArray(reportData) ? reportData : [];
    return {
      brokers: brokers.length,
      leads: rows.reduce((s: number, r: any) => s + (r.leads ?? 0), 0),
      earned: rows.reduce((s: number, r: any) => s + (r.totalCommissionEarned ?? 0), 0),
      owed: rows.reduce((s: number, r: any) => s + (r.totalCommissionOwed ?? 0), 0),
    };
  }, [reportData, brokers.length]);

  // One broker open at a time keeps the page short enough to compare rows.
  const [openId, setOpenId] = useState<string | null>(null);
  const toggle = (id: string) => setOpenId((cur) => (cur === id ? null : id));
  // Phones get a card per broker: a table row's panel would be as wide as the table.
  const narrow = useMediaQuery('(max-width: 767px)');

  const [editId, setEditId] = useState<string | null>(null);
  const [form, setForm] = useState<Record<string, string>>(EMPTY);
  const set = (k: string) => (e: any) => setForm((f) => ({ ...f, [k]: e.target.value }));

  const openCreate = () => { setEditId(null); setForm(EMPTY); onOpen(); };
  const openEdit = (b: any) => {
    setEditId(b.id);
    setForm({
      name: b.name || '', company: b.company || '', email: b.email || '', phone: b.phone || '',
      commissionRate: b.commissionRate != null ? String(b.commissionRate) : '',
      commissionFlat: b.commissionFlat != null ? String(b.commissionFlat) : '',
      notes: b.notes || '',
    });
    onOpen();
  };

  const save = async () => {
    if (!form.name.trim()) return addToast({ title: 'Name is required', color: 'warning' });
    const data: Record<string, any> = {
      name: form.name.trim(),
      company: form.company || undefined,
      email: form.email || undefined,
      phone: form.phone || undefined,
      commissionRate: form.commissionRate ? Number(form.commissionRate) : undefined,
      commissionFlat: form.commissionFlat ? Number(form.commissionFlat) : undefined,
      notes: form.notes || undefined,
    };
    try {
      if (editId) await update.mutateAsync({ id: editId, data });
      else await create.mutateAsync(data);
      addToast({ title: editId ? 'Broker updated' : 'Broker added', color: 'success' });
      onClose();
    } catch (e) {
      addToast({ title: errMsg(e, 'Failed to save broker'), color: 'danger' });
    }
  };

  if (isLoading) return <LoadingState message="Loading brokers…" />;

  return (
    <div className="space-y-5">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2">
          <FiBriefcase className="text-2xl text-indigo-600" />
          <h1 className="text-2xl font-bold">Brokers</h1>
        </div>
        <PermissionGate permission="broker:edit">
          <Button color="primary" startContent={<FiPlus />} onPress={openCreate}>Add broker</Button>
        </PermissionGate>
      </div>

      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <StatCard label="Brokers" value={String(totals.brokers)} />
        <StatCard label="Leads brought" value={String(totals.leads)} />
        <StatCard label="Commission earned" value={fmt(totals.earned)} />
        <StatCard label="Still owed" value={fmt(totals.owed)} />
      </div>

      {brokers.length === 0 ? (
        <EmptyState title="No brokers yet" message="Add the brokers who bring you leads to track their deals and commissions." />
      ) : narrow ? (
        <ul className="space-y-3">
          {brokers.map((b) => {
            const r: any = reportMap.get(b.id) || {};
            const open = openId === b.id;
            return (
              <li key={b.id}>
                <Card shadow="sm">
                  <CardBody className="gap-3">
                    <div className="flex items-start justify-between gap-2">
                      <button type="button" className="flex items-start gap-2 text-left min-w-0" aria-expanded={open}
                        aria-controls={`broker-deals-${b.id}`} onClick={() => toggle(b.id)}>
                        <FiChevronRight className={`mt-1 shrink-0 text-gray-500 transition-transform ${open ? 'rotate-90' : ''}`} />
                        <span className="min-w-0">
                          <span className="font-medium text-gray-900 flex items-center gap-2">
                            {b.name}
                            {!b.isActive && <Chip size="sm" variant="flat" color="default">inactive</Chip>}
                          </span>
                          <span className="block text-xs text-gray-600 truncate">{b.company || b.email || b.phone || ''}</span>
                        </span>
                      </button>
                      <RowActions broker={b} onEdit={openEdit} onDelete={(x) => { if (confirm(`Delete broker "${x.name}"?`)) del.mutate(x.id); }} />
                    </div>
                    {/* The open panel has the same figures and more. */}
                    {!open ? (
                      <dl className="grid grid-cols-3 gap-2 text-sm">
                        <Mini label="Rate" value={rateText(b)} />
                        <Mini label="Leads" value={String(r.leads ?? 0)} />
                        <Mini label="Deals" value={String((r.closedSales ?? 0) + (r.leasesSigned ?? 0))} />
                        <Mini label="Earned" value={fmt(r.totalCommissionEarned ?? 0)} />
                        <Mini label="Owed" value={fmt(r.totalCommissionOwed ?? 0)} tone={(r.totalCommissionOwed ?? 0) > 0 ? 'text-rose-700' : undefined} />
                      </dl>
                    ) : null}
                    {open ? (
                      <div id={`broker-deals-${b.id}`} className="border-t border-gray-100 pt-3">
                        <BrokerDealsPanel brokerId={b.id} brokerName={b.name} />
                      </div>
                    ) : null}
                  </CardBody>
                </Card>
              </li>
            );
          })}
        </ul>
      ) : (
        <Card shadow="sm">
          <CardBody className="overflow-x-auto p-0">
            <table className="w-full text-sm">
              <thead className="bg-gray-50 text-gray-500 text-xs uppercase">
                <tr>
                  <th scope="col" className="text-left px-4 py-3">Broker</th>
                  <th scope="col" className="text-left px-4 py-3">Default rate</th>
                  <th scope="col" className="text-right px-4 py-3">Leads</th>
                  <th scope="col" className="text-right px-4 py-3">Deals</th>
                  <th scope="col" className="text-right px-4 py-3">Closed sale value</th>
                  <th scope="col" className="text-right px-4 py-3">Commission earned</th>
                  <th scope="col" className="text-right px-4 py-3">Still owed</th>
                  <th scope="col" className="px-4 py-3"><span className="sr-only">Actions</span></th>
                </tr>
              </thead>
              <tbody>
                {brokers.map((b) => {
                  const r: any = reportMap.get(b.id) || {};
                  const open = openId === b.id;
                  const sales = r.closedSales ?? 0;
                  const leases = r.leasesSigned ?? 0;
                  return (
                    <Fragment key={b.id}>
                      <tr className={`border-t border-gray-100 ${open ? 'bg-gray-50' : ''}`}>
                        <td className="px-4 py-3">
                          <button type="button" className="flex items-start gap-2 text-left" aria-expanded={open}
                            aria-controls={`broker-deals-${b.id}`} onClick={() => toggle(b.id)}>
                            <FiChevronRight className={`mt-1 shrink-0 text-gray-500 transition-transform ${open ? 'rotate-90' : ''}`} />
                            <span>
                              <span className="font-medium text-gray-900 flex items-center gap-2">
                                {b.name}
                                {!b.isActive && <Chip size="sm" variant="flat" color="default">inactive</Chip>}
                              </span>
                              <span className="block text-xs text-gray-600">{b.company || b.email || b.phone || ''}</span>
                            </span>
                          </button>
                        </td>
                        <td className="px-4 py-3 text-gray-700">{rateText(b)}</td>
                        <td className="px-4 py-3 text-right">{r.leads ?? 0}</td>
                        <td className="px-4 py-3 text-right">
                          <span className="block">{sales + leases}</span>
                          {sales + leases > 0 ? (
                            <span className="block text-xs text-gray-600">
                              {[sales ? `${sales} ${sales === 1 ? 'sale' : 'sales'}` : null, leases ? `${leases} ${leases === 1 ? 'lease' : 'leases'}` : null].filter(Boolean).join(', ')}
                            </span>
                          ) : null}
                        </td>
                        <td className="px-4 py-3 text-right">{fmt(r.closedValue ?? 0)}</td>
                        <td className="px-4 py-3 text-right font-medium text-indigo-700">{fmt(r.totalCommissionEarned ?? 0)}</td>
                        <td className={`px-4 py-3 text-right ${(r.totalCommissionOwed ?? 0) > 0 ? 'font-medium text-rose-700' : 'text-gray-700'}`}>
                          {fmt(r.totalCommissionOwed ?? 0)}
                        </td>
                        <td className="px-4 py-3 text-right">
                          <RowActions broker={b} onEdit={openEdit} onDelete={(x) => { if (confirm(`Delete broker "${x.name}"?`)) del.mutate(x.id); }} />
                        </td>
                      </tr>
                      {open ? (
                        <tr className="bg-gray-50">
                          <td id={`broker-deals-${b.id}`} colSpan={8} className="px-4 pb-4 pt-1">
                            <BrokerDealsPanel brokerId={b.id} brokerName={b.name} />
                          </td>
                        </tr>
                      ) : null}
                    </Fragment>
                  );
                })}
              </tbody>
            </table>
          </CardBody>
        </Card>
      )}

      <Modal isOpen={isOpen} onClose={onClose} size="lg">
        <ModalContent>
          <ModalHeader>{editId ? 'Edit broker' : 'Add broker'}</ModalHeader>
          <ModalBody className="space-y-3">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <Input size="sm" label="Name" value={form.name} onChange={set('name')} isRequired />
              <Input size="sm" label="Company" value={form.company} onChange={set('company')} />
              <Input size="sm" label="Email" value={form.email} onChange={set('email')} />
              <Input size="sm" label="Phone" value={form.phone} onChange={set('phone')} />
              <Input size="sm" type="number" min={0} max={100} label="Commission rate (%)" value={form.commissionRate} onChange={set('commissionRate')} description="Used where the property has no rate of its own" />
              <Input size="sm" type="number" min={0} label="Flat fee ($)" value={form.commissionFlat} onChange={set('commissionFlat')} description="Used when no % is set" />
            </div>
            <Textarea size="sm" label="Notes" value={form.notes} onChange={set('notes')} />
          </ModalBody>
          <ModalFooter>
            <Button variant="light" onPress={onClose}>Cancel</Button>
            <Button color="primary" onPress={save} isLoading={create.isPending || update.isPending}>
              {editId ? 'Save' : 'Add'}
            </Button>
          </ModalFooter>
        </ModalContent>
      </Modal>
    </div>
  );
}

function rateText(b: any): string {
  if (b.commissionRate != null) return `${b.commissionRate}%`;
  if (b.commissionFlat != null) return `${fmt(Number(b.commissionFlat))} flat`;
  return 'Not set';
}

function Mini({ label, value, tone }: { label: string; value: string; tone?: string }) {
  return (
    <div>
      <dt className="text-[11px] uppercase tracking-wide text-gray-500">{label}</dt>
      <dd className={`font-medium ${tone ?? 'text-gray-900'}`}>{value}</dd>
    </div>
  );
}

function RowActions({ broker, onEdit, onDelete }: { broker: any; onEdit: (b: any) => void; onDelete: (b: any) => void }) {
  return (
    <PermissionGate permission="broker:edit">
      <div className="flex gap-1 justify-end">
        <Button size="sm" variant="light" isIconOnly aria-label={`Edit ${broker.name}`} onPress={() => onEdit(broker)}>
          <FiEdit2 className="text-xs" />
        </Button>
        <Button size="sm" variant="light" color="danger" isIconOnly aria-label={`Delete ${broker.name}`} onPress={() => onDelete(broker)}>
          <FiTrash2 className="text-xs" />
        </Button>
      </div>
    </PermissionGate>
  );
}
