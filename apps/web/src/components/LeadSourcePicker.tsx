import { useEffect, useMemo, useState, type FocusEvent, type ReactNode } from 'react';
import { Autocomplete, AutocompleteItem, AutocompleteSection, Input } from '@heroui/react';
import { useCampaigns } from '../hooks/useApi';
import { CHANNELS, OTHER_NAME_MAX, channelLabel } from '../utils/channels';

/**
 * One "Source" question for a lead, in place of a Campaign field and a Source field
 * (client, 10 Dec 2026: "why do we need two, campaign and source, in all places").
 *
 * The list holds the campaigns running now and, below them, every channel. Picking a
 * campaign sets the source too (the campaign's channel; the API does the same), so it is
 * answered once. Picking a channel records where the lead came from with no campaign.
 * Picking Other asks for its name.
 *
 * The data underneath is unchanged — lead.campaignId and lead.source — so cost per lead
 * and the source reports keep working.
 */

export interface SourceValue {
  campaignId: string;
  source: string;
  sourceOther: string;
}

export interface CampaignOption {
  id: string;
  name: string;
  channel: string;
  channelOther?: string | null;
  status?: string;
  projects?: unknown[] | null;
}

const ATTRIBUTABLE = ['PLANNED', 'ACTIVE'];

/**
 * Campaigns a new lead can come from: those linked to the project plus portfolio-wide
 * ones, PLANNED or ACTIVE (a campaign starts PLANNED; paused and finished ones are left
 * out). Without a project, the portfolio-wide ones only.
 */
export function useAttributableCampaigns(projectId?: string | null): CampaignOption[] {
  const { data: all } = useCampaigns();
  const { data: forProject } = useCampaigns(projectId ? { projectId } : undefined);
  return useMemo(() => {
    const out: CampaignOption[] = [];
    const seen = new Set<string>();
    if (projectId) {
      for (const c of ((forProject as CampaignOption[]) || [])) {
        if (ATTRIBUTABLE.includes(String(c.status)) && !seen.has(c.id)) { out.push(c); seen.add(c.id); }
      }
    }
    for (const c of ((all as CampaignOption[]) || [])) {
      if (ATTRIBUTABLE.includes(String(c.status)) && (!c.projects || c.projects.length === 0) && !seen.has(c.id)) {
        out.push(c); seen.add(c.id);
      }
    }
    return out;
  }, [all, forProject, projectId]);
}

/** The key the picker uses for a value. */
export function sourceKey(v: Pick<SourceValue, 'campaignId' | 'source'>): string | null {
  if (v.campaignId) return `c:${v.campaignId}`;
  if (v.source) return `s:${v.source === 'EMAIL_CAMPAIGN' ? 'EMAIL' : v.source}`;
  return null;
}

type Option = { key: string; label: string; sub: string | null };

export function LeadSourcePicker({
  campaigns, value, onChange, current, label = 'Source', description, className, isRequired = true, size = 'sm',
}: {
  campaigns: CampaignOption[];
  value: SourceValue;
  onChange: (v: SourceValue) => void;
  /** The lead's campaign now, listed even if it is paused or finished. */
  current?: CampaignOption | null;
  label?: string;
  description?: ReactNode;
  className?: string;
  isRequired?: boolean;
  size?: 'sm' | 'md' | 'lg';
}) {
  const campaignList = useMemo(() => {
    if (current && !campaigns.some((c) => c.id === current.id)) return [current, ...campaigns];
    return campaigns;
  }, [campaigns, current]);

  const sections = useMemo(() => {
    const out: { key: string; title: string; items: Option[] }[] = [];
    if (campaignList.length) {
      out.push({
        key: 'campaigns', title: 'Campaigns',
        items: campaignList.map((c) => ({
          key: `c:${c.id}`, label: c.name, sub: `Campaign · ${channelLabel(c.channel, c.channelOther, true)}`,
        })),
      });
    }
    out.push({
      key: 'channels', title: campaignList.length ? 'No campaign' : 'Where it came from',
      items: CHANNELS.map((ch) => ({
        key: `s:${ch}`,
        label: channelLabel(ch),
        sub: ch === 'OTHER' ? 'Type its name next' : null,
      })),
    });
    return out;
  }, [campaignList]);

  const all = useMemo(() => sections.flatMap((s) => s.items), [sections]);
  const key = sourceKey(value);
  const selectedLabel = all.find((o) => o.key === key)?.label ?? '';
  const [input, setInput] = useState(selectedLabel);
  useEffect(() => { setInput(selectedLabel); }, [selectedLabel]);

  const q = input.trim().toLowerCase();
  const typing = q !== '' && q !== selectedLabel.toLowerCase();
  const shown = typing
    ? sections
      .map((s) => ({ ...s, items: s.items.filter((o) => `${o.label} ${o.sub ?? ''}`.toLowerCase().includes(q)) }))
      .filter((s) => s.items.length > 0)
    : sections;

  const pick = (k: string | null) => {
    if (!k) return;
    if (k.startsWith('c:')) {
      const c = campaignList.find((x) => x.id === k.slice(2));
      onChange({ campaignId: k.slice(2), source: c?.channel ?? value.source, sourceOther: '' });
    } else {
      const source = k.slice(2);
      onChange({ campaignId: '', source, sourceOther: source === 'OTHER' ? value.sourceOther : '' });
    }
  };

  const needsName = !value.campaignId && value.source === 'OTHER';

  return (
    <div className={`flex flex-col gap-2 ${className ?? ''}`}>
      <Autocomplete
        size={size}
        label={label}
        placeholder="Search campaigns and sources"
        isRequired={isRequired}
        description={description ?? (campaignList.length
          ? 'Pick the campaign it came from, or where else if there was no campaign.'
          : undefined)}
        items={shown}
        inputValue={input}
        onInputChange={setInput}
        selectedKey={key}
        onSelectionChange={(k) => pick(k == null ? null : String(k))}
        // Focus selects the shown name, so typing starts a new search instead of adding to it.
        inputProps={{ onFocus: (e: FocusEvent<HTMLInputElement>) => e.target.select() }}
        listboxProps={{ emptyContent: 'Nothing matches' }}
      >
        {(section) => (
          <AutocompleteSection key={section.key} title={section.title} items={section.items} showDivider={section.key === 'campaigns'}>
            {(o: Option) => (
              <AutocompleteItem key={o.key} textValue={o.label}>
                <span>{o.label}</span>
                {o.sub && <span className="block text-[11px] text-gray-500">{o.sub}</span>}
              </AutocompleteItem>
            )}
          </AutocompleteSection>
        )}
      </Autocomplete>
      {needsName && (
        <Input
          size={size}
          label="Source name"
          placeholder="e.g. Radio, billboard on I-35"
          isRequired
          maxLength={OTHER_NAME_MAX}
          value={value.sourceOther}
          onChange={(e) => onChange({ ...value, sourceOther: e.target.value })}
        />
      )}
    </div>
  );
}

/** What the API needs from a picked value: source always, the typed name only for Other. */
export function sourcePayload(v: SourceValue, isEdit: boolean) {
  return {
    campaignId: v.campaignId || (isEdit ? null : undefined),
    source: v.source || undefined,
    sourceOther: !v.campaignId && v.source === 'OTHER' ? v.sourceOther.trim() : (isEdit ? null : undefined),
  };
}

/** Null when the value can be saved, else what to tell the user. */
export function sourceProblem(v: SourceValue): string | null {
  if (!v.campaignId && !v.source) return 'Pick where the lead came from';
  if (!v.campaignId && v.source === 'OTHER' && !v.sourceOther.trim()) return 'Type the source’s name';
  return null;
}

/**
 * Search box to ADD a campaign or a source as a tag (the lead's Source panel, tagging many
 * leads at once). Clears after each pick. Other is left out: a tag has nowhere to keep the
 * typed name, so a named Other is set as the main source in the lead form instead.
 */
export function SourceSearch({
  campaigns, exclude = [], onPick, label = 'Add a campaign or source', isDisabled, autoFocus, className,
}: {
  campaigns: CampaignOption[];
  /** Keys already picked: `c:<campaign id>` or `s:<source>`. */
  exclude?: string[];
  onPick: (pick: { campaignId: string } | { source: string }) => void;
  label?: string;
  isDisabled?: boolean;
  autoFocus?: boolean;
  className?: string;
}) {
  const [input, setInput] = useState('');
  const q = input.trim().toLowerCase();
  const sections = useMemo(() => {
    const skip = new Set(exclude);
    const out: { key: string; title: string; items: Option[] }[] = [];
    const cs = campaigns
      .filter((c) => !skip.has(`c:${c.id}`))
      .sort((a, b) => String(a.name).localeCompare(String(b.name)))
      .map((c) => ({ key: `c:${c.id}`, label: c.name, sub: `Campaign · ${channelLabel(c.channel, c.channelOther, true)}${c.status && c.status !== 'ACTIVE' ? ` · ${c.status.toLowerCase()}` : ''}` }));
    if (cs.length) out.push({ key: 'campaigns', title: 'Campaigns', items: cs });
    const ss = CHANNELS.filter((ch) => ch !== 'OTHER' && !skip.has(`s:${ch}`))
      .map((ch) => ({ key: `s:${ch}`, label: channelLabel(ch), sub: null }));
    if (ss.length) out.push({ key: 'channels', title: 'Sources', items: ss });
    return out;
  }, [campaigns, exclude]);
  const shown = q
    ? sections
      .map((s) => ({ ...s, items: s.items.filter((o) => `${o.label} ${o.sub ?? ''}`.toLowerCase().includes(q)) }))
      .filter((s) => s.items.length > 0)
    : sections;

  return (
    <Autocomplete
      size="sm"
      aria-label={label}
      placeholder={label}
      className={className}
      isDisabled={isDisabled}
      autoFocus={autoFocus}
      items={shown}
      inputValue={input}
      onInputChange={setInput}
      selectedKey={null}
      onSelectionChange={(k) => {
        if (k == null) return;
        const key = String(k);
        setInput('');
        onPick(key.startsWith('c:') ? { campaignId: key.slice(2) } : { source: key.slice(2) });
      }}
      // Focus selects the shown name, so typing starts a new search instead of adding to it.
        inputProps={{ onFocus: (e: FocusEvent<HTMLInputElement>) => e.target.select() }}
        listboxProps={{ emptyContent: 'Nothing matches' }}
    >
      {(section) => (
        <AutocompleteSection key={section.key} title={section.title} items={section.items} showDivider={section.key === 'campaigns'}>
          {(o: Option) => (
            <AutocompleteItem key={o.key} textValue={o.label}>
              <span>{o.label}</span>
              {o.sub && <span className="block text-[11px] text-gray-500">{o.sub}</span>}
            </AutocompleteItem>
          )}
        </AutocompleteSection>
      )}
    </Autocomplete>
  );
}
