import { BadRequestException } from '@nestjs/common';

/**
 * A day something happened on, as the client sends it: a bare YYYY-MM-DD or a full
 * timestamp. A bare day is stored as noon UTC, so it reads as the same day in every US and
 * Indian time zone.
 *
 * Refused when it is in the future. "Today" is the user's own: the team works from Texas
 * and India, and early morning in Hyderabad it is still yesterday in UTC. So a bare day is
 * allowed up to the date it already is in the furthest-ahead time zone (UTC+14), and a
 * timestamp up to a few minutes past now for clock drift. The form caps the picker at the
 * user's local today, so the slack is only ever used by someone ahead of UTC.
 */
export function parsePastDate(value: string, futureMessage: string): Date {
  const bare = /^\d{4}-\d{2}-\d{2}$/.test(value);
  const d = new Date(bare ? `${value}T12:00:00.000Z` : value);
  if (Number.isNaN(d.getTime())) throw new BadRequestException('Not a valid date');
  const now = Date.now();
  const future = bare
    ? value > new Date(now + 14 * 3_600_000).toISOString().slice(0, 10)
    : d.getTime() > now + 5 * 60_000;
  if (future) throw new BadRequestException(futureMessage);
  return d;
}
