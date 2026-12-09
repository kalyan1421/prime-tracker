import { useState } from 'react';
import { Button, Input, Select, SelectItem, addToast } from '@heroui/react';
import { FiEdit2, FiPlus, FiX } from 'react-icons/fi';
import {
  useAddLeaseEvent, useDealEvents, useRemoveLeaseEvent, useUpdateDealEvent, type DealEvent,
} from '../hooks/useApi';
import { errMsg, fmtDate, localToday } from '../utils/fmt';

const LABEL: Record<string, string> = {
  PROSPECT: 'Back to prospect',
  LOI_SIGNED: 'LOI signed',
  UNDER_CONTRACT: 'Under contract',
  CLOSED: 'Closed',
  CANCELLED: 'Cancelled',
  LEASE_SIGNED: 'Lease signed',
};

/** A step's name inside a sentence: "LOI" keeps its capitals. */
const inSentence = (kind: string) => (LABEL[kind] ?? kind).replace(/^(?!LOI)\w/, (c) => c.toLowerCase());

const DOT: Record<string, string> = {
  PROSPECT: 'bg-gray-300',
  LOI_SIGNED: 'bg-blue-400',
  UNDER_CONTRACT: 'bg-indigo-500',
  CLOSED: 'bg-green-600',
  CANCELLED: 'bg-red-500',
  LEASE_SIGNED: 'bg-green-600',
};

const RANK: Record<string, number> = { PROSPECT: 0, LOI_SIGNED: 1, UNDER_CONTRACT: 2, CLOSED: 3 };

/** Steps that can be entered by hand on a lease. A sale's stages come from its status. */
const LEASE_STEPS = [
  { key: 'LOI_SIGNED', label: 'LOI signed' },
  { key: 'LEASE_SIGNED', label: 'Lease signed' },
];

/**
 * The dated history of a sale or lease (December plan, phase 3): when the LOI was signed,
 * when it went under contract, when it closed, and who recorded each.
 *
 * A sale's stages are written by its status changes, so they are never added here, only
 * re-dated: a stage marked the day someone got round to it can be moved to the day it
 * happened, and that also corrects the sale's own LOI / contract / closing date.
 * A lease has no LOI stage of its own, so its steps can also be entered by hand.
 */
export function DealStages({
  scope, id, canEdit, title = 'Stage history', headingClassName = 'text-sm font-semibold text-gray-700',
}: {
  scope: 'sale' | 'lease';
  id: string;
  canEdit: boolean;
  title?: string;
  /** To match the section labels of the panel it sits in. */
  headingClassName?: string;
}) {
  const { data, isLoading } = useDealEvents(scope, id);
  const events: DealEvent[] = data ?? [];
  const update = useUpdateDealEvent();
  const addStep = useAddLeaseEvent();
  const removeStep = useRemoveLeaseEvent();

  const [editId, setEditId] = useState<string | null>(null);
  const [form, setForm] = useState({ date: '', note: '' });
  const [adding, setAdding] = useState(false);
  const [addForm, setAddForm] = useState({ kind: 'LOI_SIGNED', date: localToday(), note: '' });
  const today = localToday();

  const startEdit = (e: DealEvent) => {
    setAdding(false);
    setEditId(e.id);
    setForm({ date: e.occurredAt.slice(0, 10), note: e.note ?? '' });
  };

  const saveEdit = async (e: DealEvent) => {
    const dateChanged = form.date && form.date !== e.occurredAt.slice(0, 10);
    const noteChanged = form.note.trim() !== (e.note ?? '');
    if (!dateChanged && !noteChanged) { setEditId(null); return; }
    try {
      await update.mutateAsync({
        scope, parentId: id, eventId: e.id,
        data: {
          ...(dateChanged ? { occurredAt: form.date } : {}),
          ...(noteChanged ? { note: form.note.trim() || null } : {}),
        },
      });
      setEditId(null);
      addToast({ title: `${LABEL[e.kind] ?? e.kind} updated`, color: 'success' });
    } catch (err) {
      addToast({ title: errMsg(err, 'Could not update this step'), color: 'danger' });
    }
  };

  const saveAdd = async () => {
    try {
      await addStep.mutateAsync({
        leaseId: id,
        data: { kind: addForm.kind, occurredAt: addForm.date, ...(addForm.note.trim() ? { note: addForm.note.trim() } : {}) },
      });
      setAdding(false);
      setAddForm({ kind: 'LOI_SIGNED', date: localToday(), note: '' });
      addToast({ title: 'Step added', color: 'success' });
    } catch (err) {
      addToast({ title: errMsg(err, 'Could not add this step'), color: 'danger' });
    }
  };

  const remove = async (e: DealEvent) => {
    try {
      await removeStep.mutateAsync({ leaseId: id, eventId: e.id });
      addToast({ title: 'Step removed', color: 'success' });
    } catch (err) {
      addToast({ title: errMsg(err, 'Could not remove this step'), color: 'danger' });
    }
  };

  const who = (e: DealEvent) => {
    if (e.source === 'BACKFILL') return 'from dates already saved';
    const name = e.recordedBy?.name;
    if (e.source === 'MANUAL') return name ? `entered by ${name}` : 'entered by hand';
    return name ? `by ${name}` : null;
  };

  return (
    <section aria-label={title}>
      <div className="flex items-center justify-between gap-2 mb-2">
        <p className={headingClassName}>{title}</p>
        {scope === 'lease' && canEdit && !adding && (
          <Button
            size="sm" variant="light" className="h-7 min-w-0 px-2"
            startContent={<FiPlus className="w-3.5 h-3.5" />}
            onPress={() => { setEditId(null); setAdding(true); }}
          >
            Add step
          </Button>
        )}
      </div>

      {isLoading && <p className="text-sm text-gray-500">Loading…</p>}
      {!isLoading && events.length === 0 && !adding && (
        <p className="text-xs text-gray-500">
          {scope === 'sale'
            ? 'Nothing recorded yet. A step is added each time the sale moves to LOI signed, under contract, closed or cancelled.'
            : 'Nothing recorded yet. "Lease signed" is added when the lease is made active; an LOI can be added by hand.'}
        </p>
      )}

      {events.length > 0 && (
        <ol className="relative space-y-2.5 border-l border-gray-200 ml-1.5">
          {events.map((e) => {
            const back = e.fromStatus && (RANK[e.kind] ?? 99) < (RANK[e.fromStatus] ?? -1);
            const by = who(e);
            return (
              <li key={e.id} className="relative pl-4">
                <span
                  aria-hidden="true"
                  className={`absolute -left-[5px] top-1.5 h-2.5 w-2.5 rounded-full ring-2 ring-white ${DOT[e.kind] ?? 'bg-gray-300'}`}
                />
                {editId === e.id ? (
                  <div className="space-y-1.5">
                    <p className="text-sm font-medium text-gray-800">{LABEL[e.kind] ?? e.kind}</p>
                    <div className="flex flex-wrap items-center gap-2">
                      <Input
                        size="sm" type="date" aria-label="Date" className="max-w-[160px]"
                        max={today} value={form.date}
                        onValueChange={(v) => setForm((f) => ({ ...f, date: v }))}
                      />
                      <Input
                        size="sm" aria-label="Note" placeholder="Note (optional)" className="flex-1 min-w-[160px]"
                        value={form.note} maxLength={500}
                        onValueChange={(v) => setForm((f) => ({ ...f, note: v }))}
                      />
                    </div>
                    <div className="flex items-center gap-2">
                      <Button size="sm" color="primary" isLoading={update.isPending} isDisabled={!form.date} onPress={() => saveEdit(e)}>
                        Save
                      </Button>
                      <Button size="sm" variant="light" onPress={() => setEditId(null)}>Cancel</Button>
                    </div>
                    {scope === 'sale' && ['LOI_SIGNED', 'UNDER_CONTRACT', 'CLOSED'].includes(e.kind) && (
                      <p className="text-[11px] text-gray-500">
                        Changing the date of the latest {inSentence(e.kind)} step also changes the sale's own date for it.
                      </p>
                    )}
                  </div>
                ) : (
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <p className="text-sm text-gray-800">
                        <span className="font-medium">{LABEL[e.kind] ?? e.kind}</span>
                        {back && e.fromStatus && (
                          <span className="text-gray-500"> (back from {inSentence(e.fromStatus)})</span>
                        )}
                        <span className="text-gray-500"> · {fmtDate(e.occurredAt)}</span>
                      </p>
                      {(by || e.note) && (
                        <p className="text-xs text-gray-500 break-words">
                          {by}
                          {by && e.note ? ' · ' : ''}
                          {e.note}
                        </p>
                      )}
                    </div>
                    {canEdit && (
                      <div className="flex shrink-0 items-center">
                        <Button
                          size="sm" variant="light" isIconOnly className="h-7 w-7 min-w-7"
                          aria-label={`Change the date of ${LABEL[e.kind] ?? e.kind}`}
                          onPress={() => startEdit(e)}
                        >
                          <FiEdit2 className="w-3.5 h-3.5 text-gray-500" />
                        </Button>
                        {scope === 'lease' && e.source === 'MANUAL' && (
                          <Button
                            size="sm" variant="light" isIconOnly className="h-7 w-7 min-w-7"
                            aria-label={`Remove ${LABEL[e.kind] ?? e.kind}`}
                            isLoading={removeStep.isPending && removeStep.variables?.eventId === e.id}
                            onPress={() => remove(e)}
                          >
                            <FiX className="w-3.5 h-3.5 text-gray-500" />
                          </Button>
                        )}
                      </div>
                    )}
                  </div>
                )}
              </li>
            );
          })}
        </ol>
      )}

      {adding && (
        <div className="mt-2 rounded-lg border border-gray-200 p-2.5 space-y-2">
          <div className="flex flex-wrap items-center gap-2">
            <Select
              size="sm" aria-label="Step" className="max-w-[160px]"
              selectedKeys={[addForm.kind]}
              onSelectionChange={(k) => setAddForm((f) => ({ ...f, kind: (Array.from(k)[0] as string) || f.kind }))}
            >
              {LEASE_STEPS.map((s) => <SelectItem key={s.key}>{s.label}</SelectItem>)}
            </Select>
            <Input
              size="sm" type="date" aria-label="Date" className="max-w-[160px]"
              max={today} value={addForm.date}
              onValueChange={(v) => setAddForm((f) => ({ ...f, date: v }))}
            />
          </div>
          <Input
            size="sm" aria-label="Note" placeholder="Note (optional)" maxLength={500}
            value={addForm.note} onValueChange={(v) => setAddForm((f) => ({ ...f, note: v }))}
          />
          <div className="flex items-center gap-2">
            <Button size="sm" color="primary" isLoading={addStep.isPending} isDisabled={!addForm.date} onPress={saveAdd}>
              Add step
            </Button>
            <Button size="sm" variant="light" onPress={() => setAdding(false)}>Cancel</Button>
          </div>
        </div>
      )}
    </section>
  );
}
