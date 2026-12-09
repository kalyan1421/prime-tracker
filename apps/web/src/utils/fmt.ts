export function errMsg(err: unknown, fallback: string): string {
  const msg = (err as any)?.response?.data?.message;
  return Array.isArray(msg) ? msg.join(', ') : typeof msg === 'string' ? msg : fallback;
}

export function fmt(n: number | null | undefined): string {
  if (n == null) return '$0';
  return new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 0 }).format(n);
}

/**
 * Money on a chart axis: $0, $50K, $1.25M, $35.5M, $2.1B.
 *
 * Charts formatted every tick as `(v / 1e6).toFixed(1)` + "M", so a chart topping out at
 * $200K labelled its axis $0.2M, $0.1M, $0.1M, $0.0M, $0.0M — five ticks, three values
 * (UI audit, 8 Dec 2026). Picking the unit per tick and keeping three significant figures
 * keeps adjacent ticks distinct at any scale.
 */
export function fmtAxisMoney(v: number): string {
  if (!Number.isFinite(v)) return '';
  const a = Math.abs(v);
  const sign = v < 0 ? '-' : '';
  const sig = (n: number) => String(Number(n.toPrecision(3)));
  if (a >= 1e9) return `${sign}$${sig(a / 1e9)}B`;
  if (a >= 1e6) return `${sign}$${sig(a / 1e6)}M`;
  if (a >= 1e3) return `${sign}$${sig(a / 1e3)}K`;
  return `${sign}$${Math.round(a)}`;
}

export function fmtPct(n: number | null | undefined): string {
  if (n == null) return '0%';
  return `${n >= 0 ? '+' : ''}${n.toFixed(1)}%`;
}

/**
 * Today's date where the user is, as YYYY-MM-DD: the default and the latest choice for a
 * "when did this happen" picker. toISOString alone gives the UTC date, which is already
 * tomorrow on a Texas evening and still yesterday on an Indian morning.
 */
export function localToday(): string {
  const d = new Date();
  return new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 10);
}

export function fmtDate(d: string | null | undefined): string {
  if (!d) return '—';
  return new Date(d).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
}

/**
 * Month and day, with the year only when it is not the current one.
 *
 * A construction checklist is read at a glance and almost every date on it is this year, so
 * "Sep 1, 2026" spends four characters on something the reader already knows. The year comes
 * back the moment it stops being obvious — a build running past New Year would otherwise
 * show "Dec 20 – Jan 4" with no way to tell which January.
 */
export function fmtDateShort(d: string | null | undefined): string {
  if (!d) return '—';
  const date = new Date(d);
  const sameYear = date.getUTCFullYear() === new Date().getUTCFullYear();
  return date.toLocaleDateString('en-US', {
    month: 'short', day: 'numeric', ...(sameYear ? {} : { year: 'numeric' }), timeZone: 'UTC',
  });
}
