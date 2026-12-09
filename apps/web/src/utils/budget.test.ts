import { describe, expect, it } from 'vitest';
import { effectiveBudget } from './budget';

describe('effectiveBudget', () => {
  it('uses the approved budget when one is set, even with no budget lines', () => {
    // Prisma sends Decimal as a string.
    expect(effectiveBudget('250000', 0)).toBe(250000);
  });

  it('prefers the approved budget over the lines', () => {
    expect(effectiveBudget('25000', 143500)).toBe(25000);
  });

  it('falls back to the sum of the lines when nothing is approved', () => {
    expect(effectiveBudget(null, 15000)).toBe(15000);
    expect(effectiveBudget(undefined, '15000')).toBe(15000);
  });

  it('is 0 when neither is set', () => {
    expect(effectiveBudget(null, undefined)).toBe(0);
    expect(effectiveBudget('', null)).toBe(0);
  });

  it('treats an approved budget of 0 as set', () => {
    expect(effectiveBudget(0, 5000)).toBe(0);
  });
});
