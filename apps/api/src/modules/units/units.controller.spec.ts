import { ForbiddenException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { ROLE_PERMISSIONS, UserRole } from '@prime-tracker/shared';
import { PermissionsGuard } from '../../common/guards/permissions.guard';
import { UnitsController } from './units.controller';

/**
 * GET /units/lease-income returns tenant names and rent, so unit:view — which nearly every
 * role holds — is not enough. Runs the real guard against the real route metadata.
 */
describe('UnitsController — lease-income needs lease:view', () => {
  const guard = new PermissionsGuard(new Reflector());
  const open = (permissions: string[]) => guard.canActivate({
    getHandler: () => UnitsController.prototype.getLeaseIncome,
    getClass: () => UnitsController,
    switchToHttp: () => ({ getRequest: () => ({ user: { permissions } }) }),
  } as any);

  it.each([UserRole.CONSTRUCTION, UserRole.VIEWER])('refuses %s', (role) => {
    expect(ROLE_PERMISSIONS[role]).toContain('unit:view');
    expect(() => open(ROLE_PERMISSIONS[role])).toThrow(ForbiddenException);
  });

  it.each([UserRole.FOUNDER, UserRole.FINANCE, UserRole.PROJECT_MANAGER, UserRole.SALES, UserRole.LEGAL])(
    'still lets %s in', (role) => {
      expect(open(ROLE_PERMISSIONS[role])).toBe(true);
    },
  );
});
