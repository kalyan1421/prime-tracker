import { useCampaigns } from '../hooks/useApi';
import { channelLabel } from '../utils/channels';
import { UserSelect } from './UserSelect';

/**
 * The one campaign a sale or lease is credited to (December plan, phase 2). Campaign ROI
 * credits each deal here, exactly once, so a lead tagged with three campaigns still adds
 * its sale to only one of them.
 *
 * Lists every campaign that hasn't been deleted, whatever its status: a deal often closes
 * after the campaign that found the buyer has ended. Searchable, since that list only
 * grows. Renders nothing for someone who can't see campaigns, rather than an empty picker
 * that reads as broken.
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

  return (
    // UserSelect is the app's searchable one-of-many picker; the "email" line is the
    // campaign's channel here.
    <UserSelect
      label="Campaign"
      placeholder="No campaign — type to search"
      className={className}
      description={description ?? 'The campaign this deal is credited to in Campaign ROI'}
      extra={value ? [{ key: '', label: 'No campaign' }] : []}
      users={campaigns.map((c: any) => ({
        id: c.id,
        name: c.name,
        email: `${channelLabel(c.channel, c.channelOther, true)}${c.status && c.status !== 'ACTIVE' ? ` · ${String(c.status).toLowerCase()}` : ''}`,
      }))}
      value={value || null}
      onChange={(id) => onChange(id ?? '')}
    />
  );
}
