import type { PlaceKind, SaveDayRow } from '../hooks/useCampaignDays';

/** What a person typed into one day's cells on the Daily update page, as text. */
export type DayDraft = Partial<Record<'spend' | 'impressions' | 'clicks' | 'platformLeads' | 'note' | 'pin', string>>;

/** "$1,234.50" → "1234.50". */
export const cleanNumber = (s: string) => s.replace(/[$,\s]/g, '');

/**
 * The row to save for one edited day: only the fields typed into. Spend that wasn't
 * touched isn't sent, so saving just a note can't put back a figure someone else has
 * corrected since the page loaded (the API keeps the stored one). An empty count clears it;
 * a pin of '' puts the day back on the campaign's split.
 */
export function toSaveRow(campaignId: string, date: string, d: DayDraft): SaveDayRow {
  const row: SaveDayRow = { campaignId, date };
  if (d.spend != null) row.spend = Number(cleanNumber(d.spend));
  for (const f of ['impressions', 'clicks', 'platformLeads'] as const) {
    const raw = d[f];
    if (raw != null) row[f] = cleanNumber(raw) === '' ? null : Number(cleanNumber(raw));
  }
  if (d.note != null) row.note = d.note.trim() === '' ? null : d.note.trim();
  if (d.pin != null) {
    const [kind, id] = d.pin.split(':');
    row.pin = d.pin === '' ? null : { kind: kind as PlaceKind, id };
  }
  return row;
}
