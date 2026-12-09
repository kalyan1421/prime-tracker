import { Select, SelectItem } from '@heroui/react';
import { useCampaigns } from '../hooks/useApi';

/**
 * The one campaign a sale or lease is credited to (December plan, phase 2). Campaign ROI
 * credits each deal here, exactly once, so a lead tagged with three campaigns still adds
 * its sale to only one of them.
 *
 * Lists every campaign that hasn't been deleted, whatever its status: a deal often closes
 * after the campaign that found the buyer has ended. Renders nothing for someone who can't
 * see campaigns, rather than an empty picker that reads as broken.
 */
export function DealCampaignSelect({
  value, onChange, className, description,
}: {
  value: string;
  onChange: (campaignId: string) => void;
  className?: string;
  description?: string;
}) {
  const { data } = useCampaigns();
  const campaigns = ((data as any[]) || [])
    .slice()
    .sort((a, b) => String(a.name).localeCompare(String(b.name)));
  if (campaigns.length === 0 && !value) return null;

  const options = [{ id: '', name: 'No campaign', channel: '' }, ...campaigns];
  return (
    <Select
      size="sm"
      label="Campaign"
      className={className}
      selectedKeys={value ? [value] : ['']}
      onSelectionChange={(keys) => onChange((Array.from(keys)[0] as string) || '')}
      description={description ?? 'The campaign this deal is credited to in Campaign ROI'}
    >
      {options.map((c: any) => (
        <SelectItem key={c.id} textValue={c.name}>
          {c.id ? `${c.name}${c.channel ? ` · ${String(c.channel).replace('_', ' ')}` : ''}` : c.name}
        </SelectItem>
      ))}
    </Select>
  );
}
