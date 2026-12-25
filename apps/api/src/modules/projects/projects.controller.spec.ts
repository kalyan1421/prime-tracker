import { ForbiddenException } from '@nestjs/common';
import { ROLE_PERMISSIONS, UserRole } from '@prime-tracker/shared';
import { ProjectsController } from './projects.controller';

const PM = ROLE_PERMISSIONS[UserRole.PROJECT_MANAGER];
const FOUNDER = ROLE_PERMISSIONS[UserRole.FOUNDER];
/** Edits project details but holds no budget permission at all. No role is like this today. */
const DETAILS_ONLY = ['project:view', 'project:create', 'project:edit', 'project:delete'];

const row = { id: 'p1', name: 'Project A', approvedBudget: 1000 };
const service = {
  create: jest.fn().mockResolvedValue(row),
  update: jest.fn().mockResolvedValue(row),
  archive: jest.fn().mockResolvedValue(row),
  restore: jest.fn().mockResolvedValue(row),
  setApprovedBudget: jest.fn().mockResolvedValue(row),
  setAlreadyBuilt: jest.fn().mockResolvedValue(row),
  findBySlug: jest.fn().mockResolvedValue(row),
  getDashboardSummary: jest.fn().mockResolvedValue({}),
};
const controller = new ProjectsController(service as any);

beforeEach(() => jest.clearAllMocks());

/**
 * Finance owns the approved budget (budget:edit), but the create and update bodies carry it
 * too, under project:create / project:edit — which a Project Manager holds without budget:edit.
 */
describe('ProjectsController — writing the approved budget', () => {
  it('refuses it on update without budget:edit, and writes nothing', () => {
    expect(() => controller.update('p1', { approvedBudget: 5 } as any, PM)).toThrow(ForbiddenException);
    expect(service.update).not.toHaveBeenCalled();
  });

  it('refuses to CLEAR it too (null is a change, not an absence)', () => {
    expect(() => controller.update('p1', { approvedBudget: null } as any, PM)).toThrow(ForbiddenException);
    expect(service.update).not.toHaveBeenCalled();
  });

  it('refuses it on create without budget:edit', () => {
    expect(() => controller.create({ name: 'x', approvedBudget: 5 } as any, 'u1', PM)).toThrow(ForbiddenException);
    expect(service.create).not.toHaveBeenCalled();
  });

  it('lets a holder of budget:edit set it', async () => {
    await controller.update('p1', { approvedBudget: 5 } as any, FOUNDER);
    expect(service.update).toHaveBeenCalledWith('p1', { approvedBudget: 5 });
    await controller.create({ name: 'x', approvedBudget: 5 } as any, 'u1', FOUNDER);
    expect(service.create).toHaveBeenCalledWith({ name: 'x', approvedBudget: 5 }, 'u1');
  });

  it('leaves every other edit alone for a Project Manager', async () => {
    await controller.update('p1', { name: 'Renamed' } as any, PM);
    expect(service.update).toHaveBeenCalledWith('p1', { name: 'Renamed' });
    await controller.create({ name: 'x' } as any, 'u1', PM);
    expect(service.create).toHaveBeenCalledWith({ name: 'x' }, 'u1');
  });
});

/** Each of these answers with the whole Project row. */
describe('ProjectsController — the approved budget in save responses', () => {
  const saves: [string, (permissions: string[]) => Promise<any>][] = [
    ['create', (p) => controller.create({ name: 'x' } as any, 'u1', p)],
    ['update', (p) => controller.update('p1', { name: 'x' } as any, p)],
    ['archive', (p) => controller.archive('p1', p)],
    ['restore', (p) => controller.restore('p1', p)],
    ['approved budget', (p) => controller.setApprovedBudget('p1', { approvedBudget: 1000 }, p)],
    ['already built', (p) => controller.setAlreadyBuilt('p1', { alreadyBuilt: true }, p)],
  ];

  it.each(saves)('%s holds it back without budget:view', async (_name, save) => {
    expect(await save(DETAILS_ONLY)).toEqual({ id: 'p1', name: 'Project A', approvedBudget: null });
  });

  it.each(saves)('%s returns it with budget:view', async (_name, save) => {
    expect(await save(FOUNDER)).toEqual(row);
  });
});

describe('ProjectsController — what it tells the service about the viewer', () => {
  it('passes the budget and sales permissions on the slug route, as on the id route', async () => {
    await controller.findBySlug('project-a', 'u1', 'FINANCE', ['FINANCE'], ['budget:view', 'sales:view']);
    expect(service.findBySlug).toHaveBeenCalledWith('project-a', expect.objectContaining({
      canViewFinancials: true, canViewSales: true,
    }));

    await controller.findBySlug('project-a', 'u1', 'VIEWER', ['VIEWER'], ['project:view']);
    expect(service.findBySlug).toHaveBeenLastCalledWith('project-a', expect.objectContaining({
      canViewFinancials: false, canViewSales: false,
    }));
  });

  it.each([
    [['budget:view'], false],
    [['budget:view', 'loan:view'], true],
    [['budget:view', 'financial:view'], true],
  ])('dashboard: %j → canViewLoans %s', async (permissions, canViewLoans) => {
    await controller.getDashboard('u1', 'X', ['X'], permissions as string[]);
    expect(service.getDashboardSummary).toHaveBeenCalledWith(expect.objectContaining({ canViewLoans }));
  });
});
