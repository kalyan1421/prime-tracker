import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { CampaignDaySource, Prisma } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { AuditService } from '../../common/utils/audit.service';
import { centralToday, dayOfDb, dbDate } from './central-time';
import {
  ColumnMapping, ImportPreset, ParsedDayRow, ParseIssue, parseExport,
} from './campaign-import.parse';

/**
 * CSV import of daily campaign numbers (Ads phase 2, PRD R12).
 *
 * The same plan is built for the dry run and the commit, so what the preview shows is what
 * gets written. Rows match a campaign by its External ID first, then by name; a name the
 * tracker doesn't know can be matched by hand. A day already saved (typed in or imported)
 * is updated only where the file differs, so importing the same file twice adds nothing.
 * Undo puts back exactly what one import changed, and leaves alone a day edited since.
 */

export interface ImportOptions {
  preset?: ImportPreset | null;
  mapping?: Partial<ColumnMapping> | null;
  /** File campaign key → tracker campaign id, or 'skip'. */
  campaignMatches?: Record<string, string> | null;
}

const MAX_ROWS = 5000;
const NUM_FIELDS = ['impressions', 'reach', 'clicks', 'platformLeads'] as const;
type NumField = (typeof NUM_FIELDS)[number];

/** What a day holds, in the shape import rows keep for undo. */
interface DayState {
  spend: number;
  impressions: number | null;
  reach: number | null;
  clicks: number | null;
  platformLeads: number | null;
  note: string | null;
  source: string;
  importBatchId: string | null;
  enteredBy: string;
}

type Action = 'create' | 'update' | 'unchanged' | 'skip';

export interface PlannedRow {
  line: number;
  date: string;
  key: string;
  campaignId: string | null;
  action: Action;
  reason?: string;
  spend: number;
  values: Pick<DayState, 'spend' | NumField | 'note'>;
  /** For updates: field → [stored, file]. */
  diffs?: Record<string, [number | string | null, number | string | null]>;
  /** The stored day was typed in, not imported. */
  overManual?: boolean;
}

/** One campaign as it appears in the file. */
export interface FileCampaign {
  key: string;
  name: string;
  externalId: string | null;
  rows: number;
  spend: number;
  match: { id: string; name: string; by: 'id' | 'name' | 'chosen' } | null;
  /** Why it didn't match on its own. */
  problem?: string;
  /** The user chose not to import it. */
  skipped?: boolean;
  /** The import will fill in this campaign's empty External ID. */
  setsExternalId: boolean;
}

const keyOf = (r: Pick<ParsedDayRow, 'campaignId' | 'campaignName'>) => (r.campaignId ? `id:${r.campaignId}` : `name:${normName(r.campaignName)}`);
const normName = (s: string) => s.trim().replace(/\s+/g, ' ').toLowerCase();
const money = (n: number) => Math.round(n * 100) / 100;

function stateOf(d: {
  spend: Prisma.Decimal | number; impressions: number | null; reach: number | null; clicks: number | null;
  platformLeads: number | null; note: string | null; source: string; importBatchId: string | null; enteredBy: string;
}): DayState {
  return {
    spend: Number(d.spend), impressions: d.impressions, reach: d.reach, clicks: d.clicks,
    platformLeads: d.platformLeads, note: d.note, source: d.source, importBatchId: d.importBatchId, enteredBy: d.enteredBy,
  };
}

/** The numbers a day shows (what undo compares to see whether it was edited since). */
function sameNumbers(a: Pick<DayState, 'spend' | NumField | 'note'>, b: Pick<DayState, 'spend' | NumField | 'note'>) {
  return Math.round(a.spend * 100) === Math.round(b.spend * 100)
    && NUM_FIELDS.every((f) => (a[f] ?? null) === (b[f] ?? null))
    && (a.note ?? null) === (b.note ?? null);
}

@Injectable()
export class CampaignImportService {
  constructor(private prisma: PrismaService, private audit: AuditService) {}

  /** The column mapping and hand matches used last time for a file with these columns. */
  private async remembered(signature: string) {
    const last = await this.prisma.campaignImportBatch.findFirst({
      where: { headerSignature: signature },
      orderBy: { createdAt: 'desc' },
      select: { mapping: true, preset: true },
    });
    if (!last) return null;
    const m = (last.mapping ?? {}) as { columns?: Partial<ColumnMapping>; campaigns?: Record<string, string> };
    return { preset: (last.preset as ImportPreset | null) ?? null, columns: m.columns ?? null, campaigns: m.campaigns ?? {} };
  }

  /** Read the file and work out what importing it would do. Writes nothing. */
  async plan(text: string, opts: ImportOptions = {}) {
    if (!text || !text.trim()) throw new BadRequestException('The file is empty');
    // First pass only to learn the columns, so a remembered mapping can be applied.
    const first = parseExport(text, { preset: opts.preset ?? null });
    const memory = await this.remembered(first.signature);
    const useMemory = !opts.mapping && !!memory?.columns;
    const parsed = useMemory
      ? parseExport(text, { preset: opts.preset ?? memory!.preset ?? null, mapping: memory!.columns })
      : opts.mapping || opts.preset ? parseExport(text, { preset: opts.preset ?? null, mapping: opts.mapping ?? null }) : first;
    if (parsed.rows.length > MAX_ROWS) {
      throw new BadRequestException(`The file has ${parsed.rows.length} campaign days; import at most ${MAX_ROWS} at once`);
    }
    const matchesIn = { ...(memory?.campaigns ?? {}), ...(opts.campaignMatches ?? {}) };

    const campaigns = await this.prisma.campaign.findMany({
      where: { deletedAt: null },
      select: { id: true, name: true, externalId: true, channel: true, channelOther: true, status: true },
      orderBy: { name: 'asc' },
    });
    const byId = new Map(campaigns.map((c) => [c.id, c]));
    const byExt = new Map(campaigns.filter((c) => c.externalId).map((c) => [c.externalId!.trim(), c]));
    const byName = new Map<string, typeof campaigns>();
    for (const c of campaigns) {
      const k = normName(c.name);
      byName.set(k, [...(byName.get(k) ?? []), c]);
    }

    // ---- campaigns in the file
    const fileCampaigns = new Map<string, FileCampaign>();
    for (const r of parsed.rows) {
      const key = keyOf(r);
      const fc = fileCampaigns.get(key);
      if (fc) { fc.rows++; fc.spend = money(fc.spend + r.spend); continue; }
      fileCampaigns.set(key, { key, name: r.campaignName || r.campaignId || '', externalId: r.campaignId, rows: 1, spend: r.spend, match: null, setsExternalId: false });
    }
    // External IDs already claimed by a campaign, so a name match can't take one twice.
    const claimed = new Set(byExt.keys());
    for (const fc of fileCampaigns.values()) {
      const chosen = matchesIn[fc.key];
      if (chosen === 'skip') { fc.skipped = true; continue; }
      if (chosen && byId.has(chosen)) {
        const c = byId.get(chosen)!;
        fc.match = { id: c.id, name: c.name, by: 'chosen' };
      } else if (fc.externalId && byExt.has(fc.externalId)) {
        const c = byExt.get(fc.externalId)!;
        fc.match = { id: c.id, name: c.name, by: 'id' };
      } else {
        const same = byName.get(normName(fc.name)) ?? [];
        if (same.length === 1 && (!fc.externalId || !same[0].externalId)) {
          fc.match = { id: same[0].id, name: same[0].name, by: 'name' };
        } else if (same.length > 1) {
          fc.problem = `${same.length} campaigns are called "${same[0].name}"; pick one`;
        } else if (same.length === 1) {
          fc.problem = `"${same[0].name}" has External ID ${same[0].externalId}, the file says ${fc.externalId}`;
        } else {
          fc.problem = 'No campaign with this ID or name';
        }
      }
      if (fc.match && fc.externalId && !byId.get(fc.match.id)!.externalId && !claimed.has(fc.externalId)) {
        fc.setsExternalId = true;
        claimed.add(fc.externalId);
      }
    }

    // ---- days
    const today = centralToday();
    const matchedIds = [...new Set([...fileCampaigns.values()].filter((f) => f.match).map((f) => f.match!.id))];
    const dates = [...new Set(parsed.rows.map((r) => r.date))];
    const existing = matchedIds.length && dates.length
      ? await this.prisma.campaignDay.findMany({ where: { campaignId: { in: matchedIds }, date: { in: dates.map(dbDate) } } })
      : [];
    const stored = new Map(existing.map((d) => [`${d.campaignId}|${dayOfDb(d.date)}`, d]));
    const hasNote = !!parsed.mapping.note;
    const seen = new Set<string>();

    const rows: PlannedRow[] = parsed.rows.map((r) => {
      const fc = fileCampaigns.get(keyOf(r))!;
      const base = { line: r.line, date: r.date, key: fc.key, spend: r.spend };
      if (!fc.match) {
        const reason = fc.skipped ? 'You chose not to import this campaign' : fc.problem ?? 'No campaign';
        return { ...base, campaignId: null, action: 'skip' as const, reason, values: pickValues(r) };
      }
      const campaignId = fc.match.id;
      if (r.date > today) return { ...base, campaignId, action: 'skip' as const, reason: 'Day is in the future', values: pickValues(r) };
      // Two file campaigns matched to the same tracker campaign on one day.
      const dayKey = `${campaignId}|${r.date}`;
      if (seen.has(dayKey)) return { ...base, campaignId, action: 'skip' as const, reason: 'Another row in the file already sets this campaign and day', values: pickValues(r) };
      seen.add(dayKey);

      const prev = stored.get(dayKey);
      // A blank cell keeps what is stored; a missing column too.
      const values = pickValues(r);
      if (!prev) return { ...base, campaignId, action: 'create' as const, values };
      const before = stateOf(prev);
      const next = {
        spend: values.spend,
        impressions: values.impressions ?? before.impressions,
        reach: values.reach ?? before.reach,
        clicks: values.clicks ?? before.clicks,
        platformLeads: values.platformLeads ?? before.platformLeads,
        note: hasNote && values.note ? values.note : before.note,
      };
      if (sameNumbers(before, next)) return { ...base, campaignId, action: 'unchanged' as const, values: next };
      const diffs: PlannedRow['diffs'] = {};
      if (Math.round(before.spend * 100) !== Math.round(next.spend * 100)) diffs.spend = [before.spend, next.spend];
      for (const f of NUM_FIELDS) if ((before[f] ?? null) !== (next[f] ?? null)) diffs[f] = [before[f], next[f]];
      if ((before.note ?? null) !== (next.note ?? null)) diffs.note = [before.note, next.note];
      return { ...base, campaignId, action: 'update' as const, values: next, diffs, overManual: before.source === 'MANUAL' };
    });

    const count = (a: Action) => rows.filter((r) => r.action === a).length;
    const newSpend = money(rows.reduce((s, r) => {
      if (r.action === 'create') return s + r.values.spend;
      if (r.action === 'update' && r.diffs?.spend) return s + (r.diffs.spend[1] as number) - (r.diffs.spend[0] as number);
      return s;
    }, 0));
    const days = dates.sort();
    return {
      preset: parsed.preset,
      headers: parsed.headers,
      headerLine: parsed.headerLine,
      mapping: parsed.mapping,
      signature: parsed.signature,
      rememberedMapping: useMemory,
      issues: parsed.issues as ParseIssue[],
      skippedLines: parsed.skipped,
      firstDay: days[0] ?? null,
      lastDay: days[days.length - 1] ?? null,
      campaigns: [...fileCampaigns.values()],
      rows,
      totals: {
        create: count('create'), update: count('update'), unchanged: count('unchanged'), skip: count('skip'),
        overManual: rows.filter((r) => r.overManual).length,
        fileSpend: money(parsed.rows.reduce((s, r) => s + r.spend, 0)),
        spendChange: newSpend,
      },
      trackerCampaigns: campaigns.map((c) => ({ id: c.id, name: c.name, channel: c.channel, channelOther: c.channelOther, externalId: c.externalId })),
    };
  }

  /** Write the plan. Days nobody changed are not written, so a re-import adds nothing. */
  async commit(fileName: string, text: string, opts: ImportOptions, userId: string) {
    const plan = await this.plan(text, opts);
    if (plan.issues.length && plan.rows.length === 0) throw new BadRequestException(plan.issues[0].message);
    const writes = plan.rows.filter((r) => r.action === 'create' || r.action === 'update');
    const counts = { created: plan.totals.create, updated: plan.totals.update, unchanged: plan.totals.unchanged, skipped: plan.totals.skip };
    if (writes.length === 0) return { batchId: null, ...counts };

    const setIds = plan.campaigns.filter((c) => c.setsExternalId && c.match && c.externalId);
    const matches: Record<string, string> = {};
    for (const c of plan.campaigns) if (c.match?.by === 'chosen') matches[c.key] = c.match.id;
    for (const [k, v] of Object.entries(opts.campaignMatches ?? {})) if (v === 'skip') matches[k] = 'skip';

    const batch = await this.prisma.$transaction(async (tx) => {
      const b = await tx.campaignImportBatch.create({
        data: {
          fileName: fileName.slice(0, 200) || 'import.csv',
          preset: plan.preset,
          headerSignature: plan.signature,
          mapping: { columns: plan.mapping, campaigns: matches } as unknown as Prisma.InputJsonValue,
          rowCount: plan.rows.length,
          ...counts,
          importedBy: userId,
          setExternalIds: setIds.length ? (setIds.map((c) => ({ campaignId: c.match!.id, externalId: c.externalId })) as unknown as Prisma.InputJsonValue) : Prisma.JsonNull,
        },
      });
      // Re-read inside the transaction: a day saved since the preview is compared again.
      const existing = await tx.campaignDay.findMany({
        where: { campaignId: { in: [...new Set(writes.map((w) => w.campaignId!))] }, date: { in: [...new Set(writes.map((w) => w.date))].map(dbDate) } },
      });
      const stored = new Map(existing.map((d) => [`${d.campaignId}|${dayOfDb(d.date)}`, d]));
      const importRows: Prisma.CampaignImportRowCreateManyInput[] = [];
      for (const w of writes) {
        const prev = stored.get(`${w.campaignId}|${w.date}`);
        const data = {
          spend: new Prisma.Decimal(w.values.spend.toFixed(2)),
          impressions: w.values.impressions, reach: w.values.reach, clicks: w.values.clicks,
          platformLeads: w.values.platformLeads, note: w.values.note,
          source: 'CSV' as const, importBatchId: b.id, enteredBy: userId,
        };
        const after = { spend: w.values.spend, impressions: w.values.impressions, reach: w.values.reach, clicks: w.values.clicks, platformLeads: w.values.platformLeads, note: w.values.note };
        if (prev) {
          if (sameNumbers(stateOf(prev), after)) continue;
          await tx.campaignDay.update({ where: { id: prev.id }, data });
          importRows.push({ batchId: b.id, campaignId: w.campaignId!, date: dbDate(w.date), action: 'UPDATED', before: stateOf(prev) as unknown as Prisma.InputJsonValue, after });
        } else {
          await tx.campaignDay.create({ data: { ...data, campaignId: w.campaignId!, date: dbDate(w.date) } });
          importRows.push({ batchId: b.id, campaignId: w.campaignId!, date: dbDate(w.date), action: 'CREATED', after });
        }
      }
      if (importRows.length) await tx.campaignImportRow.createMany({ data: importRows });
      const created = importRows.filter((r) => r.action === 'CREATED').length;
      const updated = importRows.length - created;
      await tx.campaignImportBatch.update({ where: { id: b.id }, data: { created, updated, unchanged: counts.unchanged + (writes.length - importRows.length) } });
      for (const c of setIds) {
        // Only when still empty: someone may have set it since the preview.
        await tx.campaign.updateMany({ where: { id: c.match!.id, externalId: null }, data: { externalId: c.externalId } });
      }
      await this.audit.log({
        userId, action: 'CREATE', entity: 'CampaignImportBatch', entityId: b.id,
        newValues: { fileName: b.fileName, created, updated, unchanged: counts.unchanged, skipped: counts.skipped, firstDay: plan.firstDay, lastDay: plan.lastDay },
      }, tx);
      return { ...b, created, updated };
    }, { timeout: 60_000, maxWait: 10_000 });

    return { batchId: batch.id, created: batch.created, updated: batch.updated, unchanged: counts.unchanged, skipped: counts.skipped };
  }

  /** Recent imports, newest first. */
  async batches(limit = 20) {
    const rows = await this.prisma.campaignImportBatch.findMany({
      orderBy: { createdAt: 'desc' },
      take: Math.min(Math.max(limit, 1), 100),
      select: {
        id: true, fileName: true, preset: true, rowCount: true, created: true, updated: true, unchanged: true, skipped: true,
        importedBy: true, createdAt: true, undoneAt: true, undoneBy: true,
      },
    });
    const userIds = [...new Set(rows.flatMap((r) => [r.importedBy, r.undoneBy]).filter((x): x is string => !!x))];
    const users = userIds.length
      ? await this.prisma.user.findMany({ where: { id: { in: userIds } }, select: { id: true, name: true } })
      : [];
    const nameOf = new Map(users.map((u) => [u.id, u.name]));
    const spans = rows.length
      ? await this.prisma.campaignImportRow.groupBy({
        by: ['batchId'], where: { batchId: { in: rows.map((r) => r.id) } }, _min: { date: true }, _max: { date: true },
      })
      : [];
    const spanOf = new Map(spans.map((s) => [s.batchId, s]));
    return rows.map((r) => ({
      ...r,
      importedByName: nameOf.get(r.importedBy) ?? null,
      undoneByName: r.undoneBy ? nameOf.get(r.undoneBy) ?? null : null,
      firstDay: spanOf.get(r.id)?._min.date ? dayOfDb(spanOf.get(r.id)!._min.date!) : null,
      lastDay: spanOf.get(r.id)?._max.date ? dayOfDb(spanOf.get(r.id)!._max.date!) : null,
    }));
  }

  /**
   * Undo one import: days it added are removed and days it changed get their old numbers
   * back — unless someone changed that day after the import, which is then left alone.
   */
  async undo(batchId: string, userId: string) {
    const batch = await this.prisma.campaignImportBatch.findUnique({ where: { id: batchId }, include: { rows: true } });
    if (!batch) throw new NotFoundException('Import not found');
    if (batch.undoneAt) throw new BadRequestException('This import was already undone');

    return this.prisma.$transaction(async (tx) => {
      // Claim it first, so two clicks can't both undo.
      const claimed = await tx.campaignImportBatch.updateMany({ where: { id: batchId, undoneAt: null }, data: { undoneAt: new Date(), undoneBy: userId } });
      if (claimed.count === 0) throw new BadRequestException('This import was already undone');
      const current = await tx.campaignDay.findMany({
        where: { OR: batch.rows.map((r) => ({ campaignId: r.campaignId, date: r.date })) },
      });
      const now = new Map(current.map((d) => [`${d.campaignId}|${dayOfDb(d.date)}`, d]));
      let removed = 0, restored = 0, kept = 0;
      for (const r of batch.rows) {
        const day = now.get(`${r.campaignId}|${dayOfDb(r.date)}`);
        const after = r.after as unknown as Pick<DayState, 'spend' | NumField | 'note'> | null;
        if (!day || !after || !sameNumbers(stateOf(day), after)) { kept++; continue; }
        if (r.action === 'CREATED') {
          await tx.campaignDay.delete({ where: { id: day.id } });
          removed++;
        } else {
          const b = r.before as unknown as DayState;
          await tx.campaignDay.update({
            where: { id: day.id },
            data: {
              spend: new Prisma.Decimal(Number(b.spend).toFixed(2)), impressions: b.impressions, reach: b.reach, clicks: b.clicks,
              platformLeads: b.platformLeads, note: b.note,
              source: b.source as CampaignDaySource,
              importBatchId: b.importBatchId, enteredBy: b.enteredBy,
            },
          });
          restored++;
        }
      }
      for (const s of ((batch.setExternalIds ?? []) as unknown as { campaignId: string; externalId: string }[])) {
        await tx.campaign.updateMany({ where: { id: s.campaignId, externalId: s.externalId }, data: { externalId: null } });
      }
      await this.audit.log({
        userId, action: 'DELETE', entity: 'CampaignImportBatch', entityId: batchId,
        oldValues: { fileName: batch.fileName, created: batch.created, updated: batch.updated },
        newValues: { removed, restored, keptBecauseChangedSince: kept },
      }, tx);
      return { removed, restored, kept };
    }, { timeout: 60_000, maxWait: 10_000 });
  }
}

function pickValues(r: ParsedDayRow): Pick<DayState, 'spend' | NumField | 'note'> {
  return { spend: r.spend, impressions: r.impressions, reach: r.reach, clicks: r.clicks, platformLeads: r.platformLeads, note: r.note };
}
