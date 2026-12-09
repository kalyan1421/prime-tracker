import { BadRequestException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { BrokerDealsService } from './broker-deals.service';

/**
 * Broker deals (December plan, phase 6).
 *
 * What would fail quietly if it regressed:
 *   - the commission % shown must be the one the deal is worked out at, in the same order
 *     the sale and lease services use: the deal's own, the property rate, the broker default
 *   - earned, paid and owed must only count commission that is on record
 *   - tagging must never take a deal off another broker without being told to, and must not
 *     reach units outside the project the caller was checked against
 *   - a deal that changes hands must not leave the last broker's unpaid commission behind
 */

const project = { id: 'p1', name: 'Lewisville' };
const building = { id: 'b1', name: 'B1', project };
const unit = (n: string) => ({ id: `u${n}`, unitNumber: n, building });
const inst = (over: Record<string, unknown> = {}) => ({ id: 'ci1', sequence: 1, amount: 6000, paidAt: null, notes: null, ...over });

const sale = (over: Record<string, unknown> = {}) => ({
  id: 's1', buyer: 'Coastal Ventures', status: 'CLOSED', salePrice: 200000, combinedDealRef: null,
  loiDate: null, contractDate: null, closingDate: new Date('2026-04-30T12:00:00Z'),
  brokerCommissionPct: null, brokerCommissionAmt: null, commissionInstallments: [] as any[],
  unit: unit('101'), building: null, ...over,
});
const lease = (over: Record<string, unknown> = {}) => ({
  id: 'l1', tenantName: 'Cream Stone LLC', tenantBrand: null, status: 'ACTIVE', monthlyRent: 5000, termMonths: 60,
  combinedDealRef: null, leaseStart: new Date('2026-01-01T12:00:00Z'),
  brokerCommissionPct: null, brokerCommissionAmt: null, brokerCommissionBasis: null, commissionInstallments: [] as any[],
  unit: unit('201'), building: null, ...over,
});

describe('BrokerDealsService', () => {
  let prisma: any;
  let access: any;
  let sales: any;
  let leases: any;
  let service: BrokerDealsService;

  beforeEach(() => {
    prisma = {
      broker: { findFirst: jest.fn().mockResolvedValue({ id: 'br1', name: 'Joyce Poe', company: null, commissionRate: 2, commissionFlat: null }) },
      sale: { findMany: jest.fn().mockResolvedValue([]), findFirst: jest.fn() },
      lease: { findMany: jest.fn().mockResolvedValue([]), findFirst: jest.fn() },
      brokerProjectRate: { findMany: jest.fn().mockResolvedValue([]), upsert: jest.fn(async (a: any) => a.create), deleteMany: jest.fn() },
      lead: { findMany: jest.fn().mockResolvedValue([]), count: jest.fn().mockResolvedValue(0) },
      project: { findFirst: jest.fn().mockResolvedValue({ id: 'p1' }) },
      unit: { findMany: jest.fn() },
      building: { findFirst: jest.fn() },
      commissionInstallment: { deleteMany: jest.fn() },
    };
    access = { listProjectScope: jest.fn().mockResolvedValue(undefined) };
    sales = { update: jest.fn().mockResolvedValue({}) };
    leases = { update: jest.fn().mockResolvedValue({}) };
    service = new BrokerDealsService(prisma, access, sales, leases);
  });

  const EDITOR = { userId: 'u1', permissions: ['broker:edit', 'sales:edit', 'lease:edit'] };

  describe('deals', () => {
    it("shows the % each deal is worked out at: the deal's own, then the property's, then the broker's", async () => {
      prisma.brokerProjectRate.findMany.mockResolvedValue([{ projectId: 'p1', ratePct: 3, notes: null, project: { name: 'Lewisville' } }]);
      prisma.sale.findMany.mockResolvedValue([
        sale({ id: 's1', brokerCommissionPct: 1.5, unit: unit('101') }),
        sale({ id: 's2', unit: unit('102') }),
        sale({ id: 's3', unit: { id: 'u9', unitNumber: '9', building: { id: 'b9', name: 'B9', project: { id: 'p2', name: 'Spur' } } } }),
      ]);
      const { deals, rates } = await service.deals('br1');
      const by = Object.fromEntries(deals.map((d) => [d.id, [d.pct, d.pctSource]]));
      expect(by).toEqual({ s1: [1.5, 'DEAL'], s2: [3, 'PROPERTY'], s3: [2, 'BROKER'] });
      expect(rates).toEqual([{ projectId: 'p1', projectName: 'Lewisville', ratePct: 3, notes: null }]);
    });

    it('counts only commission on record as earned, and estimates the rest without counting it', async () => {
      prisma.sale.findMany.mockResolvedValue([
        sale({ id: 's1', brokerCommissionAmt: 6000, commissionInstallments: [inst({ amount: 2000, paidAt: new Date('2026-05-02T12:00:00Z') }), inst({ id: 'ci2', amount: 4000 })] }),
        sale({ id: 's2', unit: unit('102') }),
        sale({ id: 's3', status: 'UNDER_CONTRACT', unit: unit('103') }),
      ]);
      const { deals, totals } = await service.deals('br1');
      expect(deals.find((d) => d.id === 's1')).toMatchObject({ commission: 6000, earned: true, paid: 2000, owed: 4000, estimate: null });
      expect(deals.find((d) => d.id === 's2')).toMatchObject({ commission: null, earned: false, estimate: 4000, owed: 0 });
      expect(deals.find((d) => d.id === 's3')).toMatchObject({ earned: false, estimate: 4000 });
      expect(totals).toMatchObject({ deals: 3, closedValue: 400000, earned: 6000, paid: 2000, owed: 4000, missingCommission: 1 });
    });

    it("estimates a lease on its basis, and not at all when no basis is recorded", async () => {
      prisma.lease.findMany.mockResolvedValue([
        lease({ id: 'l1', brokerCommissionBasis: 'TOTAL_TERM_RENT' }),
        lease({ id: 'l2', brokerCommissionBasis: 'FIRST_MONTH_RENT', unit: unit('202') }),
        lease({ id: 'l3', unit: unit('203') }),
      ]);
      const { deals } = await service.deals('br1');
      expect(deals.map((d) => d.estimate)).toEqual([6000, 100, null]);
    });

    it("counts only this broker's installments on a deal that changed hands", async () => {
      await service.deals('br1');
      const select = prisma.sale.findMany.mock.calls[0][0].select;
      expect(select.commissionInstallments.where).toEqual({ brokerId: 'br1' });
    });

    it("narrows deals, rates and leads to the caller's projects, and leaves out deals on deleted places", async () => {
      access.listProjectScope.mockResolvedValue(['p1']);
      await service.deals('br1', { userId: 'u1', role: 'SALES' });
      const saleWhere = prisma.sale.findMany.mock.calls[0][0].where;
      expect(saleWhere.AND).toContainEqual({ projectId: { in: ['p1'] } });
      expect(JSON.stringify(saleWhere.AND[0])).toContain('"deletedAt":null');
      expect(prisma.brokerProjectRate.findMany.mock.calls[0][0].where).toMatchObject({ projectId: { in: ['p1'] } });
      expect(prisma.lead.count.mock.calls[0][0].where).toMatchObject({ projectId: { in: ['p1'] } });
    });

    it('answers not found for a deleted broker', async () => {
      prisma.broker.findFirst.mockResolvedValue(null);
      await expect(service.deals('gone')).rejects.toBeInstanceOf(NotFoundException);
    });
  });

  describe('rates', () => {
    it('keeps one rate per broker and project', async () => {
      await service.setRate('br1', 'p1', { ratePct: 3, notes: '  ' });
      expect(prisma.brokerProjectRate.upsert).toHaveBeenCalledWith({
        where: { brokerId_projectId: { brokerId: 'br1', projectId: 'p1' } },
        create: { brokerId: 'br1', projectId: 'p1', ratePct: 3, notes: null },
        update: { ratePct: 3, notes: null },
      });
    });

    it('refuses a rate outside 0 to 100, and a deleted project', async () => {
      await expect(service.setRate('br1', 'p1', { ratePct: 120 })).rejects.toBeInstanceOf(BadRequestException);
      prisma.project.findFirst.mockResolvedValue(null);
      await expect(service.setRate('br1', 'p1', { ratePct: 3 })).rejects.toBeInstanceOf(NotFoundException);
    });
  });

  describe('tag', () => {
    beforeEach(() => {
      prisma.unit.findMany.mockResolvedValue([{ id: 'u102', unitNumber: '102' }, { id: 'u101', unitNumber: '101' }]);
    });

    it('credits the broker through the sale itself, so the commission is worked out there', async () => {
      prisma.sale.findFirst.mockResolvedValue({ id: 's1', status: 'CLOSED', brokerId: null, broker: null });
      const res = await service.tag('br1', { projectId: 'p1', kind: 'SALE', unitIds: ['u101', 'u102'] }, EDITOR);
      expect(sales.update).toHaveBeenCalledWith('s1', { brokerId: 'br1' }, 'u1');
      expect(res.linked).toEqual(['Unit 101', 'Unit 102']);
    });

    it("reports a deal another broker has, and takes it over only when told to", async () => {
      prisma.unit.findMany.mockResolvedValue([{ id: 'u101', unitNumber: '101' }]);
      prisma.sale.findFirst.mockResolvedValue({ id: 's1', status: 'CLOSED', brokerId: 'br2', broker: { name: 'Ravi' } });
      const res = await service.tag('br1', { projectId: 'p1', kind: 'SALE', unitIds: ['u101'] }, EDITOR);
      expect(res.conflicts).toEqual([{ label: 'Unit 101', dealId: 's1', broker: 'Ravi' }]);
      expect(sales.update).not.toHaveBeenCalled();

      await service.tag('br1', { projectId: 'p1', kind: 'SALE', unitIds: ['u101'], replace: true }, EDITOR);
      // The last broker's unpaid installments go before the new broker's commission is worked out.
      expect(prisma.commissionInstallment.deleteMany).toHaveBeenCalledWith({ where: { saleId: 's1', brokerId: 'br2', paidAt: null } });
      expect(prisma.commissionInstallment.deleteMany.mock.invocationCallOrder[0]).toBeLessThan(sales.update.mock.invocationCallOrder[0]);
    });

    it('says which units have no deal to tag, and which already have this broker', async () => {
      prisma.sale.findFirst
        .mockResolvedValueOnce({ id: 's1', status: 'CLOSED', brokerId: 'br1', broker: { name: 'Joyce Poe' } })
        .mockResolvedValueOnce(null);
      const res = await service.tag('br1', { projectId: 'p1', kind: 'SALE', unitIds: ['u101', 'u102'] }, EDITOR);
      expect(res).toEqual({ linked: [], already: ['Unit 101'], conflicts: [], missing: [{ label: 'Unit 102', unitId: 'u102', buildingId: null }] });
    });

    it('prefers the running lease on a unit over a draft or an ended one', async () => {
      prisma.unit.findMany.mockResolvedValue([{ id: 'u201', unitNumber: '201' }]);
      prisma.lease.findMany.mockResolvedValue([
        { id: 'l-draft', status: 'DRAFT', brokerId: null, broker: null },
        { id: 'l-old', status: 'EXPIRED', brokerId: null, broker: null },
        { id: 'l-live', status: 'ACTIVE', brokerId: null, broker: null },
      ]);
      await service.tag('br1', { projectId: 'p1', kind: 'LEASE', unitIds: ['u201'] }, EDITOR);
      expect(leases.update).toHaveBeenCalledWith('l-live', { brokerId: 'br1' }, 'u1');
    });

    it('tags the sale of a whole building', async () => {
      prisma.building.findFirst.mockResolvedValue({ id: 'b1', name: 'Leander Bldg 1' });
      prisma.sale.findFirst.mockResolvedValue({ id: 's9', status: 'CLOSED', brokerId: null, broker: null });
      const res = await service.tag('br1', { projectId: 'p1', kind: 'SALE', buildingId: 'b1' }, EDITOR);
      expect(prisma.sale.findFirst.mock.calls[0][0].where).toMatchObject({ buildingId: 'b1', unitId: null });
      expect(res.linked).toEqual(['Leander Bldg 1']);
    });

    it('refuses units outside the project, and a caller who cannot edit that kind of deal', async () => {
      prisma.unit.findMany.mockResolvedValue([{ id: 'u101', unitNumber: '101' }]);
      await expect(service.tag('br1', { projectId: 'p1', kind: 'SALE', unitIds: ['u101', 'u-elsewhere'] }, EDITOR))
        .rejects.toThrow('not in this project');
      await expect(service.tag('br1', { projectId: 'p1', kind: 'LEASE', unitIds: ['u101'] }, { userId: 'u1', permissions: ['broker:edit', 'sales:edit'] }))
        .rejects.toBeInstanceOf(ForbiddenException);
      await expect(service.tag('br1', { projectId: 'p1', kind: 'SALE' }, EDITOR)).rejects.toBeInstanceOf(BadRequestException);
    });
  });

  describe('setDealCommission', () => {
    it("sets the % on the broker's own sale through the sale", async () => {
      prisma.sale.findFirst.mockResolvedValue({ brokerId: 'br1' });
      await service.setDealCommission('br1', 'SALE', 's1', { pct: 2.5 }, EDITOR);
      expect(sales.update).toHaveBeenCalledWith('s1', { brokerCommissionPct: 2.5 }, 'u1');
    });

    it("refuses another broker's sale", async () => {
      prisma.sale.findFirst.mockResolvedValue({ brokerId: 'br2' });
      await expect(service.setDealCommission('br1', 'SALE', 's1', { pct: 2.5 }, EDITOR)).rejects.toBeInstanceOf(NotFoundException);
    });

    it('needs to know what a lease % is of', async () => {
      prisma.lease.findFirst.mockResolvedValue({ brokerId: 'br1', brokerCommissionBasis: null });
      await expect(service.setDealCommission('br1', 'LEASE', 'l1', { pct: 4 }, EDITOR)).rejects.toThrow('first month');
      await service.setDealCommission('br1', 'LEASE', 'l1', { pct: 4, basis: 'FIRST_MONTH_RENT' }, EDITOR);
      expect(leases.update).toHaveBeenCalledWith('l1', { brokerCommissionPct: 4, brokerCommissionBasis: 'FIRST_MONTH_RENT' }, 'u1');
    });
  });
});
