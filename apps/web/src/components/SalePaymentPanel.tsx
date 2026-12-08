import { useState } from 'react';
import {
  Chip, Button, Input, Select, SelectItem, Progress, Textarea,
  ModalContent, ModalHeader, ModalBody, ModalFooter, useDisclosure, addToast,
} from '@heroui/react';
import { Modal } from './AppModal';
import { FiDollarSign, FiEdit2, FiX } from 'react-icons/fi';
import {
  useSalePayments, useApplyPaymentTemplate, useAddSalePayment, useLogPayment, useDeleteSalePayment, useClearSalePayments, useSeedEqualPayments,
  useUpdateSalePayment, useRemoveSaleReceipt,
} from '../hooks/useApi';
import { fmt, fmtDate, errMsg, localToday } from '../utils/fmt';
import { useAuthStore } from '../store/authStore';
import { PermissionGate, AddButton } from './ui';
import { FormError } from './FormError';

const STATUS_COLOR: Record<string, 'default' | 'primary' | 'warning' | 'success' | 'danger'> = {
  SCHEDULED: 'default',
  DUE: 'primary',
  PARTIALLY_PAID: 'warning',
  PAID: 'success',
  OVERDUE: 'danger',
  WAIVED: 'default',
};

const TRIGGERS = ['FIXED_DATE', 'ON_SIGNING', 'ON_MILESTONE', 'ON_HANDOVER'];

/** How the money came in. Matches PAYMENT_METHODS in the API's sale-payment DTO. */
const METHODS: { key: string; label: string }[] = [
  { key: 'WIRE', label: 'Wire' },
  { key: 'ACH', label: 'ACH' },
  { key: 'CHECK', label: 'Check' },
  { key: 'CASH', label: 'Cash' },
  { key: 'CARD', label: 'Card' },
  { key: 'OTHER', label: 'Other' },
];
const METHOD_LABEL = Object.fromEntries(METHODS.map((m) => [m.key, m.label]));

const EMPTY_LOG = { amount: '', paidAt: '', method: '', reference: '', notes: '' };

export function SalePaymentPanel({ saleId, salePrice }: { saleId: string; salePrice?: number }) {
  const { data, isLoading } = useSalePayments(saleId);
  const applyTemplate = useApplyPaymentTemplate();
  const addPayment = useAddSalePayment();
  const logPayment = useLogPayment();
  const del = useDeleteSalePayment();
  const clearAll = useClearSalePayments();
  const seedEqual = useSeedEqualPayments();
  const [equalCount, setEqualCount] = useState('');
  const [confirmClear, setConfirmClear] = useState(false);
  // Editing an installment instead of deleting and re-adding it. PATCH /sales/payments/:id
  // existed and nothing reached it, so correcting an amount meant removing the row — which
  // takes its logged payments with it.
  const updatePayment = useUpdateSalePayment();
  const [editId, setEditId] = useState<string | null>(null);
  const [editForm, setEditForm] = useState<{ label: string; amount: string; dueDate: string }>({ label: '', amount: '', dueDate: '' });
  const [editErr, setEditErr] = useState<string | null>(null);

  const saveEdit = async (id: string) => {
    const amount = Number(editForm.amount);
    if (!editForm.label.trim()) { setEditErr('Give the installment a name.'); return; }
    if (!Number.isFinite(amount) || amount <= 0) { setEditErr('Amount must be a positive number.'); return; }
    try {
      await updatePayment.mutateAsync({
        id,
        saleId,
        data: {
          label: editForm.label.trim(),
          amount,
          ...(editForm.dueDate ? { dueDate: editForm.dueDate } : {}),
        },
      });
      setEditId(null);
      addToast({ title: 'Installment updated', color: 'success' });
    } catch (e) {
      setEditErr(errMsg(e, 'Could not update the installment'));
    }
  };

  const payments: any[] = Array.isArray(data) ? data : [];
  const totalScheduled = payments.reduce((s, p) => s + Number(p.amount), 0);
  const totalPaid = payments.reduce((s, p) => s + Number(p.paidAmount), 0);

  const [adding, setAdding] = useState(false);
  const [form, setForm] = useState<Record<string, string>>({ label: '', amount: '', trigger: 'FIXED_DATE', dueDate: '' });
  const [addErr, setAddErr] = useState<string | null>(null);

  // Each payment received is its own receipt (December plan, phase 3): the day it arrived,
  // how, and the bank reference. Part payments used to add into one total with no date
  // but the last, and the date could not be set to the day the money actually came in.
  const logModal = useDisclosure();
  const [logTarget, setLogTarget] = useState<any>(null);
  const [logForm, setLogForm] = useState(EMPTY_LOG);
  const [logErr, setLogErr] = useState<string | null>(null);
  const setLog = (k: keyof typeof EMPTY_LOG, v: string) => { setLogForm((f) => ({ ...f, [k]: v })); setLogErr(null); };
  const openLog = (p: any) => {
    setLogTarget(p);
    setLogForm({ ...EMPTY_LOG, amount: String(Number(p.amount) - Number(p.paidAmount)), paidAt: localToday() });
    setLogErr(null);
    logModal.onOpen();
  };

  const canLog = useAuthStore((st) => st.hasPermission('payment:log'));
  const removeReceipt = useRemoveSaleReceipt();
  const [confirmReceipt, setConfirmReceipt] = useState<string | null>(null);
  const submitRemoveReceipt = async (receiptId: string) => {
    try {
      await removeReceipt.mutateAsync({ receiptId, saleId });
      addToast({ title: 'Payment taken back', color: 'success' });
    } catch (e) {
      addToast({ title: errMsg(e, 'Could not take back this payment'), color: 'danger' });
    } finally {
      setConfirmReceipt(null);
    }
  };

  const seed = async (template: string) => {
    if (!salePrice) {
      setAddErr('Set a sale price first to use % templates');
      return;
    }
    try {
      await applyTemplate.mutateAsync({ saleId, template });
      addToast({ title: `Applied ${template} schedule`, color: 'success' });
    } catch (e) {
      addToast({ title: errMsg(e, 'Failed to apply template'), color: 'danger' });
    }
  };

  const submitEqual = async () => {
    const n = Number(equalCount);
    if (!Number.isInteger(n) || n < 1 || n > 60) {
      setAddErr('Enter a whole number of payments from 1 to 60');
      return;
    }
    setAddErr(null);
    try {
      await seedEqual.mutateAsync({ saleId, count: n });
      setEqualCount('');
      addToast({ title: `Split into ${n} equal payment${n === 1 ? '' : 's'}`, color: 'success' });
    } catch (e) {
      setAddErr(errMsg(e, 'Could not split the price'));
    }
  };

  const submitClear = async () => {
    try {
      const r = await clearAll.mutateAsync({ saleId });
      addToast({ title: `Cleared ${r?.removed ?? 0} installment${r?.removed === 1 ? '' : 's'}`, color: 'success' });
    } catch (e) {
      addToast({ title: errMsg(e, 'Could not clear the schedule'), color: 'danger' });
    } finally {
      setConfirmClear(false);
    }
  };

  const submitAdd = async () => {
    if (!form.label.trim()) {
      setAddErr('Label is required');
      return;
    }
    setAddErr(null);
    try {
      await addPayment.mutateAsync({
        saleId,
        data: {
          label: form.label.trim(),
          amount: form.amount ? Number(form.amount) : undefined,
          trigger: form.trigger,
          dueDate: form.trigger === 'FIXED_DATE' && form.dueDate ? new Date(form.dueDate).toISOString() : undefined,
        },
      });
      setForm({ label: '', amount: '', trigger: 'FIXED_DATE', dueDate: '' });
      setAdding(false);
      addToast({ title: 'Installment added', color: 'success' });
    } catch (e) {
      setAddErr(errMsg(e, 'Failed to add installment'));
      addToast({ title: errMsg(e, 'Failed to add installment'), color: 'danger' });
    }
  };

  const submitLog = async () => {
    const amt = Number(logForm.amount);
    if (!(amt > 0)) {
      setLogErr('Enter a positive amount');
      return;
    }
    if (!logForm.paidAt) {
      setLogErr('Enter the day the payment was received');
      return;
    }
    if (logForm.paidAt > localToday()) {
      setLogErr('A payment received cannot be dated in the future');
      return;
    }
    setLogErr(null);
    try {
      await logPayment.mutateAsync({
        id: logTarget.id,
        saleId,
        amount: amt,
        paidAt: logForm.paidAt,
        ...(logForm.method ? { method: logForm.method } : {}),
        ...(logForm.reference.trim() ? { reference: logForm.reference.trim() } : {}),
        ...(logForm.notes.trim() ? { notes: logForm.notes.trim() } : {}),
      });
      addToast({ title: 'Payment logged', color: 'success' });
      logModal.onClose();
      setLogForm(EMPTY_LOG);
    } catch (e) {
      setLogErr(errMsg(e, 'Failed to log payment'));
      addToast({ title: errMsg(e, 'Failed to log payment'), color: 'danger' });
    }
  };

  const dueLabel = (p: any) => {
    const d = p.effectiveDueDate ?? p.dueDate;
    if (d) return fmtDate(d);
    if (p.trigger === 'ON_MILESTONE') return p.milestone?.title ? `on "${p.milestone.title}"` : 'on milestone';
    if (p.trigger === 'ON_HANDOVER') return 'on handover';
    if (p.trigger === 'ON_SIGNING') return 'on signing';
    return '—';
  };

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between">
        <p className="text-sm font-semibold text-gray-700">Payment schedule</p>
        <div className="flex items-center gap-2">
          {payments.length > 0 && (confirmClear ? (
            <>
              <span className="text-xs text-red-700">Remove all {payments.length}?</span>
              <Button size="sm" color="danger" onPress={submitClear} isLoading={clearAll.isPending}>Yes, clear</Button>
              <Button size="sm" variant="light" onPress={() => setConfirmClear(false)}>Keep</Button>
            </>
          ) : (
            <Button size="sm" variant="light" color="danger" onPress={() => setConfirmClear(true)}>Clear schedule</Button>
          ))}
          <AddButton onPress={() => { setAdding((v) => !v); setAddErr(null); }}>
            Add installment
          </AddButton>
        </div>
      </div>

      {isLoading && <p className="text-sm text-gray-500">Loading…</p>}

      {!isLoading && payments.length === 0 && (
        <div className="rounded-lg border border-dashed border-gray-200 p-3 text-center space-y-2">
          <p className="text-sm text-gray-500">No schedule yet. Seed one from a template:</p>
          <FormError message={addErr} />
          <div className="flex justify-center gap-2">
            <Button size="sm" variant="flat" color="primary" onPress={() => seed('10-40-50')} isLoading={applyTemplate.isPending}>
              10 / 40 / 50
            </Button>
            <Button size="sm" variant="flat" color="primary" onPress={() => seed('30-40-30')} isLoading={applyTemplate.isPending}>
              30 / 40 / 30
            </Button>
          </div>
          <p className="text-sm text-gray-500">or split the price into equal payments:</p>
          <div className="flex justify-center items-end gap-2">
            <Input size="sm" type="number" label="No. of payments" value={equalCount}
              onChange={(e) => setEqualCount(e.target.value)} className="max-w-[10rem]" />
            <Button size="sm" variant="flat" color="primary" onPress={submitEqual} isLoading={seedEqual.isPending}>Split</Button>
          </div>
        </div>
      )}

      {payments.length > 0 && (
        <div className="space-y-2">
          {payments.map((p) => {
            const amount = Number(p.amount);
            const paid = Number(p.paidAmount);
            const pct = amount > 0 ? Math.min(100, Math.round((paid / amount) * 100)) : 0;
            return (
              <div key={p.id} className="rounded-lg border border-gray-100 p-2.5 text-sm">
                <div className="flex items-center justify-between gap-2">
                  {editId === p.id ? (
                    <div className="flex flex-1 flex-wrap items-center gap-2">
                      <Input
                        size="sm" className="max-w-[190px]" aria-label="Installment name"
                        value={editForm.label} onValueChange={(v) => setEditForm((f) => ({ ...f, label: v }))}
                      />
                      <Input
                        size="sm" type="number" className="max-w-[130px]" aria-label="Amount"
                        value={editForm.amount} onValueChange={(v) => setEditForm((f) => ({ ...f, amount: v }))}
                      />
                      <Input
                        size="sm" type="date" className="max-w-[160px]" aria-label="Due date"
                        value={editForm.dueDate} onValueChange={(v) => setEditForm((f) => ({ ...f, dueDate: v }))}
                      />
                      <Button size="sm" color="primary" isLoading={updatePayment.isPending} onPress={() => saveEdit(p.id)}>Save</Button>
                      <Button size="sm" variant="light" onPress={() => setEditId(null)}>Cancel</Button>
                    </div>
                  ) : (
                    <div className="min-w-0">
                      <span className="font-medium">{p.label}</span>
                      <span className="text-xs text-gray-500 ml-2">{dueLabel(p)}</span>
                    </div>
                  )}
                  <Chip size="sm" variant="flat" color={STATUS_COLOR[p.status] ?? 'default'}>{p.status}</Chip>
                </div>
                {editId === p.id && editErr && (
                  <p className="mt-1 text-xs text-red-700">{editErr}</p>
                )}
                <div className="flex items-center gap-3 mt-1.5">
                  <Progress aria-label="paid" size="sm" value={pct} className="flex-1" color={pct >= 100 ? 'success' : 'primary'} />
                  <span className="text-xs text-gray-500 whitespace-nowrap">{fmt(paid)} / {fmt(amount)}</span>
                  {p.status !== 'PAID' && p.status !== 'WAIVED' && (
                    <PermissionGate permission="payment:log">
                      <Button size="sm" variant="light" color="primary" startContent={<FiDollarSign />}
                        onPress={() => openLog(p)}>
                        Log
                      </Button>
                    </PermissionGate>
                  )}
                  <PermissionGate permission="sales:edit">
                    <Button
                      size="sm" variant="light" isIconOnly aria-label={`Edit ${p.label}`}
                      className="h-7 w-7 min-w-7"
                      onPress={() => {
                        setEditId(p.id);
                        setEditErr(null);
                        setEditForm({
                          label: p.label ?? '',
                          amount: String(p.amount ?? ''),
                          dueDate: p.dueDate ? String(p.dueDate).slice(0, 10) : '',
                        });
                      }}
                    >
                      <FiEdit2 className="text-xs" />
                    </Button>
                  </PermissionGate>
                  <Button size="sm" variant="light" color="danger" aria-label={`Remove ${p.label}`} onPress={() => del.mutate({ id: p.id, saleId })}>✕</Button>
                </div>
                {Array.isArray(p.receipts) && p.receipts.length > 0 && (
                  <ul className="mt-2 space-y-1 border-t border-gray-100 pt-2" aria-label={`Payments received for ${p.label}`}>
                    {p.receipts.map((r: any) => (
                      <li key={r.id} className="flex items-start justify-between gap-2 text-xs">
                        <div className="min-w-0 text-gray-600">
                          <span className="font-medium text-gray-800">{fmt(Number(r.amount))}</span>
                          <span> received {fmtDate(r.paidAt)}</span>
                          {r.method && <span> · {METHOD_LABEL[r.method] ?? r.method}</span>}
                          {r.reference && <span> · Ref {r.reference}</span>}
                          {r.recordedBy?.name && r.source !== 'BACKFILL' && <span className="text-gray-500"> · by {r.recordedBy.name}</span>}
                          {r.notes && <p className="text-gray-500 break-words">{r.notes}</p>}
                        </div>
                        {canLog && (confirmReceipt === r.id ? (
                          <span className="flex shrink-0 items-center gap-1">
                            <span className="text-red-700">Take back?</span>
                            <Button size="sm" color="danger" variant="flat" className="h-6 min-w-0 px-2"
                              isLoading={removeReceipt.isPending} onPress={() => submitRemoveReceipt(r.id)}>
                              Yes
                            </Button>
                            <Button size="sm" variant="light" className="h-6 min-w-0 px-2" onPress={() => setConfirmReceipt(null)}>
                              No
                            </Button>
                          </span>
                        ) : (
                          <Button
                            size="sm" variant="light" isIconOnly className="h-6 w-6 min-w-6 shrink-0"
                            aria-label={`Take back the ${fmt(Number(r.amount))} received ${fmtDate(r.paidAt)}`}
                            onPress={() => setConfirmReceipt(r.id)}
                          >
                            <FiX className="w-3 h-3 text-gray-500" />
                          </Button>
                        ))}
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            );
          })}
          <div className="flex justify-between text-xs text-gray-500 px-1 pt-1">
            <span>Paid {fmt(totalPaid)} of {fmt(totalScheduled)}</span>
            <span>{salePrice ? `Sale price ${fmt(salePrice)}` : ''}</span>
          </div>
        </div>
      )}

      {adding && (
        <div className="rounded-lg border border-gray-100 p-3 space-y-2">
          <FormError message={addErr} />
          <div className="flex gap-2">
            <Input
              size="sm" label="Label" value={form.label}
              onChange={(e) => { setForm((f) => ({ ...f, label: e.target.value })); setAddErr(null); }}
              isInvalid={!!addErr && !form.label.trim()}
              errorMessage="Required"
            />
            <Input
              size="sm" type="number" label="Amount ($)" value={form.amount}
              onChange={(e) => setForm((f) => ({ ...f, amount: e.target.value }))}
            />
          </div>
          <div className="flex gap-2 items-end">
            <Select size="sm" label="Trigger" selectedKeys={[form.trigger]}
              onSelectionChange={(k) => setForm((f) => ({ ...f, trigger: Array.from(k)[0] as string }))} className="flex-1">
              {TRIGGERS.map((t) => <SelectItem key={t}>{t}</SelectItem>)}
            </Select>
            {form.trigger === 'FIXED_DATE' && (
              <Input size="sm" type="date" label="Due date (optional)" value={form.dueDate} onChange={(e) => setForm((f) => ({ ...f, dueDate: e.target.value }))} className="flex-1" />
            )}
            <Button size="sm" color="primary" onPress={submitAdd} isLoading={addPayment.isPending}>Add</Button>
          </div>
        </div>
      )}

      <Modal isOpen={logModal.isOpen} onClose={logModal.onClose} size="lg" scrollBehavior="inside">
        <ModalContent>
          <ModalHeader>Log payment — {logTarget?.label}</ModalHeader>
          <ModalBody>
            <FormError message={logErr} />
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <Input
                type="number" label="Amount ($)" value={logForm.amount}
                onValueChange={(v) => setLog('amount', v)}
                isInvalid={!!logErr && !(Number(logForm.amount) > 0)}
                errorMessage="Enter a positive amount"
                autoFocus
              />
              <Input
                type="date" label="Received on" value={logForm.paidAt} max={localToday()}
                onValueChange={(v) => setLog('paidAt', v)}
                isInvalid={!!logErr && (!logForm.paidAt || logForm.paidAt > localToday())}
              />
              <Select
                label="Method (optional)"
                selectedKeys={logForm.method ? [logForm.method] : []}
                onSelectionChange={(k) => setLog('method', (Array.from(k)[0] as string) || '')}
              >
                {METHODS.map((m) => <SelectItem key={m.key}>{m.label}</SelectItem>)}
              </Select>
              <Input
                label="Reference (optional)" placeholder="Wire ref, check no." maxLength={120}
                value={logForm.reference} onValueChange={(v) => setLog('reference', v)}
              />
            </div>
            <Textarea
              label="Note (optional)" minRows={1} maxLength={500}
              value={logForm.notes} onValueChange={(v) => setLog('notes', v)}
            />
            <p className="text-xs text-gray-500">
              Part payments are fine: each one is kept with its own date, and the installment
              shows as paid once they cover it.
            </p>
          </ModalBody>
          <ModalFooter>
            <Button variant="light" onPress={logModal.onClose}>Cancel</Button>
            <Button color="primary" onPress={submitLog} isLoading={logPayment.isPending}>Log payment</Button>
          </ModalFooter>
        </ModalContent>
      </Modal>
    </div>
  );
}
