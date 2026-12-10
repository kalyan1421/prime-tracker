import { useState } from 'react';
import { Button, Select, SelectItem, addToast } from '@heroui/react';
import { FiPlus, FiStar, FiX } from 'react-icons/fi';
import { useBrokers, useCampaigns, useSetLeadTags, useUpdateLead } from '../hooks/useApi';
import { useAuthStore } from '../store/authStore';
import { campaignTags, sourceTags } from '../utils/leadTags';
import { channelLabel } from '../utils/channels';
import { SourceSearch } from './LeadSourcePicker';
import { errMsg } from '../utils/fmt';

/**
 * Where a lead came from: the campaigns and sources it is tagged with, in ONE row, and the
 * broker who brought it.
 *
 * One row since 10 Dec 2026 (client: "why do we need two, campaign and source"). A
 * campaign's channel is the lead's source, so a source chip is only shown when it says
 * something a campaign chip doesn't (a lead that came from Meta ads AND a referral).
 *
 * The starred chip is the MAIN one: the main campaign when the lead has one, else the main
 * source. It is what the lead list and form show, and the campaign a sale or lease is
 * credited to when the lead converts. The others still count the lead as theirs on the
 * Campaigns page.
 *
 * Every change saves straight away: a tag is one click, and a Save button for one click
 * is a step people forget.
 */
export function LeadAttribution({ lead }: { lead: any }) {
  const { hasPermission } = useAuthStore();
  const canEdit = hasPermission('lead:edit');
  const setTags = useSetLeadTags();
  const updateLead = useUpdateLead();
  const { data: campaignsData } = useCampaigns();
  const { data: brokersData } = useBrokers();
  const campaigns: any[] = (campaignsData as any[]) || [];
  const brokers: any[] = (brokersData as any[]) || [];
  const [adding, setAdding] = useState<null | 'source' | 'broker'>(null);

  const cTags = campaignTags(lead);
  const sTags = sourceTags(lead);
  const cIds = cTags.map((t) => t.campaignId!);
  const sIds = sTags.map((t) => t.source!);
  const mainC = cTags.find((t) => t.isPrimary)?.campaignId ?? cIds[0] ?? null;
  const mainS = sTags.find((t) => t.isPrimary)?.source ?? sIds[0];
  const busy = setTags.isPending || updateLead.isPending;

  const save = async (
    next: { campaignIds: string[]; primaryCampaignId: string | null; sources: string[]; primarySource: string },
    done: string,
  ) => {
    try {
      await setTags.mutateAsync({ id: lead.id, data: next });
      addToast({ title: done, color: 'success' });
      setAdding(null);
    } catch (e) {
      addToast({ title: errMsg(e, 'Could not update the tags'), color: 'danger' });
    }
  };
  const base = { campaignIds: cIds, primaryCampaignId: mainC, sources: sIds, primarySource: mainS };

  const campaignOf = (id: string) => cTags.find((t) => t.campaignId === id)?.campaign ?? campaigns.find((c) => c.id === id);
  const campaignName = (id: string) => campaignOf(id)?.name ?? 'Campaign';
  // A source that only repeats a tagged campaign's channel says nothing new.
  const campaignChannels = new Set(cIds.map((id) => campaignOf(id)?.channel).filter(Boolean));
  const extraSources = sTags.filter((t) => !campaignChannels.has(t.source));
  const sourceName = (s: string) => channelLabel(s, s === lead.source ? lead.sourceOther : null, true);

  const setBroker = async (brokerId: string) => {
    try {
      await updateLead.mutateAsync({ id: lead.id, data: { brokerId: brokerId || null } });
      addToast({ title: brokerId ? 'Broker saved' : 'Broker removed', color: 'success' });
      setAdding(null);
    } catch (e) {
      addToast({ title: errMsg(e, 'Could not save the broker'), color: 'danger' });
    }
  };

  return (
    <section className="mb-4 rounded-lg border border-gray-200 p-3" aria-label="Where this lead came from">
      <div className="flex items-baseline justify-between gap-2 mb-2">
        <p className="text-xs font-semibold uppercase tracking-wide text-gray-500">Where it came from</p>
        <p className="text-[11px] text-gray-500">
          <FiStar className="inline w-3 h-3 -mt-0.5 text-amber-500 fill-current" aria-hidden="true" /> = main
        </p>
      </div>

      <Row label="Source">
        {cTags.map((t) => {
          const c = campaignOf(t.campaignId!);
          const name = campaignName(t.campaignId!);
          const isMain = t.campaignId === mainC;
          return (
            <TagChip
              key={`c:${t.campaignId}`}
              label={t.campaign?.deletedAt ? `${name} (archived)` : name}
              hint={c?.channel ? `Campaign · ${channelLabel(c.channel, c.channelOther, true)}` : 'Campaign'}
              isMain={isMain}
              canMakeMain
              canEdit={canEdit && !busy}
              onMakeMain={() => save({ ...base, primaryCampaignId: t.campaignId }, `${name} is now the main source`)}
              onRemove={() => {
                const rest = cIds.filter((id) => id !== t.campaignId);
                save(
                  { ...base, campaignIds: rest, primaryCampaignId: isMain ? (rest[0] ?? null) : mainC },
                  `Removed ${name}`,
                );
              }}
            />
          );
        })}
        {extraSources.map((t) => {
          const name = sourceName(t.source!);
          return (
            <TagChip
              key={`s:${t.source}`}
              label={name}
              hint="Source"
              // With a campaign, the main source is that campaign's channel.
              isMain={!mainC && t.source === mainS}
              canMakeMain={!mainC}
              canEdit={canEdit && !busy}
              onMakeMain={() => save({ ...base, primarySource: t.source! }, `${name} is now the main source`)}
              // A lead always has a source, so the last one can't be removed.
              onRemove={sIds.length > 1 ? () => {
                const rest = sIds.filter((s) => s !== t.source);
                save(
                  { ...base, sources: rest, primarySource: t.source === mainS ? rest[0] : mainS },
                  `Removed ${name}`,
                );
              } : undefined}
            />
          );
        })}
        {canEdit && adding !== 'source' && (
          <AddButton label="Add a campaign or source" onPress={() => setAdding('source')} />
        )}
      </Row>
      {adding === 'source' && (
        <div className="flex items-center gap-1.5 pl-[5rem] pb-1">
          <SourceSearch
            className="flex-1"
            autoFocus
            campaigns={campaigns}
            exclude={[...cIds.map((id) => `c:${id}`), ...sIds.map((s) => `s:${s}`)]}
            isDisabled={busy}
            onPick={(p) => {
              if ('campaignId' in p) {
                save({ ...base, campaignIds: [...cIds, p.campaignId], primaryCampaignId: mainC ?? p.campaignId },
                  `Tagged ${campaigns.find((c) => c.id === p.campaignId)?.name ?? 'campaign'}`);
              } else {
                save({ ...base, sources: [...sIds, p.source] }, `Tagged ${channelLabel(p.source, null, true)}`);
              }
            }}
          />
          <Button size="sm" variant="light" className="min-w-0 px-2" onPress={() => setAdding(null)}>Cancel</Button>
        </div>
      )}

      {(brokers.length > 0 || lead.broker) && (
        <>
          <Row label="Broker">
            {lead.broker
              ? <span className="text-xs text-gray-700">{lead.broker.name}</span>
              : <span className="text-xs text-gray-500">None</span>}
            {canEdit && brokers.length > 0 && adding !== 'broker' && (
              <Button
                size="sm" variant="light" className="h-6 min-w-0 px-1.5 text-[11px]"
                onPress={() => setAdding('broker')} isDisabled={busy}
              >
                {lead.broker ? 'Change' : 'Add'}
              </Button>
            )}
          </Row>
          {adding === 'broker' && (
            <Picker
              label="Broker who brought this lead"
              options={[
                ...(lead.brokerId ? [{ key: '', label: 'No broker' }] : []),
                ...brokers.map((b) => ({ key: b.id, label: `${b.name}${b.company ? ` · ${b.company}` : ''}` })),
              ]}
              onPick={setBroker}
              onCancel={() => setAdding(null)}
              busy={busy}
            />
          )}
        </>
      )}
    </section>
  );
}

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex items-start gap-2 py-1">
      <span className="w-[4.5rem] shrink-0 pt-0.5 text-[11px] text-gray-500">{label}</span>
      <div className="flex-1 min-w-0 flex flex-wrap items-center gap-1">{children}</div>
    </div>
  );
}

function TagChip({
  label, hint, isMain, canMakeMain, canEdit, onMakeMain, onRemove,
}: {
  label: string;
  /** "Campaign · Meta" or "Source": shown on hover and read out. */
  hint: string;
  isMain: boolean;
  canMakeMain: boolean;
  canEdit: boolean;
  onMakeMain: () => void;
  onRemove?: () => void;
}) {
  return (
    <span
      className={`inline-flex items-center rounded-md border text-xs ${
        isMain ? 'bg-amber-50 border-amber-300 text-amber-800' : 'bg-white border-gray-200 text-gray-700'
      }`}
    >
      {isMain || !canEdit || !canMakeMain ? (
        (isMain || canMakeMain) && (
          <span className="pl-1.5" title={isMain ? 'Main source' : undefined}>
            <FiStar
              className={`w-3 h-3 ${isMain ? 'text-amber-500 fill-current' : 'text-gray-300'}`}
              aria-label={isMain ? 'Main source' : undefined}
              aria-hidden={isMain ? undefined : true}
            />
          </span>
        )
      ) : (
        <button
          type="button"
          onClick={onMakeMain}
          className="pl-1.5 pr-0.5 py-0.5 rounded-l-md text-gray-500 hover:text-gray-800"
          aria-label={`Make ${label} the main source`}
          title="Make main source"
        >
          <FiStar className="w-3 h-3" aria-hidden="true" />
        </button>
      )}
      <span className="px-1.5 py-0.5 truncate max-w-[11rem]" title={`${label} (${hint})`}>
        {label}
        <span className="sr-only"> ({hint})</span>
      </span>
      {canEdit && onRemove && (
        <button
          type="button"
          onClick={onRemove}
          className="pr-1 py-0.5 rounded-r-md text-gray-500 hover:text-gray-800"
          aria-label={`Remove ${label}`}
          title="Remove"
        >
          <FiX className="w-3 h-3" aria-hidden="true" />
        </button>
      )}
    </span>
  );
}

function AddButton({ label, onPress }: { label: string; onPress: () => void }) {
  return (
    <Button
      size="sm" variant="light" className="h-6 min-w-0 px-1.5 text-[11px]"
      startContent={<FiPlus className="w-3 h-3" />}
      onPress={onPress}
      aria-label={label}
    >
      Add
    </Button>
  );
}

function Picker({
  label, options, onPick, onCancel, busy,
}: {
  label: string;
  options: { key: string; label: string }[];
  onPick: (key: string) => void;
  onCancel: () => void;
  busy: boolean;
}) {
  return (
    <div className="flex items-center gap-1.5 pl-[5rem] pb-1">
      <Select
        size="sm"
        aria-label={label}
        placeholder={label}
        className="flex-1"
        isDisabled={busy}
        defaultOpen
        onSelectionChange={(keys) => {
          const k = Array.from(keys)[0];
          if (k !== undefined) onPick(String(k));
        }}
      >
        {options.map((o) => <SelectItem key={o.key} textValue={o.label}>{o.label}</SelectItem>)}
      </Select>
      <Button size="sm" variant="light" className="min-w-0 px-2" onPress={onCancel}>Cancel</Button>
    </div>
  );
}
