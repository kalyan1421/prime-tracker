import { describe, expect, it } from 'vitest';
import { CHANNELS, CHANNEL_FILL, channelLabel } from './channels';

describe('shared channel list', () => {
  it('labels every channel and gives it a colour', () => {
    for (const c of CHANNELS) {
      expect(channelLabel(c)).not.toBe(c);
      expect(CHANNEL_FILL[c]).toMatch(/^#/);
    }
  });

  it('shows the typed name for Other, and Other when none was typed', () => {
    expect(channelLabel('OTHER', ' Radio ')).toBe('Radio');
    expect(channelLabel('OTHER', '')).toBe('Other');
    expect(channelLabel('META', 'ignored')).toBe('Meta (Facebook, Instagram)');
  });

  it('has a short form for cells, and reads the old Email campaign as Email', () => {
    expect(channelLabel('META', null, true)).toBe('Meta');
    expect(channelLabel('GOOGLE_ADS', null, true)).toBe('Google Ads');
    expect(channelLabel('EMAIL_CAMPAIGN')).toBe('Email');
    expect(channelLabel(null)).toBe('');
  });
});
