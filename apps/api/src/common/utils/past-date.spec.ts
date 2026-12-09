import { BadRequestException } from '@nestjs/common';
import { parsePastDate } from './past-date';

const day = (offsetHours: number) => new Date(Date.now() + offsetHours * 3_600_000).toISOString().slice(0, 10);

describe('parsePastDate', () => {
  it('stores a bare day as noon UTC', () => {
    expect(parsePastDate('2026-02-03', 'x').toISOString()).toBe('2026-02-03T12:00:00.000Z');
  });

  it('accepts the day it already is somewhere ahead of UTC (India, early morning)', () => {
    expect(() => parsePastDate(day(13), 'x')).not.toThrow();
  });

  it('refuses a day that has not started anywhere yet', () => {
    expect(() => parsePastDate(day(72), 'Not yet')).toThrow(new BadRequestException('Not yet'));
  });

  it('refuses a timestamp in the future and something that is not a date', () => {
    expect(() => parsePastDate(new Date(Date.now() + 3_600_000).toISOString(), 'x')).toThrow(BadRequestException);
    expect(() => parsePastDate('soon', 'x')).toThrow('Not a valid date');
  });
});
