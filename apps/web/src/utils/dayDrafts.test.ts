import { describe, it, expect } from 'vitest';
import { cleanNumber, toSaveRow } from './dayDrafts';

describe('toSaveRow (Daily update)', () => {
  it('sends only what was typed, so a note-only edit leaves spend out (Ads review)', () => {
    expect(toSaveRow('c1', '2026-12-09', { note: '  Paused ad set B ' })).toEqual({
      campaignId: 'c1', date: '2026-12-09', note: 'Paused ad set B',
    });
  });

  it('reads money and counts as typed, and clears a count left empty', () => {
    expect(toSaveRow('c1', '2026-12-09', { spend: '$1,234.50', clicks: '1,200', impressions: '' })).toEqual({
      campaignId: 'c1', date: '2026-12-09', spend: 1234.5, clicks: 1200, impressions: null,
    });
  });

  it('keeps a typed $0 as 0, not as nothing', () => {
    expect(toSaveRow('c1', '2026-12-09', { spend: '0' }).spend).toBe(0);
  });

  it('pins a day to a place, and an empty pin puts it back on the split', () => {
    expect(toSaveRow('c1', '2026-12-09', { pin: 'unit:u7' }).pin).toEqual({ kind: 'unit', id: 'u7' });
    expect(toSaveRow('c1', '2026-12-09', { pin: '' }).pin).toBeNull();
  });

  it('clears an emptied note', () => {
    expect(toSaveRow('c1', '2026-12-09', { note: '   ' }).note).toBeNull();
  });

  it('strips $, commas and spaces', () => {
    expect(cleanNumber(' $12,000 ')).toBe('12000');
  });
});
