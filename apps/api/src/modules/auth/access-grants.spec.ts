import { effectivePermissions, isMultiRoleProjectScoped, ROLE_PERMISSIONS, UserRole } from '@prime-tracker/shared';
import { validate } from 'class-validator';
import { plainToInstance } from 'class-transformer';
import { UpdateAccessGrantsDto } from '../users/dto/update-roles.dto';

/**
 * Per-person access grants (8 Dec 2026). An admin can give one person Ads & Campaigns
 * without changing their roles — the only role that manages campaigns, MARKETING, is
 * project-scoped, so granting it to a Finance user would also have hidden every project
 * they are not a member of.
 */
describe('effectivePermissions', () => {
  it('is exactly the role permissions when there are no grants', () => {
    expect(new Set(effectivePermissions([UserRole.FINANCE], []))).toEqual(new Set(ROLE_PERMISSIONS[UserRole.FINANCE]));
    expect(new Set(effectivePermissions([UserRole.FINANCE], null))).toEqual(new Set(ROLE_PERMISSIONS[UserRole.FINANCE]));
  });

  it('adds campaign:view for the view grant and nothing to manage', () => {
    expect(ROLE_PERMISSIONS[UserRole.FINANCE]).not.toContain('campaign:view');
    const perms = effectivePermissions([UserRole.FINANCE], ['ADS_CAMPAIGNS_VIEW']);
    expect(perms).toContain('campaign:view');
    expect(perms).not.toContain('campaign:edit');
  });

  it('adds every campaign write for the manage grant', () => {
    const perms = effectivePermissions([UserRole.VIEWER], ['ADS_CAMPAIGNS_MANAGE']);
    for (const p of ['campaign:view', 'campaign:create', 'campaign:edit', 'campaign:spend', 'campaign:delete']) {
      expect(perms).toContain(p);
    }
  });

  it('ignores a stored key that is not a known grant', () => {
    expect(new Set(effectivePermissions([UserRole.VIEWER], ['SOMETHING_RETIRED', 'user:manage'])))
      .toEqual(new Set(ROLE_PERMISSIONS[UserRole.VIEWER]));
  });

  it('has no duplicates when a role already gives the granted permission', () => {
    const perms = effectivePermissions([UserRole.MARKETING], ['ADS_CAMPAIGNS_MANAGE']);
    expect(perms.length).toBe(new Set(perms).size);
  });

  it('never changes project scoping — that reads roles only', () => {
    expect(isMultiRoleProjectScoped([UserRole.FINANCE])).toBe(false);
    // A granted Finance user still sees every project; MARKETING would have scoped them.
    expect(isMultiRoleProjectScoped([UserRole.FINANCE, UserRole.MARKETING])).toBe(true);
  });
});

describe('UpdateAccessGrantsDto', () => {
  const check = (body: unknown) => validate(plainToInstance(UpdateAccessGrantsDto, body));

  it('accepts known grants and an empty list', async () => {
    expect(await check({ grants: ['ADS_CAMPAIGNS_VIEW', 'ADS_CAMPAIGNS_MANAGE'] })).toHaveLength(0);
    expect(await check({ grants: [] })).toHaveLength(0);
  });

  it('rejects a raw permission or unknown key, so a grant cannot smuggle in user:manage', async () => {
    expect(await check({ grants: ['user:manage'] })).not.toHaveLength(0);
    expect(await check({ grants: 'ADS_CAMPAIGNS_VIEW' })).not.toHaveLength(0);
  });
});

describe('JwtStrategy.validate — grants apply on the next request', () => {
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const { JwtStrategy } = require('./jwt.strategy');
  const prisma: any = { user: { findUnique: jest.fn() } };
  const strategy = new JwtStrategy({ getOrThrow: () => 'test-secret' } as any, prisma);

  it('adds the granted permissions to what the roles give, without re-signing in', async () => {
    prisma.user.findUnique.mockResolvedValue({
      id: 'u1', email: 'legal@example.test', role: 'LEGAL', roles: ['LEGAL'], isActive: true,
      accessGrants: ['ADS_CAMPAIGNS_VIEW'], passwordHash: null, googleId: null,
    });
    const user = await strategy.validate({ sub: 'u1' });
    expect(user.permissions).toContain('campaign:view');
    expect(user.permissions).not.toContain('campaign:edit');
    expect(user.accessGrants).toEqual(['ADS_CAMPAIGNS_VIEW']);
  });

  it('gives only role permissions to a user with no grants', async () => {
    prisma.user.findUnique.mockResolvedValue({
      id: 'u2', email: 'legal2@example.test', role: 'LEGAL', roles: ['LEGAL'], isActive: true,
      accessGrants: [], passwordHash: null, googleId: null,
    });
    const user = await strategy.validate({ sub: 'u2' });
    expect(user.permissions).not.toContain('campaign:view');
  });
});
