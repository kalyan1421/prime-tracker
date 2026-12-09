import { BadRequestException, NotFoundException } from '@nestjs/common';
import { CollectionsService, deriveState, windowMonths } from './collections.service';
import { LeaseRentInvoiceService } from '../leases/lease-rent-invoice.service';

/**
 * Deals & Collections (December plan, phase 5).
 *
 * What would fail quietly if it regressed:
 *   - a month already paid must never read as overdue, and a payment due today is not late
 *   - a month not billed yet must not be counted as owed, nor shown twice next to its ledger row
 *   - a tenancy that has ended, or a unit Prime sold, must not show rent still to come
 *   - money Prime pays out (a TI allowance) must not be added to what the tenant owes
 *   - units sold or let together are one row, not one per unit
 *   - a unit whose status says sold or leased, with no deal behind it, must be listed
 */

const NOW = new Date('2026-12-09T10:00:00Z');
const day = (s: string) => new Date(`${s}T12:00:00Z`);
const midnight = (s: string) => new Date(`${s}T00:00:00Z`);

const project = { id: 'p1', name: 'Lewisville' };
const unit = (n: string, over: Record<string, unknown> = {}) => ({
  id: `u${n}`, unitNumber: n, unitType: 'RETAIL', sqft: 1000, status: 'SOLD',
  building: { id: 'b1', name: 'B1', project }, ...over,
});

const inst = (over: Record<string, unknown> = {}) => ({
  id: 'i1', label: 'Deposit', sequence: 1, dueDate: day('2026-10-15'), effectiveDueDate: null,
  amount: 100000, paidAmount: 0, paidAt: null, status: 'SCHEDULED', trigger: 'FIXED_DATE', receipts: [], ...over,
});
const sale = (over: Record<string, unknown> = {}) => ({
  id: 's1', buyer: 'Coastal Ventures', status: 'CLOSED', salePrice: 300000, depositAmt: null, combinedDealRef: null,
  loiDate: null, contractDate: null, closingDate: day('2026-04-30'), expectedCloseDate: null,
  brokerCommissionPct: null, brokerCommissionAmt: null, broker: null, campaign: null,
  unit: unit('101'), building: null, payments: [] as any[], ...over,
});

const inv = (month: string, over: Record<string, unknown> = {}) => ({
  id: `inv-${month}`, periodMonth: midnight(`${month}-01`), dueDate: midnight(`${month}-01`),
  amountDue: 5000, amountPaid: 0, paidAt: null, status: 'DUE', method: null, reference: null, ...over,
});
const lease = (over: Record<string, unknown> = {}) => ({
  id: 'l1', tenantName: 'Cream Stone LLC', tenantBrand: null, status: 'ACTIVE', monthlyRent: 5000,
  combinedDealRef: null, leaseStart: midnight('2026-01-01'), rentStartDate: null, leaseEnd: midnight('2028-12-31'),
  terminationDate: null, rentDueDay: 1, holdoverRatePct: null, escalationPct: null, escalationFreq: null,
  securityDeposit: null, tiAllowance: null, unitId: 'u201', broker: null, campaign: null,
  unit: unit('201', { status: 'LEASED' }), building: null, rentPeriods: [], rentInvoices: [] as any[],
  obligations: [] as any[], ...over,
});

describe('windowMonths', () => {
  it('defaults to three months back and two ahead', () => {
    expect(windowMonths(undefined, undefined, NOW)).toEqual(['2026-09', '2026-10', '2026-11', '2026-12', '2027-01', '2027-02']);
  });

  it('refuses a malformed month, a window that runs backwards, and more than two years', () => {
    expect(() => windowMonths('2026-13', undefined, NOW)).toThrow(BadRequestException);
    expect(() => windowMonths('2027-01', '2026-12', NOW)).toThrow('ends before it starts');
    expect(() => windowMonths('2024-01', '2026-12', NOW)).toThrow('at most 24 months');
  });
});

describe('deriveState', () => {
  const today = midnight('2026-12-09');
  it('reads paid before late, so a month paid after its due day is not overdue', () => {
    expect(deriveState({ amount: 5000, paid: 5000, due: midnight('2026-10-01') }, today)).toBe('PAID');
  });
  it('does not call a payment due today late', () => {
    expect(deriveState({ amount: 5000, paid: 0, due: day('2026-12-09') }, today)).toBe('DUE');
    expect(deriveState({ amount: 5000, paid: 0, due: day('2026-12-08') }, today)).toBe('OVERDUE');
  });
  it('is due once its month has started, part paid before its day, and scheduled after this month', () => {
    expect(deriveState({ amount: 5000, paid: 0, due: day('2026-12-20') }, today)).toBe('DUE');
    expect(deriveState({ amount: 5000, paid: 1000, due: day('2027-01-05') }, today)).toBe('PARTIAL');
    expect(deriveState({ amount: 5000, paid: 0, due: day('2027-01-05') }, today)).toBe('SCHEDULED');
  });
  it('keeps waived and free months out of what is owed', () => {
    expect(deriveState({ amount: 5000, paid: 0, due: day('2026-10-01'), waived: true }, today)).toBe('WAIVED');
    expect(deriveState({ amount: 0, paid: 0, due: day('2026-10-01') }, today)).toBe('FREE');
  });
});

describe('CollectionsService', () => {
  let prisma: any;
  let service: CollectionsService;
  let sales: any[];
  let leases: any[];
  let buildingSales: any[];
  let units: any[];

  beforeEach(() => {
    sales = [];
    leases = [];
    buildingSales = [];
    units = [];
    prisma = {
      // The feed and the building-level lookup in missing records share findMany.
      sale: { findMany: jest.fn(async ({ where }: any) => (where.buildingId?.in ? buildingSales : sales)) },
      lease: { findMany: jest.fn(async ({ where }: any) => (where.buildingId?.in ? [] : leases)) },
      unit: { findMany: jest.fn(async () => units) },
    };
    service = new CollectionsService(prisma, new LeaseRentInvoiceService({} as any));
  });

  const feed = (over: Record<string, unknown> = {}) =>
    service.feed({ canSeeSales: true, canSeeLeases: true, now: NOW, ...over });

  describe('sales', () => {
    it('says when a sale was fully paid, by its last receipt', async () => {
      sales = [sale({
        payments: [
          inst({ paidAmount: 100000, status: 'PAID', receipts: [{ amount: 100000, paidAt: day('2026-02-02'), method: 'WIRE', reference: null }] }),
          inst({ id: 'i2', label: 'Balance at closing', dueDate: day('2026-04-30'), amount: 200000, paidAmount: 200000, status: 'PAID',
            receipts: [{ amount: 200000, paidAt: day('2026-04-30'), method: 'WIRE', reference: 'W-88' }] }),
        ],
      })];
      const { rows } = await feed();
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({
        state: 'FULLY_PAID', paidToDate: 300000, balance: 0, paidCount: 2, count: 2,
        lastPaidAt: day('2026-04-30').toISOString(),
        deposit: { amount: 100000, paid: 100000, state: 'PAID' },
      });
    });

    it('reads an installment past its day as overdue even when its stored status still says scheduled', async () => {
      sales = [sale({
        status: 'UNDER_CONTRACT',
        payments: [
          inst({ paidAmount: 100000, status: 'PAID' }),
          inst({ id: 'i2', label: 'Second installment', dueDate: day('2026-11-15'), amount: 100000, paidAmount: 25000, status: 'PARTIALLY_PAID' }),
          inst({ id: 'i3', label: 'Balance at closing', dueDate: day('2027-01-15'), amount: 100000 }),
        ],
      })];
      const [row] = (await feed()).rows;
      expect(row.state).toBe('OVERDUE');
      expect(row.overdue).toBe(75000);
      expect(row.overdueSince).toBe(day('2026-11-15').toISOString());
      expect(row.balance).toBe(175000);
      expect(row.nextDue).toBe(day('2027-01-15').toISOString());
      expect(row.months['2026-11'][0]).toMatchObject({ label: 'Second installment', state: 'OVERDUE', paid: 25000 });
      expect(row.months['2027-01'][0].state).toBe('SCHEDULED');
      // The deposit fell in October, inside the window.
      expect(row.months['2026-10'][0].state).toBe('PAID');
    });

    it('counts an installment marked paid before receipts existed as settled, and leaves waived ones out', async () => {
      sales = [sale({
        // The waived credit still covers its part of the price.
        salePrice: 105000,
        payments: [
          inst({ paidAmount: 0, status: 'PAID' }),
          inst({ id: 'i2', label: 'Goodwill credit', amount: 5000, status: 'WAIVED' }),
        ],
      })];
      const [row] = (await feed()).rows;
      expect(row.balance).toBe(0);
      expect(row.count).toBe(1);
      expect(row.state).toBe('FULLY_PAID');
    });

    it('puts an installment waiting on a milestone in the month money came in against it', async () => {
      sales = [sale({
        payments: [
          inst({ dueDate: null, paidAmount: 100000, status: 'PAID', receipts: [{ amount: 100000, paidAt: day('2026-11-20'), method: 'WIRE', reference: null }] }),
          inst({ id: 'i2', label: 'Handover', dueDate: null, amount: 50000 }),
        ],
      })];
      const [row] = (await feed()).rows;
      expect(row.months['2026-11'][0]).toMatchObject({ label: 'Deposit', state: 'PAID' });
      // Not paid and no date: listed with the deal, not on the grid, and not late.
      expect(row.undated.map((i: any) => i.label)).toEqual(['Handover']);
      expect(row.overdue).toBe(0);
    });

    it('does not call a sale paid off when its schedule covers only part of the price', async () => {
      sales = [sale({
        salePrice: 2000,
        payments: [
          inst({ amount: 200, paidAmount: 200, status: 'PAID' }),
          inst({ id: 'i2', label: 'Construction', amount: 800, paidAmount: 800, status: 'PAID' }),
        ],
      })];
      const [row] = (await feed()).rows;
      expect(row).toMatchObject({ state: 'PAID_UP', paidToDate: 1000, balance: 0, unscheduled: 1000 });
    });

    it('keeps a sale with no schedule on the sheet, saying so', async () => {
      sales = [sale({ payments: [] })];
      const [row] = (await feed()).rows;
      expect(row.state).toBe('NO_SCHEDULE');
      expect(row.price).toBe(300000);
    });

    it('puts units sold together on one row, in unit order, with the total price', async () => {
      sales = [
        sale({ id: 's2', combinedDealRef: 'D1', unit: unit('102'), salePrice: 150000 }),
        sale({ id: 's1', combinedDealRef: 'D1', unit: unit('101'), salePrice: 150000 }),
        sale({ id: 's3', unit: unit('103') }),
      ];
      const { rows } = await feed();
      expect(rows).toHaveLength(2);
      expect(rows[0]).toMatchObject({ dealIds: ['s1', 's2'], price: 300000 });
      expect(rows[0].units.map((u: any) => u.unitNumber)).toEqual(['101', '102']);
    });
  });

  describe('leases', () => {
    it('shows billed months from the ledger and the months still to come from the terms, never both', async () => {
      leases = [lease({
        rentInvoices: [
          inv('2026-10', { amountPaid: 5000, status: 'PAID', paidAt: day('2026-10-03'), method: 'ACH' }),
          inv('2026-11'),
          inv('2026-12', { dueDate: midnight('2026-12-15') }),
        ],
      })];
      const [row] = (await feed()).rows;
      expect(row.months['2026-11']).toHaveLength(1);
      expect(row.months['2026-11'][0]).toMatchObject({ state: 'OVERDUE', projected: false });
      expect(row.months['2026-12'][0]).toMatchObject({ state: 'DUE', projected: false });
      expect(row.months['2027-01']).toEqual([expect.objectContaining({ state: 'SCHEDULED', projected: true, amount: 5000 })]);
      // Projected rent is not owed yet.
      expect(row.balance).toBe(10000);
      expect(row.overdue).toBe(5000);
      expect(row.paidThrough).toBe('2026-10');
      expect(row.state).toBe('OVERDUE');
    });

    it('flags a month that has started with no ledger row as not billed, not as late', async () => {
      leases = [lease({ rentInvoices: [inv('2026-11', { amountPaid: 5000, status: 'PAID' })] })];
      const [row] = (await feed()).rows;
      expect(row.months['2026-12'][0]).toMatchObject({ state: 'UNBILLED', projected: true });
      expect(row.overdue).toBe(0);
    });

    it('projects nothing for a tenancy that has ended or a unit Prime has sold', async () => {
      leases = [
        lease({ id: 'l1', status: 'TERMINATED', terminationDate: midnight('2026-10-31'), rentInvoices: [inv('2026-10')] }),
        lease({ id: 'l2', unit: unit('202', { status: 'SOLD' }), rentInvoices: [inv('2026-10', { amountPaid: 5000, status: 'PAID' })] }),
      ];
      const { rows } = await feed();
      for (const row of rows) {
        expect(Object.values(row.months).flat().some((i: any) => i.projected)).toBe(false);
      }
      expect(rows.find((r: any) => r.dealIds[0] === 'l1')!.state).toBe('OVERDUE');
    });

    it('counts rent paid ahead of its day, and overpayments, as prepaid', async () => {
      leases = [lease({
        rentInvoices: [
          inv('2026-11', { amountPaid: 5500, status: 'PAID' }),
          inv('2026-12', { dueDate: midnight('2026-12-15'), amountPaid: 5000, status: 'PAID' }),
        ],
      })];
      const [row] = (await feed()).rows;
      expect(row.prepaid).toBe(5500);
    });

    it('owes the deposit but not the TI allowance Prime pays the tenant', async () => {
      leases = [lease({
        rentInvoices: [inv('2026-12', { amountPaid: 5000, status: 'PAID' })],
        obligations: [
          { id: 'o1', kind: 'SECURITY_DEPOSIT', direction: 'FROM_TENANT', totalAmount: 10000, paidAmount: 4000,
            dueDate: day('2026-12-20'), status: 'PARTIAL', payments: [] },
          { id: 'o2', kind: 'TI_ALLOWANCE', direction: 'TO_TENANT', totalAmount: 50000, paidAmount: 0,
            dueDate: day('2026-11-01'), status: 'PENDING', payments: [] },
        ],
      })];
      const [row] = (await feed()).rows;
      expect(row.deposit).toEqual({ amount: 10000, paid: 4000, state: 'PARTIAL' });
      expect(row.balance).toBe(6000);
      expect(row.overdue).toBe(0);
      expect(row.months['2026-11'].find((i: any) => i.source === 'OBLIGATION')).toMatchObject({ outgoing: true, label: 'TI allowance (paid to tenant)' });
    });

    it('groups units let together within a project, and labels each month by unit', async () => {
      leases = [
        lease({ id: 'l1', combinedDealRef: 'R1', rentInvoices: [inv('2026-12', { id: 'a' })] }),
        lease({ id: 'l2', combinedDealRef: 'R1', unit: unit('202', { status: 'LEASED' }), rentInvoices: [inv('2026-12', { id: 'b' })] }),
        lease({ id: 'l3', combinedDealRef: 'R1', unit: unit('301', { status: 'LEASED', building: { id: 'b9', name: 'B9', project: { id: 'p2', name: 'Spur' } } }) }),
      ];
      const { rows } = await feed();
      expect(rows).toHaveLength(2);
      const together = rows.find((r: any) => r.dealIds.length === 2)!;
      expect(together.months['2026-12'].map((i: any) => i.unitLabel)).toEqual(['201', '202']);
      expect(together.price).toBe(10000);
    });
  });

  describe('scope', () => {
    it('narrows both queries to the caller\'s projects, and skips what the caller cannot see', async () => {
      await feed({ projectId: { in: ['p1'] }, canSeeSales: false });
      expect(prisma.sale.findMany).not.toHaveBeenCalled();
      const where = prisma.lease.findMany.mock.calls[0][0].where;
      expect(JSON.stringify(where)).toContain('"projectId":{"in":["p1"]}');
      // No SOLD or UNDER_CONTRACT units asked about for someone who cannot see sales.
      expect(prisma.unit.findMany.mock.calls[0][0].where.status).toEqual({ in: ['LEASED'] });
    });

    it('loads only leases when asked for leases', async () => {
      await feed({ kind: 'LEASE' });
      expect(prisma.sale.findMany).not.toHaveBeenCalled();
    });
  });

  describe('missing records', () => {
    const missingUnit = (n: string, status: string, over: Record<string, unknown> = {}) => ({
      id: `u${n}`, unitNumber: n, unitType: 'RETAIL', sqft: 1000, status, buildingId: 'b1',
      building: { id: 'b1', name: 'B1', project }, sales: [], leases: [], ...over,
    });

    it('lists units whose status says a deal happened with no deal behind it', async () => {
      units = [
        missingUnit('101', 'SOLD'),
        missingUnit('102', 'SOLD', { sales: [{ status: 'CLOSED' }] }),
        missingUnit('103', 'UNDER_CONTRACT', { sales: [{ status: 'LOI_SIGNED' }] }),
        missingUnit('104', 'UNDER_CONTRACT'),
        missingUnit('201', 'LEASED'),
        missingUnit('202', 'LEASED', { leases: [{ status: 'ACTIVE' }] }),
      ];
      const { missing } = await feed();
      expect(missing.map((m: any) => [m.unitNumber, m.need])).toEqual([['101', 'SALE'], ['104', 'SALE'], ['201', 'LEASE']]);
    });

    it('counts a sale of the whole building for every unit in it', async () => {
      units = [missingUnit('101', 'SOLD')];
      buildingSales = [{ buildingId: 'b1', status: 'CLOSED' }];
      expect((await feed()).missing).toEqual([]);
    });
  });

  describe('deal', () => {
    it('gives every rent month to the end of the term for the side panel', async () => {
      prisma.lease.findMany = jest.fn(async () => [lease({ leaseEnd: midnight('2027-06-30'), rentInvoices: [inv('2026-12')] })]);
      const res = await service.deal('LEASE', ['l1'], undefined, NOW);
      const months = Object.keys(res.row.months).sort();
      expect(months[0]).toBe('2026-01');
      expect(months[months.length - 1]).toBe('2027-06');
      expect(res.leases[0]).toMatchObject({ tenantName: 'Cream Stone LLC', monthlyRent: 5000 });
    });

    it('answers not found for a deal outside the caller\'s projects', async () => {
      prisma.sale.findMany = jest.fn(async () => []);
      await expect(service.deal('SALE', ['s1'], { in: ['p9'] }, NOW)).rejects.toBeInstanceOf(NotFoundException);
      expect(prisma.sale.findMany.mock.calls[0][0].where.projectId).toEqual({ in: ['p9'] });
    });
  });
});
