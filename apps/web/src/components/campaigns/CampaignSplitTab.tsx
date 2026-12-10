import { useMemo, useState } from 'react';
import { Autocomplete, AutocompleteItem, Button, Chip, Input, Progress, Radio, RadioGroup, Spinner, addToast } from '@heroui/react';
import { Link } from 'react-router-dom';
import { FiPlus, FiTrash2 } from 'react-icons/fi';
import { useAuthStore } from '../../store/authStore';
import {
  PACE_COLOR, PACE_LABEL, useCampaignPlaces, useCampaignSplits, useDeleteCampaignSplit, useSaveCampaignSplit,
  type CampaignBudgetStatus, type PlaceKind, type SplitMethod, type SplitVersion,
} from '../../hooks/useCampaignDays';
import { centralToday } from '../../utils/centralTime';
import { errMsg, fmt, fmtDate } from '../../utils/fmt';

/**
 * Budget & split tab of the campaign panel (Ads phase 2, PRD R8 + R9).
 *
 * The split says which projects, buildings or units a campaign's spend belongs to. A new
 * split starts on a day; days before it keep the split they had, so changing 60/40 to
 * 50/50 from the 15th leaves the 1st to the 14th at 60/40.
 */

const METHOD_LABEL: Record<SplitMethod, string> = {
  EVEN: 'Evenly',
  PERCENT: 'By percentage',
  FIXED: 'Fixed amount per month',
};

type Line = { key: string; place: string | null; pct: string; fixed: string };

let nextKey = 0;
const newLine = (place: string | null = null, pct = '', fixed = ''): Line => ({ key: `l${nextKey++}`, place, pct, fixed });

/** Each target's share of a day's spend under a version; the rest is unallocated. */
function sharesOf(v: SplitVersion): number[] {
  if (v.method === 'EVEN') return v.targets.map(() => 1 / Math.max(v.targets.length, 1));
  if (v.method === 'PERCENT') return v.targets.map((t) => (t.pct ?? 0) / 100);
  const sum = v.targets.reduce((s, t) => s + (t.fixedMonthly ?? 0), 0);
  return v.targets.map((t) => (sum > 0 ? (t.fixedMonthly ?? 0) / sum : 0));
}

const pctText = (n: number) => `${Number((n * 100).toFixed(1))}%`;

export default function CampaignSplitTab({ campaignId, budget }: { campaignId: string; budget?: CampaignBudgetStatus | null }) {
  const canEdit = useAuthStore((s) => s.hasPermission)('campaign:spend');
  const splitsQ = useCampaignSplits(campaignId);
  const [editing, setEditing] = useState(false);
  const today = centralToday();

  const versions = splitsQ.data?.versions ?? [];
  const current = versions.find((v) => v.effectiveFrom <= today) ?? null;
  const upcoming = versions.filter((v) => v.effectiveFrom > today);

  return (
    <div className="space-y-6">
      <BudgetSummary budget={budget} />

      <section>
        <div className="flex items-center justify-between gap-2 mb-1">
          <h3 className="text-sm font-semibold text-gray-800">Where the spend goes</h3>
          {canEdit && !editing && (
            <Button size="sm" variant="flat" color="primary" onPress={() => setEditing(true)}>
              {versions.length ? 'Change split' : 'Set a split'}
            </Button>
          )}
        </div>
        <p className="text-xs text-gray-500 mb-3">
          Spend is shared across these places each day, so every project, building and unit gets its cost per lead and per deal.
        </p>

        {splitsQ.isLoading ? (
          <div className="py-6 flex justify-center"><Spinner size="sm" /></div>
        ) : splitsQ.isError ? (
          <p className="text-sm text-rose-700">{errMsg(splitsQ.error, 'Could not load the split')}</p>
        ) : editing ? (
          <SplitEditor
            campaignId={campaignId}
            start={versions.length ? today : splitsQ.data?.suggestedStart ?? today}
            from={current ?? versions[versions.length - 1] ?? null}
            onDone={() => setEditing(false)}
          />
        ) : current ? (
          <VersionCard version={current} label="Now" />
        ) : (
          <div className="rounded-lg border border-dashed border-gray-300 px-3 py-3 text-sm text-gray-600">
            {splitsQ.data?.linkedProjects.length
              ? <>No split yet, so spend is shared evenly across {splitsQ.data.linkedProjects.map((p) => p.name).join(', ')}.</>
              : <>No split and no project, so spend counts for the whole portfolio and not for any one place.</>}
          </div>
        )}
        {!editing && upcoming.map((v) => <div key={v.id} className="mt-2"><VersionCard version={v} label="Starts later" /></div>)}
      </section>

      {versions.length > 0 && (
        <History campaignId={campaignId} versions={versions} canEdit={canEdit} />
      )}
    </div>
  );
}

function BudgetSummary({ budget }: { budget?: CampaignBudgetStatus | null }) {
  const m = budget?.monthly;
  const lt = budget?.lifetime;
  return (
    <section>
      <div className="flex items-center justify-between gap-2 mb-2">
        <h3 className="text-sm font-semibold text-gray-800">Budget</h3>
        <Link to="/campaigns/budgets?view=campaigns" className="text-xs text-blue-700 hover:underline">
          {m || lt ? 'Change budgets' : 'Set a budget'}
        </Link>
      </div>
      {!m && !lt ? (
        <p className="text-sm text-gray-500">No monthly budget or lifetime cap yet.</p>
      ) : (
        <div className="grid sm:grid-cols-2 gap-3">
          {m && (
            <div className="rounded-lg bg-gray-50 px-3 py-2.5">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs text-gray-500">This month</span>
                <Chip size="sm" variant="flat" color={PACE_COLOR[m.status]} className="text-[11px]">{PACE_LABEL[m.status]}</Chip>
              </div>
              <p className="text-base font-semibold text-gray-900 tabular-nums mt-1">{fmt(m.spent)} <span className="text-sm font-normal text-gray-500">of {fmt(m.amount)}</span></p>
              <Progress
                aria-label="Share of this month's budget spent"
                size="sm"
                className="mt-2"
                value={Math.min(m.used * 100, 100)}
                color={m.status === 'used' ? 'danger' : m.status === 'over' ? 'warning' : 'primary'}
              />
              <p className="text-xs text-gray-600 mt-1.5">
                {m.pace != null ? `Pace ${Math.round(m.pace * 100)}%` : 'Starts counting tomorrow'}
                {m.dailyNeeded != null ? ` · ${fmt(m.dailyNeeded)} a day left` : ''}
              </p>
            </div>
          )}
          {lt && (
            <div className="rounded-lg bg-gray-50 px-3 py-2.5">
              <span className="text-xs text-gray-500">Lifetime cap</span>
              <p className="text-base font-semibold text-gray-900 tabular-nums mt-1">{fmt(lt.spent)} <span className="text-sm font-normal text-gray-500">of {fmt(lt.amount)}</span></p>
              <Progress
                aria-label="Share of the lifetime cap spent"
                size="sm"
                className="mt-2"
                value={Math.min(lt.used * 100, 100)}
                color={lt.used >= 1 ? 'danger' : lt.used >= 0.8 ? 'warning' : 'primary'}
              />
              <p className="text-xs text-gray-600 mt-1.5">{Math.round(lt.used * 100)}% used</p>
            </div>
          )}
        </div>
      )}
      <p className="text-xs text-gray-500 mt-2">The tracker warns at 80% and 100%. It can't stop Meta or Google spending.</p>
    </section>
  );
}

function VersionCard({ version, label }: { version: SplitVersion; label: string }) {
  const shares = sharesOf(version);
  const unallocated = 1 - shares.reduce((s, x) => s + x, 0);
  return (
    <div className="rounded-lg border border-gray-200">
      <div className="flex items-center justify-between gap-2 px-3 py-2 border-b border-gray-100">
        <span className="text-xs text-gray-600">
          <span className="font-medium text-gray-800">{label}</span> · from {fmtDate(version.effectiveFrom)} · {METHOD_LABEL[version.method].toLowerCase()}
        </span>
      </div>
      <ul className="divide-y divide-gray-100">
        {version.targets.map((t, i) => (
          <li key={t.id} className="flex items-center justify-between gap-3 px-3 py-2 text-sm">
            <span className="text-gray-800 break-words min-w-0">{t.label}</span>
            <span className="tabular-nums text-gray-700 shrink-0">
              {version.method === 'FIXED' && t.fixedMonthly != null ? `${fmt(t.fixedMonthly)}/mo · ` : ''}{pctText(shares[i])}
            </span>
          </li>
        ))}
        {unallocated > 0.0005 && (
          <li className="flex items-center justify-between gap-3 px-3 py-2 text-sm text-gray-600">
            <span>Not allocated (portfolio-wide)</span>
            <span className="tabular-nums">{pctText(unallocated)}</span>
          </li>
        )}
      </ul>
    </div>
  );
}

function History({ campaignId, versions, canEdit }: { campaignId: string; versions: SplitVersion[]; canEdit: boolean }) {
  const remove = useDeleteCampaignSplit();
  const [confirm, setConfirm] = useState<string | null>(null);
  const doRemove = async (v: SplitVersion) => {
    try {
      await remove.mutateAsync({ campaignId, effectiveFrom: v.effectiveFrom });
      addToast({ title: `Split from ${fmtDate(v.effectiveFrom)} removed`, color: 'success' });
      setConfirm(null);
    } catch (err) {
      addToast({ title: errMsg(err, 'Could not remove the split'), color: 'danger' });
    }
  };
  return (
    <section>
      <h3 className="text-sm font-semibold text-gray-800 mb-2">History</h3>
      <ul className="divide-y divide-gray-100 border border-gray-100 rounded-lg">
        {versions.map((v) => {
          const shares = sharesOf(v);
          return (
            <li key={v.id} className="px-3 py-2.5 text-sm">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <p className="text-gray-800">
                    From <span className="font-medium">{fmtDate(v.effectiveFrom)}</span> · {METHOD_LABEL[v.method].toLowerCase()}
                  </p>
                  <p className="text-xs text-gray-600 mt-0.5 break-words">
                    {v.targets.map((t, i) => `${t.label} ${pctText(shares[i])}`).join(' · ') || 'No places'}
                  </p>
                  <p className="text-xs text-gray-500 mt-0.5">{v.createdBy ? `Set by ${v.createdBy}` : ''}</p>
                </div>
                {canEdit && (confirm === v.id ? (
                  <div className="flex gap-1 shrink-0">
                    <Button size="sm" variant="light" onPress={() => setConfirm(null)}>Keep</Button>
                    <Button size="sm" color="danger" variant="flat" isLoading={remove.isPending} onPress={() => doRemove(v)}>Remove</Button>
                  </div>
                ) : (
                  <Button size="sm" variant="light" isIconOnly aria-label={`Remove the split from ${fmtDate(v.effectiveFrom)}`} onPress={() => setConfirm(v.id)}>
                    <FiTrash2 className="text-gray-500" />
                  </Button>
                ))}
              </div>
              {confirm === v.id && (
                <p className="text-xs text-gray-600 mt-1.5">The split before it will apply from {fmtDate(v.effectiveFrom)} instead.</p>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}

function SplitEditor({ campaignId, start, from, onDone }: {
  campaignId: string;
  start: string;
  from: SplitVersion | null;
  onDone: () => void;
}) {
  const placesQ = useCampaignPlaces();
  const save = useSaveCampaignSplit();
  const [effectiveFrom, setEffectiveFrom] = useState(start);
  const [method, setMethod] = useState<SplitMethod>(from?.method ?? 'EVEN');
  const [lines, setLines] = useState<Line[]>(() =>
    from?.targets.length
      ? from.targets.map((t) => newLine(`${t.kind}:${t.placeId}`, t.pct != null ? String(t.pct) : '', t.fixedMonthly != null ? String(t.fixedMonthly) : ''))
      : [newLine()]);

  const options = useMemo(() => {
    const out: { key: string; label: string; kind: PlaceKind }[] = [];
    for (const p of placesQ.data ?? []) {
      out.push({ key: `project:${p.id}`, label: p.name, kind: 'project' });
      for (const b of p.buildings) {
        out.push({ key: `building:${b.id}`, label: `${p.name} · ${b.name}`, kind: 'building' });
        for (const u of b.units) out.push({ key: `unit:${u.id}`, label: `${p.name} · ${b.name} · ${u.label}`, kind: 'unit' });
      }
    }
    return out;
  }, [placesQ.data]);

  const update = (key: string, patch: Partial<Line>) => setLines((ls) => ls.map((l) => (l.key === key ? { ...l, ...patch } : l)));
  const filled = lines.filter((l) => l.place);
  const total = method === 'PERCENT' ? filled.reduce((s, l) => s + (Number(l.pct) || 0), 0) : 0;
  const fixedTotal = method === 'FIXED' ? filled.reduce((s, l) => s + (Number(l.fixed) || 0), 0) : 0;
  const dupes = new Set(filled.map((l) => l.place)).size !== filled.length;

  const problem = !effectiveFrom
    ? 'Pick the day the split starts'
    : filled.length === 0
      ? 'Add at least one place'
      : dupes
        ? 'A place is in the split twice'
        : method === 'PERCENT' && filled.some((l) => !(Number(l.pct) > 0 && Number(l.pct) <= 100))
          ? 'Give every place a share between 0 and 100%'
          : method === 'PERCENT' && total > 100.0001
            ? `Shares add up to ${Number(total.toFixed(2))}%. They can't be more than 100%.`
            : method === 'FIXED' && filled.some((l) => !(Number(l.fixed) > 0))
              ? 'Give every place a monthly amount above $0'
              : null;

  const submit = async () => {
    if (problem) return;
    try {
      const res = await save.mutateAsync({
        campaignId,
        body: {
          effectiveFrom,
          method,
          targets: filled.map((l) => {
            const [kind, id] = (l.place as string).split(':');
            return {
              projectId: kind === 'project' ? id : null,
              buildingId: kind === 'building' ? id : null,
              unitId: kind === 'unit' ? id : null,
              pct: method === 'PERCENT' ? Number(l.pct) : null,
              fixedMonthly: method === 'FIXED' ? Number(l.fixed) : null,
            };
          }),
        },
      });
      addToast({
        title: res.replaced ? 'Split updated' : `Split saved from ${fmtDate(effectiveFrom)}`,
        // The first split keeps how earlier days were shared as its own version.
        description: res.earlierSharingKeptFrom
          ? `Days from ${fmtDate(res.earlierSharingKeptFrom)} keep the sharing they had, listed below as its own version.`
          : undefined,
        color: 'success',
      });
      onDone();
    } catch (err) {
      addToast({ title: errMsg(err, 'Could not save the split'), color: 'danger' });
    }
  };

  return (
    <div className="rounded-lg border border-blue-200 bg-blue-50/40 p-3 space-y-4">
      <div className="grid sm:grid-cols-2 gap-3">
        <Input
          size="sm"
          type="date"
          label="Starts on"
          value={effectiveFrom}
          onValueChange={setEffectiveFrom}
          description="Days before this keep the split they had."
        />
      </div>
      <RadioGroup
        size="sm"
        label="Share it"
        orientation="horizontal"
        value={method}
        onValueChange={(v) => setMethod(v as SplitMethod)}
        classNames={{ label: 'text-xs text-gray-600' }}
      >
        <Radio value="EVEN">Evenly</Radio>
        <Radio value="PERCENT">By percentage</Radio>
        <Radio value="FIXED">Fixed amount per month</Radio>
      </RadioGroup>

      <div className="space-y-2">
        {lines.map((l, i) => (
          // On a phone the place takes the whole row; beside the amount it was cut to
          // "APARNA · I" and B1 couldn't be told from B2 (design check, 9 Dec 2026).
          <div key={l.key} className="flex flex-wrap sm:flex-nowrap items-start gap-2 pb-2 border-b border-gray-100 last:border-0 sm:pb-0 sm:border-0">
            <Autocomplete
              size="sm"
              aria-label={`Place ${i + 1}`}
              placeholder={placesQ.isLoading ? 'Loading places…' : 'Project, building or unit'}
              className="basis-full sm:basis-auto sm:flex-1 min-w-0"
              defaultItems={options}
              selectedKey={l.place}
              onSelectionChange={(k) => update(l.key, { place: k == null ? null : String(k) })}
              listboxProps={{ emptyContent: 'No place matches' }}
            >
              {(o) => (
                <AutocompleteItem key={o.key} textValue={o.label}>
                  <span className={o.kind === 'project' ? 'font-medium' : ''}>{o.label}</span>
                </AutocompleteItem>
              )}
            </Autocomplete>
            {method === 'PERCENT' && (
              <Input
                size="sm"
                aria-label={`Share for place ${i + 1}`}
                inputMode="decimal"
                className="w-24 shrink-0"
                endContent={<span className="text-gray-500 text-sm">%</span>}
                value={l.pct}
                onValueChange={(v) => update(l.key, { pct: v })}
              />
            )}
            {method === 'FIXED' && (
              <Input
                size="sm"
                aria-label={`Monthly amount for place ${i + 1}`}
                inputMode="decimal"
                className="w-32 shrink-0"
                startContent={<span className="text-gray-500 text-sm">$</span>}
                endContent={<span className="text-gray-500 text-xs">/mo</span>}
                value={l.fixed}
                onValueChange={(v) => update(l.key, { fixed: v })}
              />
            )}
            <Button
              size="sm"
              variant="light"
              isIconOnly
              aria-label={`Remove place ${i + 1}`}
              isDisabled={lines.length === 1}
              onPress={() => setLines((ls) => ls.filter((x) => x.key !== l.key))}
            >
              <FiTrash2 aria-hidden className="text-gray-500" />
            </Button>
          </div>
        ))}
        <Button size="sm" variant="light" color="primary" startContent={<FiPlus aria-hidden />} onPress={() => setLines((ls) => [...ls, newLine()])}>
          Add a place
        </Button>
      </div>

      <p className={`text-xs ${problem && filled.length ? 'text-rose-700' : 'text-gray-600'}`} role={problem && filled.length ? 'alert' : undefined}>
        {problem && filled.length
          ? problem
          : method === 'EVEN'
            ? `Each place gets ${filled.length ? pctText(1 / filled.length) : '—'} of each day's spend.`
            : method === 'PERCENT'
              ? total >= 99.9999
                ? 'Shares add up to 100%.'
                : `${Number(total.toFixed(2))}% shared · ${Number((100 - total).toFixed(2))}% stays unallocated (portfolio-wide).`
              : `Each day's spend is shared in proportion to these amounts (${fmt(fixedTotal)} a month in all).`}
      </p>

      <div className="flex justify-end gap-2">
        <Button size="sm" variant="light" onPress={onDone}>Cancel</Button>
        <Button size="sm" color="primary" onPress={submit} isLoading={save.isPending} isDisabled={!!problem}>Save split</Button>
      </div>
    </div>
  );
}
