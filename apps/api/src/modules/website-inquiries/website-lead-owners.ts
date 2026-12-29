import { PrismaService } from '../../prisma/prisma.service';

/**
 * Whoever opens a website enquiry first answers it to the end (Kalyan, 26 Dec 2026), whether
 * they open it on the Website page or on Leads. Both pages ask here, so there is one answer.
 *
 * Once the enquiry is a tracker lead, its assignee IS the owner: re-assigning it on Leads is a
 * hand-over. WebsiteLeadOwner answers for the enquiries that never became one.
 */
export interface WebsiteLeadOwnerView {
  owner: { id: string; name: string } | null;
  /** The tracker lead behind the enquiry, when there is one. */
  trackerLead: { id: string; finished: boolean } | null;
}

type Db = Pick<PrismaService, 'websiteInquiry' | 'websiteLeadOwner' | 'lead'>;

export async function websiteLeadOwners(prisma: Db, websiteLeadIds: string[]): Promise<Map<string, WebsiteLeadOwnerView>> {
  if (!websiteLeadIds.length) return new Map();
  const [rows, inquiries] = await Promise.all([
    prisma.websiteLeadOwner.findMany({
      where: { websiteLeadId: { in: websiteLeadIds } },
      select: { websiteLeadId: true, user: { select: { id: true, name: true } } },
    }),
    prisma.websiteInquiry.findMany({
      where: { externalId: { in: websiteLeadIds }, leadId: { not: null } },
      select: {
        externalId: true,
        lead: {
          select: {
            id: true, status: true, convertedToSaleId: true, assignedUser: { select: { id: true, name: true } },
            _count: { select: { leases: true } },
          },
        },
      },
    }),
  ]);
  const byRow = new Map(rows.map((r) => [r.websiteLeadId, r.user]));
  const byLead = new Map(inquiries.map((q) => [q.externalId, q.lead]));
  return new Map(
    websiteLeadIds.map((id) => {
      const lead = byLead.get(id);
      return [id, {
        owner: lead?.assignedUser ?? byRow.get(id) ?? null,
        trackerLead: lead
          ? { id: lead.id, finished: !!lead.convertedToSaleId || lead._count.leases > 0 || lead.status === 'CONVERTED' }
          : null,
      }];
    }),
  );
}

/** Makes `userId` the owner unless somebody already is, and says who the owner is. */
export async function claimWebsiteLead(prisma: Db, websiteLeadId: string, userId: string): Promise<WebsiteLeadOwnerView> {
  const inquiry = await prisma.websiteInquiry.findUnique({
    where: { externalId: websiteLeadId },
    select: { lead: { select: { id: true, assignedTo: true } } },
  });
  const lead = inquiry?.lead ?? null;
  // The primary key decides between two people opening it in the same second.
  await prisma.websiteLeadOwner.createMany({
    data: [{ websiteLeadId, userId: lead?.assignedTo ?? userId }],
    skipDuplicates: true,
  });
  if (lead && !lead.assignedTo) await assignToOwner(prisma, lead.id, websiteLeadId);
  return (await websiteLeadOwners(prisma, [websiteLeadId])).get(websiteLeadId)!;
}

/** Gives a tracker lead nobody has to the person who opened the enquiry behind it. */
export async function assignToOwner(prisma: Db, leadId: string, websiteLeadId: string): Promise<void> {
  const row = await prisma.websiteLeadOwner.findUnique({ where: { websiteLeadId }, select: { userId: true } });
  if (row) await prisma.lead.updateMany({ where: { id: leadId, assignedTo: null }, data: { assignedTo: row.userId } });
}

/** A deliberate hand-over, on both records. */
export async function handOverWebsiteLead(prisma: Db, websiteLeadId: string, userId: string): Promise<void> {
  await prisma.websiteLeadOwner.upsert({
    where: { websiteLeadId },
    create: { websiteLeadId, userId },
    update: { userId },
  });
  await prisma.lead.updateMany({ where: { websiteInquiries: { some: { externalId: websiteLeadId } } }, data: { assignedTo: userId } });
}
