import { describe, it, expect } from 'vitest';
import { addDays, centralToday, daysBetween, isDay, startOfWeek } from './centralTime';

describe('centralTime', () => {
  it('takes today from the US Central clock, not the browser zone', () => {
    // 03:30 UTC on 10 Dec is 21:30 on 9 Dec in Chicago (CST, UTC-6).
    expect(centralToday(new Date('2026-12-10T03:30:00Z'))).toBe('2026-12-09');
    expect(centralToday(new Date('2026-12-10T06:00:00Z'))).toBe('2026-12-10');
    // Summer: CDT is UTC-5.
    expect(centralToday(new Date('2026-07-01T04:59:00Z'))).toBe('2026-06-30');
  });

  it('adds days across months, years and the daylight-saving change', () => {
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
    expect(addDays('2026-03-01', -1)).toBe('2026-02-28');
    expect(addDays('2026-11-01', 1)).toBe('2026-11-02'); // DST ends 1 Nov 2026
    expect(daysBetween('2026-12-30', '2027-01-02')).toEqual(['2026-12-30', '2026-12-31', '2027-01-01', '2027-01-02']);
    expect(daysBetween('2026-12-05', '2026-12-01')).toEqual([]);
  });

  it('starts a week on Monday', () => {
    expect(startOfWeek('2026-12-10')).toBe('2026-12-07'); // Thursday
    expect(startOfWeek('2026-12-13')).toBe('2026-12-07'); // Sunday
    expect(startOfWeek('2026-12-07')).toBe('2026-12-07');
  });

  it('accepts only real calendar days', () => {
    expect(isDay('2026-12-10')).toBe(true);
    expect(isDay('2026-02-30')).toBe(false);
    expect(isDay('2026-12-1')).toBe(false);
    expect(isDay(null)).toBe(false);
  });
});
