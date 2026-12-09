import { describe, expect, it } from 'vitest';
import { campaignTags, leadCampaignIds, leadSources, mainPlusCount, sourceTags } from './leadTags';

const tag = (over: any) => ({ campaignId: null, source: null, isPrimary: false, ...over });

describe('lead tags', () => {
  it('puts the main tag first whatever order the rows came in', () => {
    const lead = {
      campaignId: 'c2',
      tags: [
        tag({ kind: 'CAMPAIGN', campaignId: 'c1' }),
        tag({ kind: 'CAMPAIGN', campaignId: 'c2', isPrimary: true }),
        tag({ kind: 'SOURCE', source: 'WEBSITE', isPrimary: true }),
      ],
    };
    expect(leadCampaignIds(lead)).toEqual(['c2', 'c1']);
    expect(leadSources(lead)).toEqual(['WEBSITE']);
  });

  it('falls back to the lead columns when a row has no tags', () => {
    const lead = { campaignId: 'c1', source: 'REFERRAL', campaign: { id: 'c1', name: 'Loopnet' } };
    expect(campaignTags(lead)).toEqual([expect.objectContaining({ campaignId: 'c1', isPrimary: true, campaign: { id: 'c1', name: 'Loopnet' } })]);
    expect(sourceTags(lead)).toEqual([expect.objectContaining({ source: 'REFERRAL', isPrimary: true })]);
  });

  it('reads a lead with no campaign as having none', () => {
    expect(leadCampaignIds({ campaignId: null, source: 'WEBSITE', tags: [] })).toEqual([]);
  });

  it('shortens a list to the main value and a count', () => {
    expect(mainPlusCount(['A', 'B', 'C'])).toEqual({ main: 'A', more: 2 });
    expect(mainPlusCount([])).toEqual({ main: null, more: 0 });
  });
});
