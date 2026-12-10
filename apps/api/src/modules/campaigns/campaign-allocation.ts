/**
 * Where a campaign's spend goes (Ads phase 2, PRD R9). Pure functions: the services load
 * splits and pins, these decide the shares.
 *
 * A campaign's spend on a day is shared by the split version in force that day (the latest
 * one starting on or before it):
 *   EVEN     equal shares across its targets
 *   PERCENT  each target's percentage; what is left of 100% stays unallocated
 *   FIXED    in proportion to each target's monthly dollar amount
 * A day pinned to one place puts all of that day on it. Before a campaign's first split,
 * spend is shared evenly across its linked projects (the phase 1 rule), and a campaign with
 * neither is portfolio-wide: unallocated.
 *
 * Every place carries its ancestors (a unit its building and project), so totals roll up:
 * units add to their building, buildings to their project, projects plus unallocated to
 * the portfolio. Shares always sum to 1, so no dollar is lost or counted twice.
 */

export type SplitMethod = 'EVEN' | 'PERCENT' | 'FIXED';

export interface PlaceRef {
  projectId: string | null;
  buildingId: string | null;
  unitId: string | null;
}

export interface SplitTargetIn extends PlaceRef {
  pct: number | null;
  fixedMonthly: number | null;
}

export interface SplitVersion {
  /** 'YYYY-MM-DD' */
  effectiveFrom: string;
  method: SplitMethod;
  targets: SplitTargetIn[];
}

/** A slice of one spend amount. place null = unallocated (portfolio-wide). */
export interface Share {
  place: PlaceRef | null;
  share: number;
}

const EPS = 1e-9;

/** The version in force on a day: the latest starting on or before it. Versions sorted ascending. */
export function versionOn(versions: readonly SplitVersion[], day: string): SplitVersion | null {
  let found: SplitVersion | null = null;
  for (const v of versions) {
    if (v.effectiveFrom <= day) found = v;
    else break;
  }
  return found;
}

function placeOnly(t: PlaceRef): PlaceRef {
  return { projectId: t.projectId, buildingId: t.buildingId, unitId: t.unitId };
}

/** How one campaign's spend on one day is shared. */
export function sharesOn(
  versions: readonly SplitVersion[],
  fallbackProjectIds: readonly string[],
  day: string,
  pin?: PlaceRef | null,
): Share[] {
  if (pin && (pin.projectId || pin.buildingId || pin.unitId)) return [{ place: placeOnly(pin), share: 1 }];

  const v = versionOn(versions, day);
  if (!v) {
    if (fallbackProjectIds.length === 0) return [{ place: null, share: 1 }];
    const s = 1 / fallbackProjectIds.length;
    return fallbackProjectIds.map((projectId) => ({ place: { projectId, buildingId: null, unitId: null }, share: s }));
  }
  if (v.targets.length === 0) return [{ place: null, share: 1 }];

  switch (v.method) {
    case 'PERCENT': {
      const out: Share[] = v.targets
        .filter((t) => (t.pct ?? 0) > 0)
        .map((t) => ({ place: placeOnly(t), share: (t.pct ?? 0) / 100 }));
      const used = out.reduce((n, x) => n + x.share, 0);
      if (used < 1 - EPS) out.push({ place: null, share: 1 - used });
      return out;
    }
    case 'FIXED': {
      const total = v.targets.reduce((n, t) => n + Math.max(0, t.fixedMonthly ?? 0), 0);
      if (total <= 0) return [{ place: null, share: 1 }];
      return v.targets
        .filter((t) => (t.fixedMonthly ?? 0) > 0)
        .map((t) => ({ place: placeOnly(t), share: (t.fixedMonthly ?? 0) / total }));
    }
    case 'EVEN':
    default: {
      const s = 1 / v.targets.length;
      return v.targets.map((t) => ({ place: placeOnly(t), share: s }));
    }
  }
}

export interface PlaceFilter {
  projectId?: string;
  buildingId?: string;
  unitId?: string;
}

/** Whether a place sits inside a filter. Unallocated spend is inside only an empty filter. */
export function inFilter(place: PlaceRef | null, f: PlaceFilter): boolean {
  if (!f.projectId && !f.buildingId && !f.unitId) return true;
  if (!place) return false;
  if (f.projectId && place.projectId !== f.projectId) return false;
  if (f.buildingId && place.buildingId !== f.buildingId) return false;
  if (f.unitId && place.unitId !== f.unitId) return false;
  return true;
}

/** Share of the spend that lands inside a filter. */
export function shareIn(shares: readonly Share[], f: PlaceFilter): number {
  return shares.reduce((n, s) => (inFilter(s.place, f) ? n + s.share : n), 0);
}

/**
 * Keys a spend amount counts toward: 'portfolio', 'campaign:<id>', and for its place
 * 'project:<id>', 'building:<id>', 'unit:<id>'. Used to total spend against budgets.
 */
export function addToScopes(
  totals: Map<string, number>,
  campaignId: string,
  amount: number,
  shares: readonly Share[],
): void {
  const add = (k: string, n: number) => totals.set(k, (totals.get(k) ?? 0) + n);
  add('portfolio', amount);
  add(`campaign:${campaignId}`, amount);
  for (const s of shares) {
    if (!s.place) continue;
    const n = amount * s.share;
    if (s.place.projectId) add(`project:${s.place.projectId}`, n);
    if (s.place.buildingId) add(`building:${s.place.buildingId}`, n);
    if (s.place.unitId) add(`unit:${s.place.unitId}`, n);
  }
}

// ---- Validation of a split someone is saving ----

export interface SplitInput {
  method: SplitMethod;
  targets: { projectId?: string | null; buildingId?: string | null; unitId?: string | null; pct?: number | null; fixedMonthly?: number | null }[];
}

/** Problems a person can fix, in plain words; empty when the split can be saved. */
export function splitProblems(input: SplitInput): string[] {
  const problems: string[] = [];
  const seen = new Set<string>();
  input.targets.forEach((t, i) => {
    const n = i + 1;
    const set = [t.projectId, t.buildingId, t.unitId].filter(Boolean).length;
    if (set !== 1) problems.push(`Line ${n}: pick one project, building or unit`);
    const key = t.unitId ? `u:${t.unitId}` : t.buildingId ? `b:${t.buildingId}` : `p:${t.projectId}`;
    if (set === 1 && seen.has(key)) problems.push(`Line ${n}: already in the split`);
    seen.add(key);
    if (input.method === 'PERCENT') {
      if (t.pct == null || !Number.isFinite(t.pct) || t.pct <= 0 || t.pct > 100) problems.push(`Line ${n}: enter a share between 0 and 100%`);
    }
    if (input.method === 'FIXED') {
      if (t.fixedMonthly == null || !Number.isFinite(t.fixedMonthly) || t.fixedMonthly <= 0) problems.push(`Line ${n}: enter a monthly amount above $0`);
    }
  });
  if (input.method === 'PERCENT') {
    const sum = input.targets.reduce((x, t) => x + (t.pct ?? 0), 0);
    if (sum > 100 + 1e-6) problems.push(`Shares add up to ${Math.round(sum * 100) / 100}%. They can't be more than 100%.`);
  }
  return problems;
}

// ---- Pacing against a monthly budget (R8) ----

export type PaceStatus = 'not_started' | 'on_track' | 'over' | 'under' | 'used';

export interface Pacing {
  amount: number;
  spent: number;
  /** spent ÷ amount */
  used: number;
  /** spent ÷ (amount × daysGone ÷ daysInMonth); null before any day is complete. */
  pace: number | null;
  status: PaceStatus;
  /** What a day must average from here to land on the budget; null when nothing is left to plan. */
  dailyNeeded: number | null;
  daysGone: number;
  daysInMonth: number;
}

/**
 * $9,000 budget, 10 of 30 days done, $3,600 spent → pace 1.2 (over), $270 a day needed.
 * daysGone counts complete days: through yesterday in the current month, all of a past
 * month, none of a future one.
 */
export function pacing(amount: number, spent: number, daysGone: number, daysInMonth: number): Pacing {
  // Compared in cents, so float sums of shared spend can't miss an exact hit. Any spend
  // against a $0 ("don't spend") budget has used it up.
  const cents = (n: number) => Math.round(n * 100);
  const usedUp = cents(spent) > 0 && cents(spent) >= cents(amount);
  const used = amount > 0 ? spent / amount : usedUp ? 1 : 0;
  const pace = amount > 0 && daysGone > 0 ? spent / (amount * (daysGone / daysInMonth)) : null;
  let status: PaceStatus;
  if (usedUp) status = 'used';
  else if (pace == null) status = 'not_started';
  else if (pace > 1.15) status = 'over';
  else if (pace < 0.85) status = 'under';
  else status = 'on_track';
  const left = daysInMonth - daysGone;
  const dailyNeeded = left > 0 && amount > spent ? (amount - spent) / left : null;
  return { amount, spent, used, pace, status, dailyNeeded, daysGone, daysInMonth };
}
