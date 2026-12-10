import { useMemo } from 'react';
import { Input, Select, SelectItem } from '@heroui/react';
import { useCampaigns } from '../hooks/useApi';
import { CHANNELS, OTHER_NAME_MAX, channelLabel } from '../utils/channels';

/**
 * A lead's Source field, asked separately from its Campaign. (The two were merged into one
 * "Source" question on 10 Dec 2026 and split again the same day at the client's request.)
 *
 * The options are the shared list in utils/channels, the same one a campaign's channel
 * uses. Picking Other asks for its name ("Radio"), kept in lead.sourceOther.
 */

export interface SourceFields {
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
 * Campaigns a lead can be credited to: those linked to the project plus portfolio-wide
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

/** The Source a campaign suggests: its channel, which is in the same list. */
export function sourceFromCampaign(c: Pick<CampaignOption, 'channel' | 'channelOther'> | null | undefined): SourceFields | null {
  if (!c?.channel) return null;
  return { source: c.channel, sourceOther: c.channel === 'OTHER' ? (c.channelOther ?? '') : '' };
}

export function LeadSourceSelect({
  value, onChange, label = 'Source', isRequired = true, description, className, size = 'sm',
}: {
  value: SourceFields;
  onChange: (v: SourceFields) => void;
  label?: string;
  isRequired?: boolean;
  description?: string;
  className?: string;
  size?: 'sm' | 'md' | 'lg';
}) {
  // "Email campaign" became "Email" in the shared list.
  const key = value.source === 'EMAIL_CAMPAIGN' ? 'EMAIL' : value.source;
  return (
    <div className={`flex flex-col gap-2 ${className ?? ''}`}>
      <Select
        size={size}
        label={label}
        isRequired={isRequired}
        description={description}
        selectedKeys={key ? new Set([key]) : new Set()}
        // The short name in the closed field ("Meta"): the long one wraps in a half-width box.
        renderValue={(items) => items.map((i) => channelLabel(String(i.key), null, true)).join(', ')}
        onSelectionChange={(keys) => {
          const s = (Array.from(keys)[0] as string) || '';
          if (s) onChange({ source: s, sourceOther: s === 'OTHER' ? value.sourceOther : '' });
        }}
      >
        {CHANNELS.map((c) => (
          <SelectItem key={c} textValue={channelLabel(c)}>{channelLabel(c)}</SelectItem>
        ))}
      </Select>
      {key === 'OTHER' && (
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

/** What the API needs for the source: the value, and the typed name only for Other. */
export function sourcePayload(v: SourceFields, isEdit: boolean) {
  return {
    source: v.source || undefined,
    sourceOther: v.source === 'OTHER' ? v.sourceOther.trim() : (isEdit ? null : undefined),
  };
}

/** Null when the source can be saved, else what to tell the user. */
export function sourceProblem(v: SourceFields): string | null {
  if (!v.source) return 'Source is required';
  if (v.source === 'OTHER' && !v.sourceOther.trim()) return 'Type the source’s name';
  return null;
}
