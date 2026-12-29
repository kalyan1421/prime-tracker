// CAP / NNN listings — one tenanted unit offered with its lease in place.
//
// A listing is deliberately not a property. What an investor buys is one
// suite and the lease running on it: a price, a cap rate, a term, the rent and
// the NNN expenses the tenant carries. The property it sits in is context, and
// a listing may point at one (and at a unit within it) without depending on
// it — seven of the client's first seventeen are at an address the CMS has no
// property for yet.
//
// Stored as the `cap_listings` content section, so adding one needs no
// database change. Shipped defaults live in data/capListings.js and stay out
// of the main bundle; see useCapListings in components/CapListings.jsx.

import { slugify } from './slugify.js'
import { getBuildings, getUnits, unitLabelParts } from './units.js'

export const CAP_STATUSES = [
  // `priceLabel` follows the client's own sheets: an open listing shows its
  // purchase price, one under contract the price it was listed at, a sold one
  // what it sold for.
  { value: 'listed', label: 'Just listed', priceLabel: 'Purchase price', tone: 'cap' },
  { value: 'under-contract', label: 'Under contract', priceLabel: 'Listed at', tone: 'ember' },
  { value: 'sold', label: 'Sold', priceLabel: 'Sold at', tone: 'sold' },
]

export const capStatus = (value) => CAP_STATUSES.find((s) => s.value === value) ?? CAP_STATUSES[0]

/** The suites a deal covers: "513, 515" → 513 and 515, "902-B" → 902B. */
const dealSuites = (units) =>
  String(units ?? '')
    .split(/[,+&]/)
    .map((suite) => suite.replace(/[\s-]/g, '').toUpperCase())
    .filter(Boolean)

/**
 * The deal as visitors see it. Once every suite it covers is sold on the
 * property, an open deal is over, whatever was last typed for it: the unit's
 * status comes from the tracker, and the two pages must not disagree. A deal
 * with a suite the property does not list, or only some of them sold, stays as
 * typed.
 *
 * `unitSold` marks one closed this way. Its price is what it was listed at —
 * nobody has said what it sold for.
 */
export function withUnitStatus(listing, properties) {
  if (!listing?.propertySlug || listing.status === 'sold') return listing
  const property = (properties ?? []).find((p) => p.slug === listing.propertySlug)
  const suites = dealSuites(listing.units)
  if (!property || !suites.length) return listing
  const statuses = new Map(
    getBuildings(property)
      .flatMap(getUnits)
      .flatMap((unit) => unitLabelParts(unit.label).map((part) => [part.replace(/[\s-]/g, '').toUpperCase(), unit.status])),
  )
  const all = (status) => suites.every((suite) => statuses.get(suite) === status)
  if (all('sold')) return { ...listing, status: 'sold', unitSold: true }
  return all('under-contract') ? { ...listing, status: 'under-contract' } : listing
}

/**
 * A deal with no photograph or logo of its own borrows its unit's. The logo
 * only when every suite carries the same one: a deal over several tenants must
 * not wear one tenant's mark.
 */
export function withUnitMedia(listing, properties) {
  if (!listing?.propertySlug || (listing.photo && listing.logo)) return listing
  const property = (properties ?? []).find((p) => p.slug === listing.propertySlug)
  if (!property) return listing
  const units = getBuildings(property).flatMap(getUnits)
  const found = dealSuites(listing.units).map((suite) =>
    units.find((unit) => unitLabelParts(unit.label).some((part) => part.replace(/[\s-]/g, '').toUpperCase() === suite)),
  )
  const logos = new Set(found.map((unit) => unit?.logo || ''))
  return {
    ...listing,
    photo: listing.photo || found.flatMap((unit) => unit?.images ?? []).find(Boolean) || '',
    ...(!listing.logo && logos.size === 1 && { logo: [...logos][0], logoDark: found[0]?.logoDark }),
  }
}

export const makeCapListing = () => ({
  id: `cap-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
  slug: '',
  published: false,
  status: 'listed',
  tenant: '',
  tagline: '',
  logo: '',
  photo: '',
  photos: [],
  address: '',
  propertySlug: '',
  unitLabel: '',
  units: '',
  sf: null,
  price: null,
  capRate: null,
  leaseTerm: null,
  rent: null,
  nnn: null,
  summary: '',
  highlights: [],
  flyerUrl: '',
})

/** "seven-oaks-coffee-unit-702" — readable, and unique while units are. */
export const capListingSlug = (listing) =>
  slugify([listing.tenant, listing.units && `unit ${listing.units}`].filter(Boolean).join(' ')) || listing.id

const isNumber = (n) => typeof n === 'number' && Number.isFinite(n)

/**
 * Price per square foot, worked out rather than stored. It is a pure function
 * of two figures already on the listing, and a stored copy is one that can
 * disagree with them — the client's own Devi Liquor sheet prints $618.18/SF
 * against a price and size that come to $512.00.
 */
export const pricePerSf = (l) => (isNumber(l.price) && isNumber(l.sf) && l.sf > 0 ? l.price / l.sf : null)

/** Rent over price, as a percentage — what the cap rate should be on a triple-net lease. */
export const impliedCapRate = (l) =>
  isNumber(l.rent) && isNumber(l.price) && l.price > 0 ? (l.rent / l.price) * 100 : null

/**
 * The implied rate when it disagrees with the stated one by a tenth of a
 * point or more, else null. Three of the client's seventeen sheets do; the
 * admin flags them rather than silently "fixing" a figure on a sales sheet.
 */
export const capRateMismatch = (l) => {
  const implied = impliedCapRate(l)
  return implied != null && isNumber(l.capRate) && Math.abs(implied - l.capRate) >= 0.1 ? implied : null
}

const money = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 0 })
const moneyCents = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', minimumFractionDigits: 2, maximumFractionDigits: 2 })
const plain = new Intl.NumberFormat('en-US', { maximumFractionDigits: 2 })

export const formatMoney = (n) => (isNumber(n) ? money.format(n) : null)
export const formatPerSf = (n) => (isNumber(n) ? `${moneyCents.format(n)}/SF` : null)
export const formatSf = (n) => (isNumber(n) ? `${plain.format(n)} SF` : null)
export const formatPercent = (n) => (isNumber(n) ? `${plain.format(n)}%` : null)
export const formatYears = (n) => (isNumber(n) ? `${plain.format(n)} ${n === 1 ? 'year' : 'years'}` : null)

/** "Unit 1101, 1102" — the label as the sheets write it. */
export const unitLine = (units) => (units ? `Unit ${units}` : null)

/** The figures a listing page shows, in the order the client's sheets set them. */
export function capFigures(l) {
  return [
    { key: 'price', label: l.unitSold ? 'Listed at' : capStatus(l.status).priceLabel, value: formatMoney(l.price) },
    { key: 'perSf', label: 'Price per SF', value: isNumber(pricePerSf(l)) ? moneyCents.format(pricePerSf(l)) : null },
    { key: 'capRate', label: 'Cap rate', value: formatPercent(l.capRate) },
    { key: 'leaseTerm', label: 'Lease term', value: formatYears(l.leaseTerm) },
    { key: 'rent', label: 'Yearly rental income', value: formatMoney(l.rent) },
    { key: 'nnn', label: 'Yearly NNN expenses', value: formatMoney(l.nnn) },
  ].filter((f) => f.value)
}
