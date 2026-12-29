import { ConflictException, NotFoundException, ServiceUnavailableException, UnauthorizedException } from '@nestjs/common';
import { sign, verify } from '../website-sync/website-signature';
import { WebsiteSignatureGuard } from './website-signature.guard';
import { WebsiteInquiriesService, describeInquiry } from './website-inquiries.service';

const SECRET = 'k'.repeat(64);
const PATH = '/api/website-inquiries/intake';

const row = (over: Record<string, any> = {}) => ({
  id: 'q1', externalId: 'w1', form: 'contact', name: 'Asha Rao', email: 'Asha@Example.com ', phone: '512-555-0100',
  message: 'Is it still open?', propertySlug: 'pow-leander', propertyName: 'POW Leander', unitLabel: '510',
  buildingLabel: 'Building 5', details: { company: 'Rao Foods' }, submittedAt: new Date('2026-12-20T15:00:00Z'),
  leadId: null, claimedAt: null, dismissedAt: null, dismissedById: null, createdAt: new Date(), ...over,
});
const dto = (over = {}) => {
  const { id, leadId, claimedAt, dismissedAt, dismissedById, createdAt, submittedAt, ...rest } = row() as any;
  return { ...rest, submittedAt: submittedAt.toISOString(), ...over };
};

const setup = (inquiry = row()) => {
  const prisma: any = {
    websiteInquiry: {
      upsert: jest.fn().mockResolvedValue(inquiry), findUnique: jest.fn().mockResolvedValue(inquiry),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }), update: jest.fn().mockResolvedValue({}),
      findMany: jest.fn().mockResolvedValue([]),
    },
    project: { findFirst: jest.fn().mockResolvedValue({ id: 'p1' }), findMany: jest.fn(), update: jest.fn((a: any) => a) },
    user: { findFirst: jest.fn().mockResolvedValue({ id: 'u-first' }) },
    lead: { findFirst: jest.fn().mockResolvedValue(null), findUnique: jest.fn(), updateMany: jest.fn() },
    unit: { findMany: jest.fn().mockResolvedValue([{ id: 'unit-510' }]) },
    websiteLeadOwner: {
      findUnique: jest.fn().mockResolvedValue(null), findMany: jest.fn().mockResolvedValue([]), createMany: jest.fn(),
    },
    $transaction: jest.fn(),
  };
  const leads: any = { create: jest.fn().mockResolvedValue({ id: 'lead-1' }), addActivity: jest.fn().mockResolvedValue({}) };
  const access: any = { isScoped: jest.fn().mockReturnValue(false), isMember: jest.fn() };
  return { prisma, leads, access, service: new WebsiteInquiriesService(prisma, leads, access) };
};

describe('website enquiries → leads', () => {
  it('makes a lead on the property’s project, dated when the form was sent', async () => {
    const { prisma, leads, service } = setup();
    expect(await service.intake(dto() as any)).toEqual({ id: 'q1', status: 'lead' });
    expect(leads.create).toHaveBeenCalledWith(expect.objectContaining({
      projectId: 'p1', name: 'Asha Rao', email: 'Asha@Example.com', source: 'WEBSITE', unitId: 'unit-510',
      unitInterest: 'Unit 510 · Building 5', createdBy: 'u-first', createdAt: new Date('2026-12-20T15:00:00Z'),
    }));
    expect(prisma.websiteInquiry.update).toHaveBeenCalledWith({ where: { id: 'q1' }, data: { leadId: 'lead-1', claimedAt: null } });
  });

  it('waits for a person when the property is unknown or missing', async () => {
    const { prisma, leads, service } = setup(row({ propertySlug: null }));
    expect((await service.intake(dto({ propertySlug: undefined }) as any)).status).toBe('waiting');
    expect(prisma.project.findFirst).not.toHaveBeenCalled();
    prisma.websiteInquiry.upsert.mockResolvedValue(row({ propertySlug: 'new-page' }));
    prisma.project.findFirst.mockResolvedValue(null);
    expect((await service.intake(dto() as any)).status).toBe('waiting');
    expect(leads.create).not.toHaveBeenCalled();
  });

  it('answers a repeat of a finished enquiry without making a second lead', async () => {
    for (const done of [{ leadId: 'lead-1' }, { dismissedAt: new Date() }]) {
      const { leads, service } = setup(row(done));
      expect((await service.intake(dto() as any)).status).toBe('done');
      expect(leads.create).not.toHaveBeenCalled();
    }
  });

  it('lets one request at a time make the lead', async () => {
    const { prisma, leads, service } = setup();
    prisma.websiteInquiry.updateMany.mockResolvedValue({ count: 0 });
    await expect(service.intake(dto() as any)).rejects.toBeInstanceOf(ConflictException);
    expect(leads.create).not.toHaveBeenCalled();
  });

  it('does not dismiss an enquiry that is being made a lead', async () => {
    const { prisma, service } = setup();
    prisma.websiteInquiry.updateMany.mockResolvedValue({ count: 0 });
    await expect(service.dismiss('q1', 'u')).rejects.toBeInstanceOf(ConflictException);
    expect(prisma.websiteInquiry.updateMany.mock.calls[0][0].where).toEqual({
      id: 'q1', leadId: null, dismissedAt: null,
      OR: [{ claimedAt: null }, { claimedAt: { lt: expect.any(Date) } }],
    });
  });

  it('releases the enquiry when the lead fails, so the retry can make it', async () => {
    const { prisma, leads, service } = setup();
    leads.create.mockRejectedValue(new Error('db down'));
    await expect(service.intake(dto() as any)).rejects.toThrow('db down');
    expect(prisma.websiteInquiry.update).toHaveBeenLastCalledWith({ where: { id: 'q1' }, data: { claimedAt: null } });
  });

  it('adds a second form from the same person to their open lead', async () => {
    const { prisma, leads, service } = setup();
    prisma.lead.findFirst.mockResolvedValue({ id: 'lead-old' });
    await service.intake(dto() as any);
    expect(prisma.lead.findFirst.mock.calls[0][0].where).toMatchObject({
      projectId: 'p1', status: { notIn: ['CONVERTED', 'LOST', 'DEAD'] }, email: { equals: 'Asha@Example.com', mode: 'insensitive' },
    });
    expect(leads.create).not.toHaveBeenCalled();
    expect(leads.addActivity).toHaveBeenCalledWith('lead-old', 'u-first', 'NOTE', expect.stringContaining('Is it still open?'), '2026-12-20T15:00:00.000Z');
  });

  it('links no unit when the number is not on exactly one', async () => {
    const { prisma, leads, service } = setup();
    prisma.unit.findMany.mockResolvedValue([{ id: 'a' }, { id: 'b' }]);
    await service.intake(dto() as any);
    expect(leads.create.mock.calls[0][0].unitId).toBeUndefined();
    expect(leads.create.mock.calls[0][0].unitInterest).toBe('Unit 510 · Building 5');
  });

  it('writes the form’s answers into the notes', () => {
    expect(describeInquiry(row({ form: 'franchise', details: { desiredProperty: 'Centro', empty: '' } }) as any)).toBe(
      'Website form: Franchise\nProperty: POW Leander\nUnit 510 · Building 5\nDesired property: Centro\n\nIs it still open?',
    );
  });
});

describe('choosing a project by hand', () => {
  it('refuses a project the user is not on', async () => {
    const { access, leads, service } = setup();
    access.isScoped.mockReturnValue(true);
    access.isMember.mockResolvedValue(false);
    await expect(service.assign('q1', 'p1', { userId: 'u', role: 'SALES' })).rejects.toBeInstanceOf(NotFoundException);
    expect(leads.create).not.toHaveBeenCalled();
  });

  it('remembers the page for next time, moving it off its old project', async () => {
    const { prisma, service } = setup();
    prisma.project.findMany.mockResolvedValue([
      { id: 'p1', websiteLeadSlugs: [] }, { id: 'p-old', websiteLeadSlugs: ['pow-leander', 'other'] },
    ]);
    expect(await service.assign('q1', 'p1', { userId: 'u', role: 'FOUNDER' }, true)).toEqual({ id: 'q1', leadId: 'lead-1' });
    expect(prisma.project.update.mock.calls.map((c: any) => [c[0].where.id, c[0].data.websiteLeadSlugs])).toEqual([
      ['p1', ['pow-leander']], ['p-old', ['other']],
    ]);
  });

  it('refuses an enquiry someone else has dealt with', async () => {
    const { service } = setup(row({ leadId: 'lead-1' }));
    await expect(service.assign('q1', 'p1', { userId: 'u', role: 'FOUNDER' })).rejects.toBeInstanceOf(ConflictException);
    await expect(service.dismiss('q1', 'u')).rejects.toBeInstanceOf(ConflictException);
  });
});

describe('only the website may send enquiries', () => {
  const body = Buffer.from('{"externalId":"w1"}');
  const run = (headers: Record<string, string>, secret = SECRET, url = PATH) =>
    new WebsiteSignatureGuard({ get: () => secret } as any).canActivate({
      switchToHttp: () => ({ getRequest: () => ({ header: (h: string) => headers[h.toLowerCase()], originalUrl: url, rawBody: body, ip: '::1' }) }),
    } as any);
  const now = String(Date.now());
  const signed = (path = PATH, ts = now) => ({ 'x-prime-timestamp': ts, 'x-prime-signature': sign(SECRET, ts, path, body) });

  it('accepts its signature and nothing else', () => {
    expect(run(signed())).toBe(true);
    expect(() => run({})).toThrow(UnauthorizedException);
    expect(() => run({ ...signed(), 'x-prime-signature': 'sha256=short' })).toThrow(UnauthorizedException);
    expect(() => run(signed('/api/integrations/tracker/snapshot'))).toThrow(UnauthorizedException);
    expect(() => run(signed(PATH, String(Date.now() - 6 * 60_000)))).toThrow(UnauthorizedException);
  });

  it('says it is switched off, rather than “wrong secret”, while unconfigured', () => {
    expect(() => run(signed(), '')).toThrow(ServiceUnavailableException);
    expect(() => run(signed(), 'REPLACE_ME')).toThrow(ServiceUnavailableException);
  });

  it('checks what it signs', () => {
    expect(verify(SECRET, now, sign(SECRET, now, PATH, body), PATH, body)).toBeNull();
    expect(verify(SECRET, now, sign(SECRET, now, PATH, body), PATH, Buffer.from('{}'))).toBe('mismatch');
  });
});

describe('opening a website lead on Leads', () => {
  const viewer = { userId: 'sal', role: 'SALES' };
  const lead = { projectId: 'p1', assignedTo: null, websiteInquiries: [{ externalId: 'w1' }] };

  it('gives it to the first person to open it', async () => {
    const { prisma, service } = setup();
    prisma.lead.findUnique.mockResolvedValue(lead);
    prisma.websiteLeadOwner.findMany.mockResolvedValue([{ websiteLeadId: 'w1', user: { id: 'sal', name: 'Sal' } }]);
    expect(await service.openLead('lead-1', viewer)).toEqual({ claimed: true, owner: { id: 'sal', name: 'Sal' } });
    expect(prisma.websiteLeadOwner.createMany).toHaveBeenCalledWith({ data: [{ websiteLeadId: 'w1', userId: 'sal' }], skipDuplicates: true });
  });

  it('changes nothing for a lead somebody has, or one that is not from the website', async () => {
    for (const other of [{ ...lead, assignedTo: 'pat' }, { ...lead, websiteInquiries: [] }]) {
      const { prisma, service } = setup();
      prisma.lead.findUnique.mockResolvedValue(other);
      expect(await service.openLead('lead-1', viewer)).toEqual({ claimed: false });
      expect(prisma.websiteLeadOwner.createMany).not.toHaveBeenCalled();
    }
  });

  it('is a 404 on a project they are not on', async () => {
    const { prisma, access, service } = setup();
    prisma.lead.findUnique.mockResolvedValue(lead);
    access.isScoped.mockReturnValue(true);
    access.isMember.mockResolvedValue(false);
    await expect(service.openLead('lead-1', viewer)).rejects.toBeInstanceOf(NotFoundException);
  });
});
