/**
 * One list for "where it came from": a campaign's channel and a lead's source (client,
 * 10 Dec 2026, "why do we need two lists"). The API holds the same values in the
 * CampaignChannel and LeadSource enums; this is the order and wording people see.
 *
 * Other comes with a name the user types ("Radio"): campaign.channelOther / lead.sourceOther.
 */

export const CHANNELS = [
  'META', 'GOOGLE_ADS', 'WEBSITE', 'LOOPNET', 'CREXI', 'BROKER', 'REFERRAL', 'SIGNAGE',
  'NEWSPAPER', 'EVENT', 'EMAIL', 'SOCIAL_MEDIA', 'WALK_IN', 'COLD_CALL', 'OTHER',
] as const;

export type Channel = (typeof CHANNELS)[number];

const LABEL: Record<string, string> = {
  META: 'Meta (Facebook, Instagram)',
  GOOGLE_ADS: 'Google Ads',
  WEBSITE: 'Website',
  LOOPNET: 'LoopNet',
  CREXI: 'Crexi',
  BROKER: 'Broker',
  REFERRAL: 'Referral',
  SIGNAGE: 'Signage',
  NEWSPAPER: 'Newspaper',
  EVENT: 'Event',
  EMAIL: 'Email',
  SOCIAL_MEDIA: 'Social media (unpaid)',
  WALK_IN: 'Walk-in',
  COLD_CALL: 'Cold call',
  OTHER: 'Other',
  // Old name of EMAIL; rows were moved, but old cached data may still say it.
  EMAIL_CAMPAIGN: 'Email',
};

/** Short wording for chips and table cells. */
const SHORT: Record<string, string> = { META: 'Meta', SOCIAL_MEDIA: 'Social media' };

/**
 * "Meta (Facebook, Instagram)", or for Other the name typed ("Radio"). `short` drops the
 * explanation in brackets, for chips and table cells.
 */
export function channelLabel(value: string | null | undefined, otherName?: string | null, short = false): string {
  if (!value) return '';
  if (value === 'OTHER' && otherName?.trim()) return otherName.trim();
  if (short && SHORT[value]) return SHORT[value];
  return LABEL[value] ?? value.replace(/_/g, ' ').toLowerCase().replace(/^./, (c) => c.toUpperCase());
}

/** Stable colour per channel, so charts and chips don't reshuffle between renders. */
export const CHANNEL_FILL: Record<string, string> = {
  META: '#3b82f6',
  GOOGLE_ADS: '#10b981',
  WEBSITE: '#6366f1',
  LOOPNET: '#d946ef',
  CREXI: '#ec4899',
  BROKER: '#a855f7',
  REFERRAL: '#14b8a6',
  SIGNAGE: '#ef4444',
  NEWSPAPER: '#f59e0b',
  EVENT: '#84cc16',
  EMAIL: '#06b6d4',
  EMAIL_CAMPAIGN: '#06b6d4',
  SOCIAL_MEDIA: '#0ea5e9',
  WALK_IN: '#f97316',
  COLD_CALL: '#78716c',
  OTHER: '#94a3b8',
};

export const OTHER_NAME_MAX = 60;
