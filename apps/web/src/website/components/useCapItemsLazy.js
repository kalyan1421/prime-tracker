import { useMemo } from 'react'
import { useProperties, useSection } from '../context/ContentContext'
import { withUnitStatus } from '../lib/capListings'

/** The CAP / NNN deals, for a homepage card that advertises one. On the website these load on demand. */
export function useCapItemsLazy(_needed) {
  const { items } = useSection('cap_listings')
  const properties = useProperties()
  return useMemo(() => (items ?? []).map((l) => withUnitStatus(l, properties)), [items, properties])
}
