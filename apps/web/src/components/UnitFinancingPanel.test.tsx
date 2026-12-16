/**
 * Unit Financing panel (Phase 4, client meeting 16 Dec 2026): a unit's loans with loan
 * amount, drawn and left to draw, and the draws as the transaction log.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { UnitFinancingPanel, drawLog, type UnitLoan } from './UnitFinancingPanel';

const state = vi.hoisted(() => ({
  perms: new Set<string>(),
  draws: [] as any[],
  loans: [] as any[],
  opened: [] as Array<string | null>,
}));

vi.mock('../hooks/useApi', () => ({
  useCreateDraw: () => ({
    mutateAsync: (v: any) => { state.draws.push(v); return Promise.resolve({ id: 'new-draw' }); },
    isPending: false,
  }),
  useCreateLoan: () => ({
    mutateAsync: (v: any) => { state.loans.push(v); return Promise.resolve({ id: 'new-loan' }); },
    isPending: false,
  }),
  useCustomOptions: () => ({ data: [{ value: 'CONSTRUCTION', label: 'Construction' }] }),
}) as any);

vi.mock('./DrawDetailModal', () => ({
  DrawDetailModal: ({ drawId, isOpen }: any) => {
    if (isOpen) state.opened.push(drawId);
    return isOpen ? <div data-testid="draw-window">{drawId}</div> : null;
  },
}));

vi.mock('../store/authStore', () => ({
  useAuthStore: () => ({ hasPermission: (p: string) => state.perms.has(p) }),
}));

// Centro Plaza B8 Unit 805's real shape: $654,200 loan, funded draws, one still pending.
const luxyn: UnitLoan = {
  id: 'l1', lender: 'Luxyn', loanType: 'CONSTRUCTION', principalAmt: '654200', interestRate: '8.5', termMonths: 18,
  drawnAmount: 544252.12, leftToDraw: 109947.88, owedAmount: 544252.12,
  drawRequests: [
    { id: 'd2', drawNumber: 2, status: 'FUNDED', amount: '344252.12', requestDate: '2026-03-01', fundedAt: '2026-03-10' },
    { id: 'd1', drawNumber: 1, status: 'FUNDED', amount: '210000', approvedAmount: '200000', requestDate: '2026-01-05', fundedAt: '2026-01-15' },
    { id: 'd3', drawNumber: 3, status: 'SUBMITTED', amount: '50000', requestDate: '2026-04-01' },
  ],
};

const show = (loans: UnitLoan[] = [luxyn], extra: Record<string, unknown> = {}) =>
  render(
    <QueryClientProvider client={new QueryClient()}>
      <UnitFinancingPanel unitId="u805" unitNumber="805" buildingId="b8" projectId="centro" loans={loans} {...extra} />
    </QueryClientProvider>,
  );

beforeEach(() => {
  state.perms = new Set(['loan:view', 'draw:view']);
  state.draws.length = 0;
  state.loans.length = 0;
  state.opened.length = 0;
});

describe('drawLog', () => {
  it('orders by draw number and shows left to draw after each funded draw only', () => {
    const rows = drawLog(luxyn);
    expect(rows.map((r) => r.draw.drawNumber)).toEqual([1, 2, 3]);
    // Draw 1 counts its approved amount, not the requested one.
    expect(rows.map((r) => r.amount)).toEqual([200000, 344252.12, 50000]);
    expect(rows.map((r) => r.leftAfter)).toEqual([454200, 109947.88, null]);
  });

  it('never goes below zero', () => {
    const rows = drawLog({ id: 'x', principalAmt: 100, drawRequests: [{ id: 'a', drawNumber: 1, status: 'FUNDED', amount: 150 }] });
    expect(rows[0].leftAfter).toBe(0);
  });
});

describe('UnitFinancingPanel', () => {
  it('shows loan amount, drawn, left to draw and the share drawn', () => {
    show();
    const card = screen.getByTestId('unit-loan-l1');
    expect(within(card).getByText('$654,200')).toBeInTheDocument();
    expect(within(card).getAllByText('$544,252').length).toBeGreaterThan(0);
    expect(within(card).getAllByText('$109,948').length).toBeGreaterThan(0);
    expect(within(card).getByText('83% drawn')).toBeInTheDocument();
    expect(within(card).getByText(/8\.5% · 18 mo/)).toBeInTheDocument();
  });

  it('lists the draws and opens the draw window from a row', () => {
    show();
    fireEvent.click(screen.getByRole('button', { name: '#3' }));
    expect(screen.getByTestId('draw-window')).toHaveTextContent('d3');
  });

  it('says so when a loan has no draws', () => {
    show([{ ...luxyn, drawRequests: [], drawnAmount: null, leftToDraw: null }]);
    expect(screen.getByText('No draws yet.')).toBeInTheDocument();
  });

  it('adds a combined line when the unit has more than one loan', () => {
    show([luxyn, { id: 'l2', lender: 'Bank B', principalAmt: 100000, drawnAmount: null, leftToDraw: null, drawRequests: [] }]);
    expect(screen.getByText('2 loans, total')).toBeInTheDocument();
    expect(screen.getByText('$754,200')).toBeInTheDocument();
    // Left to draw: 109,947.88 + the undrawn second loan's full 100,000.
    expect(screen.getByText('$209,948')).toBeInTheDocument();
  });

  it('hides Add draw and Add loan without edit permissions', () => {
    show();
    expect(screen.queryByRole('button', { name: 'Add draw' })).toBeNull();
    expect(screen.queryByRole('button', { name: /Add loan/ })).toBeNull();
  });

  it('creates a draw on that loan, then opens it on Documents', async () => {
    state.perms.add('draw:edit');
    show();
    fireEvent.click(screen.getByRole('button', { name: 'Add draw' }));
    fireEvent.change(screen.getByLabelText(/Requested amount/), { target: { value: '25000' } });
    fireEvent.change(screen.getByLabelText(/Request date/), { target: { value: '2026-12-01' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create draw' }));
    await waitFor(() => expect(state.draws).toHaveLength(1));
    expect(state.draws[0]).toMatchObject({ loanId: 'l1', projectId: 'centro', requestedAmount: 25000, requestDate: '2026-12-01' });
    await waitFor(() => expect(screen.getByTestId('draw-window')).toHaveTextContent('new-draw'));
  });

  it('refuses a draw without an amount', () => {
    state.perms.add('draw:edit');
    show();
    fireEvent.click(screen.getByRole('button', { name: 'Add draw' }));
    fireEvent.click(screen.getByRole('button', { name: 'Create draw' }));
    expect(screen.getByText('Requested amount is required')).toBeInTheDocument();
    expect(state.draws).toHaveLength(0);
  });

  it('adds a loan already tied to this unit, its building and project', async () => {
    state.perms.add('loan:edit');
    show();
    fireEvent.click(screen.getByRole('button', { name: /Add loan for this unit/ }));
    fireEvent.change(screen.getByLabelText(/Lender/), { target: { value: 'South Star Bank' } });
    fireEvent.change(screen.getByLabelText(/Loan amount/), { target: { value: '400000' } });
    fireEvent.change(screen.getByLabelText(/Interest rate/), { target: { value: '7.25' } });
    fireEvent.change(screen.getByLabelText(/Term/), { target: { value: '24' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add loan' }));
    await waitFor(() => expect(state.loans).toHaveLength(1));
    expect(state.loans[0]).toMatchObject({
      projectId: 'centro', buildingId: 'b8', unitId: 'u805',
      lender: 'South Star Bank', principalAmt: 400000, interestRate: 7.25, termMonths: 24, loanType: 'CONSTRUCTION',
    });
  });

  it('opens the new-loan form straight away when asked to', () => {
    state.perms.add('loan:edit');
    show([], { startWithAddLoan: true });
    expect(screen.getByText('New loan · Unit 805')).toBeInTheDocument();
  });
});
