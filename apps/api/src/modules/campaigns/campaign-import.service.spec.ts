import { CampaignImportService } from './campaign-import.service';
import * as central from './central-time';

/**
 * Ads phase 2 (PRD R12): dry run, commit, re-import adds nothing, undo removes exactly one
 * batch. Runs against a small in-memory stand-in for the tables involved, so the whole
 * round trip is exercised rather than single calls.
 */

type Day = {
  id: string; campaignId: string; date: Date; spend: number; impressions: number | null; reach: number | null;
  clicks: number | null; platformLeads: number | null; note: string | null; source: string; importBatchId: string | null; enteredBy: string;
};

function fakeDb() {
  let n = 0;
  const id = (p: string) => `${p}${++n}`;
  const campaigns = [
    { id: 'c-meta', name: 'Lewisville Retail', externalId: null as string | null, channel: 'META', status: 'ACTIVE', deletedAt: null },
    { id: 'c-google', name: 'Search - Prime Lewisville', externalId: '987', channel: 'GOOGLE_ADS', status: 'ACTIVE', deletedAt: null },
  ];
  const days: Day[] = [];
  const batches: any[] = [];
  const importRows: any[] = [];
  const sameDate = (a: Date, b: Date) => a.getTime() === b.getTime();
  const matchDay = (w: any) => (d: Day) => {
    if (w.OR) return w.OR.some((o: any) => o.campaignId === d.campaignId && sameDate(o.date, d.date));
    return w.campaignId.in.includes(d.campaignId) && w.date.in.some((x: Date) => sameDate(x, d.date));
  };
  const db: any = {
    campaigns, days, batches, importRows,
    campaign: {
      findMany: jest.fn(async () => campaigns.filter((c) => !c.deletedAt)),
      updateMany: jest.fn(async ({ where, data }: any) => {
        const hit = campaigns.filter((c) => c.id === where.id && c.externalId === where.externalId);
        hit.forEach((c) => Object.assign(c, data));
        return { count: hit.length };
      }),
    },
    campaignDay: {
      findMany: jest.fn(async ({ where }: any) => days.filter(matchDay(where)).map((d) => ({ ...d }))),
      create: jest.fn(async ({ data }: any) => { const d = { id: id('d'), ...data, spend: Number(data.spend) }; days.push(d); return d; }),
      update: jest.fn(async ({ where, data }: any) => { const d = days.find((x) => x.id === where.id)!; Object.assign(d, data, { spend: Number(data.spend) }); return d; }),
      delete: jest.fn(async ({ where }: any) => { days.splice(days.findIndex((x) => x.id === where.id), 1); }),
    },
    campaignImportBatch: {
      findFirst: jest.fn(async ({ where }: any) => [...batches].reverse().find((b) => b.headerSignature === where.headerSignature) ?? null),
      create: jest.fn(async ({ data }: any) => { const b = { id: id('b'), createdAt: new Date(), undoneAt: null, ...data }; batches.push(b); return b; }),
      update: jest.fn(async ({ where, data }: any) => Object.assign(batches.find((b) => b.id === where.id), data)),
      updateMany: jest.fn(async ({ where, data }: any) => {
        const b = batches.find((x) => x.id === where.id && x.undoneAt === null);
        if (b) Object.assign(b, data);
        return { count: b ? 1 : 0 };
      }),
      findUnique: jest.fn(async ({ where }: any) => {
        const b = batches.find((x) => x.id === where.id);
        return b ? { ...b, rows: importRows.filter((r) => r.batchId === b.id) } : null;
      }),
    },
    campaignImportRow: { createMany: jest.fn(async ({ data }: any) => { importRows.push(...data); return { count: data.length }; }) },
    $transaction: jest.fn((fn: any) => fn(db)),
  };
  return db;
}

const META = [
  'Campaign name,Campaign ID,Day,Amount spent (USD),Impressions,Reach,Link clicks,Leads',
  'Lewisville Retail,120211,2026-12-01,40.10,1000,800,20,1',
  'Lewisville Retail,120211,2026-12-02,55.55,1200,900,31,2',
  'Unknown Campaign,555,2026-12-02,9.00,10,10,1,0',
  'Lewisville Retail,120211,2026-12-20,5.00,1,1,1,0',
].join('\n');

describe('CampaignImportService', () => {
  let db: ReturnType<typeof fakeDb>;
  let audit: { log: jest.Mock };
  let service: CampaignImportService;

  beforeEach(() => {
    jest.spyOn(central, 'centralToday').mockReturnValue('2026-12-09');
    db = fakeDb();
    audit = { log: jest.fn() };
    service = new CampaignImportService(db, audit as any);
  });
  afterEach(() => jest.restoreAllMocks());

  it('dry run: matches by name when the campaign has no ID yet, flags unknown campaigns and future days, writes nothing', async () => {
    const plan = await service.plan(META);
    expect(plan.preset).toBe('meta');
    const meta = plan.campaigns.find((c) => c.name === 'Lewisville Retail')!;
    expect(meta.match).toEqual({ id: 'c-meta', name: 'Lewisville Retail', by: 'name' });
    expect(meta.setsExternalId).toBe(true);
    expect(plan.campaigns.find((c) => c.name === 'Unknown Campaign')!.problem).toBe('No campaign with this ID or name');
    expect(plan.totals).toMatchObject({ create: 2, update: 0, unchanged: 0, skip: 2, fileSpend: 109.65, spendChange: 95.65 });
    expect(plan.rows.find((r) => r.date === '2026-12-20')!.reason).toBe('Day is in the future');
    expect(db.days).toHaveLength(0);
    expect(db.batches).toHaveLength(0);
  });

  it('shows where the file differs from a day typed in by hand, and leaves blank cells alone', async () => {
    db.days.push({ id: 'd-manual', campaignId: 'c-meta', date: central.dbDate('2026-12-01'), spend: 40, impressions: 1000, reach: 800, clicks: 20, platformLeads: 1, note: 'typed', source: 'MANUAL', importBatchId: null, enteredBy: 'agency' });
    const plan = await service.plan(META);
    const row = plan.rows.find((r) => r.date === '2026-12-01')!;
    expect(row.action).toBe('update');
    expect(row.overManual).toBe(true);
    expect(row.diffs).toEqual({ spend: [40, 40.1] });
    expect(row.values.note).toBe('typed');
    expect(plan.totals.overManual).toBe(1);
  });

  it('commit writes one batch, fills in the External ID, and a re-import adds nothing', async () => {
    const first = await service.commit('meta.csv', META, {}, 'u1');
    expect(first).toMatchObject({ created: 2, updated: 0, skipped: 2 });
    expect(first.batchId).toBeTruthy();
    expect(db.days.map((d: Day) => [d.campaignId, d.spend, d.source, d.importBatchId])).toEqual([
      ['c-meta', 40.1, 'CSV', first.batchId], ['c-meta', 55.55, 'CSV', first.batchId],
    ]);
    expect(db.campaigns[0].externalId).toBe('120211');
    expect(audit.log).toHaveBeenCalledWith(expect.objectContaining({ entity: 'CampaignImportBatch', action: 'CREATE' }), db);

    const again = await service.commit('meta.csv', META, {}, 'u1');
    expect(again).toEqual({ batchId: null, created: 0, updated: 0, unchanged: 2, skipped: 2 });
    expect(db.days).toHaveLength(2);
    expect(db.batches).toHaveLength(1);
  });

  it('imports a day once when two file campaigns are matched to the same tracker campaign, and says why the other was skipped', async () => {
    const csv = [
      'Campaign name,Day,Amount spent (USD)',
      'Lewisville Retail,2026-12-01,40.00',
      'Lewisville Retargeting,2026-12-01,12.00',
    ].join('\n');
    const plan = await service.plan(csv, { campaignMatches: { 'name:lewisville retargeting': 'c-meta' } });
    expect(plan.totals).toMatchObject({ create: 1, skip: 1 });
    expect(plan.rows.find((r) => r.action === 'skip')!.reason).toBe('Another row in the file already sets this campaign and day');
  });

  it('refuses a file with more than 5,000 campaign days', async () => {
    const lines = ['Campaign name,Day,Amount spent (USD)'];
    for (let i = 0; i < 5001; i++) lines.push(`Campaign ${i},2026-12-01,1`);
    await expect(service.plan(lines.join('\n'))).rejects.toThrow('import at most 5000 at once');
  });

  it('remembers a hand match and the column mapping for the next file with the same columns', async () => {
    const csv = 'When,Name,Paid\n12/03/2026,Signs on 121,15\n';
    const first = await service.commit('signs.csv', csv, { mapping: { date: 'When', campaignName: 'Name', spend: 'Paid' }, campaignMatches: { 'name:signs on 121': 'c-meta' } }, 'u1');
    expect(first.created).toBe(1);
    const next = await service.plan('When,Name,Paid\n12/04/2026,Signs on 121,20\n');
    expect(next.rememberedMapping).toBe(true);
    expect(next.campaigns[0].match).toEqual({ id: 'c-meta', name: 'Lewisville Retail', by: 'chosen' });
    expect(next.totals.create).toBe(1);
  });

  it('undo removes days the import added, restores days it changed, and keeps days edited since', async () => {
    db.days.push({ id: 'd-manual', campaignId: 'c-meta', date: central.dbDate('2026-12-01'), spend: 40, impressions: 1000, reach: 800, clicks: 20, platformLeads: 1, note: null, source: 'MANUAL', importBatchId: null, enteredBy: 'agency' });
    db.days.push({ id: 'd-google', campaignId: 'c-google', date: central.dbDate('2026-12-02'), spend: 1, impressions: null, reach: null, clicks: null, platformLeads: null, note: null, source: 'MANUAL', importBatchId: null, enteredBy: 'agency' });
    const csv = [
      'Day,Campaign,Campaign ID,Cost,Impr.,Clicks,Conversions',
      '"Dec 2, 2026",Search - Prime Lewisville,987,12.00,100,5,1',
    ].join('\n');
    const google = await service.commit('google.csv', csv, {}, 'u1');
    const meta = await service.commit('meta.csv', META, {}, 'u1');
    expect(google.updated).toBe(1);
    expect(meta).toMatchObject({ created: 1, updated: 1 });

    // Someone corrects 2 Dec by hand after the Meta import.
    db.days.find((d: Day) => d.campaignId === 'c-meta' && d.spend === 55.55)!.spend = 60;

    const undone = await service.undo(meta.batchId!, 'u2');
    expect(undone).toEqual({ removed: 0, restored: 1, kept: 1 });
    const d1 = db.days.find((d: Day) => d.id === 'd-manual')!;
    expect(d1).toMatchObject({ spend: 40, source: 'MANUAL', importBatchId: null, enteredBy: 'agency' });
    expect(db.days.find((d: Day) => d.campaignId === 'c-meta' && d.spend === 60)).toBeTruthy();
    expect(db.campaigns[0].externalId).toBeNull();
    // The Google import is untouched.
    expect(db.days.find((d: Day) => d.id === 'd-google')!.spend).toBe(12);

    await expect(service.undo(meta.batchId!, 'u2')).rejects.toThrow('already undone');
  });
});
