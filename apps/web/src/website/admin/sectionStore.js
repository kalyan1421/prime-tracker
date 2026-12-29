import { useCallback, useMemo } from 'react'
import { useContentRefetch, useSection, useSectionDefaults } from '../context/ContentContext'
import { api } from '../lib/api'
import { withFreshRetry } from './unitsStore'

/**
 * A content section with a stable identity — rebuilt only when its stored
 * contents change. `useSection` returns a fresh object on every call, and an
 * effect keyed on that loops: the settings page, which re-seeds its form when
 * the section changes, re-rendered itself until React gave up.
 */
export function useStableSection(key) {
  const section = useSection(key)
  const signature = JSON.stringify(section)
  return useMemo(() => section, [signature]) // eslint-disable-line react-hooks/exhaustive-deps
}

/**
 * Change one content section and write it back — re-reading it first.
 *
 * The API replaces a section whole, and a section can hold many records (every
 * CAP listing is in one row). Saving the copy this page loaded would overwrite
 * anything another tab, or the same editor on another listing, saved since. So
 * each save fetches the row fresh, applies its one change to that, and writes
 * the result, naming the version it read: a save landing in between is refused
 * by the API (409) and this change is applied again on top of it.
 *
 * It reads /admin/content, not /content. The public endpoint is cached for a
 * minute and leaves out every unpublished listing, so writing back what it
 * returned would delete them.
 *
 * `mutate` receives the current section and returns the next one.
 */
export function useSaveSection(key) {
  const refetch = useContentRefetch()
  const defaults = useSectionDefaults(key)
  return useCallback(
    (mutate) =>
      withFreshRetry(async () => {
        const versions = await api.get('/admin/content/versions')
        const all = await api.get('/admin/content')
        const next = mutate({ ...defaults, ...(all?.[key] ?? {}) })
        await api.put(`/content/${key}`, { data: next, expectedUpdatedAt: versions[key] ?? null })
        await refetch()
        return next
      }),
    [key, defaults, refetch],
  )
}
