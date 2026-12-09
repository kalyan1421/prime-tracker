/**
 * Ad days are US Central (America/Chicago) calendar days, written 'YYYY-MM-DD'.
 *
 * Prime's agency may enter numbers from another time zone, so "today" and "yesterday"
 * never come from the browser's clock zone. Day strings are handled as plain calendar
 * dates (UTC noon internally) so arithmetic is not shifted by daylight saving.
 */

const CENTRAL = 'America/Chicago';

/** Today's date in Central time, e.g. '2026-12-09'. */
export function centralToday(now: Date = new Date()): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: CENTRAL, year: 'numeric', month: '2-digit', day: '2-digit',
  }).format(now);
}

function toDate(day: string): Date {
  return new Date(`${day}T12:00:00Z`);
}

function toDay(d: Date): string {
  return d.toISOString().slice(0, 10);
}

export function addDays(day: string, n: number): string {
  const d = toDate(day);
  d.setUTCDate(d.getUTCDate() + n);
  return toDay(d);
}

/** Every day from `from` to `to`, both included. Empty when from > to. */
export function daysBetween(from: string, to: string): string[] {
  const out: string[] = [];
  for (let d = from; d <= to && out.length < 1000; d = addDays(d, 1)) out.push(d);
  return out;
}

export function startOfMonth(day: string): string {
  return `${day.slice(0, 7)}-01`;
}

/** Monday of the week the day falls in. */
export function startOfWeek(day: string): string {
  const dow = toDate(day).getUTCDay(); // 0 = Sunday
  return addDays(day, dow === 0 ? -6 : 1 - dow);
}

export function isDay(s: string | null | undefined): s is string {
  return !!s && /^\d{4}-\d{2}-\d{2}$/.test(s) && toDay(toDate(s)) === s;
}

/** "Tue 8 Dec" */
export function fmtDayShort(day: string): string {
  const d = toDate(day);
  const wd = d.toLocaleDateString('en-GB', { weekday: 'short', timeZone: 'UTC' });
  const dm = d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' });
  return `${wd} ${dm}`;
}

/** "8 Dec" */
export function fmtDayMonth(day: string): string {
  return toDate(day).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' });
}

/** "Tuesday 8 December 2026" */
export function fmtDayLong(day: string): string {
  return toDate(day).toLocaleDateString('en-GB', {
    weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC',
  });
}

/** "Dec 2026" for a 'YYYY-MM' or a day string. */
export function fmtMonth(dayOrMonth: string): string {
  return toDate(`${dayOrMonth.slice(0, 7)}-01`).toLocaleDateString('en-GB', { month: 'short', year: 'numeric', timeZone: 'UTC' });
}
