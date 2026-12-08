import { useEffect, useState } from 'react';
import {
  Button, Input, Select, SelectItem, Textarea, ModalContent, ModalHeader, ModalBody, ModalFooter, addToast,
} from '@heroui/react';
import { Modal } from './AppModal';
import { FormError } from './FormError';
import { useLogPayment } from '../hooks/useApi';
import { errMsg, localToday } from '../utils/fmt';

/** How the money came in. Matches PAYMENT_METHODS in the API's sale-payment DTO. */
export const PAYMENT_METHODS: { key: string; label: string }[] = [
  { key: 'WIRE', label: 'Wire' },
  { key: 'ACH', label: 'ACH' },
  { key: 'CHECK', label: 'Check' },
  { key: 'CASH', label: 'Cash' },
  { key: 'CARD', label: 'Card' },
  { key: 'OTHER', label: 'Other' },
];
export const PAYMENT_METHOD_LABEL: Record<string, string> = Object.fromEntries(PAYMENT_METHODS.map((m) => [m.key, m.label]));

/** The installment a payment is logged against: enough to title the dialog and suggest the amount. */
export type PaymentTarget = { id: string; label: string; amount: number | string; paidAmount: number | string };

const EMPTY = { amount: '', paidAt: '', method: '', reference: '', notes: '' };

/**
 * Log one payment received against a sale installment (December plan, phase 3): the day it
 * arrived, how, and the bank reference. Part payments are kept as separate receipts.
 *
 * Shared by the sale's payment schedule and the unit timeline's composer, so a payment
 * logged from either place is the same record with the same checks.
 */
export function LogPaymentModal({
  saleId, target, onClose, onLogged,
}: {
  saleId: string;
  /** The installment to log against; null keeps the dialog closed. */
  target: PaymentTarget | null;
  onClose: () => void;
  onLogged?: () => void;
}) {
  const logPayment = useLogPayment();
  const [form, setForm] = useState(EMPTY);
  const [err, setErr] = useState<string | null>(null);
  const set = (k: keyof typeof EMPTY, v: string) => { setForm((f) => ({ ...f, [k]: v })); setErr(null); };

  // Each opening starts from what is still owed on that installment, received today.
  useEffect(() => {
    if (!target) return;
    const left = Number(target.amount) - Number(target.paidAmount);
    setForm({ ...EMPTY, amount: left > 0 ? String(left) : '', paidAt: localToday() });
    setErr(null);
  }, [target]);

  const submit = async () => {
    if (!target) return;
    const amt = Number(form.amount);
    if (!(amt > 0)) { setErr('Enter a positive amount'); return; }
    if (!form.paidAt) { setErr('Enter the day the payment was received'); return; }
    if (form.paidAt > localToday()) { setErr('A payment received cannot be dated in the future'); return; }
    setErr(null);
    try {
      await logPayment.mutateAsync({
        id: target.id,
        saleId,
        amount: amt,
        paidAt: form.paidAt,
        ...(form.method ? { method: form.method } : {}),
        ...(form.reference.trim() ? { reference: form.reference.trim() } : {}),
        ...(form.notes.trim() ? { notes: form.notes.trim() } : {}),
      });
      addToast({ title: 'Payment logged', color: 'success' });
      onLogged?.();
      onClose();
    } catch (e) {
      setErr(errMsg(e, 'Failed to log payment'));
      addToast({ title: errMsg(e, 'Failed to log payment'), color: 'danger' });
    }
  };

  return (
    <Modal isOpen={!!target} onClose={onClose} size="lg">
      <ModalContent>
        <ModalHeader>Log payment — {target?.label}</ModalHeader>
        <ModalBody>
          <FormError message={err} />
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <Input
              type="number" label="Amount ($)" value={form.amount}
              onValueChange={(v) => set('amount', v)}
              isInvalid={!!err && !(Number(form.amount) > 0)}
              errorMessage="Enter a positive amount"
              autoFocus
            />
            <Input
              type="date" label="Received on" value={form.paidAt} max={localToday()}
              onValueChange={(v) => set('paidAt', v)}
              isInvalid={!!err && (!form.paidAt || form.paidAt > localToday())}
            />
            <Select
              label="Method (optional)"
              selectedKeys={form.method ? [form.method] : []}
              onSelectionChange={(k) => set('method', (Array.from(k)[0] as string) || '')}
            >
              {PAYMENT_METHODS.map((m) => <SelectItem key={m.key}>{m.label}</SelectItem>)}
            </Select>
            <Input
              label="Reference (optional)" placeholder="Wire ref, check no." maxLength={120}
              value={form.reference} onValueChange={(v) => set('reference', v)}
            />
          </div>
          <Textarea
            label="Note (optional)" minRows={1} maxLength={500}
            value={form.notes} onValueChange={(v) => set('notes', v)}
          />
          <p className="text-xs text-gray-500">
            Part payments are fine: each one is kept with its own date, and the installment
            shows as paid once they cover it.
          </p>
        </ModalBody>
        <ModalFooter>
          <Button variant="light" onPress={onClose}>Cancel</Button>
          <Button color="primary" onPress={submit} isLoading={logPayment.isPending}>Log payment</Button>
        </ModalFooter>
      </ModalContent>
    </Modal>
  );
}
