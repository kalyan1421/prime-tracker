/**
 * Brokers page and the deals panel a broker row opens into (December plan, phase 6).
 *
 * What would fail quietly if it regressed:
 *   - the totals must count lease commission as well as sale commission, and show what is owed
 *   - a row opens into that broker's deals, and only one broker is open at a time
 *   - a commission line must say where its % came from, and an estimate must not read as money earned
 *   - a deal missing its commission is called out, since it is left out of earned and owed
 *   - someone without broker:edit sees the deals but none of the actions that change them
 *   - Tag a deal reports conflicts and missing deals, and a missing one links to recording it
 *     with the broker picked
 *   - the lease commission dialog will not save without saying what the % is of
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, within, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import BrokersPage from './BrokersPage';
import { commissionLine, placeText, ordinal, rateSummary, TagResult } from '../components/BrokerDealsPanel';
import type { BrokerDeal, BrokerDealsData, BrokerTagResult } from '../hooks/useApi';

const perms = { set: new Set<string>() };
const state: { deals: Record<string, BrokerDealsData>; tag: BrokerTagResult | null } = { deals: {}, tag: null };
const calls = { tag: vi.fn(), pct: vi.fn(), paid: vi.fn() };
const mutation = (fn?: (...a: any[]) => any) => ({ mutateAsync: vi.fn(async (...a: any[]) => fn?.(...a)), mutate: vi.fn(), isPending: false });

const BROKERS = [
  { id: 'b1', name: 'Ravi Kumar', company: 'RK Realty', commissionRate: 3, commissionFlat: null, isActive: true },
  { id: 'b2', name: 'Srini Rao', company: null, email: 'srini@example.com', commissionRate: null, commissionFlat: 2500, isActive: true },
];
const REPORT = [
  { brokerId: 'b1', leads: 4, closedSales: 1, leasesSigned: 1, closedValue: 400000, totalCommissionEarned: 15000, totalCommissionOwed: 6000 },
  { brokerId: 'b2', leads: 2, closedSales: 0, leasesSigned: 0, closedValue: 0, totalCommissionEarned: 0, totalCommissionOwed: 0 },
];

vi.mock('../hooks/useApi', () => ({
  useBrokers: () => ({ data: BROKERS, isLoading: false }),
  useBrokerReport: () => ({ data: REPORT }),
  useCreateBroker: () => mutation(),
  useUpdateBroker: () => mutation(),
  useDeleteBroker: () => mutation(),
  useBrokerDeals: (id: string) => ({ data: state.deals[id], isLoading: false, isError: false }),
  useSetBrokerRate: () => mutation(),
  useRemoveBrokerRate: () => mutation(),
  useTagBrokerDeals: () => mutation((body: any) => { calls.tag(body); return state.tag; }),
  useSetBrokerDealCommission: () => mutation((body: any) => calls.pct(body)),
  useAddCommissionInstallment: () => mutation(),
  useMarkCommissionInstallmentPaid: () => mutation((body: any) => calls.paid(body)),
  useProjects: () => ({ data: [{ id: 'p1', name: 'Lewisville' }] }),
  useBuildings: () => ({ data: [{ id: 'bd1', name: 'B1' }] }),
  useUnits: () => ({
    data: [
      { id: 'u101', unitNumber: '101', status: 'SOLD', building: { id: 'bd1', name: 'B1' } },
      { id: 'u102', unitNumber: '102', status: 'AVAILABLE', building: { id: 'bd1', name: 'B1' } },
    ],
    isLoading: false,
  }),
}) as any);

vi.mock('../store/authStore', () => ({
  useAuthStore: (sel?: any) => {
    const store = { user: { id: 'renya' }, hasPermission: (p: string) => perms.set.has(p) };
    return sel ? sel(store) : store;
  },
}));

const deal = (over: Partial<BrokerDeal> = {}): BrokerDeal => ({
  key: 'S:s1', kind: 'SALE', id: 's1', project: { id: 'p1', name: 'Lewisville' },
  building: { id: 'bd1', name: 'B1' }, unit: { id: 'u101', unitNumber: '101' }, combinedDealRef: null,
  party: 'Coastal Ventures', status: 'CLOSED', value: 400000, termMonths: null, date: '2026-11-20T12:00:00.000Z',
  pct: 3, pctSource: 'PROPERTY', basis: null, commission: 12000, earned: true, estimate: null,
  paid: 6000, owed: 6000,
  installments: [
    { id: 'ci1', sequence: 1, amount: 6000, paidAt: '2026-11-25T12:00:00.000Z', notes: null },
    { id: 'ci2', sequence: 2, amount: 6000, paidAt: null, notes: null },
  ],
  ...over,
});

const RAVI = (): BrokerDealsData => ({
  broker: { id: 'b1', name: 'Ravi Kumar', company: 'RK Realty', commissionRate: 3, commissionFlat: null },
  totals: { deals: 3, closedValue: 400000, earned: 15000, paid: 9000, owed: 6000, missingCommission: 1, leads: 4 },
  rates: [{ projectId: 'p1', projectName: 'Lewisville', ratePct: 3, notes: null }],
  deals: [
    deal(),
    deal({
      key: 'L:l1', kind: 'LEASE', id: 'l1', party: 'Cream Stone', status: 'ACTIVE', unit: { id: 'u201', unitNumber: '201' },
      value: 5000, termMonths: 60, pct: 60, pctSource: 'DEAL', basis: 'FIRST_MONTH_RENT', commission: 3000,
      paid: 3000, owed: 0, installments: [{ id: 'ci3', sequence: 1, amount: 3000, paidAt: '2026-10-02T12:00:00.000Z', notes: null }],
    }),
    deal({
      key: 'S:s2', id: 's2', party: 'Metro Retail', status: 'CLOSED', unit: null,
      pct: 5, pctSource: 'BROKER', commission: null, earned: false, estimate: 20000, paid: 0, owed: 0, installments: [],
    }),
  ],
  leads: [{ id: 'ld1', name: 'Ana Lopez', status: 'SITE_VISIT', createdAt: '2026-12-01T10:00:00.000Z', project: { id: 'p1', name: 'Lewisville' }, unit: null }],
});

function renderPage() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter><BrokersPage /></MemoryRouter>
    </QueryClientProvider>,
  );
}

const rowToggle = (name: string) => screen.getByRole('button', { name: new RegExp(name) , expanded: false });

beforeEach(() => {
  perms.set = new Set(['broker:view']);
  state.deals = { b1: RAVI(), b2: { ...RAVI(), broker: { ...RAVI().broker, id: 'b2', name: 'Srini Rao' }, deals: [], leads: [], rates: [], totals: { deals: 0, closedValue: 0, earned: 0, paid: 0, owed: 0, missingCommission: 0, leads: 2 } } };
  state.tag = null;
  calls.tag.mockReset(); calls.pct.mockReset(); calls.paid.mockReset();
});

describe('helpers', () => {
  it('names the place, and says so when the deal is a whole building', () => {
    expect(placeText(deal())).toBe('B1 · Unit 101');
    expect(placeText(deal({ unit: null }))).toBe('B1 (whole building)');
  });

  it('says where the % came from, and marks an estimate as one', () => {
    expect(commissionLine(deal())).toBe('3% · property rate');
    expect(commissionLine(deal({ kind: 'LEASE', pct: 60, basis: 'FIRST_MONTH_RENT', pctSource: 'DEAL' })))
      .toBe("60% of the first month's rent · set on the deal");
    expect(commissionLine(deal({ commission: null, estimate: 20000, pct: 5, pctSource: 'BROKER' })))
      .toBe('About $20,000 at 5% (broker default)');
    expect(commissionLine(deal({ kind: 'LEASE', commission: null, estimate: null, basis: null, pct: null, pctSource: null })))
      .toMatch(/No basis recorded/);
    expect(commissionLine(deal({ commission: 5000, pct: null, pctSource: null }))).toBe('Entered by hand');
  });

  it('words the default rate for whether any property has its own', () => {
    const broker = RAVI().broker;
    expect(rateSummary({ broker, rates: RAVI().rates })).toBe('Elsewhere: 3% (default)');
    expect(rateSummary({ broker, rates: [] })).toBe('3% at every property (default)');
    expect(rateSummary({ broker: { ...broker, commissionRate: null, commissionFlat: 2500 }, rates: [] })).toBe('$2,500 flat at every property (default)');
    expect(rateSummary({ broker: { ...broker, commissionRate: null }, rates: [] })).toBe('No rate set yet, for any property or as a default');
  });

  it('writes ordinals the way people say them', () => {
    expect([1, 2, 3, 4, 11, 12, 13, 21, 22, 101].map(ordinal)).toEqual(['1st', '2nd', '3rd', '4th', '11th', '12th', '13th', '21st', '22nd', '101st']);
  });
});

describe('Brokers page', () => {
  it('totals lease and sale commission, and shows what is still owed', () => {
    renderPage();
    expect(screen.getAllByText('Still owed')).toHaveLength(2); // the tile and the column
    expect(screen.getAllByText('$15,000').length).toBeGreaterThan(0);
    expect(screen.getAllByText('$6,000').length).toBeGreaterThan(0);
    expect(screen.getByText('1 sale, 1 lease')).toBeInTheDocument();
    expect(screen.getByText('$2,500 flat')).toBeInTheDocument();
  });

  it('opens one broker at a time into their deals', () => {
    renderPage();
    expect(screen.queryByText('Coastal Ventures')).not.toBeInTheDocument();
    fireEvent.click(rowToggle('Ravi Kumar'));
    expect(screen.getByRole('button', { name: /Ravi Kumar/, expanded: true })).toBeInTheDocument();
    expect(screen.getByText('Coastal Ventures')).toBeInTheDocument();
    expect(screen.getByText('Cream Stone')).toBeInTheDocument();

    fireEvent.click(rowToggle('Srini Rao'));
    expect(screen.queryByText('Coastal Ventures')).not.toBeInTheDocument();
    expect(screen.getByText(/No sales or leases are credited to Srini Rao yet/)).toBeInTheDocument();
  });

  it('shows each deal with its place, commission, installments and what is owed', () => {
    renderPage();
    fireEvent.click(rowToggle('Ravi Kumar'));
    const row = screen.getByText('Coastal Ventures').closest('tr')!;
    expect(within(row).getByText('B1 · Unit 101').closest('a')).toHaveAttribute('href', '/projects/p1/units/u101');
    expect(within(row).getByText('3% · property rate')).toBeInTheDocument();
    expect(within(row).getByText('1st payment $6,000')).toBeInTheDocument();
    expect(within(row).getByText('paid Nov 25, 2026')).toBeInTheDocument();
    expect(within(row).getByText('$6,000 owed')).toBeInTheDocument();

    const lease = screen.getByText('Cream Stone').closest('tr')!;
    expect(within(lease).getByText('60 months')).toBeInTheDocument();
    expect(within(lease).getByText('Paid in full')).toBeInTheDocument();
  });

  it('keeps an estimate out of earned, and says why a deal is not counted', () => {
    renderPage();
    fireEvent.click(rowToggle('Ravi Kumar'));
    const row = screen.getByText('Metro Retail').closest('tr')!;
    expect(within(row).getByText('Not recorded')).toBeInTheDocument();
    expect(within(row).getByText('About $20,000 at 5% (broker default)')).toBeInTheDocument();
    expect(within(row).getByText('Not counted yet')).toBeInTheDocument();
    expect(screen.getByText(/1 closed or live deal has no commission recorded/)).toBeInTheDocument();
  });

  it('lists the rate per property and the leads the broker brought', () => {
    renderPage();
    fireEvent.click(rowToggle('Ravi Kumar'));
    expect(screen.getByText('Lewisville 3%')).toBeInTheDocument();
    expect(screen.getByText('Elsewhere: 3% (default)')).toBeInTheDocument();
    expect(screen.getByText('Ana Lopez').closest('a')).toHaveAttribute('href', '/leads?lead=ld1');
  });

  it('offers no actions that change deals without broker:edit', () => {
    renderPage();
    fireEvent.click(rowToggle('Ravi Kumar'));
    expect(screen.queryByRole('button', { name: 'Tag a deal' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Set %|Change %/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Mark paid' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Edit Ravi Kumar/ })).not.toBeInTheDocument();
    expect(screen.getByText('not paid')).toBeInTheDocument();
  });

  it('offers the actions with broker:edit', () => {
    perms.set = new Set(['broker:view', 'broker:edit', 'sales:edit', 'lease:edit']);
    renderPage();
    fireEvent.click(rowToggle('Ravi Kumar'));
    expect(screen.getByRole('button', { name: 'Tag a deal' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Set %' })).toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: 'Change %' })).toHaveLength(2);
    expect(screen.getByRole('button', { name: 'Mark paid' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Edit Ravi Kumar' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Change or remove the rate at Lewisville' })).toBeInTheDocument();
  });

  it('will not save a lease % without saying what it is of', async () => {
    perms.set = new Set(['broker:view', 'broker:edit']);
    state.deals.b1.deals[1] = { ...state.deals.b1.deals[1], basis: null, pct: null, pctSource: null, commission: null, earned: false };
    renderPage();
    fireEvent.click(rowToggle('Ravi Kumar'));
    const lease = screen.getByText('Cream Stone').closest('tr')!;
    fireEvent.click(within(lease).getByRole('button', { name: 'Set %' }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.change(within(dialog).getByLabelText(/Commission \(%\)/), { target: { value: '50' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
    expect(await within(dialog).findByText('Say what the % is of')).toBeInTheDocument();
    expect(calls.pct).not.toHaveBeenCalled();
  });

  it('marks an installment paid on the day picked, as a day', async () => {
    perms.set = new Set(['broker:view', 'broker:edit']);
    renderPage();
    fireEvent.click(rowToggle('Ravi Kumar'));
    fireEvent.click(screen.getByRole('button', { name: 'Mark paid' }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.change(within(dialog).getByLabelText(/Day paid/), { target: { value: '2026-12-01' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Mark paid' }));
    await waitFor(() => expect(calls.paid).toHaveBeenCalledWith({ installmentId: 'ci2', paidAt: '2026-12-01T12:00:00.000Z' }));
  });
});

describe('Tag a deal', () => {
  async function openTag() {
    perms.set = new Set(['broker:view', 'broker:edit', 'sales:edit', 'lease:edit']);
    renderPage();
    fireEvent.click(rowToggle('Ravi Kumar'));
    fireEvent.click(screen.getByRole('button', { name: 'Tag a deal' }));
    return screen.findByRole('dialog');
  }

  it('asks for the property and a unit before tagging', async () => {
    const dialog = await openTag();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Tag' }));
    expect(await within(dialog).findByText('Pick the property')).toBeInTheDocument();
    expect(calls.tag).not.toHaveBeenCalled();
  });

  it('reports what was credited, what belongs to another broker, and what has no deal yet', () => {
    const onReplace = vi.fn();
    render(
      <MemoryRouter>
        <TagResult
          result={{
            linked: ['Unit 101'], already: ['Unit 104'],
            conflicts: [{ label: 'Unit 102', dealId: 's9', broker: 'Srini Rao' }],
            missing: [{ label: 'Unit 103', unitId: 'u103', buildingId: null }, { label: 'B2', unitId: null, buildingId: 'bd2' }],
          }}
          need="sale" projectId="p1" brokerId="b1" onReplace={onReplace} replacing={false}
        />
      </MemoryRouter>,
    );
    expect(screen.getByText('Credited: Unit 101.')).toBeInTheDocument();
    expect(screen.getByText('Already credited to this broker: Unit 104.')).toBeInTheDocument();
    expect(screen.getByText(/Unit 102 \(Srini Rao\)/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Move it to this broker' }));
    expect(onReplace).toHaveBeenCalled();
    expect(screen.getByText('Record the sale on Unit 103').closest('a'))
      .toHaveAttribute('href', '/projects/p1/units/u103?record=sale&broker=b1');
    expect(screen.getByText('Open B2').closest('a')).toHaveAttribute('href', '/projects/p1/buildings/bd2');
  });

  it('disables the deal kind the user cannot edit', async () => {
    perms.set = new Set(['broker:view', 'broker:edit', 'lease:edit']);
    renderPage();
    fireEvent.click(rowToggle('Ravi Kumar'));
    fireEvent.click(screen.getByRole('button', { name: 'Tag a deal' }));
    const dialog = await screen.findByRole('dialog');
    const native = dialog.querySelectorAll('select');
    const kind = Array.from(native).find((el) => Array.from(el.options).some((o) => o.value === 'LEASE'));
    expect(kind).toBeTruthy();
    expect(kind!.value).toBe('LEASE');
  });
});
