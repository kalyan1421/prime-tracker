import { BadGatewayException, BadRequestException, ConflictException, ForbiddenException, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { GUARDS_METADATA, PATH_METADATA, ROUTE_ARGS_METADATA } from '@nestjs/common/constants';
import { PERMISSIONS, ROLE_PERMISSIONS, UserRole, effectivePermissions, isMultiRoleProjectScoped } from '@prime-tracker/shared';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { PermissionsGuard } from '../../common/guards/permissions.guard';
import { PERMISSIONS_KEY } from '../../common/decorators/index';
import { WebsiteAccessGuard } from './website-access.guard';
import { bodyDigest, encodeActor, signAdmin, uploadDigest } from './website-admin-signature';
import { LeadIdPipe, WebsiteAdminController, WebsiteStatusController } from './website-admin.controller';
import { WebsiteAdminService } from './website-admin.service';
import { WebsiteClient } from './website-client';
import { WebsiteLeadsService } from './website-leads.service';
import { matchRoute, modelUrl } from './website-routes';

const ID = '4b0c43c4-31a1-4d7a-9a3b-7d2f0c1f5e10';
const SECRET = 's'.repeat(48);
const env = (over: Record<string, string> = {}) => ({
  get: (key: string) => ({
    WEBSITE_EDITOR_ENABLED: 'true', WEBSITE_SYNC_SECRET: SECRET,
    WEBSITE_SYNC_URL: 'http://127.0.0.1:3002/api/integrations/tracker/snapshot', ...over,
  } as Record<string, string>)[key],
}) as any;
const actor = { id: 'u1', name: 'Edie Tor', email: 'edie@example.com', manage: false };
const respond = (status: number, body?: unknown) =>
  jest.spyOn(global, 'fetch').mockResolvedValue(new Response(body === undefined ? null : JSON.stringify(body), { status }));

afterEach(() => jest.restoreAllMocks());

describe('signing an edit', () => {
  it('matches the website’s own test vector', () => {
    // The same constants are asserted in PrimeDevelopers-web apps/api/test/tracker-admin.test.ts.
    expect(signAdmin('test-secret-for-both-sides', {
      timestamp: '1798300000000', nonce: '7c0f6a0e-6f43-4b0e-9d0a-2f3f8c1f2b11', method: 'PATCH',
      target: `/api/admin/properties/${ID}?x=1`,
      actor: encodeActor({ id: 'u1', name: 'Edie Tor', manage: false }), digest: bodyDigest('{"name":"Centro Plaza"}'),
    })).toBe('sha256=a99f0abff2012320550ffb957fe4672e3c994dc1066f557877e49bfd24ae6346');
  });

  it('covers an upload’s folder as well as its bytes', () => {
    expect(uploadDigest('a', Buffer.from('x'))).not.toBe(uploadDigest('b', Buffer.from('x')));
  });
});

describe('the website connection', () => {
  it.each([
    ['not switched on', { WEBSITE_EDITOR_ENABLED: '' }],
    ['still a placeholder', { WEBSITE_EDITOR_ENABLED: 'REPLACE_ME' }],
    ['a short secret', { WEBSITE_SYNC_SECRET: 'short' }],
    ['a website somewhere else', { WEBSITE_SYNC_URL: 'https://theprimedeveloper.com/api/x' }],
  ])('is off with %s', (_name, over) => {
    expect(new WebsiteClient(env(over)).target()).toBeNull();
  });

  it('sends the bytes as they came, signed for the person', async () => {
    const fetched = respond(200, { ok: 1 });
    const body = Buffer.from('{"name":  "Centro"}');
    await new WebsiteClient(env()).send({ method: 'PATCH', path: `/admin/properties/${ID}`, actor, body });
    const [url, init] = fetched.mock.calls[0] as [string, any];
    expect(url).toBe(`http://127.0.0.1:3002/api/admin/properties/${ID}`);
    expect(Buffer.from(init.body).toString()).toBe(body.toString());
    expect(init.headers['x-prime-admin-digest']).toBe(bodyDigest(body));
    expect(JSON.parse(Buffer.from(init.headers['x-prime-admin-actor'], 'base64url').toString())).toEqual(actor);
  });

  it('passes on what the website says about the edit', async () => {
    respond(409, { message: 'Changed by someone else', updatedAt: 'x' });
    const err: any = await new WebsiteClient(env()).send({ method: 'PATCH', path: '/x', actor }).catch((e) => e);
    expect(err.getStatus()).toBe(409);
    expect(err.getResponse()).toEqual({ message: 'Changed by someone else', updatedAt: 'x' });
  });

  it('never answers 401: the browser would sign the person out of the tracker', async () => {
    respond(401, { message: 'no' });
    await expect(new WebsiteClient(env()).send({ method: 'GET', path: '/x', actor })).rejects.toBeInstanceOf(BadGatewayException);
  });

  it('says an edit may not have been saved when the website goes quiet', async () => {
    jest.spyOn(global, 'fetch').mockRejectedValue(new Error('ECONNREFUSED'));
    const err: any = await new WebsiteClient(env()).send({ method: 'PUT', path: '/x', actor }).catch((e) => e);
    expect(err).toBeInstanceOf(ServiceUnavailableException);
    expect(err.message).toMatch(/may not have been saved/);
  });
});

describe('what an editor may reach', () => {
  it.each([
    ['GET', '/admin/properties'], ['GET', '/admin/properties/centro-plaza'], ['PATCH', `/admin/properties/${ID}`],
    ['PUT', `/admin/properties/${ID}/tracker-link`], ['PUT', '/content/heroSlides'], ['GET', '/admin/content/built-in'],
    ['POST', `/admin/history/${ID}/restore`], ['DELETE', `/admin/news/${ID}`],
  ])('%s %s', (method, path) => expect(matchRoute(method, path)).not.toBeNull());

  it.each([
    ['POST', '/auth/login'], ['GET', '/auth/me'], ['POST', '/integrations/tracker/snapshot'], ['POST', '/leads'],
    ['PATCH', `/admin/leads/${ID}`], ['GET', '/admin/properties/../leads'], ['GET', '/admin/properties/a%2Fb'],
    ['DELETE', '/admin/properties/centro-plaza'], ['POST', '/uploads/image'], ['GET', '/admin/properties/x\n'],
  ])('not %s %s', (method, path) => expect(matchRoute(method, path)).toBeNull());

  it('fetches only the website’s own 3D files', () => {
    const site = ['https://theprimedeveloper.com', 'http://127.0.0.1:3002'];
    expect(modelUrl('https://theprimedeveloper.com/media/models/a/b.glb?x=1', site)?.href).toBe('https://theprimedeveloper.com/media/models/a/b.glb');
    expect(modelUrl('/models/centro.glb', site)?.href).toBe('https://theprimedeveloper.com/models/centro.glb');
    for (const bad of [
      'https://evil.example/media/models/a.glb', 'http://169.254.169.254/media/models/a.glb', '/api/admin/leads',
      '/media/models/%2e%2e/%2e%2e/api/x.glb', '/media/images/a.png', 'file:///media/models/a.glb', '', undefined, ['a'],
    ]) expect(modelUrl(bad, site)).toBeNull();
  });
});

describe('opening the editor', () => {
  const guard = (on: boolean) => new WebsiteAccessGuard({ target: () => (on ? {} : null) } as any).canActivate();

  it('needs the feature switched on, and no authenticator code', () => {
    expect(guard(true)).toBe(true);
    expect(() => guard(false)).toThrow(ServiceUnavailableException);
  });

  it('still needs a sign-in and a website permission on every route', () => {
    for (const controller of [WebsiteStatusController, WebsiteAdminController]) {
      expect(Reflect.getMetadata(GUARDS_METADATA, controller)).toEqual(expect.arrayContaining([JwtAuthGuard, PermissionsGuard]));
      const routes = Object.getOwnPropertyNames(controller.prototype).filter((name) => name !== 'constructor' && Reflect.hasMetadata(PATH_METADATA, (controller.prototype as any)[name]));
      expect(routes.length).toBeGreaterThan(0);
      for (const name of routes) {
        const needed: string[] = Reflect.getMetadata(PERMISSIONS_KEY, (controller.prototype as any)[name]) ?? [];
        expect([name, needed.some((p) => p.startsWith('website:'))]).toEqual([name, true]);
      }
    }
  });
});

describe('the Website Editor role', () => {
  it('edits the website and sees nothing else, hidden prices included', () => {
    expect([...ROLE_PERMISSIONS[UserRole.WEBSITE_EDITOR]].sort()).toEqual(['website:edit', 'website:leads', 'website:view']);
  });

  it('is what the per-person switch gives, without narrowing which projects they see', () => {
    expect(effectivePermissions([UserRole.FINANCE], ['WEBSITE_EDIT'])).toEqual(expect.arrayContaining(['website:edit', 'financial:view']));
    expect(isMultiRoleProjectScoped([UserRole.WEBSITE_EDITOR])).toBe(false);
  });

  it('hidden prices stay with Founder and Super Admin', () => {
    const holders = Object.values(UserRole).filter((r) => ROLE_PERMISSIONS[r].includes(PERMISSIONS.WEBSITE_MANAGE));
    expect(holders.sort()).toEqual(['FOUNDER', 'SUPER_ADMIN']);
  });
});

describe('passing an edit on', () => {
  const user = { sub: 'u1', email: 'edie@example.com', permissions: ['website:edit'] };
  const setup = (answer: unknown) => {
    const prisma: any = {
      user: { findUnique: jest.fn().mockResolvedValue({ name: 'Edie Tor' }) },
      project: { updateMany: jest.fn(), findMany: jest.fn().mockResolvedValue([{ id: 'p1', websiteLeadSlugs: ['old', 'other'] }]), update: jest.fn() },
    };
    const website: any = { send: jest.fn().mockResolvedValue(answer) };
    const audit: any = { log: jest.fn().mockResolvedValue(undefined) };
    return { prisma, website, audit, service: new WebsiteAdminService(prisma, website, audit) };
  };

  it('records who changed what, never the page content', async () => {
    const { audit, service } = setup({ id: ID, name: 'Centro Plaza', slug: 'centro-plaza' });
    await service.forward(user, 'PATCH', `/admin/properties/${ID}`, Buffer.from('{"detail":{"price":"$1"},"expectedUpdatedAt":"x"}'), {});
    const [row] = audit.log.mock.calls[0];
    expect(row).toMatchObject({ userId: 'u1', action: 'UPDATE', entity: 'Website', entityId: ID });
    expect(row.newValues).toEqual({ what: 'property', name: 'Centro Plaza', fields: ['detail'] });
  });

  it('keeps enquiries and unit updates with a page whose address changed', async () => {
    const { prisma, service } = setup({ id: ID, slug: 'new', previousSlug: 'old' });
    await service.forward(user, 'PATCH', `/admin/properties/${ID}`, Buffer.from('{"slug":"new"}'), {});
    expect(prisma.project.updateMany).toHaveBeenCalledWith({ where: { websiteSlug: 'old' }, data: { websiteSlug: 'new' } });
    expect(prisma.project.update).toHaveBeenCalledWith({ where: { id: 'p1' }, data: { websiteLeadSlugs: ['new', 'other'] } });
  });

  it('lists only projects already on the website to an editor, and every one to someone who runs it', async () => {
    const { prisma, service } = setup({});
    await service.projects(user as any);
    expect(prisma.project.findMany.mock.calls[0][0].where).toEqual({
      deletedAt: null, OR: [{ websiteSlug: { not: null } }, { websiteLeadSlugs: { isEmpty: false } }],
    });
    await service.projects({ ...user, permissions: ['website:edit', 'website:manage'] } as any);
    expect(prisma.project.findMany.mock.calls[1][0].where).toEqual({ deletedAt: null });
  });

  it('refuses an address that is not on the list without calling the website', async () => {
    const { website, service } = setup({});
    await expect(service.forward(user, 'POST', '/auth/login', undefined, {})).rejects.toBeInstanceOf(NotFoundException);
    expect(website.send).not.toHaveBeenCalled();
  });

  it('says `manage` only for someone who may see hidden prices', async () => {
    const { service } = setup({});
    expect((await service.actor(user)).manage).toBe(false);
    expect((await service.actor({ ...user, permissions: ['website:manage'] })).manage).toBe(true);
  });
});

describe('who answers an enquiry', () => {
  const at = new Date('2026-12-20T15:00:00Z');
  const setup = ({ owner, lead }: { owner?: { id: string; name: string }; lead?: any } = {}) => {
    const full = lead && {
      id: 'lead-1', source: 'WEBSITE', status: 'NEW', createdAt: at, convertedToSaleId: null, assignedTo: null, assignedUser: null, ...lead,
      _count: { leases: 0, siteVisits: 0, documents: 0, comments: 0, activities: 0, websiteInquiries: 1, ...lead._count },
    };
    const inquiry = full ? { id: 'q1', externalId: ID, submittedAt: at, lead: full } : null;
    const rows: any[] = owner ? [{ websiteLeadId: ID, userId: owner.id, user: owner }] : [];
    const prisma: any = {
      websiteLeadOwner: {
        findMany: jest.fn(async () => rows), findUnique: jest.fn(async () => rows[0] ?? null),
        createMany: jest.fn(async ({ data }: any) => { if (!rows.length) rows.push({ ...data[0], user: { id: data[0].userId, name: data[0].userId } }); }),
        deleteMany: jest.fn(), upsert: jest.fn(),
      },
      websiteInquiry: { findMany: jest.fn(async () => (inquiry ? [inquiry] : [])), findUnique: jest.fn(async () => inquiry), deleteMany: jest.fn() },
      lead: { updateMany: jest.fn(), deleteMany: jest.fn() },
      user: { findMany: jest.fn().mockResolvedValue([
        { id: 'u2', name: 'Sal', role: 'SALES', roles: [], accessGrants: [] },
        { id: 'u3', name: 'Web', role: 'WEBSITE_EDITOR', roles: [], accessGrants: [] },
        { id: 'u4', name: 'Vi', role: 'VIEWER', roles: [], accessGrants: [] },
      ]) },
      $transaction: jest.fn(),
    };
    const website: any = { send: jest.fn().mockResolvedValue({}) };
    const notifications: any = { send: jest.fn().mockResolvedValue(undefined) };
    return { prisma, website, notifications, service: new WebsiteLeadsService(prisma, website, notifications) };
  };

  it('the first person to open it, and it stays theirs', async () => {
    const { prisma, service } = setup({ lead: {} });
    expect((await service.open(ID, actor)).owner?.id).toBe('u1');
    expect(prisma.lead.updateMany).toHaveBeenCalledWith({ where: { id: 'lead-1', assignedTo: null }, data: { assignedTo: 'u1' } });
    expect((await service.open(ID, { ...actor, id: 'late' })).owner?.id).toBe('u1');
  });

  it('whoever already has the lead in Leads', async () => {
    const { service } = setup({ lead: { assignedTo: 'u2', assignedUser: { id: 'u2', name: 'Sal' } } });
    expect((await service.open(ID, actor)).owner).toEqual({ id: 'u2', name: 'Sal' });
  });

  it('nobody else can change, delete or hand over it, except someone who runs the website', async () => {
    const { website, service } = setup({ owner: { id: 'u2', name: 'Sal' } });
    await expect(service.update(ID, { status: 'read' }, actor)).rejects.toThrow(/Sal is answering/);
    await expect(service.remove(ID, actor)).rejects.toBeInstanceOf(ForbiddenException);
    await expect(service.handOver(ID, 'u3', actor)).rejects.toBeInstanceOf(ForbiddenException);
    expect(website.send).not.toHaveBeenCalled();
    await service.update(ID, { status: 'read' }, { ...actor, manage: true });
    expect(website.send).toHaveBeenCalled();
  });

  it('knows an enquiry by its id in capitals too', async () => {
    const pipe = new LeadIdPipe();
    await expect(pipe.transform(ID.toUpperCase(), { type: 'param' })).resolves.toBe(ID);
    await expect(pipe.transform('not-an-id', { type: 'param' })).rejects.toBeInstanceOf(BadRequestException);
    for (const route of ['openLead', 'handOver', 'updateLead', 'removeLead'] as const) {
      const params = Reflect.getMetadata(ROUTE_ARGS_METADATA, WebsiteAdminController, route) as Record<string, { data?: string; pipes: unknown[] }>;
      expect(Object.values(params).find((p) => p.data === 'id')?.pipes).toEqual([LeadIdPipe]);
    }
  });

  it('changing one nobody has opened makes it theirs; sorting it out of the filtered list does not', async () => {
    const { prisma, service } = setup();
    expect(await service.update(ID, { spam: false }, actor)).toMatchObject({ owner: null });
    expect(prisma.websiteLeadOwner.createMany).not.toHaveBeenCalled();
    expect(await service.update(ID, { status: 'contacted' }, actor)).toMatchObject({ owner: { id: 'u1' } });
    await expect(service.update(ID, { status: 'closed' }, { ...actor, id: 'late' })).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('two people at once: only the first is let through', async () => {
    for (const change of [
      (s: WebsiteLeadsService, who: any) => s.update(ID, { status: 'read' }, who),
      (s: WebsiteLeadsService, who: any) => s.remove(ID, who),
      (s: WebsiteLeadsService, who: any) => s.handOver(ID, 'u3', who),
    ]) {
      const { service } = setup();
      const results = await Promise.allSettled([change(service, actor), change(service, { ...actor, id: 'late' })]);
      expect(results.map((r) => r.status).sort()).toEqual(['fulfilled', 'rejected']);
    }
  });

  it('is handed over only to someone who can see it', async () => {
    const { prisma, notifications, service } = setup({ owner: { id: 'u1', name: 'Edie' } });
    await expect(service.handOver(ID, 'u4', actor)).rejects.toThrow(/cannot see website enquiries/);
    await expect(service.handOver(ID, 'u2', actor)).rejects.toThrow(/not there yet/);
    await service.handOver(ID, 'u3', actor);
    expect(prisma.websiteLeadOwner.upsert).toHaveBeenCalled();
    expect(notifications.send).toHaveBeenCalledWith(expect.objectContaining({ userIds: ['u3'], link: `/website/leads#lead-${ID}` }));
  });

  it('cannot be deleted once it is a deal, or has work on it', async () => {
    for (const lead of [{ convertedToSaleId: 's1' }, { _count: { leases: 1 } }, { _count: { siteVisits: 1 } }, { _count: { comments: 2 } }]) {
      const { website, service } = setup({ lead });
      await expect(service.remove(ID, actor)).rejects.toBeInstanceOf(ConflictException);
      expect(website.send).not.toHaveBeenCalled();
    }
  });

  it('is deleted in both places, but never an older lead it was added to', async () => {
    const own = setup({ lead: {} });
    await own.service.remove(ID, actor);
    expect(own.prisma.lead.deleteMany).toHaveBeenCalled();
    const repeat = setup({ lead: { createdAt: new Date('2026-01-01'), _count: { siteVisits: 3 } } });
    await repeat.service.remove(ID, actor);
    expect(repeat.website.send).toHaveBeenCalled();
    expect(repeat.prisma.lead.deleteMany).not.toHaveBeenCalled();
  });
});
