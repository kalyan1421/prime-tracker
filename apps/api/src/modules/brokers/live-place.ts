/**
 * A deal on a unit, building or project that was deleted is left out of the broker screens,
 * as it is on Deals & Collections: deleting a project (or a duplicate of one) must not leave
 * its sales counted in a broker's closed value and commission.
 */
const LIVE_BUILDING = { deletedAt: null, project: { deletedAt: null } };

export const DEAL_ON_LIVE_PLACE = {
  OR: [
    { unit: { deletedAt: null, building: LIVE_BUILDING } },
    { unitId: null, building: LIVE_BUILDING },
  ],
};
