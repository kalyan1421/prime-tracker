/**
 * Mark funded records the day the lender paid. The button used to send no date, so the
 * API stamped "now": all six POW Leander draws read funded 12 Nov 2026, the day they were
 * typed in (client meeting, 16 Dec 2026).
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { DrawDetailModal } from './DrawDetailModal';
import { localToday } from '../utils/fmt';

const { funded, idle } = vi.hoisted(() => ({
  funded: [] as any[],
  idle: () => ({ mutate: () => {}, mutateAsync: () => Promise.resolve(), isPending: false }),
}));

vi.mock('../hooks/useApi', () => ({
  useDraw: () => ({
    data: { id: 'd1', drawNumber: 1, status: 'APPROVED', approvals: [], documents: [], loan: { lender: 'South Star Bank' } },
    isLoading: false,
  }),
  useDrawChecklist: () => ({ data: [] }),
  useDrawWorkflow: () => ({
    submit: idle(), approveInternal: idle(), submitToLender: idle(), reject: idle(), returnForInfo: idle(), cancel: idle(),
    markFunded: { mutate: (args: any) => { funded.push(args); }, isPending: false },
  }),
  useAttachDrawDocument: idle,
  useRemoveDrawDocument: idle,
  useRenameDrawDocument: idle,
  usePresignedUpload: idle,
}) as any);

vi.mock('../store/authStore', () => ({
  useAuthStore: () => ({ hasPermission: () => true }),
}));

describe('DrawDetailModal — Mark funded', () => {
  beforeEach(() => { funded.length = 0; });

  const open = () => render(<DrawDetailModal drawId="d1" isOpen onClose={() => {}} />);

  it('offers a Funded on date that starts at today', () => {
    open();
    expect((screen.getByLabelText('Funded on') as HTMLInputElement).value).toBe(localToday());
  });

  it('sends the chosen date with Mark funded', () => {
    open();
    fireEvent.change(screen.getByLabelText('Funded on'), { target: { value: '2025-12-23' } });
    fireEvent.click(screen.getByRole('button', { name: /Mark funded/ }));
    expect(funded).toEqual([{ id: 'd1', fundedAt: '2025-12-23' }]);
  });

  it('will not mark funded with no date or a future date', () => {
    open();
    const input = screen.getByLabelText('Funded on');
    const button = () => screen.getByRole('button', { name: /Mark funded/ });

    fireEvent.change(input, { target: { value: '' } });
    expect(button()).toBeDisabled();

    fireEvent.change(input, { target: { value: '2999-01-01' } });
    expect(button()).toBeDisabled();
  });
});
