import { useMemo, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { FiExternalLink as ArrowSquareOut, FiCamera as Camera, FiSearch as MagnifyingGlass, FiEdit2 as PencilSimple, FiPlus as Plus, FiPackage as Storefront } from 'react-icons/fi'
import { useProperties } from '../context/ContentContext'
import { UNIT_STATUSES, unitStatusMeta } from '../lib/unitStatus'
import { formatArea, formatUnitLabel, getUnitImages, listUnits, unitPath, unitPrices, unitSF } from '../lib/units'
import { UNIT_FACETS, matchesQuery } from '../lib/unitFilters'
import { unitEditPath } from './unitsStore'
import { Button, Card, EmptyState, IconButton, PageHeader, SearchInput, focusRing } from './components/ui'
import { SelectField } from './components/Field'
import { useAdminTitle } from './adminUtils'
import { siteUrl } from '../lib/site'
import Thumb from '../components/Thumb'
import { withheldSummary } from './withheld'

/**
 * Every unit in the portfolio on one page — the list the homepage's "Find your
 * ideal space" draws from, without opening each property's Floor plans tab.
 *
 * Grouped by property and building, because that is how the client thinks of
 * them ("Centro, Building 7"), and filterable by property and status so
 * "what's still available at Centro" is two clicks.
 */
export default function UnitsAdminPage() {
  useAdminTitle('Units')
  const properties = useProperties()
  const [params, setParams] = useSearchParams()
  const [query, setQuery] = useState('')

  const propertyFilter = params.get('property') ?? ''
  const statusFilter = UNIT_STATUSES.some((s) => s.value === params.get('status')) ? params.get('status') : ''
  const setParam = (key, value) =>
    setParams(
      (p) => {
        if (value) p.set(key, value)
        else p.delete(key)
        return p
      },
      { replace: true },
    )

  // `sf` is the row shape the shared size filter reads (collectUnits() on the public site).
  const all = useMemo(
    () => properties.flatMap((property) => listUnits(property).map((u) => ({ ...u, property, sf: unitSF(u.unit.size) }))),
    [properties],
  )
  // Size and pricing come from the same table as the public list, so "under
  // 1,000 SF" means the same here. Status keeps its own pills below.
  const extraFacets = UNIT_FACETS.filter((f) => f.id !== 'status')
  const facetValue = (facet) => (facet.options.some((o) => o.id === params.get(facet.id)) ? params.get(facet.id) : '')
  const shown = all.filter(
    (u) =>
      (!propertyFilter || u.property.id === propertyFilter) &&
      (!statusFilter || (u.unit.status || 'available') === statusFilter) &&
      extraFacets.every((f) => !facetValue(f) || f.options.find((o) => o.id === facetValue(f)).test(u)) &&
      matchesQuery(u, query),
  )

  const counts = useMemo(() => {
    const scope = all.filter((u) => !propertyFilter || u.property.id === propertyFilter)
    const c = { all: scope.length }
    for (const u of scope) c[u.unit.status || 'available'] = (c[u.unit.status || 'available'] ?? 0) + 1
    return c
  }, [all, propertyFilter])

  // Property → building → units, keeping the order the property editor set.
  const groups = []
  for (const u of shown) {
    const key = `${u.property.id}:${u.buildingIndex}`
    let g = groups.find((x) => x.key === key)
    if (!g) groups.push((g = { key, property: u.property, building: u.building, units: [] }))
    g.units.push(u)
  }

  const newHref = `/website/units/new${propertyFilter ? `?property=${propertyFilter}` : ''}`

  return (
    <div>
      <PageHeader
        title="Units"
        description={`${all.length} units across ${properties.length} properties — every one of them can appear in “Find your ideal space” on the homepage, and each has its own page.`}
        actions={
          <Button variant="primary" icon={Plus} to={newHref}>
            Add unit
          </Button>
        }
      />

      <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-[repeat(3,minmax(0,13rem))_1fr] sm:items-end">
        <SelectField
          label="Property"
          value={propertyFilter}
          onChange={(v) => setParam('property', v)}
          options={[{ value: '', label: 'All properties' }, ...properties.map((p) => ({ value: p.id, label: p.name }))]}
        />
        {extraFacets.map((facet) => (
          <SelectField
            key={facet.id}
            label={facet.label}
            value={facetValue(facet)}
            onChange={(v) => setParam(facet.id, v)}
            options={[{ value: '', label: facet.anyLabel }, ...facet.options.map((o) => ({ value: o.id, label: o.label }))]}
          />
        ))}
        <div className="flex justify-end">
          <SearchInput value={query} onChange={setQuery} placeholder="Search unit, tenant, building…" label="Search units" icon={MagnifyingGlass} />
        </div>
      </div>

      <div role="group" aria-label="Filter by status" className="mt-4 flex flex-wrap gap-1.5">
        {[{ value: '', label: 'All' }, ...UNIT_STATUSES].map((s) => {
          const active = statusFilter === s.value
          return (
            <button
              key={s.value || 'all'}
              type="button"
              aria-pressed={active}
              onClick={() => setParam('status', s.value)}
              className={`inline-flex min-h-9 cursor-pointer items-center gap-2 rounded-lg border px-3.5 text-xs font-medium transition-colors ${focusRing} ${
                active ? 'border-blue-500 bg-blue-50 text-gray-900' : 'border-gray-300 text-gray-600 hover:border-gray-400 hover:text-gray-900'
              }`}
            >
              {s.label}
              <span className={`tabular-nums ${active ? 'text-gray-900' : 'text-gray-500'}`}>{(s.value ? counts[s.value] : counts.all) ?? 0}</span>
            </button>
          )
        })}
      </div>

      <div className="mt-4 flex flex-col gap-5">
        {all.length === 0 && (
          <EmptyState icon={Storefront} title="No units yet" action={<Button variant="primary" icon={Plus} to={newHref}>Add unit</Button>}>
            Units belong to a building on a property. Add one here, or under the property&apos;s Floor plans &amp; 3D tab.
          </EmptyState>
        )}
        {all.length > 0 && shown.length === 0 && <p className="py-8 text-center text-sm text-gray-500">No units match.</p>}

        {groups.map((g) => (
          <section key={g.key} aria-label={`${g.property.name}, ${g.building.building}`}>
            <h2 className="flex flex-wrap items-baseline gap-x-2 text-xs font-medium text-gray-500">
              <span className="text-gray-600">{g.property.name}</span>
              <span aria-hidden>·</span>
              <span>{g.building.building || 'Unnamed building'}</span>
              <span className="font-normal normal-case tracking-normal">— {g.units.length}</span>
            </h2>
            <Card className="mt-2 divide-y divide-gray-100">
              {g.units.map(({ unit, property, building }) => {
                const meta = unitStatusMeta(unit.status)
                const photos = getUnitImages(unit)
                const price = unitPrices(unit)
                const facts = [formatArea(unit.size), price.lease, price.sale, price.sold, unit.tenant, withheldSummary(unit)].filter(Boolean)
                const edit = unitEditPath(property, building.building, unit.label)
                return (
                  <div key={`${unit.label}-${unit.index}`} className="flex flex-wrap items-center gap-x-4 gap-y-2 px-3 py-2.5 sm:flex-nowrap sm:px-4">
                    <Link to={edit} className={`flex min-w-0 flex-1 items-center gap-3 rounded-lg ${focusRing}`}>
                      <span className="grid h-11 w-14 shrink-0 place-items-center overflow-hidden rounded-md bg-gray-50 text-gray-500">
                        {photos[0] ? <Thumb src={photos[0]} className="h-full w-full object-cover" /> : <Storefront className="size-5" aria-hidden />}
                      </span>
                      <span className="min-w-0">
                        <span className="flex flex-wrap items-center gap-2">
                          <span className="font-semibold text-sm font-medium text-gray-900">Unit {formatUnitLabel(unit.label) || '—'}</span>
                          <span className={`rounded-full px-2 py-0.5 text-[11px] font-bold ${meta.pill}`}>{meta.label}</span>
                          {unit.hidden && (
                            <span className="rounded-full bg-gray-100 px-2 py-0.5 text-[11px] font-bold text-gray-600" title="Not shown on the public website">
                              Hidden
                            </span>
                          )}
                        </span>
                        <span className="block truncate text-xs text-gray-500">{facts.join(' · ') || 'No details yet'}</span>
                      </span>
                    </Link>
                    <span className="flex w-full shrink-0 items-center justify-end gap-1 sm:w-auto">
                      <span className="mr-2 inline-flex items-center gap-1 text-xs tabular-nums text-gray-500" title="Photographs">
                        <Camera className="size-3.5" aria-hidden />
                        {photos.length}
                      </span>
                      {property.published && unit.label && !unit.hidden && (
                        <IconButton
                          icon={ArrowSquareOut}
                          label={`View unit ${unit.label} on the site`}
                          size="sm"
                          href={siteUrl(unitPath(property.slug, building.building, unit.label))}
                          target="_blank"
                          rel="noreferrer"
                        />
                      )}
                      <Button size="sm" to={edit} icon={PencilSimple}>
                        Edit
                      </Button>
                    </span>
                  </div>
                )
              })}
            </Card>
          </section>
        ))}
      </div>
    </div>
  )
}
