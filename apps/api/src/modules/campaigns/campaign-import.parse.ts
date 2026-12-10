/**
 * Reading daily campaign rows from a CSV (Ads phase 2, PRD R12). Pure functions: no
 * database, so the same code reads the dry run and the commit.
 *
 * Three shapes are known: a Meta Ads Manager export broken down by day, a Google Ads
 * campaign report by day, and the tracker's own template. Anything else is read with a
 * column mapping the user picks, which is then remembered for files with the same columns.
 */

export type ImportPreset = 'meta' | 'google' | 'template' | 'custom';

export const MAPPED_FIELDS = ['date', 'campaignName', 'campaignId', 'spend', 'impressions', 'reach', 'clicks', 'platformLeads', 'note'] as const;
export type MappedField = (typeof MAPPED_FIELDS)[number];

/** Field → the header it is read from (exact header text), or null for none. */
export type ColumnMapping = Record<MappedField, string | null>;

export interface ParsedDayRow {
  /** 1-based line in the file of the first row merged into this one. */
  line: number;
  date: string;
  campaignName: string;
  campaignId: string | null;
  spend: number;
  impressions: number | null;
  reach: number | null;
  clicks: number | null;
  platformLeads: number | null;
  note: string | null;
  /** How many file rows were added together (a day split by ad set or ad). */
  merged: number;
}

export interface ParseIssue {
  line: number;
  message: string;
}

export interface ParseResult {
  preset: ImportPreset;
  headers: string[];
  headerLine: number;
  mapping: ColumnMapping;
  signature: string;
  rows: ParsedDayRow[];
  issues: ParseIssue[];
  /** Lines skipped on purpose: totals, blank lines. */
  skipped: number;
}

// ---------------------------------------------------------------------------- CSV

/**
 * RFC 4180 CSV, forgiving: a BOM, CRLF or LF, quoted fields with "" escapes and line
 * breaks, and tab- or semicolon-separated files (picked from the first line).
 */
export function parseCsv(text: string): string[][] {
  const src = text.replace(/^﻿/, '');
  const firstLine = src.slice(0, src.search(/\r?\n/) === -1 ? src.length : src.search(/\r?\n/));
  const count = (ch: string) => firstLine.split(ch).length - 1;
  const delim = count('\t') > count(',') ? '\t' : count(';') > count(',') ? ';' : ',';

  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let quoted = false;
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (quoted) {
      if (c === '"') {
        if (src[i + 1] === '"') { field += '"'; i++; } else quoted = false;
      } else field += c;
      continue;
    }
    if (c === '"' && field === '') quoted = true;
    else if (c === delim) { row.push(field); field = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && src[i + 1] === '\n') i++;
      row.push(field); rows.push(row); row = []; field = '';
    } else field += c;
  }
  if (field !== '' || row.length) { row.push(field); rows.push(row); }
  return rows;
}

// ---------------------------------------------------------------------------- headers

const norm = (h: string) => h.toLowerCase().replace(/\s+/g, ' ').replace(/[^a-z0-9 .%()]/g, '').trim();

/** The same columns in any order give the same signature, so a mapping can be found again. */
export function headerSignature(headers: string[]): string {
  return headers.map(norm).filter(Boolean).sort().join('|');
}

/** Candidate header names per field and preset, best first (compared normalised). */
const CANDIDATES: Record<Exclude<ImportPreset, 'custom'>, Partial<Record<MappedField, string[]>>> = {
  meta: {
    date: ['day', 'date', 'reporting starts'],
    campaignName: ['campaign name', 'campaign'],
    campaignId: ['campaign id'],
    spend: ['amount spent (usd)', 'amount spent', 'spend'],
    impressions: ['impressions'],
    reach: ['reach'],
    clicks: ['link clicks', 'clicks (all)', 'clicks'],
    platformLeads: ['leads', 'on-facebook leads', 'meta leads', 'results', 'leads (form)'],
  },
  google: {
    date: ['day', 'date'],
    campaignName: ['campaign'],
    campaignId: ['campaign id'],
    spend: ['cost', 'cost (usd)', 'spend'],
    impressions: ['impr.', 'impressions'],
    clicks: ['clicks'],
    platformLeads: ['conversions', 'all conv.', 'leads'],
  },
  template: {
    date: ['date'],
    campaignName: ['campaign', 'campaign name'],
    campaignId: ['campaign id', 'campaign_id', 'external id'],
    spend: ['spend'],
    impressions: ['impressions'],
    reach: ['reach'],
    clicks: ['clicks'],
    platformLeads: ['platform leads', 'platform_leads', 'leads'],
    note: ['note', 'notes'],
  },
};

/** Which export this looks like, from its header row. */
export function detectPreset(headers: string[]): ImportPreset {
  const h = new Set(headers.map(norm));
  const has = (...names: string[]) => names.some((n) => h.has(norm(n)));
  if (has('amount spent (usd)', 'amount spent') && has('campaign name')) return 'meta';
  if (has('cost') && has('campaign') && has('impr.', 'clicks')) return 'google';
  if (has('date') && has('spend') && has('campaign', 'campaign name', 'campaign id', 'campaign_id')) return 'template';
  return 'custom';
}

/** The preset's columns found in this header row; for 'custom', a best guess across all. */
export function defaultMapping(preset: ImportPreset, headers: string[]): ColumnMapping {
  const byNorm = new Map(headers.map((x) => [norm(x), x]));
  const pick = (cands: string[] | undefined) => {
    for (const c of cands ?? []) {
      const found = byNorm.get(norm(c));
      if (found) return found;
    }
    return null;
  };
  const out = {} as ColumnMapping;
  for (const f of MAPPED_FIELDS) {
    if (preset !== 'custom') out[f] = pick(CANDIDATES[preset][f]);
    else out[f] = pick(CANDIDATES.template[f]) ?? pick(CANDIDATES.meta[f]) ?? pick(CANDIDATES.google[f]);
  }
  return out;
}

/** The header row: the first line naming a date column and a campaign or spend column. */
function findHeaderRow(rows: string[][]): number {
  for (let i = 0; i < Math.min(rows.length, 15); i++) {
    const cells = rows[i].map(norm);
    const hasDate = cells.some((c) => c === 'day' || c === 'date' || c === 'reporting starts');
    const hasOther = cells.some((c) => c.startsWith('campaign') || c === 'spend' || c === 'cost' || c.startsWith('amount spent'));
    if (hasDate && hasOther) return i;
  }
  return 0;
}

// ---------------------------------------------------------------------------- values

const MONTHS: Record<string, number> = {
  jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, sept: 9, oct: 10, nov: 11, dec: 12,
};

const pad = (n: number) => String(n).padStart(2, '0');
const monthOf = (word: string): number | undefined => MONTHS[word.slice(0, 4).toLowerCase()] ?? MONTHS[word.slice(0, 3).toLowerCase()];

function validDay(y: number, m: number, d: number): string | null {
  if (y < 100) y += 2000;
  if (m < 1 || m > 12 || d < 1 || d > 31) return null;
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCMonth() !== m - 1) return null;
  return `${y}-${pad(m)}-${pad(d)}`;
}

/**
 * A day as 'YYYY-MM-DD'. Accepts 2026-12-01, 2026/12/01, 12/1/2026 and 12/01/26 (US
 * order, as both ad platforms export for a US account), Dec 1, 2026 and 1 Dec 2026.
 */
export function parseDay(raw: string): string | null {
  const s = raw.trim().replace(/^"|"$/g, '');
  if (!s) return null;
  let m = s.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(?:[ T].*)?$/);
  if (m) return validDay(+m[1], +m[2], +m[3]);
  m = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{2}|\d{4})$/);
  if (m) return validDay(+m[3], +m[1], +m[2]);
  m = s.match(/^(?:[A-Za-z]{3,9},?\s+)?([A-Za-z]{3,9})\.?\s+(\d{1,2}),?\s+(\d{4})$/);
  if (m && monthOf(m[1])) return validDay(+m[3], monthOf(m[1]) as number, +m[2]);
  m = s.match(/^(\d{1,2})\s+([A-Za-z]{3,9})\.?,?\s+(\d{4})$/);
  if (m && monthOf(m[2])) return validDay(+m[3], monthOf(m[2]) as number, +m[1]);
  return null;
}

/**
 * A number from an export cell: "$1,234.56", "1 234", "12.5%", "(4.00)". Blank, "--", "-"
 * and "N/A" are no value (null). NaN when it isn't a number at all.
 */
export function parseNumber(raw: string | undefined): number | null {
  if (raw == null) return null;
  let s = raw.trim();
  if (s === '' || s === '-' || s === '--' || s === '—' || /^n\/?a$/i.test(s)) return null;
  let negative = false;
  if (/^\(.*\)$/.test(s)) { negative = true; s = s.slice(1, -1); }
  s = s.replace(/^(usd|us\$)\s*/i, '').replace(/[$,%\s]/g, '').replace(/\s*usd$/i, '');
  if (!/^-?\d*\.?\d+$/.test(s)) return NaN;
  const n = Number(s);
  return negative ? -n : n;
}

const round2 = (n: number) => Math.round(n * 100) / 100;

// ---------------------------------------------------------------------------- rows

/**
 * True for "Total", "Total: Account", "Total: Campaigns" and similar summary rows — but not
 * a campaign that happens to be called "Total Home Makeover".
 */
const isTotalRow = (cells: string[]) => cells.some((c, i) => i < 3 && /^total(:|\s*$)/i.test(c.trim()));

/**
 * Read the file into one row per campaign per day. Rows for the same campaign and day
 * (an export broken down by ad set) are added together. `mapping` overrides the preset's.
 */
export function parseExport(text: string, opts: { mapping?: Partial<ColumnMapping> | null; preset?: ImportPreset | null } = {}): ParseResult {
  const all = parseCsv(text);
  const headerIdx = findHeaderRow(all);
  const headers = (all[headerIdx] ?? []).map((h) => h.trim());
  const preset = opts.preset ?? detectPreset(headers);
  const base = defaultMapping(preset, headers);
  const mapping: ColumnMapping = { ...base };
  if (opts.mapping) {
    for (const f of MAPPED_FIELDS) {
      const v = opts.mapping[f];
      if (v === undefined) continue;
      mapping[f] = v && headers.includes(v) ? v : null;
    }
  }
  const col = (f: MappedField) => (mapping[f] ? headers.indexOf(mapping[f] as string) : -1);
  const idx = Object.fromEntries(MAPPED_FIELDS.map((f) => [f, col(f)])) as Record<MappedField, number>;

  const issues: ParseIssue[] = [];
  if (idx.date < 0) issues.push({ line: headerIdx + 1, message: 'Pick the column with the day' });
  if (idx.spend < 0) issues.push({ line: headerIdx + 1, message: 'Pick the column with the amount spent' });
  if (idx.campaignName < 0 && idx.campaignId < 0) issues.push({ line: headerIdx + 1, message: 'Pick the column with the campaign name or ID' });
  const result: ParseResult = { preset, headers, headerLine: headerIdx + 1, mapping, signature: headerSignature(headers), rows: [], issues, skipped: 0 };
  if (issues.length) return result;

  // Meta's "Reporting starts" is only a day when the export is broken down by day: then
  // "Reporting ends" is the same day. Otherwise a row is a whole range (a month's spend)
  // and must not land on its first day. (With a "Day" column, the two "Reporting" columns
  // are the report's overall range and are left alone.)
  const rangeEnd = mapping.date && norm(mapping.date) === 'reporting starts'
    ? headers.findIndex((h) => norm(h) === 'reporting ends')
    : -1;

  const merged = new Map<string, ParsedDayRow>();
  for (let i = headerIdx + 1; i < all.length; i++) {
    const cells = all[i];
    const line = i + 1;
    if (cells.every((c) => c.trim() === '') || isTotalRow(cells)) { result.skipped++; continue; }
    const cell = (f: MappedField) => (idx[f] >= 0 ? (cells[idx[f]] ?? '').trim() : '');

    const name = cell('campaignName');
    const extId = cell('campaignId') || null;
    if (!name && !extId) { result.skipped++; continue; }

    const date = parseDay(cell('date'));
    if (!date) { issues.push({ line, message: `"${cell('date') || '(blank)'}" isn't a day` }); continue; }
    if (rangeEnd >= 0) {
      const end = parseDay((cells[rangeEnd] ?? '').trim());
      if (end && end !== date) {
        issues.push({
          line,
          message: `This row covers ${date} to ${end}, not one day. In Meta Ads Manager choose Breakdown → By time → Day, then export again.`,
        });
        continue;
      }
    }

    const spend = parseNumber(cell('spend'));
    if (spend == null || Number.isNaN(spend) || spend < 0) {
      issues.push({ line, message: `Spend "${cell('spend') || '(blank)'}" isn't an amount` });
      continue;
    }
    const counts: Partial<Record<'impressions' | 'reach' | 'clicks' | 'platformLeads', number | null>> = {};
    let bad = false;
    for (const f of ['impressions', 'reach', 'clicks', 'platformLeads'] as const) {
      const n = parseNumber(cell(f));
      if (n != null && (Number.isNaN(n) || n < 0)) {
        issues.push({ line, message: `${f === 'platformLeads' ? 'Leads' : f[0].toUpperCase() + f.slice(1)} "${cell(f)}" isn't a count` });
        bad = true;
        break;
      }
      counts[f] = n == null ? null : Math.round(n);
    }
    if (bad) continue;

    const key = `${extId ?? ''}|${name.toLowerCase()}|${date}`;
    const prev = merged.get(key);
    if (prev) {
      prev.spend = round2(prev.spend + spend);
      for (const f of ['impressions', 'reach', 'clicks', 'platformLeads'] as const) {
        const a = prev[f]; const b = counts[f] ?? null;
        prev[f] = a == null && b == null ? null : (a ?? 0) + (b ?? 0);
      }
      // Reach can't be added across ad sets without double counting people.
      prev.reach = null;
      prev.merged++;
      const note = cell('note');
      if (note && note !== prev.note) prev.note = prev.note ? `${prev.note}; ${note}`.slice(0, 500) : note.slice(0, 500);
    } else {
      merged.set(key, {
        line,
        date,
        campaignName: name,
        campaignId: extId,
        spend: round2(spend),
        impressions: counts.impressions ?? null,
        reach: counts.reach ?? null,
        clicks: counts.clicks ?? null,
        platformLeads: counts.platformLeads ?? null,
        note: cell('note') ? cell('note').slice(0, 500) : null,
        merged: 1,
      });
    }
  }
  result.rows = [...merged.values()].sort((a, b) => a.date.localeCompare(b.date) || a.campaignName.localeCompare(b.campaignName));
  return result;
}
