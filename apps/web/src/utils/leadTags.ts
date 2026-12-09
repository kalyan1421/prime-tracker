/**
 * A lead's campaign and source tags (December plan, phase 2).
 *
 * A lead can carry several campaigns and several sources; one of each is the MAIN one and
 * is mirrored into lead.campaignId / lead.source. The API always returns `tags` with the
 * main ones included, but older cached rows and other endpoints may not carry tags at all,
 * so every reader here falls back to the lead's own columns.
 */

export interface LeadTag {
  id?: string;
  kind: 'CAMPAIGN' | 'SOURCE';
  campaignId: string | null;
  source: string | null;
  isPrimary: boolean;
  campaign?: { id: string; name: string; channel?: string; deletedAt?: string | null } | null;
}

type TaggedLead = {
  campaignId?: string | null;
  source?: string | null;
  campaign?: { id: string; name: string; channel?: string } | null;
  tags?: LeadTag[] | null;
};

/** Campaign tags, main first. Falls back to the lead's single campaign. */
export function campaignTags(lead: TaggedLead): LeadTag[] {
  const tags = (lead.tags ?? []).filter((t) => t.kind === 'CAMPAIGN' && t.campaignId);
  if (tags.length === 0 && lead.campaignId) {
    return [{ kind: 'CAMPAIGN', campaignId: lead.campaignId, source: null, isPrimary: true, campaign: lead.campaign ?? null }];
  }
  return [...tags].sort((a, b) => Number(b.isPrimary) - Number(a.isPrimary));
}

/** Source tags, main first. Falls back to the lead's single source. */
export function sourceTags(lead: TaggedLead): LeadTag[] {
  const tags = (lead.tags ?? []).filter((t) => t.kind === 'SOURCE' && t.source);
  if (tags.length === 0 && lead.source) {
    return [{ kind: 'SOURCE', campaignId: null, source: lead.source, isPrimary: true }];
  }
  return [...tags].sort((a, b) => Number(b.isPrimary) - Number(a.isPrimary));
}

/** Every campaign the lead is tagged with, main first. */
export function leadCampaignIds(lead: TaggedLead): string[] {
  return campaignTags(lead).map((t) => t.campaignId!);
}

/** Every source the lead is tagged with, main first. */
export function leadSources(lead: TaggedLead): string[] {
  return sourceTags(lead).map((t) => t.source!);
}

/** "Name" or "Name +2" for a cell that has room for one value. */
export function mainPlusCount(names: string[]): { main: string | null; more: number } {
  return { main: names[0] ?? null, more: Math.max(0, names.length - 1) };
}
