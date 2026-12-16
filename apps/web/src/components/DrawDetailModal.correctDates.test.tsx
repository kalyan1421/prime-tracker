/**
 * Correct dates on a locked draw — agreed with Akhil and Malik, 16 Dec 2026. POW Leander
 * Draw #1 carried a request date after Draw #2, and every funded date was the day the
 * draws were typed in. Founder / Finance only; amounts stay locked; a reason is required.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { DrawDetailModal } from './DrawDetailModal';

const state = vi.hoisted(() => ({
  draw: {} as any,
  perms: new Set<string>(),
  sent: [] as any[],
  idle: () => ({ mutate: () => {}, mutateAsync: () => Promise.resolve(), isPending: false }),
}));

vi.mock('../hooks/useApi', () => ({
  useDraw: () => ({ data: state.draw, isLoading: false }),
  useDrawChecklist: () => ({ data: [] }),
  useDrawWorkflow: () => ({
    submit: state.idle(), approveInternal: state.idle(), submitToLender: state.idle(), reject: state.idle(),
    returnForInfo: state.idle(), cancel: state.idle(), markFunded: state.idle(),
    correctDates: { mutate: (args: any) => { state.sent.push(args); }, isPending: false },
  }),
  useAttachDrawDocument: state.idle,
  useRemoveDrawDocument: state.idle,
  useRenameDrawDocument: state.idle,
  usePresignedUpload: state.idle,
}) as any);

vi.mock('../store/authStore', () => ({
  useAuthStore: () => ({ hasPermission: (p: string) => state.perms.has(p) }),
}));

const fundedDraw = {
  id: 'd1', drawNumber: 1, status: 'FUNDED', approvals: [], documents: [],
  loan: { lender: 'South Star Bank' },
  requestDate: '2025-12-23T00:00:00.000Z', fundedAt: '2026-11-12T00:00:00.000Z',
  dateCorrections: [],
};

const open = () => render(<DrawDetailModal drawId="d1" isOpen onClose={() => {}} />);

beforeEach(() => {
  state.draw = { ...fundedDraw };
  state.perms = new Set(['draw:view', 'draw:edit', 'draw:approve', 'draw:correctDates']);
  state.sent.length = 0;
});

describe('DrawDetailModal — Correct dates', () => {
  it('corrects both dates on a funded draw, with the reason', () => {
    open();
    fireEvent.click(screen.getByRole('button', { name: /Correct dates/ }));

    const save = () => screen.getByRole('button', { name: 'Save dates' });
    expect((screen.getByLabelText('Requested on') as HTMLInputElement).value).toBe('2025-12-23');
    expect((screen.getByLabelText('Funded on') as HTMLInputElement).value).toBe('2026-11-12');
    expect(save()).toBeDisabled();

    fireEvent.change(screen.getByLabelText('Requested on'), { target: { value: '2025-10-20' } });
    fireEvent.change(screen.getByLabelText('Funded on'), { target: { value: '2025-11-03' } });
    expect(save()).toBeDisabled(); // no reason yet
    fireEvent.change(screen.getByLabelText('Reason (required)'), { target: { value: 'Bank statement' } });
    fireEvent.click(save());

    expect(state.sent).toEqual([{ id: 'd1', requestDate: '2025-10-20', fundedAt: '2025-11-03', reason: 'Bank statement' }]);
  });

  it('sends only the date that changed', () => {
    open();
    fireEvent.click(screen.getByRole('button', { name: /Correct dates/ }));
    fireEvent.change(screen.getByLabelText('Funded on'), { target: { value: '2026-01-15' } });
    fireEvent.change(screen.getByLabelText('Reason (required)'), { target: { value: 'Bank statement' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save dates' }));
    expect(state.sent).toEqual([{ id: 'd1', fundedAt: '2026-01-15', reason: 'Bank statement' }]);
  });

  it('will not save a funded date before the request date, or a future date', () => {
    open();
    fireEvent.click(screen.getByRole('button', { name: /Correct dates/ }));
    fireEvent.change(screen.getByLabelText('Reason (required)'), { target: { value: 'x' } });

    fireEvent.change(screen.getByLabelText('Funded on'), { target: { value: '2025-12-01' } });
    expect(screen.getByRole('button', { name: 'Save dates' })).toBeDisabled();
    expect(screen.getByText('The funded date cannot be before the request date')).toBeTruthy();

    fireEvent.change(screen.getByLabelText('Funded on'), { target: { value: '2999-01-01' } });
    expect(screen.getByRole('button', { name: 'Save dates' })).toBeDisabled();
  });

  it('offers only the request date on an approved draw', () => {
    state.draw = { ...fundedDraw, status: 'APPROVED', fundedAt: null };
    state.perms = new Set(['draw:correctDates']); // no draw:approve, so no Mark funded either
    open();
    fireEvent.click(screen.getByRole('button', { name: /Correct dates/ }));
    expect(screen.getByLabelText('Requested on')).toBeTruthy();
    expect(screen.queryByLabelText('Funded on')).toBeNull();
  });

  it('is not offered without draw:correctDates, or on a draft', () => {
    state.perms = new Set(['draw:view', 'draw:edit', 'draw:approve']);
    const { unmount } = open();
    expect(screen.queryByRole('button', { name: /Correct dates/ })).toBeNull();
    unmount();

    state.perms.add('draw:correctDates');
    state.draw = { ...fundedDraw, status: 'DRAFT', fundedAt: null };
    open();
    expect(screen.queryByRole('button', { name: /Correct dates/ })).toBeNull();
  });

  it('shows past corrections to everyone who can open the draw', () => {
    state.perms = new Set(['draw:view']);
    state.draw = {
      ...fundedDraw,
      dateCorrections: [{
        id: 'a1', at: '2026-12-17T10:00:00Z', by: { id: 'u1', name: 'Malik' },
        from: { requestDate: '2025-12-23', fundedAt: '2026-11-12' },
        to: { requestDate: '2025-10-20', fundedAt: '2026-11-12' },
        reason: 'Bank statement',
      }],
    };
    open();
    expect(screen.getByText('Date corrections')).toBeTruthy();
    expect(screen.getByText('Requested Dec 23, 2025 → Oct 20, 2025')).toBeTruthy();
    expect(screen.getByText(/Malik · Dec 17, 2026 — Bank statement/)).toBeTruthy();
    expect(screen.queryByText(/^Funded /)).toBeNull(); // funded date was not changed
  });
});
