import { CampaignChannel, LeadSource } from '@prisma/client';
import { normalizeSource, otherName, sourceOfChannel } from './channels';

describe('shared channel list (client, 10 Dec 2026)', () => {
  it('has every campaign channel as a lead source', () => {
    for (const ch of Object.values(CampaignChannel)) {
      expect(Object.values(LeadSource)).toContain(sourceOfChannel(ch));
    }
  });

  it('reads the old "Email campaign" as Email', () => {
    expect(normalizeSource(LeadSource.EMAIL_CAMPAIGN)).toBe(LeadSource.EMAIL);
    expect(normalizeSource(LeadSource.META)).toBe(LeadSource.META);
    expect(normalizeSource(undefined)).toBeUndefined();
  });

  describe('otherName', () => {
    it('needs a name when Other is picked, and trims it', () => {
      expect(() => otherName('channel', 'OTHER', undefined, '  ')).toThrow("Type the channel's name for Other");
      expect(() => otherName('channel', 'OTHER', 'META', undefined)).toThrow("Type the channel's name");
      expect(otherName('channel', 'OTHER', undefined, ' Radio ')).toBe('Radio');
      expect(() => otherName('source', 'OTHER', undefined, 'x'.repeat(61))).toThrow('under 60');
    });

    it('clears the name when something else is picked', () => {
      expect(otherName('channel', 'META', 'OTHER', undefined)).toBeNull();
      expect(otherName('channel', 'META', undefined, 'Radio')).toBeNull();
    });

    it('leaves it alone on an edit that touches neither', () => {
      expect(otherName('channel', undefined, 'OTHER', undefined)).toBeUndefined();
      expect(otherName('channel', undefined, 'META', undefined)).toBeUndefined();
      // An old Other campaign with no name can still be saved as it is.
      expect(otherName('channel', 'OTHER', 'OTHER', undefined)).toBeUndefined();
    });

    it('renames without re-picking Other', () => {
      expect(otherName('source', undefined, 'OTHER', 'Billboard on I-35')).toBe('Billboard on I-35');
    });
  });
});
