/**
 * Ad days are US Central (America/Chicago) calendar days, written 'YYYY-MM-DD'
 * (client, 9 Dec 2026: "US Texas timing only").
 *
 * Two different kinds of date meet here and must not be confused:
 *   - instants (Lead.createdAt, SiteVisit.startsAt) — converted to their Central day;
 *   - dates typed as dates (CampaignDay.date, CampaignSpend.spentOn, Campaign.startDate,
 *     Sale.closingDate, Lease.leaseStart) — stored at UTC midnight, so their day is the UTC
 *     date part. Converting those to Central would move every one of them a day back.
 */

const CENTRAL = 'America/Chicago';

const dayFmt = new Intl.DateTimeFormat('en-CA', {
  timeZone: CENTRAL, year: 'numeric', month: '2-digit', day: '2-digit',
});

const hourFmt = new Intl.DateTimeFormat('en-US', {
  timeZone: CENTRAL, hour: '2-digit', hourCycle: 'h23',
});

/** The Central calendar day an instant falls on. */
export function centralDateOf(instant: Date): string {
  return dayFmt.format(instant);
}

export function centralToday(now: Date = new Date()): string {
  return centralDateOf(now);
}

/** The instant 00:00 Central begins on `day` (05:00Z in summer, 06:00Z in winter). */
export function centralDayStartUtc(day: string): Date {
  const [y, m, d] = day.split('-').map(Number);
  // Try standard time first; if that lands at 01:00 Central, the day is in daylight time.
  const cst = new Date(Date.UTC(y, m - 1, d, 6));
  const hour = Number(hourFmt.format(cst));
  return hour === 0 ? cst : new Date(Date.UTC(y, m - 1, d, 6 - hour));
}

export function isDay(s: unknown): s is string {
  if (typeof s !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const d = new Date(`${s}T00:00:00.000Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}

export function addDays(day: string, n: number): string {
  const d = new Date(`${day}T00:00:00.000Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

/** Every day from `from` to `to`, both included. */
export function daysBetween(from: string, to: string): string[] {
  const out: string[] = [];
  for (let d = from; d <= to; d = addDays(d, 1)) out.push(d);
  return out;
}

/** Number of days from `from` to `to`, both included. */
export function dayCount(from: string, to: string): number {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000) + 1;
}

/** A day as a value for a `@db.Date` column. */
export function dbDate(day: string): Date {
  return new Date(`${day}T00:00:00.000Z`);
}

/** The day of a value read from a `@db.Date` column, or of any date typed as a date. */
export function dayOfDb(d: Date): string {
  return d.toISOString().slice(0, 10);
}

/** "Tue 8 Dec" */
export function fmtDayShort(day: string): string {
  const d = dbDate(day);
  const wd = d.toLocaleDateString('en-GB', { weekday: 'short', timeZone: 'UTC' });
  const dm = d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' });
  return `${wd} ${dm}`;
}
