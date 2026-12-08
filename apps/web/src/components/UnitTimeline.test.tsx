/**
 * The unit timeline (December plan, phase 4).
 *
 * What would fail quietly if it regressed:
 *   - closing the composer must not throw away a half-written update
 *   - an update waiting for signal must stay visible while the composer is closed
 *   - a role is offered only what the endpoint behind it would accept
 *   - the filter chips must actually filter, and say how many there are
 *   - a feed missing a source must say so rather than look complete
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { UnitTimeline } from './UnitTimeline';
import { useSiteOutboxStore } from '../store/siteOutboxStore';

const perms = { set: new Set<string>() };
const state: { timeline: any; unit: any; payments: any[] } = { timeline: null, unit: null, payments: [] };

const entry = (over: Record<string, unknown>) => ({
  detail: null, actor: null, amount: null, ref: null, extra: {}, ...over,
});

vi.mock('../hooks/useApi', () => ({
  useUnitTimeline: () => ({ data: state.timeline, isLoading: false, isError: false }),
  useUnit: () => ({ data: state.unit }),
  useSalePayments: () => ({ data: state.payments, isLoading: false }),
  useLogPayment: () => ({ mutateAsync: vi.fn(), isPending: false }),
  useUpdateSale: () => ({ mutateAsync: vi.fn(), isPending: false }),
  useAddLeaseEvent: () => ({ mutateAsync: vi.fn(), isPending: false }),
  useUploadDocument: () => ({ mutateAsync: vi.fn(), isPending: false }),
  useDocuments: () => ({ data: [], isLoading: false }),
  useCreateComment: () => ({ mutateAsync: vi.fn(), isPending: false }),
  useCustomOptions: () => ({ data: [] }),
  useDailyLogs: () => ({ data: [], isLoading: false }),
  useCreateDailyLog: () => ({ mutateAsync: vi.fn(), isPending: false }),
  useDeleteDailyLog: () => ({ mutate: vi.fn(), isPending: false }),
  useUpdateDailyLog: () => ({ mutateAsync: vi.fn(), isPending: false }),
  useAddDailyLogPhoto: () => ({ mutateAsync: vi.fn(), isPending: false }),
  useRemoveDailyLogPhoto: () => ({ mutate: vi.fn(), isPending: false }),
  usePresignedUpload: () => ({ mutateAsync: vi.fn(), isPending: false }),
  useBuildings: () => ({ data: [] }),
  useUnitConstructionStages: () => ({ data: [] }),
  useAssignableUsers: () => ({ data: [] }),
}) as any);

vi.mock('../store/authStore', () => ({
  useAuthStore: (sel?: any) => {
    const store = { user: { id: 'victor' }, hasPermission: (p: string) => perms.set.has(p) };
    return sel ? sel(store) : store;
  },
}));

const renderTimeline = (props: Partial<Parameters<typeof UnitTimeline>[0]> = {}) => render(
  <QueryClientProvider client={new QueryClient()}>
    <MemoryRouter>
      <UnitTimeline projectId="p1" unitId="u1" {...props} />
    </MemoryRouter>
  </QueryClientProvider>,
);

const OPEN = { name: "Add to this unit's timeline…" };

beforeEach(() => {
  perms.set = new Set(['dailylog:edit', 'comment:edit']);
  state.timeline = { entries: [], counts: {}, partial: false };
  state.unit = { id: 'u1', sales: [], leases: [] };
  state.payments = [];
  useSiteOutboxStore.setState({ items: [] });
});

describe('UnitTimeline composer', () => {
  it('starts as one line and opens on a site update for someone who can post one', () => {
    renderTimeline();
    const box = screen.getByLabelText('What happened on this unit?');
    expect(box).not.toBeVisible();
    fireEvent.click(screen.getByRole('button', OPEN));
    expect(box).toBeVisible();
    expect(screen.queryByRole('button', OPEN)).toBeNull();
  });

  it('keeps a half-written update when it is closed and opened again', () => {
    renderTimeline();
    fireEvent.click(screen.getByRole('button', OPEN));
    const box = screen.getByLabelText('What happened on this unit?') as HTMLTextAreaElement;
    fireEvent.change(box, { target: { value: 'Drywall on the north wall' } });
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(box).not.toBeVisible();
    fireEvent.click(screen.getByRole('button', OPEN));
    expect((screen.getByLabelText('What happened on this unit?') as HTMLTextAreaElement).value)
      .toBe('Drywall on the north wall');
  });

  it('still shows an update waiting for signal while the composer is closed', () => {
    useSiteOutboxStore.getState().add({
      clientRef: 'r1', userId: 'victor', payload: { projectId: 'p1', unitId: 'u1', notes: 'Tile delivered' },
      createdAt: 1, attempts: 1, error: null,
    });
    renderTimeline();
    const notices = screen.getAllByText('1 update saved on this device, not sent yet');
    expect(notices.some((n) => !n.closest('[hidden]'))).toBe(true);
  });

  it('offers a note, not a site update, to a role that can only comment', () => {
    perms.set = new Set(['comment:edit']);
    renderTimeline();
    fireEvent.click(screen.getByRole('button', OPEN));
    expect(screen.getByLabelText('A note for the team')).toBeVisible();
    expect(screen.queryByLabelText('What happened on this unit?')).toBeNull();
    // One mode: no tabs to choose between.
    expect(screen.queryByRole('tab')).toBeNull();
  });

  it('shows nothing to add for a read-only role', () => {
    perms.set = new Set();
    renderTimeline();
    expect(screen.queryByRole('button', OPEN)).toBeNull();
  });

  it('offers payments and deal steps only with the rights and a live sale to apply them to', () => {
    perms.set = new Set(['comment:edit', 'payment:log', 'sales:edit']);
    renderTimeline();
    fireEvent.click(screen.getByRole('button', OPEN));
    // No sale on the unit: nothing to log a payment against or move forward.
    expect(screen.queryByRole('tab', { name: 'Payment' })).toBeNull();
    expect(screen.queryByRole('tab', { name: 'Deal step' })).toBeNull();
  });

  it('lists what is still owed on the sale, and moves it forward only to stages ahead of it', () => {
    perms.set = new Set(['comment:edit', 'payment:log', 'sales:edit']);
    state.unit = { id: 'u1', leases: [], sales: [{ id: 's1', buyer: 'Coastal Ventures', status: 'LOI_SIGNED' }] };
    state.payments = [
      { id: 'p1', label: 'Deposit', amount: 41000, paidAmount: 41000, status: 'PAID' },
      { id: 'p2', label: 'Second installment', amount: 100000, paidAmount: 25000, status: 'PARTIALLY_PAID', dueDate: '2027-01-15' },
    ];
    renderTimeline();
    fireEvent.click(screen.getByRole('button', OPEN));

    fireEvent.click(screen.getByRole('tab', { name: 'Payment' }));
    expect(screen.queryByText('Deposit')).toBeNull();
    expect(screen.getByText('Second installment')).toBeTruthy();
    expect(screen.getByText('$75,000 left')).toBeTruthy();

    fireEvent.click(screen.getByRole('tab', { name: 'Deal step' }));
    expect(screen.getByRole('button', { name: 'Mark Under contract' })).toBeTruthy();
  });

  it('leaves the deal step out for a closed sale with no lease', () => {
    perms.set = new Set(['comment:edit', 'sales:edit', 'lease:edit']);
    state.unit = { id: 'u1', leases: [], sales: [{ id: 's1', buyer: 'Coastal Ventures', status: 'CLOSED' }] };
    renderTimeline();
    fireEvent.click(screen.getByRole('button', OPEN));
    expect(screen.queryByRole('tab', { name: 'Deal step' })).toBeNull();
  });
});

describe('UnitTimeline feed', () => {
  const feed = () => ({
    entries: [
      entry({ id: 'deal_stage:e2', type: 'deal_stage', category: 'DEAL', at: '2026-12-05T12:00:00Z', title: 'Under contract, $410,000' }),
      entry({ id: 'sale_receipt:r1', type: 'sale_receipt', category: 'PAYMENTS', at: '2026-12-02T12:00:00Z', title: '$41,000 received · Deposit' }),
      entry({
        id: 'update_post:u1', type: 'update_post', category: 'NOTES', at: '2026-11-20T12:00:00Z', title: 'Buyer wants the parking plan',
        ref: { kind: 'update', id: 'u1' }, extra: { status: 'DONE', filedToUnit: true, replyCount: 2, restricted: false },
      }),
      entry({
        id: 'lead:l1', type: 'lead', category: 'LEADS', at: '2026-10-01T12:00:00Z', title: 'New lead: Coastal Ventures',
        ref: { kind: 'lead', id: 'l1' },
      }),
    ],
    counts: { LEADS: 1, DEAL: 1, PAYMENTS: 1, SITE: 0, NOTES: 1, FILES: 0 },
    partial: false,
  });

  it('shows everything newest first under month headings, with links to the records', () => {
    state.timeline = feed();
    renderTimeline();
    const items = screen.getAllByRole('listitem');
    expect(items[0].textContent).toContain('December 2026');
    expect(items[0].textContent).toContain('Under contract, $410,000');
    // A day entered by hand is read in UTC, so it is the same day wherever it is viewed.
    expect(items[0].textContent).toContain('Dec 5, 2026');
    expect(items[2].textContent).toContain('November 2026');
    expect(within(items[2]).getByText('Filed on unit')).toBeTruthy();
    expect(within(items[2]).getByRole('link', { name: 'Open in Updates' }).getAttribute('href')).toBe('/updates?post=u1');
    expect(within(items[3]).getByRole('link', { name: 'Open lead' }).getAttribute('href')).toBe('/leads?lead=l1');
  });

  it('filters by kind, and offers a chip only for kinds that have entries', () => {
    state.timeline = feed();
    renderTimeline();
    expect(screen.queryByRole('button', { name: /^Site/ })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Payments 1' }));
    expect(screen.getAllByRole('listitem')).toHaveLength(1);
    expect(screen.getByText('$41,000 received · Deposit')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'All 4' }));
    expect(screen.getAllByRole('listitem')).toHaveLength(4);
  });

  it('caps a compact feed and links to the whole timeline on the unit page', () => {
    state.timeline = feed();
    renderTimeline({ compact: true, limit: 2, modes: [] });
    expect(screen.getAllByRole('listitem')).toHaveLength(2);
    expect(screen.getByRole('link', { name: 'Show all 4 on the unit page' }).getAttribute('href'))
      .toBe('/projects/p1/units/u1?tab=timeline');
  });

  it('says so when part of the history could not be loaded', () => {
    state.timeline = { ...feed(), partial: true };
    renderTimeline();
    expect(screen.getByText(/some entries may be missing/)).toBeTruthy();
  });
});
