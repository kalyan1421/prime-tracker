import {
  addDays, centralDateOf, centralDayStartUtc, centralToday, dayCount, dayOfDb, daysBetween, dbDate, fmtDayShort, isDay,
} from './central-time';

describe('central-time', () => {
  it('starts a winter day at 06:00Z and a summer day at 05:00Z', () => {
    expect(centralDayStartUtc('2026-12-08').toISOString()).toBe('2026-12-08T06:00:00.000Z');
    expect(centralDayStartUtc('2026-07-04').toISOString()).toBe('2026-07-04T05:00:00.000Z');
  });

  it('gets both daylight-saving change days right (midnight is before the 2am switch)', () => {
    // Spring forward 8 Mar 2026: midnight is still standard time.
    expect(centralDayStartUtc('2026-03-08').toISOString()).toBe('2026-03-08T06:00:00.000Z');
    expect(centralDayStartUtc('2026-03-09').toISOString()).toBe('2026-03-09T05:00:00.000Z');
    // Fall back 1 Nov 2026: midnight is still daylight time.
    expect(centralDayStartUtc('2026-11-01').toISOString()).toBe('2026-11-01T05:00:00.000Z');
    expect(centralDayStartUtc('2026-11-02').toISOString()).toBe('2026-11-02T06:00:00.000Z');
  });

  it('puts an early-UTC instant on the previous Central day', () => {
    expect(centralDateOf(new Date('2026-12-09T03:00:00Z'))).toBe('2026-12-08');
    expect(centralDateOf(new Date('2026-12-09T06:00:00Z'))).toBe('2026-12-09');
    // An Indian-morning save (09:00 IST = 03:30Z) is still yesterday in Texas.
    expect(centralToday(new Date('2026-12-09T03:30:00Z'))).toBe('2026-12-08');
  });

  it('validates days strictly', () => {
    expect(isDay('2026-12-08')).toBe(true);
    expect(isDay('2026-02-30')).toBe(false);
    expect(isDay('2026-12-8')).toBe(false);
    expect(isDay('2026-12-08T00:00:00Z')).toBe(false);
    expect(isDay(undefined)).toBe(false);
  });

  it('does day arithmetic across month and year ends', () => {
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
    expect(addDays('2026-03-01', -1)).toBe('2026-02-28');
    expect(daysBetween('2026-12-30', '2027-01-02')).toEqual(['2026-12-30', '2026-12-31', '2027-01-01', '2027-01-02']);
    expect(daysBetween('2026-12-02', '2026-12-01')).toEqual([]);
    expect(dayCount('2026-12-01', '2026-12-31')).toBe(31);
  });

  it('round-trips a @db.Date value and formats a short day', () => {
    expect(dayOfDb(dbDate('2026-12-08'))).toBe('2026-12-08');
    expect(fmtDayShort('2026-12-08')).toBe('Tue 8 Dec');
  });
});
