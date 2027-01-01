// Single source of truth for the leasing-map unit statuses — shared
// between the admin editor (status dropdown), the public 2D grid (chip color +
// legend), the DOM unit list and the 3D viewer's WebGL materials, so none of
// them can drift apart.
//
// `hex` exists because a WebGL material cannot read a Tailwind class string.
// `mutedHex` is what a unit desaturates to when a status filter excludes it —
// filtered units recede rather than vanish, so the building keeps its shape.
//
// `chip` is the solid badge — the status as a block of colour. `pill` is the
// quiet form the availability list uses: the same hue at low alpha behind it and
// carrying the type, so a column of twenty rows reads as a list with statuses
// rather than as twenty coloured blocks. Mixed against `transparent` rather than
// a fixed white so the tint sits correctly on either theme's ground.
//
// The colours are the client's choice (28 Dec 2026): green is available, red is
// sold, and every other status has a colour of its own, so a leased or CAP unit is
// never read as sold. `short` is the wording for a label over the 3D model.
export const UNIT_STATUSES = [
  {
    value: 'available',
    label: 'Available',
    short: 'Available',
    swatch: 'bg-[var(--color-site-status-available)]',
    chip: 'bg-[var(--color-site-status-available)] text-site-void',
    pill: 'bg-green-50 text-green-700',
    hex: '#3ecf7e',
    mutedHex: '#33443c',
  },
  {
    value: 'for-sale-with-tenant',
    label: 'For Sale with Tenant',
    short: 'CAP · For Sale',
    swatch: 'bg-[var(--color-site-status-cap)]',
    chip: 'bg-[var(--color-site-status-cap)] text-site-void',
    pill: 'bg-purple-50 text-purple-700',
    hex: '#b98af5',
    mutedHex: '#40384c',
  },
  {
    value: 'under-contract',
    label: 'Under Contract',
    short: 'Under Contract',
    swatch: 'bg-[var(--color-site-status-contract)]',
    chip: 'bg-[var(--color-site-status-contract)] text-site-void',
    pill: 'bg-orange-50 text-orange-700',
    hex: '#fca42e',
    mutedHex: '#4a3f2d',
  },
  {
    value: 'leased',
    label: 'Leased',
    short: 'Leased',
    swatch: 'bg-[var(--color-site-status-leased)]',
    chip: 'bg-[var(--color-site-status-leased)] text-site-void',
    pill: 'bg-sky-50 text-sky-700',
    hex: '#4fb0ea',
    mutedHex: '#2e3f4a',
  },
  {
    value: 'sold',
    label: 'Sold',
    short: 'Sold',
    swatch: 'bg-[var(--color-site-status-sold)]',
    chip: 'bg-[var(--color-site-status-sold)] text-site-void',
    pill: 'bg-red-50 text-red-700',
    hex: '#ee5a52',
    mutedHex: '#4a3434',
  },
  {
    value: 'coming-soon',
    label: 'Coming Soon',
    short: 'Coming Soon',
    swatch: 'bg-[var(--color-site-status-soon)]',
    chip: 'bg-[var(--color-site-status-soon)] text-site-void',
    pill: 'bg-yellow-50 text-yellow-700',
    hex: '#f2df5c',
    mutedHex: '#4a472f',
  },
]

// Geometry that is present in the model but is not a leasable unit — roads,
// parking bays, landscaping, water. Never interactive, never highlighted.
export const SCENERY_HEX = '#8b949a'

// A tagged road on a whole-site model: interactive (a visitor can see which
// road a building fronts) but never status-coloured or leasable, so it needs
// its own fixed colour rather than borrowing a unit status. Asphalt, the same as
// the unnamed drives around it (LAYER_HEX.road in siteLayers.js), so a road and
// the drive that meets it read as one surface.
export const ROAD_HEX = '#565c63'

// A tagged building on a whole-site model, before a visitor has drilled into
// one of its units, or the shared part of one (a lobby, a plant room). Pale
// stone: lighter than the road, and not close to any unit status. It was brown,
// which read as a fifth status nobody had explained.
export const BUILDING_HEX = '#d3cec4'

export const unitStatusMeta = (value) => UNIT_STATUSES.find((s) => s.value === value) ?? UNIT_STATUSES[0]

// How an available unit is offered, as the client's units checklist words it.
// Read only while the unit is available, so a wording left behind on a unit that
// has since sold can never contradict its status.
export const UNIT_OFFERS = ['For Lease', 'For Sale', 'For Sale and For Lease', 'For Lease (Restaurant)']
const SHORT_OFFERS = {
  'For Sale and For Lease': 'Sale / Lease',
  'For Lease (Restaurant)': 'For Lease · Restaurant',
}

/**
 * The tag a unit carries everywhere it appears: its status's colours, and the
 * words the client's checklist uses. Use this for one unit; `unitStatusMeta` is
 * for the status itself, as in a legend or a filter.
 */
export function unitTag(unit) {
  const meta = unitStatusMeta(unit?.status)
  const offer = meta.value === 'available' ? String(unit?.offer ?? '').trim() : ''
  return offer ? { ...meta, label: offer, short: SHORT_OFFERS[offer] ?? offer } : meta
}

export const CAP_TAG = 'CAP'

/** Whether the unit is one of the CAP deals: tagged so, or for sale with its tenant, which is what CAP means. */
export const isCapUnit = (unit) => unit?.status === 'for-sale-with-tenant' || (unit?.tags ?? []).some((t) => String(t).trim() === CAP_TAG)

/** The words on the 2D and 3D plans. "CAP · Sold": a CAP unit says so whatever its status, as its own page does. */
export const planTag = (unit) => {
  const { short } = unitTag(unit)
  return isCapUnit(unit) && !short.startsWith(CAP_TAG) ? `${CAP_TAG} · ${short}` : short
}

/** The other tags on a unit: CAP first, then what the space is, then the checklist's own ("Restaurant"). */
export const unitExtraTags = (unit) => [
  ...new Set([isCapUnit(unit) ? CAP_TAG : '', unit?.use, ...(Array.isArray(unit?.tags) ? unit.tags : [])].map((t) => String(t ?? '').trim()).filter(Boolean)),
]

// One solid colour per kind of space, dark enough for white text and none of them
// a status's colour, so "Medical" is never read as "Sold".
const TAG_CHIPS = {
  [CAP_TAG]: 'bg-[var(--color-status-cap)] text-void',
  Retail: 'bg-[#0073a4] text-white',
  Office: 'bg-[#4338ca] text-white',
  'Office flex': 'bg-[#0f766e] text-white',
  Restaurant: 'bg-[#a8410a] text-white',
  Medical: 'bg-[#be185d] text-white',
  Education: 'bg-[#4d6b12] text-white',
  'Salon suite': 'bg-[#86198f] text-white',
}
export const tagChip = (tag) => TAG_CHIPS[tag] ?? 'bg-[#4b5660] text-white'

// What a unit card says when the admin wrote no description, by status —
// shared by the floor-plan detail card and the unit page.
export const STATUS_COPY = {
  available: 'Available now. Contact our team for pricing and tour availability.',
  'for-sale-with-tenant': 'For sale with the tenant in place. Contact our team for the price and lease terms.',
  'under-contract': 'This unit is under contract.',
  leased: 'Currently leased.',
  'coming-soon': 'Coming soon — leasing details available shortly.',
  sold: 'This unit has been sold.',
}

// Units with somebody in them (or on the way in). They put that business at the
// top of the card rather than treating it as a footnote to an availability that
// no longer exists — for a retail plaza the tenant mix *is* the pitch, and a
// wall of "Currently leased." says nothing about the place a prospect is
// deciding to join.
export const TENANTED = new Set(['leased', 'sold', 'under-contract', 'for-sale-with-tenant'])

/** Units nobody can take today. One for sale with its tenant is not among them: a buyer can. */
export const TAKEN = new Set(['leased', 'sold', 'under-contract'])
