import { addToScopes, inFilter, pacing, shareIn, sharesOn, splitProblems, SplitVersion, versionOn } from './campaign-allocation';

const P = (projectId: string) => ({ projectId, buildingId: null, unitId: null });
const B = (projectId: string, buildingId: string) => ({ projectId, buildingId, unitId: null });
const U = (projectId: string, buildingId: string, unitId: string) => ({ projectId, buildingId, unitId });
const T = (place: { projectId: string | null; buildingId: string | null; unitId: string | null }, pct: number | null = null, fixedMonthly: number | null = null) => ({ ...place, pct, fixedMonthly });

describe('campaign allocation', () => {
  it('PRD R9: $1,000 split 60/40 across Building 2 and Building 3 gives $600 and $400', () => {
    const v: SplitVersion[] = [{ effectiveFrom: '2026-12-01', method: 'PERCENT', targets: [T(B('pow', 'b2'), 60), T(B('pow', 'b3'), 40)] }];
    const totals = new Map<string, number>();
    addToScopes(totals, 'c1', 1000, sharesOn(v, [], '2026-12-05'));
    expect(totals.get('building:b2')).toBeCloseTo(600);
    expect(totals.get('building:b3')).toBeCloseTo(400);
    expect(totals.get('project:pow')).toBeCloseTo(1000);
    expect(totals.get('portfolio')).toBe(1000);
  });

  it('PRD R9: a change to 50/50 from the 15th leaves the 1st to the 14th at 60/40', () => {
    const v: SplitVersion[] = [
      { effectiveFrom: '2026-12-01', method: 'PERCENT', targets: [T(B('pow', 'b2'), 60), T(B('pow', 'b3'), 40)] },
      { effectiveFrom: '2026-12-15', method: 'PERCENT', targets: [T(B('pow', 'b2'), 50), T(B('pow', 'b3'), 50)] },
    ];
    expect(shareIn(sharesOn(v, [], '2026-12-14'), { buildingId: 'b2' })).toBeCloseTo(0.6);
    expect(shareIn(sharesOn(v, [], '2026-12-15'), { buildingId: 'b2' })).toBeCloseTo(0.5);
    expect(versionOn(v, '2026-11-30')).toBeNull();
  });

  it('PRD R9: shares below 100% leave the rest unallocated, and the parts add back to the total', () => {
    const v: SplitVersion[] = [{ effectiveFrom: '2026-12-01', method: 'PERCENT', targets: [T(B('pow', 'b2'), 30), T(U('pow', 'b3', 'u101'), 45)] }];
    const shares = sharesOn(v, [], '2026-12-02');
    expect(shares.find((s) => s.place === null)?.share).toBeCloseTo(0.25);
    expect(shares.reduce((n, s) => n + s.share, 0)).toBeCloseTo(1);
    const totals = new Map<string, number>();
    addToScopes(totals, 'c1', 200, shares);
    // unit → building → project roll-up
    expect(totals.get('unit:u101')).toBeCloseTo(90);
    expect(totals.get('building:b3')).toBeCloseTo(90);
    expect(totals.get('project:pow')).toBeCloseTo(150);
  });

  it('EVEN shares equally; FIXED shares in proportion to the monthly amounts', () => {
    const even: SplitVersion[] = [{ effectiveFrom: '2026-12-01', method: 'EVEN', targets: [T(P('a')), T(P('b')), T(P('c'))] }];
    expect(sharesOn(even, [], '2026-12-01').map((s) => s.share)).toEqual([1 / 3, 1 / 3, 1 / 3]);
    const fixed: SplitVersion[] = [{ effectiveFrom: '2026-12-01', method: 'FIXED', targets: [T(B('pow', 'b2'), null, 600), T(B('pow', 'b3'), null, 400)] }];
    expect(shareIn(sharesOn(fixed, [], '2026-12-09'), { buildingId: 'b2' })).toBeCloseTo(0.6);
  });

  it('before any split, spend is shared evenly over linked projects; with none it is portfolio-wide', () => {
    expect(sharesOn([], ['a', 'b'], '2026-12-01')).toEqual([{ place: P('a'), share: 0.5 }, { place: P('b'), share: 0.5 }]);
    expect(sharesOn([], [], '2026-12-01')).toEqual([{ place: null, share: 1 }]);
  });

  it('a pinned day goes wholly to its place, whatever the split', () => {
    const v: SplitVersion[] = [{ effectiveFrom: '2026-12-01', method: 'EVEN', targets: [T(B('pow', 'b2')), T(B('pow', 'b3'))] }];
    expect(sharesOn(v, [], '2026-12-03', U('pow', 'b4', 'u9'))).toEqual([{ place: U('pow', 'b4', 'u9'), share: 1 }]);
  });

  it('filters: unallocated spend sits only in the unfiltered view', () => {
    expect(inFilter(null, {})).toBe(true);
    expect(inFilter(null, { projectId: 'pow' })).toBe(false);
    expect(inFilter(U('pow', 'b3', 'u1'), { projectId: 'pow', buildingId: 'b3' })).toBe(true);
    expect(inFilter(B('pow', 'b2'), { buildingId: 'b3' })).toBe(false);
  });

  it('refuses shares above 100%, empty places, duplicates and bad amounts', () => {
    expect(splitProblems({ method: 'PERCENT', targets: [{ buildingId: 'b2', pct: 70 }, { buildingId: 'b3', pct: 40 }] }))
      .toContain("Shares add up to 110%. They can't be more than 100%.");
    expect(splitProblems({ method: 'EVEN', targets: [{}] })).toEqual(['Line 1: pick one project, building or unit']);
    expect(splitProblems({ method: 'EVEN', targets: [{ unitId: 'u1' }, { unitId: 'u1' }] })).toEqual(['Line 2: already in the split']);
    expect(splitProblems({ method: 'FIXED', targets: [{ projectId: 'p', fixedMonthly: 0 }] })).toEqual(['Line 1: enter a monthly amount above $0']);
    expect(splitProblems({ method: 'PERCENT', targets: [{ projectId: 'p', pct: 60 }, { buildingId: 'b', pct: 40 }] })).toEqual([]);
  });

  it('PRD R8: $9,000 budget, 10 of 30 days, $3,600 spent → 120%, overpacing, $270 a day', () => {
    const p = pacing(9000, 3600, 10, 30);
    expect(p.pace).toBeCloseTo(1.2);
    expect(p.status).toBe('over');
    expect(p.dailyNeeded).toBeCloseTo(270);
  });

  it('pacing statuses: not started, under, on track, used', () => {
    expect(pacing(3000, 0, 0, 31).status).toBe('not_started');
    expect(pacing(3000, 500, 15, 30).status).toBe('under');
    expect(pacing(3000, 1500, 15, 30).status).toBe('on_track');
    const used = pacing(3000, 3100, 20, 30);
    expect(used.status).toBe('used');
    expect(used.dailyNeeded).toBeNull();
  });
});

describe('pacing edge cases (Ads review, 10 Dec 2026)', () => {
  it('counts any spend against a $0 budget as used up; none is not started', () => {
    expect(pacing(0, 500, 10, 30)).toMatchObject({ status: 'used', used: 1, dailyNeeded: null });
    expect(pacing(0, 0, 10, 30)).toMatchObject({ status: 'not_started', used: 0 });
  });

  it('compares in cents, so shared spend that sums to the budget with float error still reads as used', () => {
    const spent = 1033.44 + 1033.43 + 1033.44; // 3100.3099999999995 in floating point
    expect(pacing(3100.31, spent, 10, 31).status).toBe('used');
  });
});
