import { useEffect, useState } from 'react';
import {
  Button, Chip, Input, ModalBody, ModalContent, ModalFooter, ModalHeader, Select, SelectItem, Textarea, addToast,
} from '@heroui/react';
import { useQueryClient } from '@tanstack/react-query';
import { Modal } from './AppModal';
import { DrawDetailModal } from './DrawDetailModal';
import { useCreateDraw, useCreateLoan, useCustomOptions } from '../hooks/useApi';
import { useAuthStore } from '../store/authStore';
import { fmt, fmtDate, errMsg } from '../utils/fmt';

/**
 * Loans on one unit: what each loan is for, how much has been drawn, what is left, and
 * its draws as the transaction log (client meeting, 16 Dec 2026 — POW Leander takes some
 * construction loans per unit and wanted "total, spent, remaining" with a log).
 *
 * The figures (drawnAmount / leftToDraw / owedAmount) come from the API, worked out from
 * the funded draws the same way as the project's Draws tab — see loan-figures.ts. A draw
 * row opens the normal draw window, so documents, approvals and Correct dates all work
 * from here too.
 */

export interface UnitLoan {
  id: string;
  lender?: string | null;
  loanType?: string | null;
  principalAmt?: number | string | null;
  interestRate?: number | string | null;
  termMonths?: number | null;
  maturityDate?: string | null;
  monthlyPayment?: number | string | null;
  drawnAmount?: number | null;
  leftToDraw?: number | null;
  owedAmount?: number | null;
  drawRequests?: UnitLoanDraw[];
}

export interface UnitLoanDraw {
  id: string;
  drawNumber: number;
  status: string;
  amount?: number | string | null;
  requestedAmount?: number | string | null;
  approvedAmount?: number | string | null;
  requestDate?: string | null;
  fundedAt?: string | null;
}

const DRAW_STATUS_COLORS: Record<string, 'default' | 'primary' | 'success' | 'secondary' | 'danger'> = {
  DRAFT: 'default', SUBMITTED: 'primary', APPROVED: 'success', FUNDED: 'secondary', REJECTED: 'danger', CANCELLED: 'danger',
};

const num = (v: unknown) => (v == null || v === '' ? null : Number(v));
const drawValue = (d: UnitLoanDraw) => Number(d.approvedAmount ?? d.amount ?? d.requestedAmount ?? 0);

/**
 * The draw log with "left to draw" after each funded draw. Rows are in draw order; a draw
 * that is not funded yet doesn't move the balance, so it shows no figure there.
 */
export function drawLog(loan: UnitLoan) {
  const principal = num(loan.principalAmt);
  let drawn = 0;
  return [...(loan.drawRequests ?? [])]
    .sort((a, b) => a.drawNumber - b.drawNumber)
    .map((d) => {
      const funded = d.status === 'FUNDED';
      if (funded) drawn = Math.round((drawn + drawValue(d)) * 100) / 100;
      return {
        draw: d,
        amount: drawValue(d),
        leftAfter: funded && principal != null ? Math.max(Math.round((principal - drawn) * 100) / 100, 0) : null,
      };
    });
}

function Figure({ label, value, tone = 'text-gray-900' }: { label: string; value: string; tone?: string }) {
  // Label and value on one row: the Financing card is half the page wide, where three
  // figures side by side were cut off ("$13,200,…").
  return (
    <div className="flex items-baseline justify-between gap-3 py-1">
      <dt className="text-sm text-gray-500">{label}</dt>
      <dd className={`text-sm font-semibold tabular-nums ${tone}`}>{value}</dd>
    </div>
  );
}

function LoanCard({
  loan, canAddDraw, onOpenDraw, onAddDraw,
}: {
  loan: UnitLoan;
  canAddDraw: boolean;
  onOpenDraw: (id: string) => void;
  onAddDraw: (loan: UnitLoan) => void;
}) {
  const principal = num(loan.principalAmt);
  const drawn = loan.drawnAmount ?? 0;
  const pct = principal ? Math.min(100, Math.round((drawn / principal) * 100)) : 0;
  const rows = drawLog(loan);
  const rate = num(loan.interestRate);

  return (
    <div className="rounded-xl border border-gray-100 p-3" data-testid={`unit-loan-${loan.id}`}>
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="truncate font-medium text-gray-900">{loan.lender || 'Lender not set'}</p>
          <p className="text-xs text-gray-500">
            {[
              loan.loanType?.replace(/_/g, ' '),
              rate != null ? `${rate}%` : null,
              loan.termMonths ? `${loan.termMonths} mo` : null,
              loan.maturityDate ? `matures ${fmtDate(loan.maturityDate)}` : null,
            ].filter(Boolean).join(' · ')}
          </p>
        </div>
        {canAddDraw && (
          <Button size="sm" variant="flat" color="primary" onPress={() => onAddDraw(loan)}>Add draw</Button>
        )}
      </div>

      <dl className="mt-2 divide-y divide-gray-100">
        <Figure label="Loan amount" value={principal != null ? fmt(principal) : '—'} />
        <Figure label="Drawn" value={fmt(drawn)} />
        <Figure
          label="Left to draw"
          value={loan.leftToDraw != null ? fmt(loan.leftToDraw) : principal != null ? fmt(principal) : '—'}
          tone="text-emerald-700"
        />
      </dl>
      {principal != null && (
        <div className="mt-2">
          <div className="h-1.5 w-full overflow-hidden rounded-full bg-gray-100" role="progressbar"
            aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100} aria-label="Share of the loan drawn">
            <div className="h-full rounded-full bg-blue-600" style={{ width: `${pct}%` }} />
          </div>
          <p className="mt-1 text-xs text-gray-500">{pct}% drawn</p>
        </div>
      )}

      <div className="mt-3">
        <p className="mb-1.5 text-[11px] font-semibold uppercase tracking-wide text-gray-500">Transactions</p>
        {rows.length === 0 ? (
          <p className="text-sm text-gray-500">No draws yet.</p>
        ) : (
          // A two-line list, not a table: the Financing card sits in half the page width,
          // where six table columns were cut off (checked on the local copy, 17 Dec 2026).
          <ul className="divide-y divide-gray-100 rounded-lg border border-gray-100">
            {rows.map(({ draw, amount, leftAfter }) => (
              <li key={draw.id}>
                <button
                  type="button"
                  aria-label={`#${draw.drawNumber}`}
                  className="block w-full px-2.5 py-2 text-left hover:bg-gray-50"
                  onClick={() => onOpenDraw(draw.id)}
                >
                  <span className="flex items-center justify-between gap-2">
                    <span className="flex items-center gap-2">
                      <span className="font-medium text-blue-700">#{draw.drawNumber}</span>
                      <Chip size="sm" variant="flat" color={DRAW_STATUS_COLORS[draw.status] ?? 'default'}>
                        {draw.status.charAt(0) + draw.status.slice(1).toLowerCase()}
                      </Chip>
                    </span>
                    <span className="font-medium tabular-nums text-gray-900">{fmt(amount)}</span>
                  </span>
                  <span className="mt-0.5 flex flex-wrap items-center justify-between gap-x-3 text-xs text-gray-500">
                    <span>
                      Requested {draw.requestDate ? fmtDate(draw.requestDate) : '\u2014'}
                      {draw.fundedAt && <> · Funded {fmtDate(draw.fundedAt)}</>}
                    </span>
                    {leftAfter != null && <span className="tabular-nums">{fmt(leftAfter)} left</span>}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}

const EMPTY_DRAW = { requestedAmount: '', requestDate: '', expectedFundingDate: '', notes: '' };
const EMPTY_LOAN = { loanType: 'CONSTRUCTION', lender: '', principalAmt: '', interestRate: '', termMonths: '', maturityDate: '', notes: '' };

export function UnitFinancingPanel({
  unitId, unitNumber, buildingId, projectId, projectName, loans, startWithAddLoan, onAddLoanClosed,
}: {
  unitId: string;
  unitNumber?: string;
  buildingId?: string;
  projectId?: string;
  projectName?: string;
  loans: UnitLoan[];
  /** Open the new-loan form straight away (the unit page's "Add loan" when it has none). */
  startWithAddLoan?: boolean;
  onAddLoanClosed?: () => void;
}) {
  const { hasPermission } = useAuthStore();
  const canAddDraw = hasPermission('draw:edit');
  const canAddLoan = hasPermission('loan:edit') && !!buildingId && !!projectId;
  const qc = useQueryClient();
  const createDraw = useCreateDraw();
  const createLoan = useCreateLoan();
  const { data: loanTypes = [] } = useCustomOptions('loan_type');

  const [errors, setErrors] = useState<Record<string, string>>({});
  const [openDraw, setOpenDraw] = useState<{ id: string; tab?: string } | null>(null);
  const [drawFor, setDrawFor] = useState<UnitLoan | null>(null);
  const [drawForm, setDrawForm] = useState<Record<string, string>>(EMPTY_DRAW);
  const [loanOpen, setLoanOpenState] = useState(!!startWithAddLoan);
  const setLoanOpen = (open: boolean) => { setLoanOpenState(open); if (!open) onAddLoanClosed?.(); };
  useEffect(() => { if (startWithAddLoan) { setErrors({}); setLoanForm(EMPTY_LOAN); setLoanOpenState(true); } }, [startWithAddLoan]);
  const [loanForm, setLoanForm] = useState<Record<string, string>>(EMPTY_LOAN);

  const refreshUnit = () => {
    qc.invalidateQueries({ queryKey: ['unit', unitId] });
    if (projectId) qc.invalidateQueries({ queryKey: ['loans', projectId] });
  };

  const total = loans.reduce((s, l) => s + (num(l.principalAmt) ?? 0), 0);
  const drawn = loans.reduce((s, l) => s + (l.drawnAmount ?? 0), 0);
  const left = loans.reduce((s, l) => s + (l.leftToDraw ?? (l.drawnAmount == null ? num(l.principalAmt) ?? 0 : 0)), 0);

  const saveDraw = async () => {
    const amt = parseFloat(drawForm.requestedAmount);
    if (!drawForm.requestedAmount || isNaN(amt) || amt <= 0) {
      setErrors({ requestedAmount: 'Requested amount is required' });
      return;
    }
    try {
      const created = await createDraw.mutateAsync({
        loanId: drawFor!.id, projectId: projectId ?? '', requestedAmount: amt,
        requestDate: drawForm.requestDate || undefined,
        expectedFundingDate: drawForm.expectedFundingDate || undefined,
        notes: drawForm.notes,
      });
      addToast({ title: 'Draw request created', color: 'success' });
      setDrawFor(null);
      refreshUnit();
      // Same as the Draws tab: straight to Documents to attach the lender's paperwork.
      setOpenDraw({ id: created.id, tab: 'documents' });
    } catch (e) { addToast({ title: errMsg(e, 'Failed to create draw'), color: 'danger' }); }
  };

  const saveLoan = async () => {
    const errs: Record<string, string> = {};
    if (!loanForm.lender.trim()) errs.lender = 'Lender is required';
    const principal = parseFloat(loanForm.principalAmt);
    if (!loanForm.principalAmt || isNaN(principal) || principal <= 0) errs.principalAmt = 'Loan amount is required';
    const rate = parseFloat(loanForm.interestRate);
    if (!loanForm.interestRate || isNaN(rate) || rate < 0) errs.interestRate = 'Interest rate is required';
    const term = parseInt(loanForm.termMonths, 10);
    if (!loanForm.termMonths || isNaN(term) || term <= 0) errs.termMonths = 'Term is required';
    setErrors(errs);
    if (Object.keys(errs).length) return;
    try {
      await createLoan.mutateAsync({
        projectId, buildingId, unitId,
        loanType: loanForm.loanType, lender: loanForm.lender.trim(),
        principalAmt: principal, interestRate: rate, termMonths: term,
        maturityDate: loanForm.maturityDate || undefined, notes: loanForm.notes || undefined,
      });
      addToast({ title: 'Loan added', color: 'success' });
      setLoanOpen(false);
      refreshUnit();
    } catch (e) { addToast({ title: errMsg(e, 'Failed to add loan'), color: 'danger' }); }
  };

  const setD = (k: string) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => setDrawForm((f) => ({ ...f, [k]: e.target.value }));
  const setL = (k: string) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => setLoanForm((f) => ({ ...f, [k]: e.target.value }));

  return (
    <div className="space-y-3" data-testid="unit-financing">
      {loans.length > 1 && (
        <dl className="divide-y divide-gray-200 rounded-xl bg-gray-50 px-3 py-1">
          <Figure label={`${loans.length} loans, total`} value={fmt(total)} />
          <Figure label="Drawn" value={fmt(drawn)} />
          <Figure label="Left to draw" value={fmt(left)} tone="text-emerald-700" />
        </dl>
      )}
      {loans.map((loan) => (
        <LoanCard
          key={loan.id}
          loan={loan}
          canAddDraw={canAddDraw}
          onOpenDraw={(id) => setOpenDraw({ id })}
          onAddDraw={(l) => { setErrors({}); setDrawForm(EMPTY_DRAW); setDrawFor(l); }}
        />
      ))}
      {canAddLoan && (
        <Button size="sm" variant="light" color="primary" onPress={() => { setErrors({}); setLoanForm(EMPTY_LOAN); setLoanOpen(true); }}>
          + Add loan for this unit
        </Button>
      )}

      <DrawDetailModal
        drawId={openDraw?.id ?? null}
        isOpen={!!openDraw}
        onClose={() => { setOpenDraw(null); refreshUnit(); }}
        projectId={projectId}
        projectName={projectName}
        defaultTab={openDraw?.tab as any}
      />

      <Modal isOpen={!!drawFor} onClose={() => setDrawFor(null)} size="md">
        <ModalContent>
          <ModalHeader>New draw · {drawFor?.lender || 'Loan'}</ModalHeader>
          <ModalBody className="space-y-3">
            <Input size="sm" label="Requested amount" type="number" min={0} step="0.01" isRequired
              value={drawForm.requestedAmount} onChange={setD('requestedAmount')}
              isInvalid={!!errors.requestedAmount} errorMessage={errors.requestedAmount} />
            <Input size="sm" label="Request date" type="date" value={drawForm.requestDate} onChange={setD('requestDate')}
              description="Leave blank for today" />
            <Input size="sm" label="Expected funding date" type="date" value={drawForm.expectedFundingDate} onChange={setD('expectedFundingDate')} />
            <Textarea size="sm" label="Notes" value={drawForm.notes} onChange={setD('notes')} />
          </ModalBody>
          <ModalFooter>
            <Button size="sm" variant="light" onPress={() => setDrawFor(null)}>Cancel</Button>
            <Button size="sm" color="primary" onPress={saveDraw} isLoading={createDraw.isPending}>Create draw</Button>
          </ModalFooter>
        </ModalContent>
      </Modal>

      <Modal isOpen={loanOpen} onClose={() => setLoanOpen(false)} size="lg">
        <ModalContent>
          <ModalHeader>New loan{unitNumber ? ` · Unit ${unitNumber}` : ''}</ModalHeader>
          <ModalBody>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <Input size="sm" label="Lender" isRequired value={loanForm.lender} onChange={setL('lender')}
                isInvalid={!!errors.lender} errorMessage={errors.lender} />
              <Select size="sm" label="Type" selectedKeys={[loanForm.loanType]}
                onSelectionChange={(k) => setLoanForm((f) => ({ ...f, loanType: (Array.from(k)[0] as string) || f.loanType }))}>
                {[
                  ...(loanTypes as any[]),
                  ...((loanTypes as any[]).some((o: any) => o.value === loanForm.loanType) ? [] : [{ value: loanForm.loanType, label: loanForm.loanType }]),
                ].map((o: any) => (
                  <SelectItem key={o.value} textValue={o.label ?? o.value}>{o.label ?? o.value}</SelectItem>
                ))}
              </Select>
              <Input size="sm" label="Loan amount" type="number" min={0} step="0.01" isRequired
                value={loanForm.principalAmt} onChange={setL('principalAmt')}
                isInvalid={!!errors.principalAmt} errorMessage={errors.principalAmt} />
              <Input size="sm" label="Interest rate (%)" type="number" min={0} step="0.001" isRequired
                value={loanForm.interestRate} onChange={setL('interestRate')}
                isInvalid={!!errors.interestRate} errorMessage={errors.interestRate} />
              <Input size="sm" label="Term (months)" type="number" min={1} isRequired
                value={loanForm.termMonths} onChange={setL('termMonths')}
                isInvalid={!!errors.termMonths} errorMessage={errors.termMonths} />
              <Input size="sm" label="Maturity date" type="date" value={loanForm.maturityDate} onChange={setL('maturityDate')} />
              <div className="sm:col-span-2">
                <Textarea size="sm" label="Notes" value={loanForm.notes} onChange={setL('notes')} />
              </div>
            </div>
          </ModalBody>
          <ModalFooter>
            <Button size="sm" variant="light" onPress={() => setLoanOpen(false)}>Cancel</Button>
            <Button size="sm" color="primary" onPress={saveLoan} isLoading={createLoan.isPending}>Add loan</Button>
          </ModalFooter>
        </ModalContent>
      </Modal>
    </div>
  );
}
