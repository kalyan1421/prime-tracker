import { detectPreset, headerSignature, parseCsv, parseDay, parseExport, parseNumber } from './campaign-import.parse';

describe('campaign CSV import — reading files (R12)', () => {
  it('reads quoted fields, escaped quotes, CRLF and a BOM', () => {
    expect(parseCsv('﻿a,"b, c","say ""hi"""\r\n1,2,3\r\n')).toEqual([['a', 'b, c', 'say "hi"'], ['1', '2', '3']]);
    expect(parseCsv('a\tb\n1\t2')).toEqual([['a', 'b'], ['1', '2']]);
  });

  it('reads the days both ad platforms write', () => {
    expect(parseDay('2026-12-01')).toBe('2026-12-01');
    expect(parseDay('2026/12/1')).toBe('2026-12-01');
    expect(parseDay('12/1/2026')).toBe('2026-12-01');
    expect(parseDay('12/01/26')).toBe('2026-12-01');
    expect(parseDay('Dec 1, 2026')).toBe('2026-12-01');
    expect(parseDay('Tue, Dec 1, 2026')).toBe('2026-12-01');
    expect(parseDay('1 December 2026')).toBe('2026-12-01');
    expect(parseDay('2026-02-30')).toBeNull();
    expect(parseDay('soon')).toBeNull();
  });

  it('reads money and counts, and treats -- as no value', () => {
    expect(parseNumber('$1,234.56')).toBe(1234.56);
    expect(parseNumber('1 234')).toBe(1234);
    expect(parseNumber('USD 12.5')).toBe(12.5);
    expect(parseNumber('--')).toBeNull();
    expect(parseNumber('')).toBeNull();
    expect(Number.isNaN(parseNumber('lots'))).toBe(true);
  });

  it('reads a Meta Ads Manager export by day and adds up ad-set rows for the same day', () => {
    const csv = [
      'Reporting starts,Reporting ends,Campaign name,Campaign ID,Day,Amount spent (USD),Impressions,Reach,Link clicks,Leads',
      '2026-12-01,2026-12-02,Lewisville Retail,120211,2026-12-01,40.10,1000,800,20,1',
      '2026-12-01,2026-12-02,Lewisville Retail,120211,2026-12-01,10.00,500,450,5,',
      '2026-12-01,2026-12-02,Lewisville Retail,120211,2026-12-02,55.55,1200,900,31,2',
      ',,Total,,,105.65,2700,,56,3',
    ].join('\n');
    const r = parseExport(csv);
    expect(r.preset).toBe('meta');
    expect(r.mapping.date).toBe('Day');
    expect(r.mapping.spend).toBe('Amount spent (USD)');
    expect(r.issues).toEqual([]);
    expect(r.skipped).toBe(1);
    expect(r.rows).toEqual([
      expect.objectContaining({ date: '2026-12-01', campaignName: 'Lewisville Retail', campaignId: '120211', spend: 50.1, impressions: 1500, reach: null, clicks: 25, platformLeads: 1, merged: 2 }),
      expect.objectContaining({ date: '2026-12-02', spend: 55.55, impressions: 1200, reach: 900, clicks: 31, platformLeads: 2, merged: 1 }),
    ]);
  });

  it('reads a Google Ads campaign report with its title lines and total rows', () => {
    const csv = [
      'Campaign report',
      '"December 1, 2026 - December 2, 2026"',
      'Day,Campaign,Campaign ID,Currency code,Cost,Impr.,Clicks,Conversions',
      '"Dec 1, 2026",Search - Prime Lewisville,987,USD,"1,020.00","12,400",310,4.00',
      '"Dec 2, 2026",Search - Prime Lewisville,987,USD,--,0,0,0.00',
      'Total: Account,,,USD,"1,020.00","12,400",310,4.00',
    ].join('\n');
    const r = parseExport(csv);
    expect(r.preset).toBe('google');
    expect(r.headerLine).toBe(3);
    expect(r.rows).toHaveLength(1);
    expect(r.rows[0]).toMatchObject({ date: '2026-12-01', campaignId: '987', spend: 1020, impressions: 12400, clicks: 310, platformLeads: 4 });
    expect(r.issues).toEqual([{ line: 5, message: 'Spend "--" isn\'t an amount' }]);
  });

  it('reads the template and uses a chosen mapping for other files', () => {
    const t = parseExport('date,campaign,spend,note\n2026-12-03,Signage,0,nothing ran\n');
    expect(t.preset).toBe('template');
    expect(t.rows[0]).toMatchObject({ date: '2026-12-03', campaignName: 'Signage', spend: 0, note: 'nothing ran' });

    const csv = 'When,Name,Paid\n12/04/2026,Signage,15\n';
    expect(detectPreset(['When', 'Name', 'Paid'])).toBe('custom');
    const unmapped = parseExport(csv);
    expect(unmapped.issues.map((i) => i.message)).toContain('Pick the column with the day');
    const mapped = parseExport(csv, { mapping: { date: 'When', campaignName: 'Name', spend: 'Paid' } });
    expect(mapped.issues).toEqual([]);
    expect(mapped.rows[0]).toMatchObject({ date: '2026-12-04', campaignName: 'Signage', spend: 15 });
  });

  it('gives the same signature to the same columns in any order', () => {
    expect(headerSignature(['Day', 'Campaign', 'Cost'])).toBe(headerSignature(['cost', ' campaign', 'DAY']));
  });

  it('refuses a Meta row that covers a range instead of one day (Ads review)', () => {
    const csv = [
      'Reporting starts,Reporting ends,Campaign name,Amount spent (USD)',
      '2026-11-01,2026-11-30,POW Lewisville,"$3,120.44"',
      '2026-12-01,2026-12-01,POW Lewisville,40.00',
    ].join('\n');
    const r = parseExport(csv, { preset: 'meta' });
    expect(r.rows.map((x) => [x.date, x.spend])).toEqual([['2026-12-01', 40]]);
    expect(r.issues).toEqual([{ line: 2, message: expect.stringContaining('covers 2026-11-01 to 2026-11-30, not one day') }]);
  });

  it('leaves the Reporting columns alone when the file has a Day column', () => {
    const csv = [
      'Reporting starts,Reporting ends,Day,Campaign name,Amount spent (USD)',
      '2026-12-01,2026-12-07,2026-12-03,POW Lewisville,40.00',
    ].join('\n');
    const r = parseExport(csv, { preset: 'meta' });
    expect(r.rows.map((x) => x.date)).toEqual(['2026-12-03']);
    expect(r.issues).toEqual([]);
  });

  it('skips total rows but keeps a campaign whose name starts with "Total"', () => {
    const csv = [
      'Day,Campaign,Cost',
      '2026-12-01,Total Home Makeover,50',
      'Total: Account,,50',
      'Total,,50',
    ].join('\n');
    const r = parseExport(csv, { preset: 'google' });
    expect(r.rows.map((x) => x.campaignName)).toEqual(['Total Home Makeover']);
    expect(r.skipped).toBe(2);
  });
});
