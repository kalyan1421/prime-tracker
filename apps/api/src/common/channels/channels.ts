import { BadRequestException } from '@nestjs/common';
import { CampaignChannel, LeadSource } from '@prisma/client';

/**
 * A campaign's channel and a lead's source are one list (client, 10 Dec 2026): a lead's
 * source can then simply be its campaign's channel, instead of a second pick that has to
 * agree with the first. The two Prisma enums hold the same values; see schema.prisma.
 */

export const OTHER_NAME_MAX = 60;

/** The source a campaign's leads came from: its channel, under the same name. */
export function sourceOfChannel(channel: CampaignChannel): LeadSource {
  return channel as LeadSource;
}

/** "Email campaign" became "Email"; old clients may still send the old value. */
export function normalizeSource<T extends LeadSource | null | undefined>(s: T): T {
  return (s === LeadSource.EMAIL_CAMPAIGN ? LeadSource.EMAIL : s) as T;
}

/**
 * The typed name that goes with Other ("Radio"). Kept only while the pick is OTHER, and
 * required when someone picks Other or edits the name. Returns undefined to leave the
 * stored name alone (an edit that touches neither), null to clear it.
 *
 * @param picked   the value sent now, if any
 * @param current  the stored value (undefined when creating)
 * @param typed    the name sent now, if any
 */
export function otherName(
  what: 'channel' | 'source',
  picked: string | undefined,
  current: string | undefined,
  typed: string | null | undefined,
): string | null | undefined {
  const effective = picked ?? current;
  if (effective !== 'OTHER') return picked !== undefined || typed !== undefined ? null : undefined;
  const editing = picked === 'OTHER' || typed !== undefined;
  if (!editing) return undefined;
  const name = (typed ?? '').trim();
  if (!name) {
    // Re-saving an old Other row that never had a name: let it through unnamed.
    if (typed === undefined && picked === current) return undefined;
    throw new BadRequestException(`Type the ${what}'s name for Other`);
  }
  if (name.length > OTHER_NAME_MAX) throw new BadRequestException(`Keep the ${what}'s name under ${OTHER_NAME_MAX} characters`);
  return name;
}
