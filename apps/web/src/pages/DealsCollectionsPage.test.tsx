/**
 * Deals & Collections (December plan, phase 5).
 *
 * What would fail quietly if it regressed:
 *   - a row's one status line must say where the deal stands, and never call a sale paid off
 *     when its schedule covers only part of the price
 *   - a month cell takes the colour of its worst item, so one late payment is not hidden
 *   - the filters must narrow to what they say (Owed now is the old Receivables view)
 *   - a role is offered only the payment action the endpoint behind it would accept
 *   - a missing record links straight to recording the deal, for someone who can
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import DealsCollectionsPage, { statusLine, cellSummary, unitsText } from './DealsCollectionsPage';
import type { CollectionItem, CollectionRow, CollectionsFeed } from '../hooks/useApi';

const perms = { set: new Set<string>() };
const state: { feed: CollectionsFeed | null } = { feed: null };
const mutation = () => ({ mutateAsync: vi.fn(), mutate: vi.fn(), isPending: false });

vi.mock('../hooks/useApi', () => ({
  useCollections: () => ({ data: state.feed, isLoading: false, isError: false, isFetching: false }),
  useCollectionDeal: () => ({ data: undefined, isLoading: true }),
  useProjects: () => ({ data: [] }),
  useBuildings: () => ({ data: [] }),
  useDocuments: () => ({ data: [], isLoading: false }),
  useRecordRentPayment: () => mutation(),
  useClearRentPayment: () => mutation(),
  useGenerateRentInvoices: () => mutation(),
  useLogPayment: () => mutation(),
}) as any);

// The drawer's unit history has its own tests; here it only needs to exist.
vi.mock('../components/UnitTimeline', () => ({ UnitTimeline: () => null }));

vi.mock('../store/authStore', () => ({
  useAuthStore: (sel?: any) => {
    const store = { user: { id: 'renya' }, hasPermission: (p: string) => perms.set.has(p) };
    return sel ? sel(store) : store;
  },
}));

const item = (over: Partial<CollectionItem> = {}): CollectionItem => ({
  id: 'i1', source: 'RENT', dealId: 'l1', unitLabel: null, label: 'December rent', month: '2026-12',
  dueDate: '2026-12-01T00:00:00.000Z', amount: 5000, paid: 0, paidAt: null, method: null, reference: null,
  state: 'DUE', projected: false, ...over,
});

const row = (over: Partial<CollectionRow> = {}): CollectionRow => ({
  key: 'L:l1', kind: 'LEASE', dealIds: ['l1'], combinedDealRef: null,
  project: { id: 'p1', name: 'Lewisville' }, building: { id: 'b1', name: 'B1' },
  units: [{ id: 'u201', unitNumber: '201', unitType: 'RETAIL', sqft: 1200 }], wholeBuilding: false,
  party: 'Cream Stone', dealStatus: 'ACTIVE', price: 5000, paidToDate: 0, balance: 0, unscheduled: 0,
  overdue: 0, overdueSince: null, dueNow: 0, nextDue: null, paidCount: 0, count: 0, lastPaidAt: null,
  paidThrough: null, deposit: null, prepaid: 0, collectedThisMonth: 0, state: 'PAID_UP',
  dates: { closing: null, leaseEnd: null, endedOn: null }, months: {}, undated: [], earlier: { count: 0, open: 0 },
  ...over,
});

const MONTHS = ['2026-09', '2026-10', '2026-11', '2026-12', '2027-01', '2027-02'];

const feedOf = (rows: CollectionRow[], missing: CollectionsFeed['missing'] = []): CollectionsFeed => ({
  today: '2026-12-09', months: MONTHS, rows, missing, canSeeSales: true, canSeeLeases: true,
  totals: {
    overdue: rows.reduce((t, r) => t + r.overdue, 0), dueNow: rows.reduce((t, r) => t + r.dueNow, 0),
    collectedThisMonth: 0, deals: rows.length, missing: missing.length,
  },
});

/** One late sale, one lease due this month, one lease paid ahead. */
const SHEET = () => [
  row({
    key: 'S:s1', kind: 'SALE', dealIds: ['s1'], party: 'Coastal Ventures', dealStatus: 'UNDER_CONTRACT',
    units: [{ id: 'u101', unitNumber: '101', unitType: 'RETAIL', sqft: 1000 }],
    price: 300000, paidToDate: 100000, balance: 200000, overdue: 75000, overdueSince: '2026-11-15T12:00:00.000Z',
    paidCount: 1, count: 3, state: 'OVERDUE',
    months: {
      '2026-11': [item({
        id: 'i2', source: 'INSTALLMENT', dealId: 's1', label: 'Second installment', month: '2026-11',
        dueDate: '2026-11-15T12:00:00.000Z', amount: 100000, paid: 25000, state: 'OVERDUE',
      })],
    },
  }),
  row({
    key: 'L:l1', party: 'Cream Stone', balance: 5000, dueNow: 5000, state: 'DUE', paidThrough: '2026-11',
    months: { '2026-12': [item()] },
  }),
  row({
    key: 'L:l2', dealIds: ['l2'], party: 'Bright Smile Dental',
    units: [{ id: 'u202', unitNumber: '202', unitType: 'MEDICAL', sqft: 1500 }],
    paidThrough: '2026-12', state: 'PAID_UP',
  }),
];

const renderPage = (path = '/collections') => render(
  <QueryClientProvider client={new QueryClient()}>
    <MemoryRouter initialEntries={[path]}>
      <DealsCollectionsPage />
    </MemoryRouter>
  </QueryClientProvider>,
);

const shownParties = () => screen.queryAllByRole('button', { name: /^Open / }).map((b) => b.getAttribute('aria-label'));

beforeEach(() => {
  perms.set = new Set(['sales:view', 'lease:view']);
  state.feed = feedOf(SHEET());
});

describe('wording', () => {
  it('names units sold together as a run, a list, or the whole building', () => {
    const u = (n: string) => ({ id: n, unitNumber: n, unitType: 'RETAIL', sqft: null });
    expect(unitsText({ units: [u('101'), u('102'), u('103')], wholeBuilding: false })).toBe('Units 101–103');
    expect(unitsText({ units: [u('203'), u('204'), u('207')], wholeBuilding: false })).toBe('Units 203, 204 and 207');
    expect(unitsText({ units: [], wholeBuilding: true })).toBe('Whole building');
  });

  it('says when a sale was paid off, and how far behind a late one is', () => {
    expect(statusLine(row({ kind: 'SALE', state: 'FULLY_PAID', lastPaidAt: '2026-09-03T12:00:00.000Z' })))
      .toBe('Fully paid on Sep 3, 2026');
    expect(statusLine(SHEET()[0])).toBe('1 of 3 paid · $200,000 open · $75,000 overdue since Nov 15, 2026');
  });

  it('does not call a sale paid off while part of its price has no installment', () => {
    const line = statusLine(row({ kind: 'SALE', state: 'PAID_UP', price: 2000, paidCount: 2, count: 2, unscheduled: 1000 }));
    expect(line).toBe('Every installment paid · $1,000 of the price has no installment yet');
    expect(line).not.toMatch(/Fully paid/);
  });

  it('gives a lease the month it is paid through, and says when one has ended', () => {
    expect(statusLine(row({ state: 'DUE', paidThrough: '2026-11', nextDue: '2026-12-01T00:00:00.000Z' })))
      .toBe('Paid through Nov 2026 · next due Dec 1, 2026');
    expect(statusLine(row({ state: 'ENDED', dealStatus: 'EXPIRED', dates: { closing: null, leaseEnd: null, endedOn: '2026-06-30T00:00:00.000Z' } })))
      .toBe('Ended Jun 30, 2026 · nothing owed');
  });

  it('colours a month by its worst item, and marks money paid to a tenant apart', () => {
    expect(cellSummary([item({ state: 'PAID', paid: 5000 }), item({ id: 'i2', state: 'OVERDUE' })]).state).toBe('OVERDUE');
    expect(cellSummary([item({ source: 'OBLIGATION', outgoing: true, state: 'PAID', amount: 20000 })]))
      .toMatchObject({ state: 'OUTGOING', title: 'Paid to tenant', detail: '$20,000' });
  });
});

describe('filters', () => {
  it('shows every deal by default, grouped under project and building', () => {
    renderPage();
    expect(shownParties()).toHaveLength(3);
    expect(screen.getByText('Lewisville · B1')).toBeTruthy();
  });

  it('narrows to what each filter says', () => {
    renderPage();
    const show = within(screen.getByRole('group', { name: 'Show' }));

    fireEvent.click(show.getByRole('button', { name: 'Overdue' }));
    expect(shownParties()).toEqual(['Open Unit 101, Coastal Ventures']);

    // The old Receivables view: late or not, everything owed now.
    fireEvent.click(show.getByRole('button', { name: 'Owed now' }));
    expect(shownParties()).toEqual(['Open Unit 101, Coastal Ventures', 'Open Unit 201, Cream Stone']);

    fireEvent.click(show.getByRole('button', { name: 'Due this month' }));
    expect(shownParties()).toEqual(['Open Unit 201, Cream Stone']);

    fireEvent.click(show.getByRole('button', { name: 'Paid up' }));
    expect(shownParties()).toEqual(['Open Unit 202, Bright Smile Dental']);
  });

  it('opens on a filter from the link the old Receivables page now redirects to', () => {
    renderPage('/collections?state=owed');
    expect(shownParties()).toHaveLength(2);
  });

  it('searches by tenant or buyer', () => {
    renderPage();
    fireEvent.change(screen.getByLabelText('Search deals'), { target: { value: 'smile' } });
    expect(shownParties()).toEqual(['Open Unit 202, Bright Smile Dental']);
  });
});

describe('recording a payment from a month', () => {
  it('offers rent recording only to a role that can collect rent', () => {
    perms.set = new Set(['lease:view', 'rent:collect']);
    renderPage();
    fireEvent.click(screen.getByRole('button', { name: /^December 2026: Due/ }));
    expect(screen.getByRole('button', { name: 'Record rent' })).toBeTruthy();
  });

  it('shows the month but no rent action to a role that can only look', () => {
    renderPage();
    fireEvent.click(screen.getByRole('button', { name: /^December 2026: Due/ }));
    expect(screen.getByText('December rent')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Record rent' })).toBeNull();
  });

  it('offers to log an installment only with the right to log payments', () => {
    perms.set = new Set(['sales:view', 'payment:log']);
    renderPage();
    fireEvent.click(screen.getByRole('button', { name: /^November 2026: Overdue/ }));
    expect(screen.getByRole('button', { name: 'Log payment' })).toBeTruthy();
  });

  it('leaves the installment action out without it', () => {
    renderPage();
    fireEvent.click(screen.getByRole('button', { name: /^November 2026: Overdue/ }));
    expect(screen.getByText('Second installment')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Log payment' })).toBeNull();
  });
});

describe('missing records', () => {
  const missing = [
    { unitId: 'u105', unitNumber: '105', unitType: 'RETAIL', sqft: 1000, status: 'SOLD', need: 'SALE' as const,
      building: { id: 'b1', name: 'B1' }, project: { id: 'p1', name: 'Lewisville' } },
    { unitId: 'u203', unitNumber: '203', unitType: 'RESTAURANT', sqft: 3000, status: 'LEASED', need: 'LEASE' as const,
      building: { id: 'b2', name: 'B2' }, project: { id: 'p1', name: 'Lewisville' } },
  ];

  it('links straight to recording the deal for someone who can', () => {
    perms.set = new Set(['sales:view', 'sales:edit']);
    state.feed = feedOf(SHEET(), missing);
    renderPage('/collections?state=missing');
    // HeroUI renders a link-button as an <a> with the button role.
    const href = (name: string) => screen.getByText(name).closest('a')?.getAttribute('href');
    expect(href('Record the sale')).toBe('/projects/p1/units/u105?record=sale');
    // No right to record a lease: the unit opens, nothing more.
    expect(href('Open unit')).toBe('/projects/p1/units/u203');
  });

  it('says so when every marked unit has its deal', () => {
    renderPage('/collections?state=missing');
    expect(screen.getByText(/Every unit marked sold, under contract or leased has its deal recorded/)).toBeTruthy();
  });
});
